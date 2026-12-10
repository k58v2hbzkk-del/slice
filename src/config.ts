// All settings come from environment variables. Values are trimmed because phone pastes often add a newline.
const raw = (k: string, d = '') => (process.env[k] ?? d).trim()
const num = (k: string, d: number) => {
  const v = Number(raw(k))
  return Number.isFinite(v) && raw(k) !== '' ? v : d
}

export const ENV = {
  PORT: num('PORT', 3000),
  // Coingecko API key (Analyst / Pro). Never sent to the browser.
  CG_KEY: raw('COINGECKO_API_KEY'),
  // pro-api for paid keys, api for demo keys
  CG_BASE: raw('COINGECKO_API_URL', 'https://pro-api.coingecko.com/api/v3'),
  // Solana RPC endpoints. The public ones work but are rate limited; a free Helius/Triton URL is better.
  RPC_MAINNET: raw('SOLANA_RPC_MAINNET', 'https://api.mainnet-beta.solana.com'),
  RPC_DEVNET: raw('SOLANA_RPC_DEVNET', 'https://api.devnet.solana.com'),
  // Jupiter swap API (free tier, no key)
  JUP_BASE: raw('JUPITER_API_URL', 'https://lite-api.jup.ag/swap/v1'),
  // A token is only offered as a gift if its Solana pools hold at least this much (USD), so it can be sold later.
  MIN_LIQUIDITY_USD: num('MIN_LIQUIDITY_USD', 25_000),
  CATALOG_HOURS: num('CATALOG_HOURS', 6),
}

export const isPro = () => /pro-api/.test(ENV.CG_BASE)
