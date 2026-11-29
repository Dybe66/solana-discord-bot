const COMMAND_TYPE = 2;
const CHANNEL_MESSAGE = 4;
const EPHEMERAL = 64;
const SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;
const FAILURE_DETAILS = {
  solana: 'De controle bij Solana is onderbroken.',
  discord: 'Een Discord-melding kon nog niet worden bezorgd.',
  storage: 'De bot kon zijn voortgang nog niet opslaan.',
  processing: 'De verwerking van een transactie is onderbroken.',
};

export const statusCommand = {
  name: 'status',
  description: 'Bekijk de Solana-controle, bezorging en eventuele achterstand.',
  integration_types: [0],
  contexts: [0],
};

function relativeTime(time) {
  return Number.isFinite(time) && time >= 0 ? `<t:${Math.floor(time / 1000)}:R>` : 'Nog niet bekend';
}

function transactionLink(signature, label) {
  return typeof signature === 'string' && SIGNATURE.test(signature)
    ? `[${label} op Solscan](https://solscan.io/tx/${signature})`
    : 'Nog niet bekend';
}

export function createStatusMonitor(discord, { staleAfterMs = 60_000, now = Date.now, canView = () => true } = {}) {
  const details = {
    solanaCheckedAt: null,
    latestSeenAt: null,
    lastProcessedAt: null,
    lastDiscordAt: null,
    headSignature: null,
    cursor: null,
    pendingCount: null,
  };
  let lastPollSuccessAt = null;
  let checkedSolanaThisPoll = false;
  let failures = 0;
  let failureStage;

  function updateDetails(next = {}) {
    for (const key of Object.keys(details)) {
      const value = next[key];
      if (key === 'lastDiscordAt' || key === 'lastProcessedAt') {
        if (Number.isFinite(value) && (details[key] === null || value > details[key])) details[key] = value;
      } else if (value !== undefined) {
        details[key] = value;
      }
    }
    if (next.solanaCheckedAt !== undefined) checkedSolanaThisPoll = true;
  }

  function pollSucceeded(next = {}) {
    lastPollSuccessAt = now();
    failures = 0;
    failureStage = undefined;
    updateDetails(next);
    if (!checkedSolanaThisPoll) details.solanaCheckedAt = lastPollSuccessAt;
    checkedSolanaThisPoll = false;
  }

  function pollFailed(_error, next) {
    failures++;
    updateDetails(next);
    failureStage = next?.failureStage;
    checkedSolanaThisPoll = false;
  }

  function makeEmbed(showTransactions) {
    const { solanaCheckedAt, latestSeenAt, lastProcessedAt, lastDiscordAt, headSignature, cursor, pendingCount } = details;
    const catchingUp = Boolean(headSignature && headSignature !== cursor);
    const pending = Number.isSafeInteger(pendingCount) && pendingCount >= 0 ? pendingCount : null;
    let description = 'De bot wacht op de eerste volledige controle.';
    let color = 0x5865f2;

    if (failures) {
      const summary = Object.hasOwn(FAILURE_DETAILS, failureStage)
        ? FAILURE_DETAILS[failureStage] : 'De laatste verwerkingsronde is mislukt.';
      description = `${summary} ${failures > 1 ? `Er zijn ${failures} rondes op rij mislukt. ` : ''}De bot probeert het opnieuw.`;
      color = 0xe67e22;
    } else if (lastPollSuccessAt !== null && now() - lastPollSuccessAt > staleAfterMs) {
      description = 'Er is al een tijd geen volledige controle afgerond.';
      color = 0xe67e22;
    } else if (catchingUp || pending > 0) {
      description = catchingUp ? 'Er zijn nieuwere transacties gevonden.' : 'Er staan nog Discord-meldingen klaar.';
      color = 0xe67e22;
    } else if (lastPollSuccessAt !== null) {
      description = headSignature && headSignature === cursor && pending === 0
        ? 'Bij de laatste controle was de bot bijgewerkt tot de nieuwste gevonden transactie.'
        : 'De laatste verwerkingsronde is geslaagd.';
      color = 0x2ecc71;
    }

    return {
      title: '🩺 Botstatus',
      description,
      color,
      fields: [
        { name: 'Laatste geslaagde Solana-controle', value: relativeTime(solanaCheckedAt), inline: true },
        { name: 'Laatste afgeronde verwerkingsronde', value: relativeTime(lastPollSuccessAt), inline: true },
        { name: 'Laatste Discord-melding of -update', value: relativeTime(lastDiscordAt), inline: true },
        {
          name: 'Nieuwste gevonden transactie',
          value: relativeTime(latestSeenAt) + (showTransactions && headSignature
            ? ` · ${transactionLink(headSignature, 'Bekijk transactie')}` : ''),
        },
        {
          name: 'Laatst verwerkte transactie',
          value: relativeTime(lastProcessedAt) + (showTransactions && lastProcessedAt !== null && cursor
            ? ` · ${transactionLink(cursor, 'Bekijk transactie')}` : ''),
        },
        { name: 'Discord-meldingen in de wachtrij', value: pending === null ? 'Nog niet bekend' : String(pending), inline: true },
      ],
    };
  }

  async function interaction(event) {
    if (event.type !== COMMAND_TYPE || !event.guild_id || event.data?.name !== statusCommand.name) return false;
    await discord.interactionResponse(event, CHANNEL_MESSAGE, { flags: EPHEMERAL, embeds: [makeEmbed(await canView(event))] });
    return true;
  }

  return { updateDetails, pollSucceeded, pollFailed, interaction };
}
