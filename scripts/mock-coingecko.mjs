// Local stand-in for the Coingecko API, only for offline UI checks. Shapes follow the public docs.
import http from 'node:http'
const img = (c) => `data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><circle cx="20" cy="20" r="20" fill="${c}"/></svg>`)}`
const coins = [
  { id: 'solana', symbol: 'sol', name: 'Solana', p: 140, mint: 'So11111111111111111111111111111111111111112', c: '#9945FF', cat: 'core' },
  { id: 'coinbase-wrapped-btc', symbol: 'cbbtc', name: 'Coinbase Wrapped BTC', p: 92000, mint: 'cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij', c: '#F7931A', cat: 'core' },
  { id: 'usd-coin', symbol: 'usdc', name: 'USDC', p: 1, mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', c: '#2775CA', cat: 'core' },
  { id: 'apple-xstock', symbol: 'aaplx', name: 'Apple xStock', p: 231.4, mint: 'XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp', c: '#111', cat: 'tokenized-stock' },
  { id: 'tesla-xstock', symbol: 'tslax', name: 'Tesla xStock', p: 402.1, mint: 'XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB', c: '#CC0000', cat: 'tokenized-stock' },
  { id: 'nvidia-xstock', symbol: 'nvdax', name: 'NVIDIA xStock', p: 181.2, mint: 'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh', c: '#76B900', cat: 'tokenized-stock' },
  { id: 'sp500-xstock', symbol: 'spyx', name: 'SP500 xStock', p: 668.5, mint: 'XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W', c: '#333', cat: 'tokenized-stock' },
  { id: 'apple-ondo', symbol: 'aaplon', name: 'Apple (Ondo Tokenized)', p: 231.2, mint: 'AAPLonDofake1111111111111111111111111111111', c: '#555', cat: 'tokenized-stock' },
  { id: 'tether-gold', symbol: 'xaut', name: 'Tether Gold', p: 4210, mint: 'AymATz4TCL9sWNEEV9Kvyz45CHVhDZ6kUgjTJPzLpU9P', c: '#D4AF37', cat: 'tokenized-gold' },
]
const ngn = 1580
const send = (res, b) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(b)) }
http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'); const p = u.pathname.replace('/api/v3', '')
  if (p === '/coins/categories/list') return send(res, [{ category_id: 'tokenized-stock', name: 'Tokenized Stock' }, { category_id: 'tokenized-gold', name: 'Tokenized Gold' }, { category_id: 'meme-token', name: 'Meme' }])
  if (p === '/coins/list') return send(res, coins.map((c) => ({ id: c.id, symbol: c.symbol, name: c.name, platforms: c.id === 'solana' ? {} : { solana: c.mint } })))
  if (p === '/coins/markets') {
    const cat = u.searchParams.get('category'); const ids = u.searchParams.get('ids')?.split(',')
    return send(res, coins.filter((c) => (cat ? c.cat === cat : ids?.includes(c.id))).map((c) => ({ id: c.id, symbol: c.symbol, name: c.name, image: img(c.c), current_price: c.p, price_change_percentage_24h: (c.p % 7) - 3, total_volume: 1e6 })))
  }
  if (p.startsWith('/onchain/networks/solana/tokens/multi/')) {
    const addrs = p.split('/').pop().split(',')
    return send(res, { data: addrs.map((a) => ({ attributes: { address: a, total_reserve_in_usd: a.startsWith('AAPLon') ? '1200' : '850000', decimals: a.startsWith('X') ? 8 : a.startsWith('EP') ? 6 : 9, image_url: 'missing.png' } })) })
  }
  if (p === '/simple/supported_vs_currencies') return send(res, ['btc', 'usd', 'eur', 'gbp', 'ngn', 'php', 'inr', 'xau'])
  if (p === '/simple/price') {
    const vs = u.searchParams.get('vs_currencies').split(','); const out = {}
    for (const id of u.searchParams.get('ids').split(',')) { const c = coins.find((x) => x.id === id); if (!c) continue; out[id] = {}; for (const v of vs) { const f = v === 'ngn' ? ngn : v === 'eur' ? 0.92 : 1; out[id][v] = c.p * f; out[id][`${v}_24h_change`] = (c.p % 5) - 2 } }
    return send(res, out)
  }
  if (/\/coins\/[^/]+\/market_chart/.test(p)) {
    const c = coins.find((x) => p.includes(x.id)) ?? coins[0]; const now = Date.now(); const f = u.searchParams.get('vs_currency') === 'ngn' ? ngn : 1
    return send(res, { prices: Array.from({ length: 200 }, (_, i) => [now - (200 - i) * 864e5 * 1.8, c.p * f * (0.7 + 0.3 * i / 200 + 0.05 * Math.sin(i / 6))]) })
  }
  if (/^\/coins\/[^/]+$/.test(p)) { const c = coins.find((x) => p.endsWith(x.id)) ?? coins[0]; return send(res, { name: c.name, symbol: c.symbol, description: { en: `<p>${c.name} is a tracker token issued on Solana that follows the price of the underlying asset. It can be held and traded at any time.</p> More text.` }, image: { large: img(c.c) } }) }
  res.writeHead(404); res.end('{}')
}).listen(4010, () => console.log('mock coingecko on :4010'))
