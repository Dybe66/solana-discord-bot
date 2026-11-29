import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { loadConfig } from './config.js';
import { createDiscord, createSolana } from './clients.js';
import { createDailyHandler, dagCommand } from './daily.js';
import { runGateway } from './gateway.js';
import { emptyTotals, marketCommands, openMarket, runMarketRefresh } from './market.js';
import { createPriceFeed } from './prices.js';
import { openRecapDms } from './recap-dms.js';
import { createStatusMonitor, statusCommand } from './status.js';
import { openSubscriptions, subscriptionCommands } from './subscriptions.js';
import { openWatcher } from './watcher.js';

async function registerCommands(discord, applicationId) {
  for (const command of [...marketCommands, ...subscriptionCommands, statusCommand, dagCommand]) {
    await discord.registerCommand(applicationId, command);
  }
  const retired = new Set(['markt', 'subscribe', 'unsubscribe']);
  const existing = await discord.listCommands(applicationId).catch(error => {
    console.warn(`Oude slashcommando’s konden niet worden opgehaald: ${error.message}`);
    return [];
  });
  for (const command of existing) {
    if (command.type === 1 && retired.has(command.name)) {
      try {
        await discord.deleteCommand(applicationId, command.id);
      } catch (error) {
        if (error.status !== 404) console.warn(`Oud slashcommando /${command.name}: ${error.message}`);
      }
    }
  }
}

async function main() {
  if (!process.argv.includes('--test-dm') && typeof globalThis.WebSocket !== 'function') {
    throw new Error('WebSocket ontbreekt. Start de monitoring met npm start of gebruik Node.js 22 of hoger.');
  }
  const config = loadConfig();
  const discord = createDiscord(config.token);
  const identity = await discord.identify();
  console.log(`Discord-bot: ${identity.username}`);
  const subscriptions = await openSubscriptions(`${config.stateFile}.dm.json`, config.recipients, discord);

  if (process.argv.includes('--test-dm')) {
    const recipients = subscriptions.recipients();
    if (!recipients.length) throw new Error('Er zijn geen DM-ontvangers. Gebruik /dm-aan in Discord of stel DISCORD_USER_IDS in.');
    const key = randomUUID();
    let failed = false;
    for (const user of recipients) {
      try {
        await discord.send(user, {
          title: '✅ Testmelding · Solana-wallet',
          description: `DM-ontvangst werkt. De ingestelde wallet is \`${config.wallet}\`.`,
          color: 0x2ecc71,
          url: `https://solscan.io/account/${config.wallet}`,
        }, key);
        console.log(`Test-DM verstuurd aan ${user}.`);
      } catch (error) {
        failed = true;
        const reason = error.code === 50278 ? ' De bot en de ontvanger delen geen Discord-server.' : '';
        console.error(`Test-DM mislukt voor ${user}. ${error.message}.${reason}`);
      }
    }
    process.exitCode = failed ? 1 : 0;
    return;
  }

  const stop = new AbortController();
  process.once('SIGINT', () => stop.abort());
  process.once('SIGTERM', () => stop.abort());
  const solana = createSolana(config.rpcUrl, config.wallet);
  const getQuote = createPriceFeed();
  const initialTotals = emptyTotals();
  const getTotals = async () => {
    try {
      const state = JSON.parse(await readFile(config.stateFile, 'utf8'));
      if (state.wallet !== config.wallet) throw new Error('Kies een nieuw STATE_FILE voor deze wallet.');
      return state.totals ?? initialTotals;
    } catch (error) {
      if (error.code === 'ENOENT') return initialTotals;
      throw error;
    }
  };
  const status = createStatusMonitor(discord, {
    staleAfterMs: Math.max(60000, 3 * config.interval),
    canView: event => market.canView(event),
  });
  const onDelivery = time => status.updateDetails({ lastDiscordAt: time });
  const market = await openMarket(`${config.stateFile}.market.json`, discord, getTotals, getQuote, console, { onDelivery });
  const daily = createDailyHandler(discord, getTotals, getQuote, { canView: market.canView });
  const recapDms = await openRecapDms(`${config.stateFile}.recap-dm.json`, discord, subscriptions, getTotals, getQuote, { onDelivery });
  await registerCommands(discord, identity.id);
  const interaction = async event => {
    if (await subscriptions.interaction(event) || await status.interaction(event) || await daily(event)) return;
    await market.interaction(event);
  };
  const gateway = runGateway(discord, config.token, interaction, stop.signal).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
    stop.abort();
  });
  const marketRefresh = runMarketRefresh(market, stop.signal);
  const recapDmRefresh = runMarketRefresh(recapDms, stop.signal, { interval: 15000 });
  console.log(`Wallet: ${config.wallet} · ${subscriptions.recipients().length} DM-ontvanger(s)`);
  let watcher;
  let errors = 0;
  let failureStage;
  while (!stop.signal.aborted) {
    failureStage = undefined;
    try {
      watcher ??= await openWatcher(config, solana, discord, {
        channelIds: market.channelIds, transactionChannelIds: market.transactionChannelIds,
        getQuote, getRecipients: subscriptions.recipients, getTradeRecipients: subscriptions.tradeRecipients,
        onStatus: details => {
          if (details.failureStage) failureStage = details.failureStage;
          status.updateDetails(details);
        },
      });
      await watcher.poll();
      status.pollSucceeded();
      errors = 0;
    } catch (error) {
      // Herlees de laatst opgeslagen status, ook als de vorige schrijfactie mislukte.
      watcher = undefined;
      status.pollFailed(error, { failureStage: error.failureStage ?? failureStage });
      console.error(error.message);
      errors = Math.min(errors + 1, 5);
    }
    const delay = errors ? Math.max(config.interval, Math.min(120000, 3000 * 2 ** errors)) : config.interval;
    await sleep(delay, undefined, { signal: stop.signal }).catch(error => {
      if (error.name !== 'AbortError') throw error;
    });
  }
  await Promise.all([gateway, marketRefresh, recapDmRefresh]);
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
