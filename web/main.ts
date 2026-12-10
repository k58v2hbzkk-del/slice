import { Buffer } from 'buffer'
;(globalThis as any).Buffer = Buffer
import { Keypair, PublicKey } from '@solana/web3.js'
import { getAssociatedTokenAddressSync } from '@solana/spl-token'
import {
  ComputeBudgetProgram, FEE_LAMPORTS, buildTx, claimIx, fromBaseUnits, giftLink, isEmpty, newGiftKey, parseGiftHash, prepTokenGiftIx, toBaseUnits, wrapSolIx,
  type Meta, type Net,
} from './gift'
import { account, blockhash, confirm, explorer, jupIx, lookupTables, provider, readGift, rpc, sendTx, tokenProgramOf, openInPhantom } from './chain'

// ---------------- types & state ----------------
interface Gift {
  id: string; kind: 'stock' | 'gold' | 'crypto' | 'cash'; name: string; fullName: string; symbol: string; mint: string
  decimals: number; image: string; priceUsd: number; change24h: number | null; liquidityUsd: number | null; issuer?: string
}
const SOL_MINT = 'So11111111111111111111111111111111111111112'
const $ = <T extends HTMLElement = HTMLElement>(s: string, r: ParentNode = document) => r.querySelector(s) as T
const app = $('#app')
const store = {
  get net(): Net { return (localStorage.getItem('slice.net') as Net) || 'mainnet' },
  set net(n: Net) { localStorage.setItem('slice.net', n) },
  get cur(): string { return localStorage.getItem('slice.cur') || 'usd' },
  set cur(c: string) { localStorage.setItem('slice.cur', c) },
  get mine(): { link: string; meta: Meta }[] { try { return JSON.parse(localStorage.getItem('slice.mine') || '[]') } catch { return [] } },
  addMine(x: { link: string; meta: Meta }) { try { localStorage.setItem('slice.mine', JSON.stringify([x, ...this.mine].slice(0, 100))) } catch { /* private mode */ } },
}
let shelf: Gift[] = []
let fiats: string[] = ['usd', 'eur', 'gbp', 'ngn', 'php', 'inr']

const THEMES: Record<string, { label: string; emoji: string; bg: string; ribbon: string }> = {
  christmas: { label: 'Christmas', emoji: '🎄', bg: '#1F4D3A', ribbon: '#E2483D' },
  birthday: { label: 'Birthday', emoji: '🎂', bg: '#E8553B', ribbon: '#FFD36E' },
  thanks: { label: 'Thank you', emoji: '🙏', bg: '#2B2B2B', ribbon: '#E9C46A' },
  love: { label: 'Love', emoji: '❤️', bg: '#B23A48', ribbon: '#FFE3E3' },
  congrats: { label: 'Congrats', emoji: '🎉', bg: '#6A4C93', ribbon: '#FFCA3A' },
  justbecause: { label: 'Just because', emoji: '✨', bg: '#D98E04', ribbon: '#FFF4D6' },
}

