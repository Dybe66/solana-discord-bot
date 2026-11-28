const PRICE_URL = 'https://api.coinbase.com/v2/prices/SOL-EUR/spot';
const PRICE_TTL = 60000;
const MAX_STALE = 10 * PRICE_TTL;
const euro = new Intl.NumberFormat('nl-NL', { style: 'currency', currency: 'EUR' });

export function createPriceFeed(fetchPrice = fetch, now = Date.now) {
  let last;
  let nextAttempt = 0;
  let pending;
  async function fetchQuote() {
    try {
      const response = await fetchPrice(PRICE_URL, { signal: AbortSignal.timeout(4000) });
      if (!response.ok) return;
      const { data } = await response.json();
      const price = Number(data?.amount);
      if (data?.currency === 'EUR' && Number.isFinite(price) && price > 0) last = { price, fetchedAt: now() };
    } catch {
      // Een koersstoring houdt SOL-meldingen niet tegen.
    }
  }

  return async function getQuote() {
    if (now() >= nextAttempt) {
      nextAttempt = now() + PRICE_TTL;
      pending = fetchQuote().finally(() => { pending = undefined; });
    }
    await pending;
    if (!last || now() - last.fetchedAt > MAX_STALE) return null;
    return { ...last, stale: now() - last.fetchedAt >= PRICE_TTL };
  };
}

export function formatEur(lamports, quote) {
  if (!quote) return 'EUR momenteel onbeschikbaar';
  return euro.format(Number(lamports) / 1e9 * quote.price);
}

export function describeQuote(quote) {
  if (!quote) return 'Coinbase SOL/EUR momenteel onbeschikbaar.';
  const date = Math.floor(quote.fetchedAt / 1000);
  return `1 SOL ≈ ${euro.format(quote.price)} · Coinbase ${quote.stale ? '(laatst bekend) ' : ''}· <t:${date}:R>`;
}
