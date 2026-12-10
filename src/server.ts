import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ENV } from './config.js'
import { cg, CgError, shortBlurb } from './coingecko.js'
import { getShelf, lastError } from './catalog.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public')
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.ico': 'image/x-icon',
}

function send(res: http.ServerResponse, status: number, body: unknown, cacheSec = 0) {
  res.writeHead(status, {
    'content-type': 'application/json',
    'cache-control': cacheSec ? `public, max-age=${cacheSec}` : 'no-store',
  })
  res.end(JSON.stringify(body))
}

async function readBody(req: http.IncomingMessage, limit = 1_000_000): Promise<string> {
  let size = 0
  const chunks: Buffer[] = []
  for await (const c of req) {
    size += (c as Buffer).length
    if (size > limit) throw new Error('body too large')
    chunks.push(c as Buffer)
  }
  return Buffer.concat(chunks).toString('utf8')
}

const FIAT_FALLBACK = ['usd', 'eur', 'gbp', 'ngn', 'php', 'inr', 'brl', 'idr', 'vnd', 'cad', 'aud', 'myr', 'jpy', 'krw', 'try', 'zar', 'mxn', 'aed', 'sgd', 'chf', 'pkr', 'thb']

// JSON-RPC methods the browser may call through us. No method can spend funds by itself: transactions are signed in the browser.
const RPC_ALLOWED = new Set([
  'getLatestBlockhash',
  'getBalance',
  'getAccountInfo',
  'getMultipleAccounts',
  'getTokenAccountsByOwner',
  'getMinimumBalanceForRentExemption',
  'getSignatureStatuses',
  'getSignaturesForAddress',
  'sendTransaction',
  'simulateTransaction',
  'getFeeForMessage',
  'requestAirdrop',
  'getTransaction',
  'getEpochInfo',
  'getSlot',
  'getBlockHeight',
  'isBlockhashValid',
  'getAddressLookupTable',
])