// ---------------- helpers ----------------
function guessCurrency(): string {
  const region = (navigator.language.split('-')[1] || '').toUpperCase()
  const map: Record<string, string> = {
    NG: 'ngn', PH: 'php', IN: 'inr', GB: 'gbp', US: 'usd', BR: 'brl', ID: 'idr', VN: 'vnd', CA: 'cad', AU: 'aud', MY: 'myr', JP: 'jpy', KR: 'krw',
    TR: 'try', ZA: 'zar', MX: 'mxn', AE: 'aed', SG: 'sgd', CH: 'chf', PK: 'pkr', TH: 'thb', KE: 'kes', GH: 'ghs', AR: 'ars', CL: 'clp', CO: 'cop',
    DE: 'eur', FR: 'eur', ES: 'eur', IT: 'eur', NL: 'eur', PT: 'eur', IE: 'eur', BE: 'eur', AT: 'eur', FI: 'eur', GR: 'eur',
  }
  return map[region] || 'usd'
}
const money = (v: number, cur = store.cur) => {
  try {
    const big = Math.abs(v) >= 100
    return new Intl.NumberFormat(undefined, { style: 'currency', currency: cur.toUpperCase(), maximumFractionDigits: big ? 0 : 2 }).format(v)
  } catch { return `${v.toFixed(2)} ${cur.toUpperCase()}` }
}
const pct = (v: number) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}%`
const esc = (s: string) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))
const kindLine = (g: Pick<Gift, 'kind' | 'name' | 'issuer'>) =>
  g.kind === 'stock' ? `${g.name} stock token${g.issuer ? ` · ${g.issuer}` : ''}` : g.kind === 'gold' ? 'Tokenized gold' : g.kind === 'cash' ? 'Digital US dollars (USDC)' : `${g.name} · crypto`
const ATTR = `<a class="attr" href="https://www.coingecko.com/en/api" target="_blank" rel="noopener">Data by Coingecko API</a>`

async function getJSON<T = any>(url: string): Promise<T> {
  const r = await fetch(url)
  const j = await r.json()
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`)
  return j
}
async function prices(ids: string[], cur = store.cur): Promise<Record<string, Record<string, number>>> {
  if (!ids.length) return {}
  return (await getJSON(`/api/prices?ids=${ids.join(',')}&vs=${cur}`)).prices
}
function toast(msg: string, bad = false) {
  const t = document.createElement('div')
  t.className = `toast ${bad ? 'bad' : ''}`
  t.textContent = msg
  document.body.append(t)
  setTimeout(() => t.remove(), 4200)
}
function go(path: string) {
  history.pushState(null, '', path)
  route()
}
window.addEventListener('popstate', () => route())
document.addEventListener('click', (e) => {
  const a = (e.target as HTMLElement).closest('a[data-go]') as HTMLAnchorElement | null
  if (a) { e.preventDefault(); go(a.getAttribute('href')!) }
})

function shell(inner: string, opts: { bare?: boolean; wide?: boolean } = {}) {
  const net = store.net
  app.innerHTML = `
  ${opts.bare ? '' : `<header class="top">
    <a href="/" data-go class="logo"><span class="slice-mark"></span>Slice</a>
    <div class="top-r">
      <select id="cur" aria-label="Currency">${fiats.map((f) => `<option value="${f}" ${f === store.cur ? 'selected' : ''}>${f.toUpperCase()}</option>`).join('')}</select>
      <a href="/mine" data-go class="pill">My gifts</a>
    </div>
  </header>
  ${net === 'devnet' ? `<div class="testbar">Test mode: free test SOL, nothing real moves. <button id="faucet">Get free test SOL</button> <button id="realmode">Switch to real gifts</button></div>` : ''}`}
  <main class="${opts.wide ? 'wide' : ''}">${inner}</main>
  <footer>${ATTR} · Built on Solana${location.pathname.startsWith('/g') ? '' : ` · <button class="linkish" id="modeflip">${net === 'devnet' ? 'Real gifts' : 'Try free (test mode)'}</button>`}</footer>`
  $('#cur')?.addEventListener('change', (e) => { store.cur = (e.target as HTMLSelectElement).value; route() })
  $('#realmode')?.addEventListener('click', () => { store.net = 'mainnet'; route() })
  $('#faucet')?.addEventListener('click', () => faucet())
  $('#modeflip')?.addEventListener('click', () => { store.net = store.net === 'devnet' ? 'mainnet' : 'devnet'; route() })
}

// ---------------- home ----------------
async function home() {
  const steps = [
    ['01', 'Pick a slice', 'Apple, gold, Bitcoin and more, priced live in your own money.'],
    ['02', 'Wrap it', 'Add their name, a note and a card for the moment.'],
    ['03', 'Send the link', 'Drop it in WhatsApp, X or Telegram. No account needed.'],
    ['04', 'They unwrap it', 'One tap and it is theirs to keep. No bank, no broker, any country.'],
  ]
  shell(`
  <section class="stage" id="stage">
    <div class="pin">
      <canvas id="gl" aria-hidden="true"></canvas>
      <div class="hero">
        <p class="eyebrow">Gifts that grow · on Solana</p>
        <h1>Give a slice<br>of <span class="rot" id="rot">Apple</span>.</h1>
        <a href="#shelf" class="btn" id="go">Send a gift</a>
      </div>
      <div class="steps">${steps.map(([n, t, d], i) => `<div class="step ${i ? '' : 'on'}" data-i="${i}"><b>${n}</b><div><h3>${t}</h3><p>${d}</p></div></div>`).join('')}</div>
      <div class="hint">Scroll</div>
    </div>
  </section>
  <section class="shelfwrap">
    <div class="shead"><h2>Pick a slice</h2><p>Live prices · ${ATTR}</p></div>
    <div class="shelf" id="shelf">${'<div class="card sk"></div>'.repeat(6)}</div>
  </section>`, { wide: true })
  const words = ['Apple', 'gold', 'Tesla', 'Bitcoin', 'Nvidia']
  let i = 0
  const rot = $('#rot')
  const timer = setInterval(() => {
    if (!document.body.contains(rot)) return clearInterval(timer)
    rot.classList.add('out')
    setTimeout(() => { rot.textContent = words[++i % words.length]; rot.classList.remove('out') }, 220)
  }, 2000)
  $('#go').addEventListener('click', (e) => { e.preventDefault(); $('#shelf').scrollIntoView({ behavior: 'smooth' }) })
  const stepEls = Array.from(app.querySelectorAll<HTMLElement>('.step'))
  try {
    const { mountStage } = await import('./stage')
    mountStage($('#stage'), $('#gl') as HTMLCanvasElement, (n) => {
      stepEls.forEach((el, j) => el.classList.toggle('on', j === n))
      $('#stage').classList.toggle('moved', n > 0)
    })
  } catch {
    $('#stage').classList.add('nogl')
  }
  await renderShelf()
}

