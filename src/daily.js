import { formatAmount } from './embeds.js';
import { describeQuote, formatEur } from './prices.js';

const DAY = 86400000;
const KEEP_DAYS = 30;
const AMSTERDAM = 'Europe/Amsterdam';
const EPHEMERAL = 64;
const keyDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: AMSTERDAM, year: 'numeric', month: '2-digit', day: '2-digit',
});
const displayDate = new Intl.DateTimeFormat('nl-NL', {
  timeZone: 'UTC', dateStyle: 'long',
});
const integer = new Intl.NumberFormat('nl-NL');
const percent = new Intl.NumberFormat('nl-NL', { style: 'percent', maximumFractionDigits: 1 });

export const dagCommand = {
  name: 'dagresultaat',
  description: 'Bekijk de tradingresultaten van vandaag of van een eerdere dag.',
  integration_types: [0],
  contexts: [0],
  options: [{
    type: 3,
    name: 'datum',
    description: 'Datum in Nederlandse tijd, bijvoorbeeld 2026-11-29 (JJJJ-MM-DD).',
    min_length: 10,
    max_length: 10,
  }],
};

function dayKey(time) {
  const parts = Object.fromEntries(keyDate.formatToParts(time).map(({ type, value }) => [type, value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function offsetDay(day, offset) {
  return new Date(Date.parse(day + 'T00:00:00Z') + offset * DAY).toISOString().slice(0, 10);
}

function isDay(day) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const time = Date.parse(day + 'T00:00:00Z');
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === day;
}

export function historicalEuroCents(pnl, quote) {
  if (!quote || quote.stale || !Number.isFinite(quote.price) || quote.price <= 0) return null;
  const micros = Math.round(quote.price * 1e6);
  if (!Number.isSafeInteger(micros) || micros <= 0) return null;
  const total = pnl * BigInt(micros);
  const divisor = 10_000_000_000_000n;
  return total < 0n
    ? -((-total + divisor / 2n) / divisor)
    : (total + divisor / 2n) / divisor;
}

export function formatEuroCents(cents) {
  const value = BigInt(cents);
  const magnitude = value < 0n ? -value : value;
  const fraction = String(magnitude % 100n).padStart(2, '0');
  return `${value < 0n ? '−' : ''}€ ${integer.format(magnitude / 100n)},${fraction}`;
}

export function recordHistoricalEuro(totals, pnl, quote) {
  const cents = historicalEuroCents(pnl, quote);
  if (cents === null) return null;
  const amounts = totals.historicalEuro ??= { gainsCents: '0', lossesCents: '0', netCents: '0', valued: 0 };
  if (cents > 0n) amounts.gainsCents = String(BigInt(amounts.gainsCents) + cents);
  if (cents < 0n) amounts.lossesCents = String(BigInt(amounts.lossesCents) + cents);
  amounts.netCents = String(BigInt(amounts.netCents) + cents);
  amounts.valued++;
  return cents;
}

function emptyDay() {
  return { wins: 0, losses: 0, even: 0, unknown: 0, failed: 0, gains: '0', lost: '0' };
}

export function recordDaily(totals, trade, entry, quote, observedAt = Date.now()) {
  const blockAt = entry.blockTime * 1000;
  const at = Number.isFinite(blockAt) && blockAt > 0 ? Math.min(blockAt, observedAt) : observedAt;
  const day = dayKey(at);
  const oldest = offsetDay(dayKey(observedAt), 1 - KEEP_DAYS);
  const days = totals.daily ??= {};
  for (const key of Object.keys(days)) if (key < oldest) delete days[key];
  if (day < oldest) return;

  const bucket = days[day] ??= emptyDay();
  if (trade.kind === 'failed') {
    bucket.failed++;
    return;
  }
  const pnl = trade.pnl;
  if (pnl === undefined) {
    bucket.unknown++;
    return;
  }
  if (pnl > 0n) {
    bucket.wins++;
    bucket.gains = String(BigInt(bucket.gains) + pnl);
  } else if (pnl < 0n) {
    bucket.losses++;
    bucket.lost = String(BigInt(bucket.lost) + pnl);
  } else {
    bucket.even++;
  }
  recordHistoricalEuro(bucket, pnl, quote);

  const result = { pnl: String(pnl), signature: entry.signature };
  if (!bucket.best || pnl > BigInt(bucket.best.pnl)) bucket.best = result;
  if (!bucket.worst || pnl < BigInt(bucket.worst.pnl)) bucket.worst = result;
}

function extreme(result) {
  if (!result) return 'Geen afgesloten resultaat';
  const amount = `${formatAmount(BigInt(result.pnl))} SOL`;
  const valid = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(result.signature);
  return valid ? `[${amount}](https://solscan.io/tx/${result.signature})` : amount;
}

function dailyEmbed(day, bucket, quote) {
  const closed = bucket.wins + bucket.losses + bucket.even;
  const gains = BigInt(bucket.gains);
  const losses = BigInt(bucket.lost);
  const net = gains + losses;
  const coverage = bucket.historicalEuro;
  const historical = coverage?.valued
    ? `${formatEuroCents(coverage.netCents)} · koers bewaard bij ${coverage.valued} van ${closed} afgesloten resultaten`
    : 'Geen verwerkingskoers bewaard voor deze dag';
  const winRate = closed ? `${percent.format(bucket.wins / closed)} · ${closed} afgesloten, inclusief quitte` : 'Geen afgesloten resultaten';
  const fields = [
    { name: 'Nettoresultaat', value: `${formatAmount(net)} SOL`, inline: true },
    { name: 'Winst', value: `${formatAmount(gains)} SOL`, inline: true },
    { name: 'Verlies', value: `${formatAmount(losses)} SOL`, inline: true },
    { name: 'Afgesloten', value: `${bucket.wins} winstgevend · ${bucket.losses} verliesgevend · ${bucket.even} quitte` },
    { name: 'Winstpercentage', value: winRate },
    { name: 'Overige swaps', value: `${bucket.unknown} zonder vastgesteld resultaat · ${bucket.failed} mislukt` },
    { name: 'Beste resultaat', value: extreme(bucket.best), inline: true },
    { name: 'Slechtste resultaat', value: extreme(bucket.worst), inline: true },
    { name: 'Netto in euro bij verwerking', value: historical },
    { name: 'Netto tegen de huidige SOL/EUR-koers', value: `${formatEur(net, quote)}\n${describeQuote(quote)}` },
  ];
  return {
    title: '📅 Dagresultaat',
    description: `${displayDate.format(new Date(day + 'T00:00:00Z'))} · Nederlandse tijd`,
    color: net > 0n ? 0x2ecc71 : net < 0n ? 0xe74c3c : 0x5865f2,
    fields,
    footer: { text: 'De euro bij verwerking is gebaseerd op een koersmeting rond de transactie.' },
  };
}

export function createDailyHandler(discord, getTotals, getQuote, { canView = () => true, now = Date.now, log = console } = {}) {
  return async function dailyInteraction(event) {
    if (event.type !== 2 || !event.guild_id || event.data?.name !== dagCommand.name) return false;
    await discord.interactionResponse(event, 5, { flags: EPHEMERAL });
    try {
      if (!await canView(event)) {
        await discord.editInteraction(event, { content: 'Gebruik `/dagresultaat` in het ingestelde kanaal voor tradingresultaten.' });
        return true;
      }
      const today = dayKey(now());
      const day = event.data.options?.find(option => option.name === 'datum')?.value ?? today;
      if (!isDay(day) || day < offsetDay(today, 1 - KEEP_DAYS) || day > today) {
        await discord.editInteraction(event, { content: 'Kies een geldige datum van de afgelopen 30 dagen, inclusief vandaag, in de vorm `JJJJ-MM-DD`.' });
        return true;
      }
      const totals = await getTotals();
      const bucket = totals.daily?.[day];
      if (!bucket) {
        await discord.editInteraction(event, { content: `Voor **${day}** zijn geen dagresultaten opgeslagen.` });
        return true;
      }
      const quote = await getQuote().catch(() => null);
      await discord.editInteraction(event, { embeds: [dailyEmbed(day, bucket, quote)] });
    } catch (error) {
      log.error(`Dagresultaat kon niet worden opgehaald: ${error.message}`);
      await discord.editInteraction(event, { content: 'Het dagresultaat kon niet worden opgehaald. Probeer het later opnieuw.' });
    }
    return true;
  };
}
