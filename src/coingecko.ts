import { ENV, isPro } from './config.js'

/**
 * Thin Coingecko API client: key in a header (never in the URL or the browser),
 * small in-memory cache, one retry on 429/5xx.
 */

const cache = new Map<string, { at: number; data: unknown }>()

export class CgError extends Error {
  constructor(public status: number, msg: string) {
    super(msg)
  }
}

export async function cg<T = any>(path: string, params: Record<string, string | number | boolean | undefined> = {}, ttlSec = 60): Promise<T> {
  const q = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') q.set(k, String(v))
  const url = `${ENV.CG_BASE}${path}${q.size ? `?${q}` : ''}`
  const hit = cache.get(url)
  if (hit && Date.now() - hit.at < ttlSec * 1000) return hit.data as T

  const headers: Record<string, string> = { accept: 'application/json', 'user-agent': 'slice-gifts/1.0' }
  if (ENV.CG_KEY) headers[isPro() ? 'x-cg-pro-api-key' : 'x-cg-demo-api-key'] = ENV.CG_KEY

  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await fetch(url, { headers, signal: AbortSignal.timeout(20_000) }).catch((e) => {
      throw new CgError(0, `Coingecko unreachable: ${(e as Error).message}`)
    })
    if (r.ok) {
      const data = (await r.json()) as T
      cache.set(url, { at: Date.now(), data })
      if (cache.size > 2000) cache.delete(cache.keys().next().value!)
      return data
    }
    if ((r.status === 429 || r.status >= 500) && attempt < 2) {
      await new Promise((res) => setTimeout(res, 1200 * (attempt + 1)))
      continue
    }
    const body = await r.text().catch(() => '')
    throw new CgError(r.status, `Coingecko ${r.status} on ${path}: ${body.slice(0, 200)}`)
  }
  throw new CgError(0, 'unreachable')
}

/** Strip HTML and keep the first couple of sentences of a Coingecko description. */
export function shortBlurb(html: string, maxChars = 260): string {
  const text = String(html ?? '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&[a-z]+;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!text) return ''
  const sentences = text.match(/[^.!?]+[.!?]+/g) ?? [text]
  let out = ''
  for (const s of sentences) {
    if ((out + s).length > maxChars && out) break
    out += s
  }
  return out.trim().slice(0, maxChars)
}