async function loadShelf() {
  if (shelf.length) return shelf
  const r = await getJSON<{ gifts: Gift[]; error: string | null }>('/api/shelf')
  shelf = r.gifts
  if (!shelf.length) throw new Error(r.error || 'Gift shelf is loading, try again in a moment')
  return shelf
}

async function renderShelf() {
  const el = $('#shelf')
  try {
    const gifts = await loadShelf()
    const p = await prices(gifts.map((g) => g.id))
    const devnet = store.net === 'devnet'
    el.innerHTML = gifts.map((g) => {
      const price = p[g.id]?.[store.cur]
      const ch = p[g.id]?.[`${store.cur}_24h_change`] ?? g.change24h
      const off = devnet && g.id !== 'solana'
      return `<a class="card ${off ? 'off' : ''}" href="/send?gift=${g.id}" ${off ? '' : 'data-go'}>
        <img src="${esc(g.image)}" alt="" loading="lazy">
        <div class="nm">${esc(g.name)}</div>
        <div class="kd">${esc(kindLine(g))}</div>
        <div class="pr">${price ? money(price) : '…'} ${ch != null ? `<em class="${ch >= 0 ? 'up' : 'dn'}">${pct(ch)}</em>` : ''}</div>
        ${off ? '<div class="lock">Real gifts only</div>' : ''}
      </a>`
    }).join('')
  } catch (e) {
    el.innerHTML = `<p class="err">${esc((e as Error).message)}</p>`
  }
}