async function api(req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
  const p = url.pathname
  const q = url.searchParams

  if (p === '/api/health') return send(res, 200, { ok: true, key: Boolean(ENV.CG_KEY), shelfError: lastError || null })

  if (p === '/api/shelf') {
    const shelf = await getShelf()
    return send(res, 200, { gifts: shelf, attribution: 'Data by Coingecko API', error: shelf.length ? null : lastError || 'warming up' }, 60)
  }

  if (p === '/api/fiats') {
    const list = await cg<string[]>('/simple/supported_vs_currencies', {}, 86_400).catch(() => FIAT_FALLBACK)
    // only fiat codes (3 letters, not crypto tickers Coingecko also lists)
    const crypto = new Set(['btc', 'eth', 'ltc', 'bch', 'bnb', 'eos', 'xrp', 'xlm', 'link', 'dot', 'yfi', 'sol', 'bits', 'sats', 'xag', 'xau', 'xdr'])
    return send(res, 200, { fiats: list.filter((c) => /^[a-z]{3}$/.test(c) && !crypto.has(c)) }, 86_400)
  }

  if (p === '/api/prices') {
    const ids = (q.get('ids') ?? '').split(',').filter(Boolean).slice(0, 60)
    const vs = (q.get('vs') ?? 'usd').toLowerCase().replace(/[^a-z,]/g, '')
    if (!ids.length) return send(res, 400, { error: 'ids required' })
    const data = await cg('/simple/price', { ids: ids.join(','), vs_currencies: `${vs},usd`, include_24hr_change: true, include_last_updated_at: true }, 30)
    return send(res, 200, { prices: data, attribution: 'Data by Coingecko API' }, 15)
  }

  if (p === '/api/history') {
    // Price of an asset from `from` (unix seconds) until now, in a currency: powers "your gift grew".
    const id = q.get('id') ?? ''
    const vs = (q.get('vs') ?? 'usd').toLowerCase().replace(/[^a-z]/g, '')
    const now = Math.floor(Date.now() / 1000)
    const from = Math.min(Number(q.get('from') ?? now - 30 * 86400), now - 3600)
    if (!id) return send(res, 400, { error: 'id required' })
    const data = await cg<{ prices: [number, number][] }>(`/coins/${encodeURIComponent(id)}/market_chart/range`, { vs_currency: vs, from: from - 3600, to: now }, 300)
    return send(res, 200, { prices: data.prices ?? [], attribution: 'Data by Coingecko API' }, 120)
  }

  if (p === '/api/chart') {
    const id = q.get('id') ?? ''
    const vs = (q.get('vs') ?? 'usd').toLowerCase().replace(/[^a-z]/g, '')
    const days = Math.min(Math.max(Number(q.get('days') ?? 365), 1), 365)
    const data = await cg<{ prices: [number, number][] }>(`/coins/${encodeURIComponent(id)}/market_chart`, { vs_currency: vs, days }, 900)
    return send(res, 200, { prices: data.prices ?? [], attribution: 'Data by Coingecko API' }, 600)
  }

  if (p === '/api/about') {
    // Plain-language "what is this?" for the person who receives the gift.
    const id = q.get('id') ?? ''
    const c = await cg<any>(`/coins/${encodeURIComponent(id)}`, { localization: false, tickers: false, market_data: false, community_data: false, developer_data: false }, 86_400)
    return send(res, 200, { name: c.name, symbol: c.symbol, about: shortBlurb(c.description?.en ?? ''), image: c.image?.large, attribution: 'Data by Coingecko API' }, 3600)
  }

  if (p === '/api/token') {
    // Live onchain view of one Solana token: price, liquidity, decimals.
    const mint = (q.get('mint') ?? '').replace(/[^1-9A-HJ-NP-Za-km-z]/g, '')
    const d = await cg<any>(`/onchain/networks/solana/tokens/${mint}`, {}, 60)
    const a = d?.data?.attributes ?? {}
    return send(res, 200, { mint, priceUsd: Number(a.price_usd ?? 0), liquidityUsd: Number(a.total_reserve_in_usd ?? 0), decimals: Number(a.decimals ?? 0), symbol: a.symbol, name: a.name, attribution: 'Data by Coingecko API' }, 30)
  }

  if (p === '/api/rpc' && req.method === 'POST') {
    const net = q.get('net') === 'devnet' ? 'devnet' : 'mainnet'
    const body = JSON.parse(await readBody(req))
    const calls = Array.isArray(body) ? body : [body]
    if (!calls.every((c) => RPC_ALLOWED.has(c?.method))) return send(res, 400, { error: 'method not allowed' })
    if (net === 'mainnet' && calls.some((c) => c.method === 'requestAirdrop')) return send(res, 400, { error: 'no airdrops on mainnet' })
    const r = await fetch(net === 'devnet' ? ENV.RPC_DEVNET : ENV.RPC_MAINNET, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    })
    res.writeHead(r.status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    return res.end(await r.text())
  }

  if (p === '/api/jup/quote') {
    const params = new URLSearchParams()
    for (const k of ['inputMint', 'outputMint', 'amount', 'slippageBps', 'swapMode']) if (q.get(k)) params.set(k, q.get(k)!)
    if (!params.get('slippageBps')) params.set('slippageBps', '100')
    const r = await fetch(`${ENV.JUP_BASE}/quote?${params}`, { signal: AbortSignal.timeout(20_000) })
    res.writeHead(r.status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    return res.end(await r.text())
  }

  if (p === '/api/jup/swap-instructions' && req.method === 'POST') {
    const r = await fetch(`${ENV.JUP_BASE}/swap-instructions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: await readBody(req),
      signal: AbortSignal.timeout(30_000),
    })
    res.writeHead(r.status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    return res.end(await r.text())
  }

  return send(res, 404, { error: 'not found' })
}

function serveStatic(res: http.ServerResponse, pathname: string) {
  // Single-page app: gift links (/g/...), /send, /mine all load index.html
  let file = path.join(ROOT, path.normalize(pathname).replace(/^(\.\.[/\\])+/, ''))
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(ROOT, 'index.html')
  const ext = path.extname(file)
  res.writeHead(200, {
    'content-type': TYPES[ext] ?? 'application/octet-stream',
    'cache-control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
    // the gift secret lives in the URL fragment, which browsers never send; keep it out of Referer too
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
  })
  fs.createReadStream(file).pipe(res)
}

export const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://x')
  try {
    if (url.pathname.startsWith('/api/')) return await api(req, res, url)
    return serveStatic(res, url.pathname)
  } catch (e) {
    const status = e instanceof CgError && e.status ? (e.status === 429 ? 503 : 502) : 500
    send(res, status, { error: (e as Error).message.replace(ENV.CG_KEY || '\u0000', '***') })
  }
})

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  server.listen(ENV.PORT, () => {
    console.log(`slice on :${ENV.PORT} · coingecko key ${ENV.CG_KEY ? 'set' : 'MISSING'} · ${ENV.CG_BASE}`)
    getShelf().then((s) => console.log(`shelf: ${s.length} gifts${lastError ? ` (error: ${lastError})` : ''}`))
  })
}
