import { readFile } from 'node:fs/promises';
import { saveJson } from './state.js';

const ephemeral = 64;
const descriptions = {
  'dm-aan': 'Ontvang meldingen over nieuwe trades via Discord-DM.',
  'dm-uit': 'Stop de persoonlijke DM-meldingen over trades.',
};

export const subscriptionCommands = Object.entries(descriptions).map(([name, description]) => ({
  name, description, integration_types: [0], contexts: [0],
}));

export async function openSubscriptions(path, configuredUsers, discord, log = console) {
  let preferences = {};
  try {
    preferences = JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  let queue = Promise.resolve();

  function setPreference(user, enabled) {
    const next = queue.then(async () => {
      if (preferences[user] === enabled) return;
      const updated = { ...preferences, [user]: enabled };
      await saveJson(path, updated);
      preferences = updated;
    });
    queue = next.catch(() => {});
    return next;
  }

  async function interaction(event) {
    const name = event.data?.name;
    const user = event.member?.user?.id;
    if (event.type !== 2 || !event.guild_id || !user || !Object.hasOwn(descriptions, name)) return false;

    const enabled = name === 'dm-aan';
    await discord.interactionResponse(event, 5, { flags: ephemeral });
    let content;
    try {
      await setPreference(user, enabled);
      content = enabled
        ? 'Je ontvangt voortaan trade-meldingen via DM. Gebruik `/dm-uit` om te stoppen.'
        : 'Je DM-meldingen staan uit. Gebruik `/dm-aan` om ze weer aan te zetten.';
    } catch (error) {
      log.error(`DM-voorkeur kon niet worden opgeslagen: ${error.message}`);
      content = 'Je DM-voorkeur kon niet worden opgeslagen. Probeer het opnieuw.';
    }
    await discord.editInteraction(event, { content });
    return true;
  }

  return {
    interaction,
    recipients() {
      const optedIn = Object.keys(preferences).filter(user => preferences[user] === true);
      return [...new Set([...configuredUsers, ...optedIn])].filter(user => preferences[user] !== false);
    },
  };
}