// ---------------- send ----------------
async function sendPage() {
  const id = new URLSearchParams(location.search).get('gift') || 'solana'
  shell(`<div class="loading">Loading…</div>`)
  let g: Gift | undefined
  try { g = (await loadShelf()).find((x) => x.id === id) } catch (e) { return shell(`<p class="err">${esc((e as Error).message)}</p>`) }
  if (!g) return go('/')
  if (store.net === 'devnet' && g.id !== 'solana') { toast('Test mode sends test SOL only'); return go('/send?gift=solana') }
  const p = (await prices([g.id, 'solana']).catch(() => ({}))) as Record<string, Record<string, number>>
  const unit = p[g.id]?.[store.cur] ?? 0
  const solUnit = p.solana?.[store.cur] ?? 0
  const usdPerCur = (p[g.id]?.usd ?? g.priceUsd) / (unit || 1)
  const presets = [5, 10, 25, 50].map((usd) => niceRound(usd / usdPerCur))
  let theme = 'christmas'

  shell(`
  <a href="/" data-go class="back">← All gifts</a>
  <section class="send">
    <div class="sendhead"><img src="${esc(g.image)}" alt=""><div><h2>Send a slice of ${esc(g.name)}</h2><p>${esc(kindLine(g))} · ${unit ? `${money(unit)} each` : ''}</p></div></div>
    <label class="lbl">How much? (${store.cur.toUpperCase()})</label>
    <input id="amt" class="amt" inputmode="decimal" value="${presets[1]}" autocomplete="off">
    <div class="chips">${presets.map((v) => `<button class="chip" data-v="${v}">${money(v)}</button>`).join('')}</div>
    <div class="row2">
      <div><label class="lbl">To</label><input id="to" placeholder="Their name" maxlength="40"></div>
      <div><label class="lbl">From</label><input id="from" placeholder="Your name" maxlength="40"></div>
    </div>
    <label class="lbl">Note</label>
    <textarea id="msg" rows="2" maxlength="160" placeholder="Merry Christmas! Hold this one for a while 🎄"></textarea>
    <label class="lbl">Card</label>
    <div class="themes">${Object.entries(THEMES).map(([k, t]) => `<button class="theme ${k === theme ? 'on' : ''}" data-t="${k}" style="--bg:${t.bg};--rb:${t.ribbon}">${t.emoji}<span>${t.label}</span></button>`).join('')}</div>
    <div class="preview" id="preview"></div>
    <button id="wrap" class="cta">Wrap it 🎁</button>
    <p class="fine">You pay in SOL from your wallet${g.mint === 'native' ? '' : ` and it is swapped to ${esc(g.name)} on the way`}. ${g.mint === 'native' ? 'A tiny network fee (≈ 0.000005 SOL)' : 'A small network fee (≈ 0.0035 SOL)'} rides along so your friend can claim for free. ${ATTR}</p>
  </section>`)

  const amt = $<HTMLInputElement>('#amt')
  const renderPreview = () => {
    const t = THEMES[theme]
    const v = parseFloat(amt.value.replace(/,/g, '')) || 0
    $('#preview').innerHTML = `<div class="giftcard" style="--bg:${t.bg};--rb:${t.ribbon}"><div class="gc-e">${t.emoji}</div>
      <div class="gc-to">${esc($<HTMLInputElement>('#to').value || 'Friend')}</div>
      <div class="gc-v">${money(v)} of ${esc(g!.name)}</div>
      <div class="gc-m">${esc($<HTMLTextAreaElement>('#msg').value || '')}</div>
      <div class="gc-f">from ${esc($<HTMLInputElement>('#from').value || 'you')}</div></div>`
  }
  app.querySelectorAll<HTMLButtonElement>('.chip').forEach((b) => b.addEventListener('click', () => { amt.value = b.dataset.v!; renderPreview() }))
  app.querySelectorAll<HTMLButtonElement>('.theme').forEach((b) => b.addEventListener('click', () => {
    theme = b.dataset.t!
    app.querySelectorAll('.theme').forEach((x) => x.classList.toggle('on', x === b))
    renderPreview()
  }))
  ;['#amt', '#to', '#from', '#msg'].forEach((s) => $(s).addEventListener('input', renderPreview))
  renderPreview()

  $('#wrap').addEventListener('click', async () => {
    const fiat = parseFloat(amt.value.replace(/,/g, ''))
    if (!(fiat > 0)) return toast('Enter an amount', true)
    const wallet = provider()
    if (!wallet) return walletHelp()
    const btn = $<HTMLButtonElement>('#wrap')
    btn.disabled = true
    try {
      btn.textContent = 'Connecting wallet…'
      const { publicKey: sender } = await wallet.connect()
      const net = store.net
      const fresh = await prices([g!.id, 'solana'])
      const unitNow = fresh[g!.id]?.[store.cur] ?? unit
      const solNow = fresh.solana?.[store.cur] ?? solUnit
      const { seed, kp } = newGiftKey()
      const gift = kp.publicKey
      let amtRaw: bigint
      let sig: string

      if (g!.mint === 'native') {
        amtRaw = toBaseUnits(fiat, unitNow, 9)
        btn.textContent = 'Approve in your wallet…'
        const tx = buildTx(sender, wrapSolIx(sender, gift, amtRaw), await blockhash(net))
        sig = await sendTx(net, await wallet.signTransaction(tx))
      } else {
        const mint = new PublicKey(g!.mint)
        const program = await tokenProgramOf(net, mint)
        const lamportsIn = toBaseUnits(fiat, solNow, 9)
        btn.textContent = 'Finding the best price…'
        const quote = await getJSON(`/api/jup/quote?inputMint=${SOL_MINT}&outputMint=${mint.toBase58()}&amount=${lamportsIn}&slippageBps=100`)
        if (!quote.outAmount) throw new Error(quote.error || 'No route to buy this gift right now')
        const { ixs: prep, giftAta } = prepTokenGiftIx(sender, gift, mint, program)
        const si = await fetch('/api/jup/swap-instructions', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ quoteResponse: quote, userPublicKey: sender.toBase58(), destinationTokenAccount: giftAta.toBase58(), wrapAndUnwrapSol: true, dynamicComputeUnitLimit: true, prioritizationFeeLamports: { priorityLevelWithMaxLamports: { maxLamports: 200_000, priorityLevel: 'medium' } } }),
        }).then((r) => r.json())
        if (si.error || !si.swapInstruction) throw new Error(si.error || 'Could not prepare the swap')
        const ixs = [
          ...(si.computeBudgetInstructions ?? []).map(jupIx),
          ...prep,
          ...(si.setupInstructions ?? []).map(jupIx),
          jupIx(si.swapInstruction),
          ...(si.cleanupInstruction ? [jupIx(si.cleanupInstruction)] : []),
        ]
        if (!si.computeBudgetInstructions?.length) ixs.unshift(ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }))
        const luts = await lookupTables(net, si.addressLookupTableAddresses ?? [])
        btn.textContent = 'Approve in your wallet…'
        const tx = buildTx(sender, ixs, await blockhash(net), luts)
        sig = await sendTx(net, await wallet.signTransaction(tx))
        amtRaw = BigInt(quote.outAmount)
      }
      btn.textContent = 'Wrapping…'
      await confirm(net, sig)
      if (g!.mint !== 'native') {
        const st = await readGift(net, gift, g!.decimals)
        if (st.token?.amount) amtRaw = st.token.amount
      }
      const meta: Meta = {
        v: 1, net, id: g!.id, name: g!.name, sym: g!.symbol, kind: g!.kind, mint: g!.mint, dec: g!.decimals, amt: amtRaw.toString(),
        fiat, cur: store.cur, to: $<HTMLInputElement>('#to').value.trim(), from: $<HTMLInputElement>('#from').value.trim(),
        msg: $<HTMLTextAreaElement>('#msg').value.trim(), theme, ts: Math.floor(Date.now() / 1000),
      }
      const link = giftLink(location.origin, seed, meta)
      store.addMine({ link, meta })
      wrapped(link, meta, sig)
    } catch (e) {
      toast((e as Error).message.split('\n')[0], true)
      btn.disabled = false
      btn.textContent = 'Wrap it 🎁'
    }
  })
}

