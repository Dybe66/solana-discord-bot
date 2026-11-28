import { loadEnvFile } from 'node:process';

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

function validWallet(wallet) {
  if (!wallet || wallet.length < 32 || wallet.length > 44) return false;
  let decoded = 0n;
  for (const char of wallet) {
    const digit = BASE58.indexOf(char);
    if (digit < 0) return false;
    decoded = decoded * 58n + BigInt(digit);
  }
  const leadingZeroes = /^1*/.exec(wallet)[0].length;
  return leadingZeroes + (decoded ? Math.ceil(decoded.toString(16).length / 2) : 0) === 32;
}

export function loadConfig(env = process.env) {
  if (env === process.env) {
    try {
      loadEnvFile();
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  const token = env.DISCORD_BOT_TOKEN?.trim();
  if (!token) throw new Error('Vul DISCORD_BOT_TOKEN in bij Secrets.');
  const recipients = [...new Set((env.DISCORD_USER_IDS ?? '').split(/[\s,]+/).filter(Boolean))];
  if (recipients.some(id => !/^\d{17,20}$/.test(id))) {
    throw new Error('Gebruik bij DISCORD_USER_IDS geldige Discord-gebruikers-ID’s, gescheiden door komma’s.');
  }
  const wallet = env.SOLANA_WALLET_ADDRESS?.trim();
  if (!validWallet(wallet)) throw new Error('Vul een geldig Solana-walletadres in bij SOLANA_WALLET_ADDRESS.');
  const rpcUrl = URL.parse(env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com');
  if (!rpcUrl || !['https:', 'http:'].includes(rpcUrl.protocol)) {
    throw new Error('SOLANA_RPC_URL moet een geldige HTTP(S)-URL zijn.');
  }
  const interval = Number(env.POLL_INTERVAL_MS || 12000);
  if (!Number.isSafeInteger(interval) || interval < 3000 || interval > 600000) {
    throw new Error('POLL_INTERVAL_MS moet een geheel getal tussen 3000 en 600000 zijn.');
  }
  return { token, recipients, rpcUrl, interval, stateFile: env.STATE_FILE || '.data/wallet.json', wallet };
}
