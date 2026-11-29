import { readFile } from 'node:fs/promises';
import { saveJson } from './state.js';

const EPHEMERAL = 64;
const eur = new Intl.NumberFormat('nl-NL', { style: 'currency', currency: 'EUR' });
const filters = {
  alle: 'Alle herkende swaps',
  afgesloten: 'Alleen trades met een gerealiseerd resultaat',
  drempel: 'Alleen winst of verlies vanaf een eurobedrag',
  recaps: 'Alleen de halfuurrecaps',
};
const descriptions = {
  'dm-aan': 'Ontvang meldingen over nieuwe trades via Discord-DM.',
  'dm-uit': 'Stop de persoonlijke DM-meldingen over trades.',
  'dm-filter': 'Zet DM-meldingen aan en kies welke je wilt ontvangen.',
};

export const subscriptionCommands = Object.entries(descriptions).map(([name, description]) => ({
  name, description, integration_types: [0], contexts: [0],
  ...(name === 'dm-filter' ? {
    options: [
      {
        type: 3, name: 'modus', description: 'Kies welke meldingen je per DM wilt ontvangen.',
        required: true,
        choices: Object.entries(filters).map(([value, name]) => ({ name, value })),
      },
      {
        type: 10, name: 'bedrag', description: 'Minimale winst of verlies in euro bij de modus drempel.',
        min_value: 0.01,
      },
    ],
  } : {}),
}));

export async function openSubscriptions(path, configuredUsers, discord, log = console) {
  let preferences = {};
  try {
    preferences = JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const configured = new Set(configuredUsers);
  let queue = Promise.resolve();

  function preference(user) {
    const stored = preferences[user];
    if (typeof stored === 'boolean') return { enabled: stored, mode: 'alle' };
    return stored ?? { enabled: configured.has(user), mode: 'alle' };
  }

  function setPreference(user, changes) {
    const next = queue.then(async () => {
      const choice = { ...preference(user), ...changes };
      const updated = { ...preferences, [user]: choice };
      await saveJson(path, updated);
      preferences = updated;
      return choice;
    });
    queue = next.catch(() => {});
    return next;
  }

  async function interaction(event) {
    const name = event.data?.name;
    const user = event.member?.user?.id;
    if (event.type !== 2 || !event.guild_id || !user || !Object.hasOwn(descriptions, name)) return false;

    const changes = { enabled: name !== 'dm-uit' };
    if (name === 'dm-filter') {
      const options = event.data.options ?? [];
      const mode = options.find(option => option.name === 'modus')?.value;
      const amount = options.find(option => option.name === 'bedrag')?.value;
      const cents = Math.round(amount * 100);
      let invalid;
      if (!Object.hasOwn(filters, mode)) invalid = 'Kies een meldingsmodus bij `/dm-filter`.';
      else if (mode === 'drempel' && (!Number.isFinite(amount) || !Number.isSafeInteger(cents)
        || cents < 1 || Math.abs(amount * 100 - cents) > 1e-6)) {
        invalid = 'Vul bij `bedrag` een bedrag van minstens € 0,01 in, met maximaal twee decimalen.';
      } else if (mode !== 'drempel' && amount !== undefined) {
        invalid = 'Vul `bedrag` alleen in bij de modus **drempel**.';
      }
      if (invalid) {
        await discord.interactionResponse(event, 4, { flags: EPHEMERAL, content: invalid });
        return true;
      }
      changes.mode = mode;
      changes.thresholdCents = mode === 'drempel' ? cents : null;
    }

    await discord.interactionResponse(event, 5, { flags: EPHEMERAL });
    let content;
    try {
      const choice = await setPreference(user, changes);
      const filter = choice.mode === 'drempel'
        ? `Winst of verlies vanaf ${eur.format(choice.thresholdCents / 100)}`
        : filters[choice.mode];
      content = choice.enabled
        ? `Je DM-meldingen staan aan. **${filter}**. Gebruik \`/dm-uit\` om te stoppen.`
        : 'Je DM-meldingen staan uit. Gebruik `/dm-aan` om ze weer aan te zetten.';
    } catch (error) {
      log.error(`DM-voorkeur kon niet worden opgeslagen: ${error.message}`);
      content = 'Je DM-voorkeur kon niet worden opgeslagen. Probeer het opnieuw.';
    }
    await discord.editInteraction(event, { content });
    return true;
  }

  function recipients() {
    return [...new Set([...configured, ...Object.keys(preferences)])].filter(user => preference(user).enabled);
  }

  return {
    interaction,
    recipients,
    tradeRecipients(trade, quote) {
      const closed = typeof trade.pnl === 'bigint';
      const euros = closed && Number.isFinite(quote?.price) && quote.price > 0 && !quote.stale
        ? Math.abs(Number(trade.pnl)) / 1e9 * quote.price
        : null;
      return recipients().filter(user => {
        const { mode, thresholdCents } = preference(user);
        return mode === 'alle' || (mode === 'afgesloten' && closed)
          || (mode === 'drempel' && euros !== null && euros >= thresholdCents / 100);
      });
    },
    recapRecipients() {
      return recipients().filter(user => preference(user).mode === 'recaps');
    },
  };
}
