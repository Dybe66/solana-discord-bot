import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

export class HttpError extends Error {
  constructor(service, status, code) {
    super(`${service} HTTP ${status}${code ? ` (code ${code})` : ''}`);
    this.status = status;
    this.code = code;
  }
}

async function request(service, url, { headers, body, method = body === undefined ? 'GET' : 'POST' }) {
  const form = body instanceof FormData;
  for (let attempt = 0; ; attempt++) {
    let response;
    try {
      response = await fetch(url, {
        method,
        redirect: 'error',
        headers: form ? headers : { 'Content-Type': 'application/json', ...headers },
        body: body === undefined || form ? body : JSON.stringify(body),
        signal: AbortSignal.timeout(15000),
      });
    } catch {
      throw new Error(`${service} gaf geen antwoord. Controleer de verbinding.`);
    }
    if (response.status === 204) return null;
    const data = await response.json().catch(() => null);
    if (response.ok && data !== null) return data;
    if (response.ok) throw new Error(`${service} stuurde geen geldig JSON-antwoord.`);
    if (response.status !== 429 || attempt >= 2) {
      throw new HttpError(service, response.status, data?.code);
    }
    const seconds = Number(data?.retry_after ?? response.headers.get('Retry-After') ?? 2);
    if (!Number.isFinite(seconds) || seconds > 60) throw new HttpError(service, 429);
    await sleep(Math.max(250, Math.ceil(seconds * 1000)));
  }
}

function messagePayload(data, file) {
  const payload = { allowed_mentions: { parse: [] }, ...data };
  if (!file) return payload;
  const form = new FormData();
  payload.attachments = [{ id: 0, filename: file.name, description: file.description }];
  form.set('payload_json', JSON.stringify(payload));
  form.set('files[0]', new Blob([file.bytes], { type: 'image/png' }), file.name);
  return form;
}

export function createSolana(url, wallet) {
  async function rpc(method, params) {
    const data = await request('Solana RPC', url, { body: { jsonrpc: '2.0', id: 1, method, params } });
    if (data.error || !Object.hasOwn(data, 'result')) {
      throw new Error(`Solana RPC-fout bij ${method} (code ${data.error?.code ?? 'onbekend'}).`);
    }
    return data.result;
  }
  const commitment = 'finalized';
  return {
    signatures: (limit, before) => rpc('getSignaturesForAddress', [wallet, { commitment, limit, before }]),
    transaction: signature => rpc('getTransaction', [
      signature, { commitment, encoding: 'jsonParsed', maxSupportedTransactionVersion: 0 },
    ]),
  };
}

export function createDiscord(token) {
  const channels = new Map();
  const api = (path, body, method, authenticated = true) => request('Discord', `https://discord.com/api/v10${path}`, {
    headers: authenticated ? { Authorization: `Bot ${token}` } : {}, body, method,
  });
  function sendChannel(channel, embed, deliveryKey, file) {
    const body = { embeds: [embed] };
    if (deliveryKey) {
      body.nonce = createHash('sha256').update(`${deliveryKey}/${channel}`).digest('hex').slice(0, 25);
      body.enforce_nonce = true;
    }
    return api(`/channels/${channel}/messages`, messagePayload(body, file));
  }
  return {
    identify: () => api('/users/@me'),
    gateway: () => api('/gateway/bot'),
    registerCommand: (app, command) => api(`/applications/${app}/commands`, command),
    listCommands: app => api(`/applications/${app}/commands`),
    deleteCommand: (app, command) => api(`/applications/${app}/commands/${command}`, undefined, 'DELETE'),
    guildChannels: guild => api(`/guilds/${guild}/channels`),
    createChannel: (guild, channel) => api(`/guilds/${guild}/channels`, channel),
    channelInfo: channel => api(`/channels/${channel}`),
    sendChannel,
    editChannel: (channel, message, embed, file) =>
      api(`/channels/${channel}/messages/${message}`, messagePayload({ embeds: [embed] }, file), 'PATCH'),
    interactionResponse: (interaction, type, data) =>
      api(`/interactions/${interaction.id}/${interaction.token}/callback`, { type, data }, 'POST', false),
    editInteraction: (interaction, data, file) =>
      api(`/webhooks/${interaction.application_id}/${interaction.token}/messages/@original`,
        messagePayload(data, file), 'PATCH', false),
    async send(userId, embed, deliveryKey) {
      let channel = channels.get(userId);
      if (!channel) {
        channel = (await api('/users/@me/channels', { recipient_id: userId })).id;
        channels.set(userId, channel);
      }
      try {
        await sendChannel(channel, embed, `${deliveryKey}/${userId}`);
      } catch (error) {
        if (error.code === 10003) channels.delete(userId);
        throw error;
      }
    },
  };
}