function niceRound(v: number): number {
  if (v <= 0) return 0
  const mag = 10 ** Math.floor(Math.log10(v))
  const steps = [1, 2, 2.5, 5, 10]
  return steps.map((s) => s * mag).reduce((a, b) => (Math.abs(b - v) < Math.abs(a - v) ? b : a))
}

function walletHelp() {
  const mobile = /iphone|ipad|android/i.test(navigator.userAgent)
  const box = document.createElement('div')
  box.className = 'sheet'
  box.innerHTML = `<div class="sheet-in"><h3>Connect a Solana wallet</h3>
    <p>To send a gift you need a Solana wallet such as Phantom.</p>
    ${mobile ? `<a class="cta" href="${openInPhantom()}">Open Slice in Phantom</a>` : `<a class="cta" href="https://phantom.com/download" target="_blank" rel="noopener">Get Phantom</a>`}
    <button class="linkish" id="closesheet">Not now</button></div>`
  document.body.append(box)
  $('#closesheet', box).addEventListener('click', () => box.remove())
}

function wrapped(link: string, meta: Meta, sig: string) {
  const t = THEMES[meta.theme] ?? THEMES.christmas
  const text = `${meta.to ? `${meta.to}, ` : ''}I sent you a gift 🎁 Open it here:`
  shell(`<section class="done">
    <div class="giftcard big" style="--bg:${t.bg};--rb:${t.ribbon}"><div class="gc-e">${t.emoji}</div><div class="gc-v">${money(meta.fiat, meta.cur)} of ${esc(meta.name)}</div><div class="gc-f">is wrapped and ready</div></div>
    <h2>Your gift is wrapped.</h2>
    <p>Send this link to ${esc(meta.to || 'them')}. <b>Anyone with the link can open the gift</b>, so share it only with them.</p>
    <div class="linkbox"><input readonly value="${esc(link)}" id="lk"><button id="copy">Copy</button></div>
    <div class="share">
      <a class="sh wa" target="_blank" rel="noopener" href="https://wa.me/?text=${encodeURIComponent(`${text} ${link}`)}">WhatsApp</a>
      <a class="sh tg" target="_blank" rel="noopener" href="https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(text)}">Telegram</a>
      <button class="sh" id="native">More…</button>
    </div>
    <p class="fine">Saved in <a href="/mine" data-go>My gifts</a> on this device. <a href="${explorer(meta.net, sig)}" target="_blank" rel="noopener">View on Solana</a></p>
  </section>`)
  $('#copy').addEventListener('click', async () => { await navigator.clipboard.writeText(link).catch(() => {}); toast('Link copied') })
  $('#native').addEventListener('click', () => (navigator as any).share?.({ title: 'A gift for you', text, url: link }).catch(() => {}) ?? toast('Copy the link instead'))
  confetti()
}

