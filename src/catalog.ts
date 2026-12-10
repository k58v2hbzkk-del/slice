import { ENV } from './config.js'
import { cg } from './coingecko.js'

/**
 * The gift shelf: things you can send as a Slice.
 *
 * Built from Coingecko data, not a hardcoded list:
 *  - tokenized stocks and tokenized gold come from Coingecko's categories,
 *  - each candidate must have a Solana mint (Coingecko platforms map),
 *  - and must have real liquidity in its Solana pools (Coingecko onchain data),
 *    so whoever receives the gift can actually sell it later.
 */

export type Kind = 'stock' | 'gold' | 'crypto' | 'cash'

export interface Gift {
  id: string // Coingecko coin id
  kind: Kind
  name: string // friendly name, e.g. "Apple"
  fullName: string // Coingecko name, e.g. "Apple xStock"
  symbol: string
  mint: string // 'native' for SOL
  decimals: number
  image: string
  priceUsd: number
  change24h: number | null
  liquidityUsd: number | null
  issuer?: string
}

export const SOL_MINT = 'So11111111111111111111111111111111111111112'

// Ordering of the shelf: household names first.
const FAVOURITES = ['AAPL', 'TSLA', 'NVDA', 'SPY', 'GOOGL', 'AMZN', 'MSFT', 'META', 'NFLX', 'COIN', 'MSTR', 'QQQ', 'CRCL', 'HOOD']

// Crypto and cash gifts, by Coingecko id. Their Solana mint is still read from Coingecko.
const CORE: { id: string; kind: Kind; name: string }[] = [
  { id: 'solana', kind: 'crypto', name: 'Solana' },
  { id: 'coinbase-wrapped-btc', kind: 'crypto', name: 'Bitcoin' },
  { id: 'usd-coin', kind: 'cash', name: 'US Dollar' },
]

interface Market {
  id: string
  symbol: string
  name: string
  image: string
  current_price: number
  price_change_percentage_24h: number | null
  total_volume: number | null
}

