import { randomInt } from 'node:crypto';
import { describeQuote, formatEur } from './prices.js';
import { resultReasons } from './trades.js';

const styles = {
  win: {
    title: '🚀 GROENE CANDLE. RODE LOPER.', color: 0x2ecc71,
    lines: [
      'BEL NASA. Deze trade is door het dak, door de dampkring en onderweg naar Jupiter.',
      'HAAL DE FANFARE. Deze sandwich kreeg drie Michelinsterren en fooi van de blockchain.',
      'ZET DE BEURS STIL. Deze wallet heeft zojuist winst gemaakt met hoofdletters.',
      'CONFETTI IN DE SERVERKAST. Zelfs de validators staan op de stoelen.',
      'SCHENK DE CHAMPAGNE IN. De blockchain heeft zojuist een staande ovatie gelogd.',
      'IEMAND BELT HET JOURNAAL. De winst is binnen en de vuurwerkvergunning is zoek.',
    ],
  },
  loss: {
    title: '🧯 ROOD OP DE BON', color: 0xe74c3c,
    lines: [
      'Broodje verlies besteld, bonnetje erbij. Eet smakelijk.',
      'Je kwam voor de spread. De spread kwam voor jou.',
      'De markt pakte je lunchgeld en stuurde deze embed als kassabon.',
      'Entry met bravoure. Exit met de waardigheid van een natte boterham.',
      'De enige die hier stond te juichen was de tegenpartij.',
      'De cijfers staan gewoon in het rood. Scrollen maakt ze niet groen.',
    ],
  },
  even: {
    title: '⚖️ KIEK, QUITE', color: 0x95a5a6,
    lines: ['De kassa rinkelde. Het wisselgeld was exact.', 'Een hele achtbaan voor nul meter hoogteverschil.',
      'Het broodje is op. Het saldo staat op dezelfde plek.'],
  },
  open: {
    title: '🟡 Aankoop gespot', color: 0xf1c40f,
    lines: ['De eerste helft van het broodje ligt op tafel.', 'De wallet heeft ingeslagen. De eindscore staat nog open.',
      'De aankoop staat op de keten. De aftiteling komt bij de verkoop.', 'Nieuwe positie gespot. De kassa blijft even dicht.'],
  },
  unknown: {
    title: '🔎 Swap gespot', color: 0x5865f2,
    lines: ['De wallet was in beweging. Het resultaat is nog onbekend.', 'De swap staat op de keten. De eindafrekening ontbreekt.',
      'Het spoor is zichtbaar. Voor een winst- of verlieslabel zijn meer gegevens nodig.', 'De swap is binnen. De score blijft open.'],
  },
  failed: {
    title: '⚠️ Swap mislukt', color: 0xe67e22,
    lines: ['De blockchain trok de stekker eruit vóór de afrekening.', 'De order landde met een plof. De uitvoering ging onderuit.',
      'De swap struikelde bij de voordeur. Check de transactielog voor de reden.'],
  },
};

export function formatAmount(amount, decimals = 9) {
  const sign = amount < 0n ? '−' : amount > 0n ? '+' : '';
  const whole = (amount < 0n ? -amount : amount).toString().padStart(decimals + 1, '0');
  if (decimals === 0) return sign + whole;
  const fraction = whole.slice(-decimals).replace(/0+$/, '');
  return sign + whole.slice(0, -decimals) + (fraction ? ',' + fraction : '');
}

function status(trade) {
  if (trade.kind !== 'closed') return trade.kind;
  if (trade.pnl > 0n) return 'win';
  if (trade.pnl < 0n) return 'loss';
  return 'even';
}

export function createEmbed(trade, entry, wallet, lastLines, quote) {
  const key = status(trade);
  const { title, color, lines } = styles[key];
  const choices = lines.map((_, index) => index).filter(index => index !== lastLines[key]);
  const selected = choices[randomInt(choices.length)];
  lastLines[key] = selected;
  const fields = [
    {
      name: 'Gerealiseerd resultaat',
      value: trade.pnl !== undefined ? `${formatAmount(trade.pnl)} SOL\n${formatEur(trade.pnl, quote)}`
        : { open: 'Positie open', failed: 'Swap teruggedraaid', unknown: 'Onbekend' }[trade.kind],
      inline: true,
    },
    { name: 'Netto SOL · deze transactie', value: trade.sol === undefined ? 'Onbekend' : `${formatAmount(trade.sol)} SOL`, inline: true },
    { name: 'Netwerkfee · deze wallet', value: `${formatAmount(trade.fee).replace(/^\+/, '')} SOL`, inline: true },
  ];
  if (trade.changes.length) {
    const rows = trade.changes.slice(0, 6).map(({ mint, amount, decimals }) =>
      `${formatAmount(amount, decimals)} · [${mint.slice(0, 5)}…${mint.slice(-5)}](https://solscan.io/token/${mint})`);
    if (trade.changes.length > 6) rows.push(`… en ${trade.changes.length - 6} meer`);
    fields.push({ name: 'Tokenbewegingen', value: rows.join('\n') });
  }
  if (trade.pnl !== undefined) fields.push({ name: 'SOL/EUR-koers', value: describeQuote(quote) });
  if (trade.reason && resultReasons[trade.reason]) {
    fields.push({ name: 'Waarom ontbreekt het resultaat?', value: resultReasons[trade.reason] });
  }
  return {
    title, color, description: lines[selected],
    url: `https://solscan.io/tx/${entry.signature}`,
    fields,
    footer: { text: `Solana · ${wallet.slice(0, 6)}…${wallet.slice(-6)} · slot ${entry.slot}` },
    ...(entry.blockTime ? { timestamp: new Date(entry.blockTime * 1000).toISOString() } : {}),
  };
}

export function createTransactionEmbed(tx, entry, wallet) {
  const failed = Boolean(tx.meta?.err ?? entry.err);
  const index = tx.transaction?.message?.accountKeys?.findIndex(key => key.pubkey === wallet) ?? -1;
  const before = tx.meta?.preBalances?.[index];
  const after = tx.meta?.postBalances?.[index];
  const description = Number.isSafeInteger(before) && Number.isSafeInteger(after)
    ? `SOL-beweging van het walletadres: ${formatAmount(BigInt(after) - BigInt(before))} SOL.`
    : 'Open Solscan voor de transactiedetails.';
  return {
    title: failed ? '⚠️ Wallettransactie mislukt' : '🔗 Wallettransactie',
    description, color: failed ? 0xe67e22 : 0x5865f2,
    url: `https://solscan.io/tx/${entry.signature}`,
    footer: { text: `Solana · slot ${entry.slot}` },
    ...(entry.blockTime ? { timestamp: new Date(entry.blockTime * 1000).toISOString() } : {}),
  };
}
