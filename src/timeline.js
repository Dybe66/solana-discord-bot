const DAY = 86400000;
const WINDOW = 30 * DAY;
const BUCKET = 15 * 60000;

export function startHistory(totals, time = Date.now()) {
  totals.history ??= [[time, net(totals)]];
}

function net(totals) {
  return String(BigInt(totals.gains) + BigInt(totals.losses));
}

export function recordHistory(totals, time) {
  const history = totals.history;
  const [lastAt, lastNet] = history.at(-1);
  const latest = net(totals);
  if (latest === lastNet) return;

  const at = Math.max(lastAt, time);
  const point = [at, latest];
  const sameBucket = Math.floor(lastAt / BUCKET) === Math.floor(at / BUCKET);
  if (history.length > 1 && sameBucket) history[history.length - 1] = point;
  else history.push(point);

  let keep = 0;
  while (keep + 1 < history.length && history[keep + 1][0] <= at - WINDOW) keep++;
  if (keep) history.splice(0, keep);
}

export function chartSeries(totals, now = Date.now()) {
  const history = totals.history ?? [[now, net(totals)]];
  const end = Math.max(now, history.at(-1)[0]);
  const start = Math.max(history[0][0], end - WINDOW);
  const preceding = history.findLast(point => point[0] <= start);
  return [
    [start, preceding[1]],
    ...history.filter(([at]) => at > start),
    [end, history.at(-1)[1]],
  ];
}