/** "Apple xStock" -> "Apple", "Tesla (Ondo Tokenized)" -> "Tesla", "Tether Gold" -> "Gold". */
export function friendlyName(name: string, kind: Kind): string {
  if (kind === 'gold') return 'Gold'
  return name
    .replace(/\s*\(.*?\)\s*/g, ' ')
    .replace(/\b(xstocks?|tokenized( stock)?|ondo|backed|bstocks?|securitize|stocks?|inc\.?|corp(oration)?\.?|class [a-z]|common)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim() || name
}

/** Which issuer a tokenized stock comes from, from its name/symbol. */
export function issuerOf(name: string, symbol: string): string | undefined {
  const s = `${name} ${symbol}`.toLowerCase()
  const sym = symbol.toLowerCase()
  // Issuer named in the token's name wins over ticker guesses (e.g. SpaceX "SPCX" is Backpack, not xStocks)
  if (/backpack/.test(s)) return 'Backpack Securities'
  if (/securitize/.test(s)) return 'Securitize'
  if (/xstock/.test(s)) return 'xStocks (Backed)'
  if (/ondo/.test(s)) return 'Ondo'
  if (/x$/.test(sym)) return 'xStocks (Backed)'
  if (/on$/.test(sym)) return 'Ondo'
  return undefined
}

/** Strip the issuer suffix from a ticker: AAPLX -> AAPL, TSLAON -> TSLA. */
export function baseTicker(symbol: string): string {
  return symbol.toUpperCase().replace(/(X|ON|B)$/, '')
}

const SHORT: Record<string, string> = {
  'Take-Two Interactive Software': 'Take-Two',
  'Berkshire Hathaway': 'Berkshire',
  SP500: 'S&P 500',
}

let shelf: Gift[] = []
let builtAt = 0
let building: Promise<Gift[]> | null = null
export let lastError = ''

export async function getShelf(): Promise<Gift[]> {
  const fresh = Date.now() - builtAt < ENV.CATALOG_HOURS * 3_600_000
  if (shelf.length && fresh) return shelf
  if (!building) {
    building = build()
      .then((g) => {
        if (g.length) {
          shelf = g
          builtAt = Date.now()
          lastError = ''
        }
        return shelf
      })
      .catch((e) => {
        lastError = (e as Error).message
        return shelf
      })
      .finally(() => (building = null))
  }
  return shelf.length ? shelf : building
}

async function categoryIds(): Promise<{ stocks: string[]; gold: string[] }> {
  const cats = await cg<{ category_id: string; name: string }[]>('/coins/categories/list', {}, 86_400)
  const pick = (re: RegExp) => cats.filter((c) => re.test(`${c.category_id} ${c.name}`)).map((c) => c.category_id)
  return {
    stocks: pick(/tokenized[- ]stock|xstock|tokenized[- ]equit/i).slice(0, 4),
    gold: pick(/tokenized[- ]gold|gold[- ]backed/i).slice(0, 2),
  }
}

async function build(): Promise<Gift[]> {
  const [{ stocks, gold }, list] = await Promise.all([
    categoryIds(),
    cg<{ id: string; symbol: string; name: string; platforms: Record<string, string> }[]>('/coins/list', { include_platform: true }, 86_400),
  ])
  const solMint = new Map<string, string>()
  for (const c of list) {
    const m = c.platforms?.solana
    if (m) solMint.set(c.id, m)
  }

  const markets = async (category: string) =>
    cg<Market[]>('/coins/markets', { vs_currency: 'usd', category, per_page: 250, page: 1, price_change_percentage: '24h' }, 1800).catch(() => [] as Market[])

  const stockRows = (await Promise.all(stocks.map(markets))).flat()
  const goldRows = (await Promise.all(gold.map(markets))).flat()
  const coreRows = await cg<Market[]>('/coins/markets', { vs_currency: 'usd', ids: CORE.map((c) => c.id).join(','), price_change_percentage: '24h' }, 600)

  type Cand = { m: Market; kind: Kind; mint: string; name: string }
  const cands: Cand[] = []
  const seen = new Set<string>()
  const add = (m: Market, kind: Kind, name: string) => {
    const mint = m.id === 'solana' ? 'native' : solMint.get(m.id)
    if (!mint || seen.has(m.id)) return
    seen.add(m.id)
    cands.push({ m, kind, mint, name })
  }
  for (const c of CORE) {
    const m = coreRows.find((r) => r.id === c.id)
    if (m) add(m, c.kind, c.name)
  }
  for (const m of goldRows) add(m, 'gold', 'Gold')
  for (const m of stockRows) add(m, 'stock', friendlyName(m.name, 'stock'))

  // Liquidity, decimals and logo from Coingecko onchain data (batched, 30 per call).
  const mints = cands.map((c) => (c.mint === 'native' ? SOL_MINT : c.mint))
  const onchain = new Map<string, { reserve: number; decimals: number; image?: string }>()
  for (let i = 0; i < mints.length; i += 30) {
    const batch = mints.slice(i, i + 30)
    const r = await cg<{ data: { attributes: any }[] }>(`/onchain/networks/solana/tokens/multi/${batch.join(',')}`, {}, 1800).catch(() => ({ data: [] }))
    for (const t of r.data ?? []) {
      const a = t.attributes ?? {}
      onchain.set(String(a.address), {
        reserve: Number(a.total_reserve_in_usd ?? 0),
        decimals: Number(a.decimals ?? 0),
        image: a.image_url && a.image_url !== 'missing.png' ? a.image_url : undefined,
      })
    }
  }

  const gifts: Gift[] = []
  for (const c of cands) {
    const addr = c.mint === 'native' ? SOL_MINT : c.mint
    const oc = onchain.get(addr)
    const liquid = c.kind !== 'stock' && c.kind !== 'gold' ? true : (oc?.reserve ?? 0) >= ENV.MIN_LIQUIDITY_USD
    if (!liquid || !oc) continue
    gifts.push({
      id: c.m.id,
      kind: c.kind,
      name: c.name,
      fullName: c.m.name,
      symbol: c.m.symbol.toUpperCase(),
      mint: c.mint,
      decimals: c.mint === 'native' ? 9 : oc.decimals,
      image: c.m.image || oc.image || '',
      priceUsd: c.m.current_price,
      change24h: c.m.price_change_percentage_24h,
      liquidityUsd: oc.reserve,
      issuer: c.kind === 'stock' ? issuerOf(c.m.name, c.m.symbol) : undefined,
    })
  }
  return rankShelf(gifts)
}

/** One entry per stock (the most liquid issuer), favourites first, then crypto, gold, cash. */
export function rankShelf(gifts: Gift[]): Gift[] {
  const bestStock = new Map<string, Gift>()
  // Skip gold funds (real gold has its own card), preferred shares and other odd lines.
  const plain = (g: Gift) => !/\bgold\b|preferred|variable|\bpp\b|warrant|\bnote\b/i.test(`${g.name} ${g.fullName}`)
  for (const g of gifts.filter((g) => g.kind === 'stock' && plain(g))) {
    // One card per company, even when two issuers or tickers exist (e.g. SpaceX)
    const key = g.name.toLowerCase()
    const cur = bestStock.get(key)
    if (!cur || (g.liquidityUsd ?? 0) > (cur.liquidityUsd ?? 0)) bestStock.set(key, g)
  }
  const stocks = [...bestStock.entries()]
    .sort(([a, ga], [b, gb]) => {
      const fa = FAVOURITES.indexOf(baseTicker(ga.symbol))
      const fb = FAVOURITES.indexOf(baseTicker(gb.symbol))
      if (fa !== -1 || fb !== -1) return (fa === -1 ? 99 : fa) - (fb === -1 ? 99 : fb)
      return (gb.liquidityUsd ?? 0) - (ga.liquidityUsd ?? 0)
    })
    .map(([, g]) => ({ ...g, name: SHORT[g.name] ?? g.name }))
    .slice(0, 14)
  const goldBest = gifts.filter((g) => g.kind === 'gold').sort((a, b) => (b.liquidityUsd ?? 0) - (a.liquidityUsd ?? 0))[0]
  const crypto = gifts.filter((g) => g.kind === 'crypto').sort((a) => (a.name === 'Bitcoin' ? -1 : 1))
  const cash = gifts.filter((g) => g.kind === 'cash')
  // Shelf order: two favourite stocks, gold, bitcoin, then the rest
  return [...stocks.slice(0, 2), ...(goldBest ? [goldBest] : []), ...crypto, ...stocks.slice(2), ...cash]
}
