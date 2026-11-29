const WSOL = 'So11111111111111111111111111111111111111112';
const SWAP_LOG = /^Program log: Instruction: (?:Swap\w*|Buy(?:Exact\w*)?|Sell(?:Exact\w*)?|(?:SharedAccounts)?(?:ExactOut)?Route(?:WithTokenLedger)?V?\d*)$/i;

export const resultReasons = {
  missingBalances: 'De Solana-RPC gaf de tokensaldi vóór of na deze swap niet door.',
  multipleAccounts: 'Meerdere tokenrekeningen veranderden. De bot kan hier geen afzonderlijke SOL-positie koppelen.',
  noSolLeg: 'De bot kon geen eenduidige SOL-aankoop of -verkoop uit deze route halen.',
  noBuy: 'De bijbehorende aankoop ontbreekt in de bijgehouden transacties.',
  changedPosition: 'Het tokensaldo wijkt af van de bijgehouden positie. De oorspronkelijke kostprijs is daardoor onzeker.',
  inventory: 'Er stond al een onbekende positie op deze tokenrekening. Daardoor ontbreekt de volledige kostprijs.',
  waitingForSale: 'Dit is een aankoop. Het gerealiseerde resultaat volgt bij een gekoppelde verkoop.',
};

function isSwap(log) {
  if (SWAP_LOG.test(log)) return true;
  const rayLog = /^Program log: ray_log: ([\w+/=]+)$/.exec(log);
  if (!rayLog) return false;
  const tag = Buffer.from(rayLog[1], 'base64')[0];
  return tag === 3 || tag === 4;
}

function lamports(value) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('Onleesbaar lamportsaldo in RPC-antwoord.');
  return BigInt(value);
}

function tokenAccounts(meta, keys, instructions, wallet) {
  const pre = new Map(meta.preTokenBalances.map(row => [row.accountIndex, row]));
  const post = new Map(meta.postTokenBalances.map(row => [row.accountIndex, row]));
  const owned = new Map();
  const rows = [];
  const indexes = new Set([...pre.keys(), ...post.keys()]);
  for (const index of indexes) {
    const before = pre.get(index);
    const after = post.get(index);
    const ownedBefore = (before?.owner ?? after?.owner) === wallet;
    const ownedAfter = (after?.owner ?? before?.owner) === wallet;
    if (!ownedBefore && !ownedAfter) continue;
    const { mint, uiTokenAmount } = after ?? before;
    const address = keys[index].pubkey;
    if (ownedBefore && ownedAfter) owned.set(address, mint);
    rows.push({
      address, mint, decimals: uiTokenAmount.decimals,
      before: ownedBefore ? BigInt(before?.uiTokenAmount.amount ?? 0) : 0n,
      after: ownedAfter ? BigInt(after?.uiTokenAmount.amount ?? 0) : 0n,
      solDelta: (ownedAfter ? lamports(meta.postBalances[index]) : 0n)
        - (ownedBefore ? lamports(meta.preBalances[index]) : 0n),
    });
  }
  for (const instruction of instructions) {
    const { type, info } = instruction.parsed ?? {};
    if (instruction.program?.startsWith('spl-token') && /^initializeAccount[23]?$/.test(type)
      && info.owner === wallet) owned.set(info.account, info.mint);
  }
  return { rows, owned };
}

function wrappedSolFlows(instructions, owned) {
  let incoming = false;
  let outgoing = false;
  for (const instruction of instructions) {
    const { type, info } = instruction.parsed ?? {};
    if (!instruction.program?.startsWith('spl-token') || !/^transfer(?:Checked(?:WithFee)?)?$/.test(type)) continue;
    if (BigInt(info.tokenAmount?.amount ?? info.amount ?? 0) === 0n) continue;
    if (owned.get(info.source) === WSOL && !owned.has(info.destination)) outgoing = true;
    if (owned.get(info.destination) === WSOL && !owned.has(info.source)) incoming = true;
  }
  return { incoming, outgoing };
}

export function evaluateTrade(tx, wallet, positions) {
  const { meta, transaction } = tx;
  if (!meta) throw new Error('Transactiemetadata ontbreekt in het RPC-antwoord.');
  const keys = transaction.message.accountKeys;
  const walletIndex = keys.findIndex(key => key.pubkey === wallet);
  if (walletIndex < 0) return null;
  const fee = walletIndex === 0 ? lamports(meta.fee) : 0n;
  const swapCount = (meta.logMessages ?? []).filter(isSwap).length;
  if (meta.err) {
    return swapCount && keys[walletIndex].signer
      ? { kind: 'failed', fee, changes: [], sol: -fee }
      : null;
  }
  if (!Array.isArray(meta.preTokenBalances) || !Array.isArray(meta.postTokenBalances)) {
    for (const { pubkey } of keys) delete positions[pubkey];
    return swapCount && keys[walletIndex].signer
      ? { kind: 'unknown', fee, changes: [], reason: 'missingBalances' } : null;
  }

  const instructions = [
    ...transaction.message.instructions,
    ...(meta.innerInstructions ?? []).flatMap(group => group.instructions),
  ];
  const { rows, owned } = tokenAccounts(meta, keys, instructions, wallet);
  const sol = rows.reduce((sum, row) => sum + row.solDelta,
    lamports(meta.postBalances[walletIndex]) - lamports(meta.preBalances[walletIndex]));
  const changedRows = rows.filter(row => row.mint !== WSOL && row.before !== row.after);
  const byMint = new Map();
  for (const row of changedRows) {
    const net = byMint.get(row.mint)?.amount ?? 0n;
    byMint.set(row.mint, { mint: row.mint, decimals: row.decimals, amount: net + row.after - row.before });
  }
  const changes = [...byMint.values()].filter(change => change.amount !== 0n);
  const previous = changedRows.length === 1 ? positions[changedRows[0].address] : undefined;
  for (const row of changedRows) delete positions[row.address];
  if (!swapCount || (!keys[walletIndex].signer && !changes.length)) return null;

  const result = { kind: 'unknown', fee, sol, changes };
  const flow = wrappedSolFlows(instructions, owned);
  if (swapCount >= 2 && !changes.length && flow.incoming && flow.outgoing) {
    return { ...result, kind: 'closed', pnl: sol };
  }
  if (changedRows.length !== 1) {
    return { ...result, reason: changedRows.length > 1 ? 'multipleAccounts' : 'noSolLeg' };
  }
  const row = changedRows[0];
  const samePosition = previous?.mint === row.mint && BigInt(previous.amount) === row.before;
  if (row.after > row.before && sol + fee < 0n && (flow.outgoing || !flow.incoming)) {
    const knownCost = row.before === 0n || samePosition;
    if (knownCost) {
      const cost = (samePosition ? BigInt(previous.cost) : 0n) - sol;
      positions[row.address] = { mint: row.mint, amount: String(row.after), cost: String(cost) };
    }
    return { ...result, kind: 'open', reason: knownCost ? 'waitingForSale' : 'inventory' };
  }
  if (row.after < row.before && (sol + fee > 0n || flow.incoming)) {
    if (!samePosition) return { ...result, reason: previous ? 'changedPosition' : 'noBuy' };
    const cost = BigInt(previous.cost);
    const soldCost = cost * (row.before - row.after) / row.before;
    if (row.after > 0n) {
      positions[row.address] = { ...previous, amount: String(row.after), cost: String(cost - soldCost) };
    }
    return { ...result, kind: 'closed', pnl: sol - soldCost };
  }
  return { ...result, reason: 'noSolLeg' };
}
