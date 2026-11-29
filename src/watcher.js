import { readFile } from 'node:fs/promises';
import { recordDaily, recordHistoricalEuro } from './daily.js';
import { createEmbed, createTransactionEmbed } from './embeds.js';
import { emptyTotals, recordResult } from './market.js';
import { recordActivity } from './recaps.js';
import { saveJson } from './state.js';
import { startHistory } from './timeline.js';
import { evaluateTrade } from './trades.js';

const PAGE_SIZE = 100;

export async function openWatcher({ wallet, stateFile, recipients }, solana, discord, {
  log = console, channelIds = () => [], transactionChannelIds = () => [],
  getQuote = async () => null, getRecipients = () => recipients,
  getTradeRecipients = getRecipients, onStatus = () => {},
} = {}) {
  let state;
  try {
    state = JSON.parse(await readFile(stateFile, 'utf8'));
    if (state.version !== 1 || state.wallet !== wallet) {
      throw new Error('Het statusbestand hoort bij een andere wallet of programmaversie. Kies bij een nieuwe wallet een nieuw STATE_FILE.');
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    state = { version: 1, wallet, cursor: null, positions: {}, lastLines: {}, totals: emptyTotals(), pending: null };
    const latest = await solana.signatures(1);
    state.cursor = latest[0]?.signature ?? null;
    await save();
    log.log('Startpunt vastgelegd. De bot volgt nieuwe transacties.');
  }
  if (!state.totals?.history) {
    state.totals ??= emptyTotals();
    startHistory(state.totals);
    await save();
  }
  state.health ??= { lastProcessedAt: null, lastDiscordAt: null };

  function report(details = {}) {
    const pendingCount = (state.pending?.users.length ?? 0) + (state.pending?.channels?.length ?? 0);
    onStatus({ ...state.health, cursor: state.cursor, pendingCount, ...details });
  }
  report();

  async function save() {
    try {
      await saveJson(stateFile, state);
    } catch (error) {
      throw Object.assign(error, { failureStage: 'storage' });
    }
  }

  async function flushDelivery() {
    if (!state.pending) return;
    const { signature, embed, users } = state.pending;
    const channels = state.pending.channels ?? [];
    const { dmFilter } = state.pending;
    const eligible = dmFilter ? () => getTradeRecipients({
      pnl: dmFilter.pnl == null ? undefined : BigInt(dmFilter.pnl),
    }, dmFilter.quote) : getRecipients;
    let retryError;
    const destinations = [
      { pending: users, enabled: eligible, send: discord.send, label: 'DM' },
      { pending: channels, enabled: channelIds, send: discord.sendChannel, label: 'Kanaalmelding' },
    ];
    for (const { pending, enabled, send, label } of destinations) {
      for (const id of [...pending]) {
        if (enabled().includes(id)) {
          try {
            await send(id, embed, signature);
            state.health.lastDiscordAt = Date.now();
            log.log(`${label} verstuurd · ${id} · ${signature}`);
          } catch (error) {
            if (![403, 404].includes(error.status) || (label === 'DM' && error.code === 10003)) {
              retryError ??= error;
              continue;
            }
            const reason = error.code === 50278 ? ' De bot en de ontvanger delen geen Discord-server.' : '';
            log.warn(`${label} geweigerd · ${id} · ${error.message}.${reason}`);
          }
        }
        pending.splice(pending.indexOf(id), 1);
        await save();
        report();
      }
    }
    if (retryError) throw retryError;
    state.pending = null;
    await save();
    report();
  }

  async function newEntries() {
    const entries = [];
    let before;
    for (;;) {
      const page = await solana.signatures(PAGE_SIZE, before);
      if (before === undefined) {
        const head = page[0];
        report({
          solanaCheckedAt: Date.now(),
          headSignature: head?.signature ?? null,
          latestSeenAt: Number.isFinite(head?.blockTime) ? head.blockTime * 1000 : null,
        });
      }
      const index = page.findIndex(entry => entry.signature === state.cursor);
      if (index !== -1) return entries.concat(page.slice(0, index)).reverse();
      entries.push(...page);
      if (page.length < PAGE_SIZE) {
        if (state.cursor === null) return entries.reverse();
        throw new Error('De laatste verwerkte transactie ontbreekt in de RPC-historie. Gebruik een RPC met langere historie.');
      }
      const next = page.at(-1).signature;
      if (next === before) throw new Error('Solana RPC bleef dezelfde historiepagina teruggeven.');
      before = next;
    }
  }

  async function queueAlert(entry, tx, trade) {
    if (!trade) {
      const channels = transactionChannelIds();
      if (channels.length) {
        state.pending = {
          signature: entry.signature, embed: createTransactionEmbed(tx, entry, wallet), users: [], channels,
        };
      }
      return;
    }
    const observedAt = Date.now();
    const knownTime = Number.isFinite(entry.blockTime);
    const time = knownTime ? entry.blockTime * 1000 : observedAt;
    const quote = trade.pnl !== undefined ? await getQuote() : null;
    const historicalQuote = quote && !quote.stale && knownTime
      && Math.abs(quote.fetchedAt - time) <= 5 * 60000 ? quote : null;
    recordActivity(state.totals, trade, time);
    recordDaily(state.totals, trade, entry, historicalQuote, observedAt);
    if (trade.pnl !== undefined) {
      recordResult(state.totals, trade.pnl, time);
      recordHistoricalEuro(state.totals, trade.pnl, historicalQuote);
    }
    const channels = channelIds();
    const users = getTradeRecipients(trade, quote);
    if (users.length || channels.length) {
      state.pending = {
        signature: entry.signature,
        embed: createEmbed(trade, entry, wallet, state.lastLines, quote),
        users: [...users], channels, dmFilter: { pnl: trade.pnl?.toString(), quote },
      };
    }
  }

  return {
    async poll() {
      let failureStage = 'solana';
      try {
        let scanError;
        const entries = await newEntries().catch(error => { scanError = error; return []; });
        failureStage = 'discord';
        await flushDelivery();
        if (scanError) {
          failureStage = 'solana';
          throw scanError;
        }
        for (const entry of entries) {
          failureStage = 'solana';
          const tx = await solana.transaction(entry.signature);
          if (!tx) throw new Error(`Transactiedetails nog onbeschikbaar voor ${entry.signature}.`);
          failureStage = 'processing';
          await queueAlert(entry, tx, evaluateTrade(tx, wallet, state.positions));
          state.cursor = entry.signature;
          state.health.lastProcessedAt = Date.now();
          await save();
          report();
          failureStage = 'discord';
          await flushDelivery();
        }
      } catch (error) {
        onStatus({ failureStage: error.failureStage ?? failureStage });
        throw error;
      }
    },
  };
}
