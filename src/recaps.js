import { formatAmount } from './embeds.js';
import { describeQuote, formatEur } from './prices.js';
import { resultReasons } from './trades.js';

const HALF_HOUR = 30 * 60000;
const FINALIZATION_GRACE = 90000;
const RETENTION = 7 * 86400000;

export const recapBlock = time => Math.floor(time / HALF_HOUR) * HALF_HOUR;
export const latestRecapBlock = time => recapBlock(time - FINALIZATION_GRACE) - HALF_HOUR;
export const nextRecapBlock = start => start + HALF_HOUR;

function emptyBlock() {
  return { swaps: 0, wins: 0, losses: 0, even: 0, unknown: 0, failed: 0, gains: '0', lost: '0' };
}

export function recapForBlock(totals, start) {
  return totals.recaps?.[start] ?? emptyBlock();
}

export function recordActivity(totals, trade, time, now = Date.now()) {
  totals.activity ??= { unknown: 0, failed: 0 };
  const at = Math.min(Number.isFinite(time) ? time : now, now);
  const start = recapBlock(at);
  totals.recaps ??= {};
  const oldest = recapBlock(now - RETENTION);
  for (const key of Object.keys(totals.recaps)) if (Number(key) < oldest) delete totals.recaps[key];
  const block = totals.recaps[start] ?? emptyBlock();
  if (trade.kind === 'failed') {
    block.failed++;
    totals.activity.failed++;
  } else {
    block.swaps++;
    if (trade.pnl === undefined) {
      block.unknown++;
      totals.activity.unknown++;
      if (trade.reason && resultReasons[trade.reason]) {
        block.reasons ??= {};
        block.reasons[trade.reason] = (block.reasons[trade.reason] ?? 0) + 1;
      }
    } else if (trade.pnl > 0n) {
      block.wins++;
      block.gains = String(BigInt(block.gains) + trade.pnl);
    } else if (trade.pnl < 0n) {
      block.losses++;
      block.lost = String(BigInt(block.lost) + trade.pnl);
    } else {
      block.even++;
    }
  }
  if (start >= oldest) totals.recaps[start] = block;
}

export function recapEmbed(start, counts, quote) {
  const gains = BigInt(counts.gains);
  const losses = BigInt(counts.lost);
  const net = gains + losses;
  const amount = value => `${formatAmount(value)} SOL\n${formatEur(value, quote)}`;
  const embed = {
    title: '🕒 Tradingrecap · 30 minuten',
    description: `<t:${start / 1000}:D> · <t:${start / 1000}:t>–<t:${(start + HALF_HOUR) / 1000}:t>`,
    color: net > 0n ? 0x2ecc71 : net < 0n ? 0xe74c3c : 0x5865f2,
    fields: [
      { name: 'Uitgevoerde swaps', value: String(counts.swaps), inline: true },
      { name: 'Winstgevend', value: String(counts.wins), inline: true },
      { name: 'Verliesgevend', value: String(counts.losses), inline: true },
      { name: 'Quitte', value: String(counts.even), inline: true },
      { name: 'Zonder vastgesteld resultaat', value: String(counts.unknown), inline: true },
      { name: 'Mislukte swappogingen', value: String(counts.failed), inline: true },
      { name: 'Totale winst', value: amount(gains), inline: true },
      { name: 'Totaal verlies', value: amount(losses), inline: true },
      { name: 'Nettoresultaat', value: amount(net), inline: true },
      { name: 'SOL/EUR-koers van dit recapbericht', value: describeQuote(quote) },
    ],
  };
  const reasons = Object.entries(counts.reasons ?? {}).sort((a, b) => b[1] - a[1])
    .filter(([reason]) => resultReasons[reason]).slice(0, 4);
  if (reasons.length) embed.fields.push({
    name: 'Meest voorkomende redenen zonder resultaat',
    value: reasons.map(([reason, count]) => `**${count}×** ${resultReasons[reason]}`).join('\n'),
  });
  return embed;
}

export async function publishRecaps(discord, channel, tracker, totals, getQuote, save, now = Date.now()) {
  const oldest = recapBlock(now - RETENTION);
  const lastClosed = latestRecapBlock(now);
  let next = Math.max(tracker.next, oldest);
  const posts = Object.fromEntries(Object.entries(tracker.posts).filter(([start]) => Number(start) >= oldest));
  const data = start => recapForBlock(totals, start);

  // Update published blocks when a delayed RPC response brings in another swap.
  for (const [key, post] of Object.entries(posts)) {
    const counts = data(key);
    const fingerprint = JSON.stringify(counts);
    if (post.fingerprint === fingerprint) continue;
    try {
      await discord.editChannel(channel, post.messageId, recapEmbed(Number(key), counts, post.quote));
      posts[key] = { ...post, fingerprint };
    } catch (error) {
      if (error.code !== 10008) throw error;
      delete posts[key];
    }
    await save({ next, posts });
  }

  // Bound catch-up traffic per poll after a restart.
  for (let sent = 0; next <= lastClosed && sent < 4; sent++) {
    const counts = data(next);
    const quote = await getQuote();
    const message = await discord.sendChannel(channel, recapEmbed(next, counts, quote), `recap/${next}`);
    posts[next] = { messageId: message.id, quote, fingerprint: JSON.stringify(counts) };
    next += HALF_HOUR;
    await save({ next, posts });
  }
}