// ---------------- gift (receiver) ----------------
async function giftPage() {
  const parsed = parseGiftHash(location.hash)
  if (!parsed) return shell(`<section class="center"><h2>This gift link looks incomplete.</h2><p>Ask the sender to copy the whole link again.</p></section>`)
  const { kp, meta } = parsed
  const t = THEMES[meta.theme] ?? THEMES.christmas
  const cur = meta.cur
  shell(`<section class="unwrap" style="--bg:${t.bg};--rb:${t.ribbon}">
    <p class="hi">${meta.to ? `${esc(meta.to)}, ` : ''}${esc(meta.from || 'someone')} sent you a gift</p>
    <button class="box" id="box" aria-label="Open the gift"><span class="lid"></span><span class="body"></span><span class="ribbon"></span><span class="tap">Tap to open</span></button>
    <div id="inside" class="inside" hidden></div>
  </section>`, { bare: false })

  const state = readGift(meta.net, kp.publicKey, meta.dec).catch(() => null)
  const live = prices([meta.id], cur).catch(() => ({} as Record<string, Record<string, number>>))
  const about = getJSON(`/api/about?id=${meta.id}`).catch(() => null)
  const chart = getJSON(`/api/chart?id=${meta.id}&vs=${cur}&days=365`).catch(() => null)

  $('#box').addEventListener('click', async () => {
    $('#box').classList.add('open')
    setTimeout(() => $('#box').remove(), 700)
    confetti()
    const [st, p, ab, ch] = await Promise.all([state, live, about, chart])
    const qty = fromBaseUnits(meta.amt, meta.dec)
    const unit = (p as any)[meta.id]?.[cur]
    const now = unit ? qty * unit : null
    const growth = now != null ? ((now - meta.fiat) / meta.fiat) * 100 : null
    const empty = st ? isEmpty(st) : false
    const inside = $('#inside')
    inside.hidden = false
    inside.innerHTML = `
      <div class="giftcard big" style="--bg:${t.bg};--rb:${t.ribbon}"><div class="gc-e">${t.emoji}</div>
        <div class="gc-v">${money(meta.fiat, cur)} of ${esc(meta.name)}</div>
        ${meta.msg ? `<div class="gc-m">“${esc(meta.msg)}”</div>` : ''}
        <div class="gc-f">from ${esc(meta.from || 'a friend')}</div></div>
      <div class="facts">
        <div><span>You got</span><b>${qty.toLocaleString(undefined, { maximumFractionDigits: 6 })} ${esc(meta.sym)}</b></div>
        <div><span>Worth today</span><b>${now != null ? money(now, cur) : '…'} ${growth != null ? `<em class="${growth >= 0 ? 'up' : 'dn'}">${pct(growth)}</em>` : ''}</b></div>
      </div>
      ${ch?.prices?.length ? `<div class="chart"><div class="ct">${esc(meta.name)}, last 12 months</div>${spark(ch.prices)}</div>` : ''}
      <details class="what" ${meta.kind === 'stock' || meta.kind === 'gold' ? 'open' : ''}><summary>What is this?</summary>
        <p>${explain(meta)}</p>${ab?.about ? `<p class="dim">${esc(ab.about)}</p>` : ''}</details>
      <div id="claim">${empty ? `<div class="claimed">This gift has already been claimed. 🎉</div>` : claimBox()}</div>
      ${ATTR}`
    if (!empty && st) wireClaim(kp, meta, st)
  })
}

function explain(m: Meta): string {
  if (m.kind === 'stock') return `This is a token on Solana that tracks ${esc(m.name)} stock. Its price follows the real share, you can hold it as long as you like, and you can sell it any time, even on weekends.`
  if (m.kind === 'gold') return 'This is a token on Solana backed by real gold. Its price follows the price of gold, and you can hold or sell it any time.'
  if (m.kind === 'cash') return 'This is USDC, a digital US dollar on Solana. It stays worth about one dollar each.'
  return `This is ${esc(m.name)}, a cryptocurrency. Its price can go up and down a lot.`
}

