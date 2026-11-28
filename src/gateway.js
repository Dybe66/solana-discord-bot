import { setTimeout as sleep } from 'node:timers/promises';

const WAIT_FOR_READY_MS = 30000;
const FATAL_CODES = new Set([4004, 4010, 4011, 4012, 4013, 4014]);

function connect(url, token, session, onInteraction, signal, log) {
  return new Promise(resolve => {
    const gatewayUrl = new URL(url);
    gatewayUrl.search = '?v=10&encoding=json';
    const ws = new WebSocket(gatewayUrl);
    let heartbeat;
    let acknowledged = true;
    let ready = false;
    const timeout = setTimeout(() => close(4000), WAIT_FOR_READY_MS);

    function close(code) {
      if (ws.readyState < WebSocket.CLOSING) ws.close(code);
    }
    function send(op, d) {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ op, d }));
    }
    function beat() {
      acknowledged = false;
      send(1, session.sequence);
    }
    const abort = () => close(1000);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    ws.addEventListener('error', () => close(4000));
    ws.addEventListener('close', event => {
      clearTimeout(timeout);
      clearTimeout(heartbeat);
      signal.removeEventListener('abort', abort);
      if ([4007, 4009].includes(event.code)) Object.assign(session, { id: null, sequence: null, url: null });
      resolve({ code: event.code, ready });
    }, { once: true });
    ws.addEventListener('message', event => {
      let packet;
      try {
        packet = JSON.parse(event.data);
      } catch {
        close(4000);
        return;
      }
      const { op, d, s, t } = packet;
      if (s != null) session.sequence = s;
      switch (op) {
        case 0:
          if (t === 'READY') Object.assign(session, { id: d.session_id, url: d.resume_gateway_url });
          if (t === 'READY' || t === 'RESUMED') {
            ready = true;
            clearTimeout(timeout);
            log.log('Discord Gateway verbonden. /setup en de andere slashcommando’s zijn beschikbaar.');
          }
          if (t === 'INTERACTION_CREATE') {
            Promise.resolve().then(() => onInteraction(d)).catch(error => log.error(error.message));
          }
          break;
        case 1:
          beat();
          break;
        case 7:
          close(4000);
          break;
        case 9:
          if (!d) Object.assign(session, { id: null, sequence: null, url: null });
          close(4000);
          break;
        case 10: {
          const interval = d.heartbeat_interval;
          function tick() {
            if (!acknowledged) return close(4000);
            beat();
            heartbeat = setTimeout(tick, interval);
          }
          heartbeat = setTimeout(tick, Math.random() * interval);
          if (session.id) send(6, { token, session_id: session.id, seq: session.sequence });
          else send(2, { token, intents: 1, properties: { os: process.platform, browser: 'wallet-bot', device: 'wallet-bot' } });
          break;
        }
        case 11:
          acknowledged = true;
          break;
      }
    });
  });
}

export async function runGateway(discord, token, onInteraction, signal, log = console) {
  let baseUrl;
  let attempts = 0;
  const session = { id: null, sequence: null, url: null };
  while (!signal.aborted) {
    try {
      baseUrl ??= (await discord.gateway()).url;
      const { code, ready } = await connect(session.url ?? baseUrl, token, session, onInteraction, signal, log);
      if (FATAL_CODES.has(code)) throw new Error(`Discord Gateway heeft de sessie definitief geweigerd (code ${code}).`);
      attempts = ready ? 0 : Math.min(attempts + 1, 4);
      if (!signal.aborted) log.warn(`Discord Gateway verbroken (code ${code}). Opnieuw verbinden.`);
    } catch (error) {
      if (error.message.startsWith('Discord Gateway heeft')) throw error;
      log.error(error.message);
      attempts = Math.min(attempts + 1, 4);
    }
    try {
      await sleep(5000 * 2 ** attempts, undefined, { signal });
    } catch (error) {
      if (error.name !== 'AbortError') throw error;
    }
  }
}
