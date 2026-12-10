import {
  ComputeBudgetProgram,
  Keypair,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
  AddressLookupTableAccount,
} from '@solana/web3.js'
import {
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  createCloseAccountInstruction,
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
} from '@solana/spl-token'
import bs58 from 'bs58'

/**
 * A Slice is a fresh Solana keypair that holds the gift.
 * Its 32-byte seed travels in the URL fragment (#...), which browsers never send to any server,
 * so only the person holding the link can open the gift. Claiming moves everything out of it
 * to the receiver's address; the gift pays its own network fee, so the receiver needs no SOL.
 */

export const FEE_LAMPORTS = 5000 // one signature, no priority fee
export const RENT_MIN_SYSTEM = 890_880 // rent-exempt minimum for a 0-byte account
export const TOKEN_GIFT_SOL = 3_500_000 // 0.0035 SOL rides along with a token gift: it pays for the receiver's token account and the claim fee; the rest goes to the receiver

export type Net = 'mainnet' | 'devnet'

export interface Meta {
  v: 1
  net: Net
  id: string // Coingecko id of the asset
  name: string // "Apple"
  sym: string
  kind: string
  mint: string // 'native' or SPL mint
  dec: number
  amt: string // raw amount put in the gift (lamports or token base units)
  fiat: number // value when sent, in `cur`
  cur: string // e.g. "ngn"
  to: string
  from: string
  msg: string
  theme: string
  ts: number // unix seconds when wrapped
}

const b64u = {
  enc: (s: string) => btoa(unescape(encodeURIComponent(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''),
  dec: (s: string) => decodeURIComponent(escape(atob(s.replace(/-/g, '+').replace(/_/g, '/')))),
}

export function newGiftKey(): { seed: Uint8Array; kp: Keypair } {
  const seed = crypto.getRandomValues(new Uint8Array(32))
  return { seed, kp: Keypair.fromSeed(seed) }
}

export function giftLink(origin: string, seed: Uint8Array, meta: Meta): string {
  return `${origin}/g/#${bs58.encode(seed)}.${b64u.enc(JSON.stringify(meta))}`
}

export function parseGiftHash(hash: string): { kp: Keypair; seed: Uint8Array; meta: Meta } | null {
  const h = hash.replace(/^#/, '')
  const dot = h.indexOf('.')
  if (dot < 0) return null
  try {
    const seed = bs58.decode(h.slice(0, dot))
    if (seed.length !== 32) return null
    const meta = JSON.parse(b64u.dec(h.slice(dot + 1))) as Meta
    if (meta?.v !== 1) return null
    return { seed, kp: Keypair.fromSeed(seed), meta }
  } catch {
    return null
  }
}

/** Raw base units for a fiat amount at a given fiat price per whole token. */
export function toBaseUnits(fiat: number, pricePerToken: number, decimals: number): bigint {
  if (!(fiat > 0) || !(pricePerToken > 0)) return 0n
  const whole = fiat / pricePerToken
  // keep 9 significant digits of precision without float blowups
  const scaled = Math.floor(whole * 10 ** Math.min(decimals, 9))
  return BigInt(scaled) * 10n ** BigInt(Math.max(decimals - 9, 0))
}

export function fromBaseUnits(raw: string | bigint, decimals: number): number {
  return Number(BigInt(raw)) / 10 ** decimals
}

/** Instructions that wrap a SOL gift: move SOL into the gift address (plus the claim fee). */
export function wrapSolIx(sender: PublicKey, gift: PublicKey, lamports: bigint): TransactionInstruction[] {
  const total = lamports + BigInt(FEE_LAMPORTS)
  if (total < BigInt(RENT_MIN_SYSTEM)) throw new Error('Gift is too small: send at least about $1 worth of SOL')
  return [SystemProgram.transfer({ fromPubkey: sender, toPubkey: gift, lamports: total })]
}

/** Before a token gift is swapped into place: give the gift its claim fee and create its token account. */
export function prepTokenGiftIx(sender: PublicKey, gift: PublicKey, mint: PublicKey, tokenProgram: PublicKey): { ixs: TransactionInstruction[]; giftAta: PublicKey } {
  const giftAta = getAssociatedTokenAddressSync(mint, gift, false, tokenProgram)
  return {
    giftAta,
    ixs: [
      SystemProgram.transfer({ fromPubkey: sender, toPubkey: gift, lamports: TOKEN_GIFT_SOL }),
      createAssociatedTokenAccountIdempotentInstruction(sender, giftAta, gift, mint, tokenProgram),
    ],
  }
}

export interface GiftState {
  lamports: number
  token?: { ata: PublicKey; mint: PublicKey; program: PublicKey; amount: bigint; decimals: number; ataLamports: number }
}

export function isEmpty(s: GiftState): boolean {
  return s.lamports === 0 && (!s.token || s.token.amount === 0n)
}

/**
 * Everything out of the gift, to `to`, in one transaction the gift signs and pays for.
 * The gift account ends at exactly 0 lamports (an account may not keep a balance below rent-exempt).
 */
export function claimIx(gift: PublicKey, to: PublicKey, s: GiftState, recipientAtaExists: boolean, closeGiftAta = true): TransactionInstruction[] {
  const ixs: TransactionInstruction[] = []
  let sweep = BigInt(s.lamports) - BigInt(FEE_LAMPORTS)
  if (s.token && s.token.amount > 0n) {
    const t = s.token
    const toAta = getAssociatedTokenAddressSync(t.mint, to, true, t.program)
    if (!recipientAtaExists) {
      ixs.push(createAssociatedTokenAccountIdempotentInstruction(gift, toAta, to, t.mint, t.program))
      sweep -= BigInt(t.ataLamports) // same mint, same account size: same rent as the gift's own token account
    }
    ixs.push(createTransferCheckedInstruction(t.ata, t.mint, toAta, gift, t.amount, t.decimals, [], t.program))
    if (closeGiftAta) {
      ixs.push(createCloseAccountInstruction(t.ata, gift, gift, [], t.program))
      sweep += BigInt(t.ataLamports)
    }
  }
  if (sweep < 0n) throw new Error('This gift does not hold enough SOL to pay its own claim fee')
  // If the gift token account stays open we cannot empty the gift completely, so only sweep when closing.
  if (sweep > 0n && (closeGiftAta || !s.token)) ixs.push(SystemProgram.transfer({ fromPubkey: gift, toPubkey: to, lamports: sweep }))
  return ixs
}

export function buildTx(payer: PublicKey, ixs: TransactionInstruction[], blockhash: string, luts: AddressLookupTableAccount[] = []): VersionedTransaction {
  const msg = new TransactionMessage({ payerKey: payer, recentBlockhash: blockhash, instructions: ixs }).compileToV0Message(luts)
  return new VersionedTransaction(msg)
}

export { ComputeBudgetProgram, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID }
