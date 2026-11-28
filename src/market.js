import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { renderChart } from './chart.js';
import { formatAmount } from './embeds.js';
import { describeQuote, formatEur } from './prices.js';
import { saveJson } from './state.js';
import { recordHistory, startHistory } from './timeline.js';

const CHANNEL_TYPES = [0, 5]; // Tekst- en aankondigingskanalen.
const MANAGE_GUILD = 1n << 5n;
const ADMINISTRATOR = 1n << 3n;
const EPHEMERAL = 64;
const REFRESH_MS = 60000;

export const marketCommand = {
  name: 'markt',
  description: 'Kies het aankondigingskanaal of bekijk het SOL-resultaat.',
  integration_types: [0],
  contexts: [0],
  options: [
    {
      type: 1, name: 'kanaal', description: 'Stel het aankondigingskanaal in voor deze server.',
      options: [{
        type: 7, name: 'kanaal', description: 'Kanaal voor trades en het marktoverzicht.',
        required: true, channel_types: CHANNEL_TYPES,
      }],
    },
    { type: 1, name: 'overzicht', description: 'Bekijk de gerealiseerde winst en het verlies.' },
    { type: 1, name: 'grafiek', description: 'Bekijk het cumulatieve resultaat in SOL over de tijd.' },
  ],
};

export function emptyTotals(since = Date.now()) {
  return { since, gains: '0', losses: '0', wins: 0, lossesCount: 0, even: 0, history: [[since, '0']] };
}

export function recordResult(totals, pnl, time = Date.now()) {
  startHistory(totals, time);
  if (pnl > 0n) {
    totals.gains = String(BigInt(totals.gains) + pnl);
    totals.wins++;
  } else if (pnl < 0n) {
    totals.losses = String(BigInt(totals.losses) + pnl);
    totals.lossesCount++;
  } else {
    totals.even++;
  }
  recordHistory(totals, time);
}

export function marketEmbed(totals, quote, updatedAt = Date.now()) {
  const gains = BigInt(totals.gains);
  const losses = BigInt(totals.losses);
  const net = gains + losses;
  const amount = value => `${formatAmount(value)} SOL\n${formatEur(value, quote)}`;
  return {
    title: '📊 Markt · gerealiseerd resultaat',
    color: net > 0n ? 0x2ecc71 : net < 0n ? 0xe74c3c : 0x5865f2,
    description: `Bijgehouden sinds <t:${Math.floor(totals.since / 1000)}:d>. Bijgewerkt <t:${Math.floor(updatedAt / 1000)}:R>.`,
    fields: [
      { name: 'Nettoresultaat', value: amount(net), inline: true },
      { name: 'Totale winst', value: amount(gains), inline: true },
      { name: 'Totaal verlies', value: amount(losses), inline: true },
      { name: 'Afgesloten resultaten', value: `${totals.wins} winst · ${totals.lossesCount} verlies · ${totals.even} quitte` },
      { name: 'SOL/EUR-koers', value: describeQuote(quote) },
    ],
    footer: { text: 'Gerealiseerd resultaat van herkende SOL-trades' },
  };
}