function claimBox() {
  const has = !!provider()
  return `<h3>Keep it</h3>
    <p class="dim">Move it into your own wallet. It's free: the gift pays its own fee.</p>
    ${has ? `<button class="cta" id="cwallet">Connect my wallet and claim</button><div class="or">or</div>` : ''}
    <input id="addr" placeholder="Paste your Solana address" autocomplete="off" spellcheck="false">
    <button class="cta ${has ? 'ghost' : ''}" id="caddr">Claim to this address</button>
    <details class="nowallet"><summary>I don't have a wallet</summary>
      <p>Get the free Phantom app, create a wallet, copy your Solana address and paste it above. Until then, <b>keep this link safe</b>: it holds your gift.</p>
      <a href="https://phantom.com/download" target="_blank" rel="noopener" class="pill">Get Phantom</a></details>`
}

function wireClaim(kp: Keypair, meta: Meta, _st: Awaited<ReturnType<typeof readGift>>) {
  const go2 = async (to: PublicKey) => {
    const btns = app.querySelectorAll<HTMLButtonElement>('#claim button')
    btns.forEach((b) => (b.disabled = true))
    try {
      const st = await readGift(meta.net, kp.publicKey, meta.dec)
      if (isEmpty(st)) throw new Error('This gift has already been claimed')
      let exists = true
      if (st.token) {
        const toAta = getAssociatedTokenAddressSync(st.token.mint, to, true, st.token.program)
        exists = !!(await account(meta.net, toAta))
      }
      let sig: string
      try {
        sig = await sendTx(meta.net, signed(kp, claimIx(kp.publicKey, to, st, exists, true), await blockhash(meta.net)))
      } catch {
        // some token types cannot close their account; move the tokens and leave the account
        sig = await sendTx(meta.net, signed(kp, claimIx(kp.publicKey, to, st, exists, false), await blockhash(meta.net)))
      }
      $('#claim').innerHTML = `<div class="claimed">Claiming…</div>`
      await confirm(meta.net, sig)
      $('#claim').innerHTML = `<div class="claimed">It's yours. 🎉<br><a href="${explorer(meta.net, sig)}" target="_blank" rel="noopener">See it on Solana</a></div>`
      confetti()
    } catch (e) {
      toast((e as Error).message.split('\n')[0], true)
      btns.forEach((b) => (b.disabled = false))
    }
  }
  $('#cwallet')?.addEventListener('click', async () => {
    try { const { publicKey } = await provider()!.connect(); go2(publicKey) } catch (e) { toast((e as Error).message, true) }
  })
  $('#caddr')?.addEventListener('click', () => {
    const v = $<HTMLInputElement>('#addr').value.trim()
    try { const pk = new PublicKey(v); if (!PublicKey.isOnCurve(pk.toBytes())) throw 0; go2(pk) } catch { toast('That does not look like a Solana wallet address', true) }
  })
}

function signed(kp: Keypair, ixs: any[], bh: string) {
  const tx = buildTx(kp.publicKey, ixs, bh)
  tx.sign([kp])
  return tx
}

function spark(points: [number, number][]): string {
  const w = 320, h = 90
  const ys = points.map((p) => p[1])
  const min = Math.min(...ys), max = Math.max(...ys)
  const step = Math.max(1, Math.floor(points.length / 120))
  const pts = points.filter((_, i) => i % step === 0).map((p, i, a) => `${((i / (a.length - 1)) * w).toFixed(1)},${(h - ((p[1] - min) / (max - min || 1)) * (h - 8) - 4).toFixed(1)}`)
  const up = ys[ys.length - 1] >= ys[0]
  return `<svg viewBox="0 0 ${w} ${h}" class="spark ${up ? 'up' : 'dn'}" preserveAspectRatio="none"><polyline points="${pts.join(' ')}"/></svg>`
}

