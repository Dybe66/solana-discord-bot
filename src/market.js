import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { renderChart } from './chart.js';
import { formatEuroCents } from './daily.js';
import { formatAmount } from './embeds.js';
import { describeQuote, formatEur } from './prices.js';
import { publishRecaps, recapBlock } from './recaps.js';
import { saveJson } from './state.js';
import { recordHistory, startHistory } from './timeline.js';

const MANAGE_CHANNELS = 1n << 4n;
const MANAGE_GUILD = 1n << 5n;
const ADMINISTRATOR = 1n << 3n;
const EPHEMERAL = 64;
const TEXT_CHANNEL = 0;
const POLL_MS = 5000;
const HEARTBEAT_MS = 60000;
const CHANNELS = {
  tradesChannelId: ['live-transacties', 'Gefinaliseerde transacties van de gevolgde Solana-wallet.'],
  resultsChannelId: ['tradingresultaten', 'Live winst, verlies en grafiek van de gevolgde wallet.'],
  recapsChannelId: ['halfuur-recaps', 'Winst, verlies en aantallen per afgerond halfuur.'],
};

export const marketCommands = [
  { name: 'setup', description: 'Maak de drie botkanalen aan.', default_member_permissions: String(MANAGE_GUILD) },
  { name: 'resultaten', description: 'Open het live overzicht met totale winst en verlies.' },
  { name: 'grafiek', description: 'Bekijk de grafiek van het cumulatieve resultaat in SOL.' },
  { name: 'recaps', description: 'Open het kanaal met tradingrecaps per halfuur.' },
].map(command => ({ ...command, integration_types: [0], contexts: [0] }));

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
  const embed = {
    title: '📊 Live tradingresultaten',
    color: net > 0n ? 0x2ecc71 : net < 0n ? 0xe74c3c : 0x5865f2,
    description: `Bijgehouden sinds <t:${Math.floor(totals.since / 1000)}:d> · bijgewerkt <t:${Math.floor(updatedAt / 1000)}:R>`,
    fields: [
      { name: 'Nettoresultaat', value: amount(net), inline: true },
      { name: 'Totale winst', value: amount(gains), inline: true },
      { name: 'Totaal verlies', value: amount(losses), inline: true },
      { name: 'Afgesloten resultaten', value: `${totals.wins} winstgevend · ${totals.lossesCount} verliesgevend · ${totals.even} quitte` },
      { name: 'Overige swappogingen · sinds deze update', value: `${totals.activity?.unknown ?? 0} zonder vastgesteld resultaat · ${totals.activity?.failed ?? 0} mislukt` },
      { name: 'SOL/EUR-koers', value: describeQuote(quote) },
    ],
    footer: { text: 'Grafiek in SOL · tijdas in UTC · maximaal 30 dagen' },
  };
  if (totals.historicalEuro?.valued) {
    const euros = totals.historicalEuro;
    const closed = totals.wins + totals.lossesCount + totals.even;
    embed.fields.push({
      name: 'Netto EUR bij verwerking',
      value: `${formatEuroCents(BigInt(euros.netCents))} · koers beschikbaar voor ${euros.valued} van ${closed} resultaten.`,
    });
  }
  return embed;
}

function chartAttachment(totals) {
  return {
    name: 'resultaten.png',
    description: 'Cumulatief gerealiseerd SOL-resultaat over tijd, met UTC op de horizontale as.',
    bytes: renderChart(totals),
  };
}

function permissionHelp(event) {
  const permissions = MANAGE_CHANNELS | 1024n | 2048n | 16384n | 32768n;
  const url = new URL('https://discord.com/oauth2/authorize');
  url.search = new URLSearchParams({
    client_id: event.application_id, guild_id: event.guild_id, disable_guild_select: 'true',
    scope: 'bot applications.commands', permissions: String(permissions),
  }).toString();
  return `De bot mist rechten. Geef hem **Kanalen beheren**, **Kanaal bekijken**, **Berichten verzenden**, **Links insluiten** en **Bestanden bijvoegen**, en voer daarna opnieuw \`/setup\` uit. [Open Discord-installatie](${url}).`;
}