export async function openMarket(path, discord, getTotals, getQuote, log = console) {
  let guilds = {};
  try {
    guilds = JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  let queue = Promise.resolve();
  const retryAfter = new Map();
  const reportedError = new Set();
  const active = new Set();

  function serialize(action) {
    const next = queue.then(action);
    queue = next.catch(() => {});
    return next;
  }
  async function snapshot(totals) {
    return marketEmbed(totals ?? await getTotals(), await getQuote());
  }

  async function writeOverview(guildId, channelId, embed) {
    const current = guilds[guildId];
    let messageId = current?.channelId === channelId ? current.messageId : undefined;
    if (messageId) {
      try {
        await discord.editChannel(channelId, messageId, embed);
      } catch (error) {
        if (error.code !== 10008) throw error;
        messageId = undefined;
      }
    }
    messageId ??= (await discord.sendChannel(channelId, embed)).id;
    if (current?.channelId !== channelId || current?.messageId !== messageId) {
      const next = { ...guilds, [guildId]: { channelId, messageId } };
      await saveJson(path, next);
      guilds = next;
    }
    retryAfter.delete(guildId);
    reportedError.delete(guildId);
    return messageId;
  }

  function setChannel(guildId, channelId, totals) {
    return serialize(async () => writeOverview(guildId, channelId, await snapshot(totals)));
  }

  async function refresh() {
    if (!Object.keys(guilds).length) return;
    return serialize(async () => {
      const now = Date.now();
      const due = Object.entries(guilds).filter(([guildId]) => (retryAfter.get(guildId) ?? 0) <= now);
      if (!due.length) return;
      const embed = await snapshot();
      for (const [guildId, { channelId }] of due) {
        try {
          await writeOverview(guildId, channelId, embed);
          if (!active.has(guildId)) log.log(`Marktoverzicht bijgewerkt in Discord-kanaal ${channelId}.`);
          active.add(guildId);
        } catch (error) {
          if (!reportedError.has(guildId)) log.warn(`Marktoverzicht in kanaal ${channelId}: ${error.message}. Kies zo nodig opnieuw /markt kanaal.`);
          reportedError.add(guildId);
          active.delete(guildId);
          retryAfter.set(guildId, now + ([403, 404].includes(error.status) ? 5 * REFRESH_MS : REFRESH_MS));
        }
      }
    });
  }

  async function interaction(event) {
    if (event.type !== 2 || event.data?.name !== marketCommand.name || !event.guild_id) return;
    const option = event.data.options?.[0];
    const permissions = BigInt(event.member?.permissions ?? 0);
    if (option?.name === 'kanaal' && !(permissions & (MANAGE_GUILD | ADMINISTRATOR))) {
      return discord.interactionResponse(event, 4, {
        flags: EPHEMERAL, content: 'Je hebt de Discord-machtiging Server beheren nodig om het kanaal te kiezen.',
      });
    }
    await discord.interactionResponse(event, 5, { flags: EPHEMERAL });
    try {
      if (option?.name === 'kanaal') {
        const channelId = option.options?.find(item => item.name === 'kanaal')?.value;
        const channel = channelId && await discord.channelInfo(channelId);
        if (!channel || channel.guild_id !== event.guild_id || !CHANNEL_TYPES.includes(channel.type)) {
          return await discord.editInteraction(event, { content: 'Kies een tekst- of aankondigingskanaal van deze server.' });
        }
        const messageId = await setChannel(event.guild_id, channelId);
        const url = `https://discord.com/channels/${event.guild_id}/${channelId}/${messageId}`;
        return await discord.editInteraction(event, { content: `Trades gaan naar <#${channelId}>. [Open het marktoverzicht](${url}).` });
      }
      const selected = guilds[event.guild_id];
      if (!selected) {
        return await discord.editInteraction(event, { content: 'Stel eerst het aankondigingskanaal in met `/markt kanaal`.' });
      }
      if ((event.channel_id ?? event.channel?.id) !== selected.channelId) {
        return await discord.editInteraction(event, { content: `Bekijk het marktoverzicht in <#${selected.channelId}>.` });
      }
      const totals = await getTotals();
      const graph = {
        name: 'markt.png',
        description: 'Het cumulatieve gerealiseerde resultaat in SOL, met tijd op de horizontale as in UTC.',
        bytes: renderChart(totals),
      };
      const embed = option?.name === 'grafiek'
        ? {
            title: '📈 Markt · resultaat over tijd',
            color: 0x5865f2,
            description: 'Cumulatief resultaat in SOL over maximaal 30 dagen. De tijdas gebruikt UTC.',
          }
        : await snapshot(totals);
      embed.image = { url: `attachment://${graph.name}` };
      const data = { embeds: [embed] };
      if (option?.name === 'overzicht') {
        let live = selected;
        try {
          live = await serialize(async () => {
            const current = guilds[event.guild_id];
            if (current.channelId !== selected.channelId) return current;
            const messageId = await writeOverview(event.guild_id, current.channelId, await snapshot(totals));
            return { ...current, messageId };
          });
        } catch (error) {
          log.warn(`Live marktoverzicht kon niet worden bijgewerkt: ${error.message}`);
        }
        const url = `https://discord.com/channels/${event.guild_id}/${live.channelId}/${live.messageId}`;
        data.content = `Dit is een momentopname. [Open het automatisch bijgewerkte overzicht](${url}).`;
      }
      return await discord.editInteraction(event, data, graph);
    } catch (error) {
      log.warn(`/markt: ${error.message}`);
      const content = error.status === 403
        ? 'De bot mist toegang tot dat kanaal. Geef hem Kanaal bekijken, Berichten verzenden en Links insluiten.'
        : 'Het marktoverzicht kon niet worden bijgewerkt. Controleer de Replit-console en probeer het opnieuw.';
      await discord.editInteraction(event, { content });
    }
  }

  return {
    channelIds: () => [...new Set(Object.values(guilds).map(guild => guild.channelId))],
    refresh,
    interaction,
  };
}

export async function runMarketRefresh(market, signal, { interval = REFRESH_MS, log = console } = {}) {
  while (!signal.aborted) {
    try {
      await market.refresh();
    } catch (error) {
      log.warn(`Marktoverzicht kon niet worden ververst: ${error.message}`);
    }
    try {
      await sleep(interval, undefined, { signal });
    } catch (error) {
      if (error.name !== 'AbortError') throw error;
    }
  }
}
