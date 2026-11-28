import { readFile } from 'node:fs/promises';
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

  async function save() {
    await saveJson(stateFile, state);
  }

  async function flushDelivery() {
    if (!state.pending) return;
    const { signature, embed, users } = state.pending;
    const channels = state.pending.channels ?? [];
    let retryError;
    const destinations = [
      { pending: users, enabled: getRecipients, send: discord.send, label: 'DM' },
      { pending: channels, enabled: channelIds, send: discord.sendChannel, label: 'Kanaalmelding' },
    ];
    for (const { pending, enabled, send, label } of destinations) {
      for (const id of [...pending]) {
        if (enabled().includes(id)) {
          try {
            await send(id, embed, signature);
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
      }
    }
    if (retryError) throw retryError;
    state.pending = null;
    await save();
  }

  async function newEntries() {
    const entries = [];
    let before;
    for (;;) {
      const page = await solana.signatures(PAGE_SIZE, before);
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

  return {
    async poll() {
      await flushDelivery();
      for (const entry of await newEntries()) {
        const tx = await solana.transaction(entry.signature);
        if (!tx) throw new Error(`Transactiedetails nog onbeschikbaar voor ${entry.signature}.`);
        const trade = evaluateTrade(tx, wallet, state.positions);
        const time = Number.isFinite(entry.blockTime) ? entry.blockTime * 1000 : Date.now();
        if (trade) {
          recordActivity(state.totals, trade, time);
          if (trade.pnl !== undefined) recordResult(state.totals, trade.pnl, time);
          const channels = channelIds();
          const users = getRecipients();
          if (users.length || channels.length) {
            const quote = trade.pnl !== undefined ? await getQuote() : null;
            state.pending = {
              signature: entry.signature,
              embed: createEmbed(trade, entry, wallet, state.lastLines, quote),
              users: [...users], channels,
            };
          }
        } else {
          const channels = transactionChannelIds();
          if (channels.length) {
            state.pending = {
              signature: entry.signature, embed: createTransactionEmbed(tx, entry, wallet), users: [], channels,
            };
          }
        }
        state.cursor = entry.signature;
        await save();
        await flushDelivery();
      }
    },
  };
}
