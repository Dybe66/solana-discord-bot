import { readFile } from 'node:fs/promises';
import { latestRecapBlock, nextRecapBlock, recapBlock, recapEmbed, recapForBlock } from './recaps.js';
import { saveJson } from './state.js';

export async function openRecapDms(path, discord, subscriptions, getTotals, getQuote, {
  now = Date.now, log = console, onDelivery = () => {},
} = {}) {
  let state;
  try {
    state = JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    state = { next: recapBlock(now()), pending: null };
    await saveJson(path, state);
  }

  async function save(next) {
    await saveJson(path, next);
    state = next;
  }

  return {
    async refresh() {
      const closed = latestRecapBlock(now());
      if (closed >= state.next) {
        const users = subscriptions.recapRecipients();
        const pending = users.length ? {
          start: closed,
          embed: recapEmbed(closed, recapForBlock(await getTotals(), closed), await getQuote()),
          users,
        } : null;
        // Send the latest completed block only after an outage.
        await save({ next: nextRecapBlock(closed), pending });
      }
      if (!state.pending) return;
      const { start, embed, users } = state.pending;
      for (const user of users) {
        if (subscriptions.recapRecipients().includes(user)) {
          try {
            await discord.send(user, embed, `recap-dm/${start}`);
            onDelivery(now());
          } catch (error) {
            if (![403, 404].includes(error.status) || error.code === 10003) continue;
            log.warn(`Recap-DM geweigerd · ${error.message}`);
          }
        }
        const remaining = state.pending.users.filter(id => id !== user);
        await save({ next: state.next, pending: remaining.length ? { start, embed, users: remaining } : null });
      }
    },
  };
}