// ---------------- my gifts ----------------
async function minePage() {
  const mine = store.mine
  shell(`<a href="/" data-go class="back">← Home</a><h2 class="ph">Gifts you sent</h2><div id="list">${mine.length ? '' : '<p class="dim">No gifts yet on this device. <a href="/" data-go>Send your first one</a>.</p>'}</div>`)
  if (!mine.length) return
  const byCur = new Map<string, string[]>()
  for (const m of mine) byCur.set(m.meta.cur, [...(byCur.get(m.meta.cur) ?? []), m.meta.id])
  const priceMap: Record<string, Record<string, Record<string, number>>> = {}
  await Promise.all([...byCur].map(async ([c, ids]) => { priceMap[c] = await prices([...new Set(ids)], c).catch(() => ({})) }))
  $('#list').innerHTML = mine.map((m, i) => {
    const unit = priceMap[m.meta.cur]?.[m.meta.id]?.[m.meta.cur]
    const now = unit ? fromBaseUnits(m.meta.amt, m.meta.dec) * unit : null
    const g = now != null ? ((now - m.meta.fiat) / m.meta.fiat) * 100 : null
    const t = THEMES[m.meta.theme] ?? THEMES.christmas
    return `<div class="mine" style="--bg:${t.bg}"><div class="me">${t.emoji}</div><div class="mi">
      <b>${money(m.meta.fiat, m.meta.cur)} of ${esc(m.meta.name)}</b> to ${esc(m.meta.to || 'someone')}
      <div class="dim">${new Date(m.meta.ts * 1000).toLocaleDateString()} · ${m.meta.net === 'devnet' ? 'test' : 'real'} · <span id="st${i}">checking…</span></div>
      ${now != null ? `<div>Worth ${money(now, m.meta.cur)} now <em class="${(g ?? 0) >= 0 ? 'up' : 'dn'}">${pct(g!)}</em></div>` : ''}
      </div><button class="pill" data-copy="${i}">Copy link</button></div>`
  }).join('') + ATTR
  app.querySelectorAll<HTMLButtonElement>('[data-copy]').forEach((b) => b.addEventListener('click', async () => { await navigator.clipboard.writeText(mine[+b.dataset.copy!].link).catch(() => {}); toast('Link copied') }))
  mine.forEach(async (m, i) => {
    const p = parseGiftHash(new URL(m.link).hash)
    if (!p) return
    const st = await readGift(m.meta.net, p.kp.publicKey, m.meta.dec).catch(() => null)
    const el = $(`#st${i}`)
    if (el) el.textContent = st ? (isEmpty(st) ? 'opened ✓' : 'not opened yet') : '—'
  })
}

// ---------------- confetti ----------------
function confetti() {
  const c = document.createElement('canvas')
  c.className = 'confetti'
  c.width = innerWidth; c.height = innerHeight
  document.body.append(c)
  const ctx = c.getContext('2d')!
  const cols = ['#E8553B', '#FFD36E', '#1F4D3A', '#FFFFFF', '#E9C46A']
  const ps = Array.from({ length: 90 }, () => ({ x: innerWidth / 2, y: innerHeight / 3, vx: (Math.random() - 0.5) * 12, vy: Math.random() * -12 - 2, r: Math.random() * 6 + 3, c: cols[(Math.random() * cols.length) | 0], a: Math.random() * 6 }))
  let f = 0
  const tick = () => {
    ctx.clearRect(0, 0, c.width, c.height)
    for (const p of ps) { p.vy += 0.35; p.x += p.vx; p.y += p.vy; p.a += 0.2; ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.a); ctx.fillStyle = p.c; ctx.fillRect(-p.r / 2, -p.r / 2, p.r, p.r * 0.6); ctx.restore() }
    if (++f < 110) requestAnimationFrame(tick); else c.remove()
  }
  tick()
}

// ---------------- test-mode faucet ----------------
async function faucet() {
  const w = provider()
  if (!w) return walletHelp()
  try {
    const { publicKey } = await w.connect()
    await rpc('devnet', 'requestAirdrop', [publicKey.toBase58(), 1_000_000_000])
    toast('1 test SOL is on its way')
  } catch (e) { toast(`Faucet busy: ${(e as Error).message}`, true) }
}
;(window as any).sliceFaucet = faucet

// ---------------- router ----------------
async function route() {
  window.scrollTo(0, 0)
  const p = location.pathname
  if (p.startsWith('/g')) return giftPage()
  if (p.startsWith('/send')) return sendPage()
  if (p.startsWith('/mine')) return minePage()
  return home()
}

getJSON<{ fiats: string[] }>('/api/fiats').then((r) => { if (r.fiats?.length) fiats = r.fiats }).catch(() => {}).finally(route)
void FEE_LAMPORTS