export async function openMarket(path, discord, getTotals, getQuote, log = console, { onDelivery = () => {} } = {}) {
  let guilds = {};
  try {
    guilds = JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  let queue = Promise.resolve();
  const lastResults = new Map();
  const retryAfter = new Map();

  function serialize(action) {
    const next = queue.then(action);
    queue = next.catch(() => {});
    return next;
  }

  async function updateGuild(guildId, settings) {
    const next = { ...guilds, [guildId]: settings };
    await saveJson(path, next);
    guilds = next;
  }

  async function upsertResults(guildId, settings, totals, quote) {
    const channel = settings.resultsChannelId ?? settings.channelId;
    const embed = marketEmbed(totals, quote);
    // Legacy channels retain their old text-only overview until /setup is run.
    const graph = settings.resultsChannelId ? chartAttachment(totals) : undefined;
    if (graph) embed.image = { url: `attachment://${graph.name}` };
    let { messageId } = settings;
    let missingGraphPermission = false;

    const deliver = async file => {
      if (messageId) {
        try {
          await discord.editChannel(channel, messageId, embed, file);
          return;
        } catch (error) {
          if (error.code !== 10008) throw error;
          messageId = undefined;
        }
      }
      messageId = (await discord.sendChannel(channel, embed, `live-results/${guildId}`, file)).id;
    };

    try {
      await deliver(graph);
    } catch (error) {
      if (!graph || error.status !== 403) throw error;
      missingGraphPermission = true;
      delete embed.image;
      embed.fields.push({ name: 'Grafiek', value: 'Geef de bot **Bestanden bijvoegen** in dit kanaal of gebruik `/grafiek`.' });
      await deliver();
    }
    if (messageId !== settings.messageId) await updateGuild(guildId, { ...settings, messageId });
    onDelivery(Date.now());
    return { messageId, missingGraphPermission };
  }

  function setup(guildId) {
    return serialize(async () => {
      const previous = guilds[guildId] ?? {};
      const available = await discord.guildChannels(guildId);
      const settings = {};
      for (const [key, [name, topic]] of Object.entries(CHANNELS)) {
        // Keep configured channels even if a moderator renamed them.
        const matching = available.find(channel => channel.type === TEXT_CHANNEL && channel.id === previous[key])
          ?? available.find(channel => channel.type === TEXT_CHANNEL && channel.name === name);
        settings[key] = (matching ?? await discord.createChannel(guildId, { type: TEXT_CHANNEL, name, topic })).id;
      }
      if (settings.resultsChannelId === previous.resultsChannelId) settings.messageId = previous.messageId;
      settings.recap = settings.recapsChannelId === previous.recapsChannelId && previous.recap
        ? previous.recap : { next: recapBlock(Date.now()), posts: {} };

      const totals = await getTotals();
      const quote = await getQuote();
      const result = await upsertResults(guildId, settings, totals, quote);
      settings.messageId = result.messageId;
      if (guilds[guildId]?.messageId !== settings.messageId || guilds[guildId]?.tradesChannelId !== settings.tradesChannelId
        || guilds[guildId]?.recapsChannelId !== settings.recapsChannelId) {
        await updateGuild(guildId, settings);
      }
      lastResults.set(guildId, { key: resultKey(totals), at: Date.now() });
      retryAfter.delete(`results/${guildId}`);
      retryAfter.delete(`recaps/${guildId}`);

      if (previous.channelId && previous.messageId && previous.messageId !== result.messageId) {
        await discord.editChannel(previous.channelId, previous.messageId, {
          title: 'Markt-overzicht verplaatst',
          description: `Het live overzicht staat nu in <#${settings.resultsChannelId}>.`,
          url: messageUrl(guildId, settings.resultsChannelId, result.messageId),
        }).catch(error => log.warn(`Oud marktoverzicht: ${error.message}`));
      }
      return { ...settings, ...result };
    });
  }

  const resultKey = totals => JSON.stringify([
    totals.since, totals.wins, totals.lossesCount, totals.even, totals.gains, totals.losses,
    totals.activity, totals.history?.at(-1),
  ]);
  const messageUrl = (guild, channel, message) => `https://discord.com/channels/${guild}/${channel}/${message}`;
  async function updateWhenAllowed(name, now, action) {
    if ((retryAfter.get(name) ?? 0) > now) return;
    try {
      await action();
      retryAfter.delete(name);
    } catch (error) {
      log.warn(`${name}: ${error.message}`);
      retryAfter.set(name, now + (error.status === 403 ? 5 : 1) * HEARTBEAT_MS);
    }
  }

  async function refresh() {
    if (!Object.keys(guilds).length) return;
    return serialize(async () => {
      const totals = await getTotals();
      const key = resultKey(totals);
      const now = Date.now();
      for (const [guildId, settings] of Object.entries(guilds)) {
        const last = lastResults.get(guildId);
        if (last?.key === key && now - last.at < HEARTBEAT_MS) continue;
        await updateWhenAllowed(`results/${guildId}`, now, async () => {
          await upsertResults(guildId, settings, totals, await getQuote());
          if (!last) log.log(`Tradingresultaten bijgewerkt in Discord-kanaal ${settings.resultsChannelId ?? settings.channelId}.`);
          lastResults.set(guildId, { key, at: Date.now() });
        });
      }
      for (const [guildId, settings] of Object.entries(guilds)) {
        if (!settings.recapsChannelId || !settings.recap) continue;
        await updateWhenAllowed(`recaps/${guildId}`, now, () =>
          publishRecaps(discord, settings.recapsChannelId, settings.recap, totals, getQuote,
            recap => updateGuild(guildId, { ...guilds[guildId], recap }), now));
      }
    });
  }

  async function interaction(event) {
    const name = event.data?.name;
    if (event.type !== 2 || !event.guild_id || !marketCommands.some(command => command.name === name)) return;
    const permissions = BigInt(event.member?.permissions ?? 0);
    if (name === 'setup' && !(permissions & (MANAGE_GUILD | ADMINISTRATOR))) {
      return discord.interactionResponse(event, 4, {
        flags: EPHEMERAL, content: 'Je hebt **Server beheren** nodig om de kanalen in te stellen.',
      });
    }
    await discord.interactionResponse(event, 5, { flags: EPHEMERAL });
    try {
      if (name === 'setup') {
        const settings = await setup(event.guild_id);
        const graphNote = settings.missingGraphPermission ? '\nGeef de bot **Bestanden bijvoegen** voor de grafiek in het resultaatkanaal.' : '';
        return await discord.editInteraction(event, { content: [
          `• <#${settings.tradesChannelId}> — live wallettransacties`,
          `• <#${settings.resultsChannelId}> — [live resultaten en grafiek](${messageUrl(event.guild_id, settings.resultsChannelId, settings.messageId)})`,
          `• <#${settings.recapsChannelId}> — een recap per halfuur`,
        ].join('\n') + graphNote });
      }

      const settings = guilds[event.guild_id];
      if (!settings?.resultsChannelId) {
        return await discord.editInteraction(event, { content: 'Laat een serverbeheerder eerst `/setup` uitvoeren.' });
      }
      if (name === 'recaps') {
        return await discord.editInteraction(event, { content: `Elk afgerond halfuur staat als apart bericht in <#${settings.recapsChannelId}>.` });
      }
      if (name === 'resultaten') {
        const link = messageUrl(event.guild_id, settings.resultsChannelId, settings.messageId);
        return await discord.editInteraction(event, { content: `[Open de live tradingresultaten en grafiek](${link}).` });
      }
      if ((event.channel_id ?? event.channel?.id) !== settings.resultsChannelId) {
        return await discord.editInteraction(event, { content: `Bekijk de grafiek in <#${settings.resultsChannelId}>.` });
      }
      const graph = chartAttachment(await getTotals());
      return await discord.editInteraction(event, { embeds: [{
        title: '📈 Resultaat over tijd',
        description: 'Cumulatief gerealiseerd resultaat in SOL · UTC · maximaal 30 dagen.',
        image: { url: `attachment://${graph.name}` },
      }] }, graph);
    } catch (error) {
      log.warn(`/${name}: ${error.message}`);
      const content = error.status === 403
        ? permissionHelp(event)
        : 'Discord kon de opdracht nu niet afronden. Kijk in de Replit-console en probeer het opnieuw.';
      await discord.editInteraction(event, { content });
    }
  }

  return {
    canView(event) {
      const settings = guilds[event.guild_id];
      const channel = settings?.resultsChannelId ?? settings?.channelId;
      return Boolean(channel && (event.channel_id ?? event.channel?.id) === channel);
    },
    channelIds: () => [...new Set(Object.values(guilds).map(guild => guild.tradesChannelId ?? guild.channelId).filter(Boolean))],
    transactionChannelIds: () => [...new Set(Object.values(guilds).map(guild => guild.tradesChannelId).filter(Boolean))],
    refresh,
    interaction,
  };
}

export async function runMarketRefresh(market, signal, { interval = POLL_MS, log = console } = {}) {
  while (!signal.aborted) {
    try {
      await market.refresh();
    } catch (error) {
      log.warn(`Discord-overzichten konden niet worden bijgewerkt: ${error.message}`);
    }
    try {
      await sleep(interval, undefined, { signal });
    } catch (error) {
      if (error.name !== 'AbortError') throw error;
    }
  }
}
