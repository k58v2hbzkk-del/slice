import { AddressLookupTableAccount, PublicKey, TransactionInstruction, VersionedTransaction } from '@solana/web3.js'
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, unpackAccount } from '@solana/spl-token'
import type { GiftState, Net } from './gift'

/** Minimal JSON-RPC client through our server (/api/rpc), so the app works the same on any device. */
let reqId = 0
export async function rpc<T = any>(net: Net, method: string, params: unknown[] = []): Promise<T> {
  const r = await fetch(`/api/rpc?net=${net}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++reqId, method, params }),
  })
  const j = await r.json()
  if (j.error) throw new Error(j.error.message ?? JSON.stringify(j.error))
  return j.result as T
}

export const blockhash = async (net: Net) => (await rpc<{ value: { blockhash: string } }>(net, 'getLatestBlockhash', [{ commitment: 'confirmed' }])).value.blockhash

export const balance = async (net: Net, who: PublicKey) => (await rpc<{ value: number }>(net, 'getBalance', [who.toBase58(), { commitment: 'confirmed' }])).value

export async function account(net: Net, who: PublicKey): Promise<{ owner: PublicKey; lamports: number; data: Buffer } | null> {
  const r = await rpc<{ value: any }>(net, 'getAccountInfo', [who.toBase58(), { encoding: 'base64', commitment: 'confirmed' }])
  if (!r.value) return null
  return { owner: new PublicKey(r.value.owner), lamports: r.value.lamports, data: Buffer.from(r.value.data[0], 'base64') }
}

export async function tokenProgramOf(net: Net, mint: PublicKey): Promise<PublicKey> {
  const a = await account(net, mint)
  if (!a) throw new Error('Token not found on this network')
  if (a.owner.equals(TOKEN_2022_PROGRAM_ID)) return TOKEN_2022_PROGRAM_ID
  return TOKEN_PROGRAM_ID
}

/** What is inside a gift right now: SOL, plus the largest token balance (a gift holds one token). */
export async function readGift(net: Net, gift: PublicKey, decimalsHint = 0): Promise<GiftState> {
  const lamports = await balance(net, gift)
  let best: GiftState['token']
  for (const program of [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID]) {
    const r = await rpc<{ value: { pubkey: string; account: { data: [string, string]; lamports: number; owner: string } }[] }>(net, 'getTokenAccountsByOwner', [
      gift.toBase58(),
      { programId: program.toBase58() },
      { encoding: 'base64', commitment: 'confirmed' },
    ])
    for (const it of r.value ?? []) {
      const pk = new PublicKey(it.pubkey)
      const info = { data: Buffer.from(it.account.data[0], 'base64'), owner: program, lamports: it.account.lamports, executable: false, rentEpoch: 0 }
      const acc = unpackAccount(pk, info as any, program)
      if (!best || acc.amount > best.amount) {
        best = { ata: pk, mint: acc.mint, program, amount: acc.amount, decimals: decimalsHint, ataLamports: it.account.lamports }
      }
    }
  }
  return { lamports, token: best }
}

export async function sendTx(net: Net, tx: VersionedTransaction): Promise<string> {
  const raw = Buffer.from(tx.serialize()).toString('base64')
  const sim = await rpc<{ value: { err: unknown; logs: string[] | null } }>(net, 'simulateTransaction', [raw, { encoding: 'base64', commitment: 'confirmed', replaceRecentBlockhash: false, sigVerify: false }])
  if (sim.value.err) {
    const logs = (sim.value.logs ?? []).slice(-6).join('\n')
    throw new Error(`The network rejected this transaction (${JSON.stringify(sim.value.err)}).\n${logs}`)
  }
  return rpc<string>(net, 'sendTransaction', [raw, { encoding: 'base64', skipPreflight: true, maxRetries: 5 }])
}

export async function confirm(net: Net, sig: string, timeoutMs = 60_000): Promise<void> {
  const until = Date.now() + timeoutMs
  while (Date.now() < until) {
    const r = await rpc<{ value: ({ err: unknown; confirmationStatus?: string } | null)[] }>(net, 'getSignatureStatuses', [[sig], { searchTransactionHistory: false }])
    const s = r.value[0]
    if (s?.err) throw new Error(`Transaction failed: ${JSON.stringify(s.err)}`)
    if (s && (s.confirmationStatus === 'confirmed' || s.confirmationStatus === 'finalized')) return
    await new Promise((res) => setTimeout(res, 1200))
  }
  throw new Error('Still waiting for the network. Check again in a minute.')
}

export async function lookupTables(net: Net, addresses: string[]): Promise<AddressLookupTableAccount[]> {
  if (!addresses.length) return []
  const r = await rpc<{ value: ({ data: [string, string] } | null)[] }>(net, 'getMultipleAccounts', [addresses, { encoding: 'base64' }])
  return r.value
    .map((v, i) => (v ? new AddressLookupTableAccount({ key: new PublicKey(addresses[i]), state: AddressLookupTableAccount.deserialize(Buffer.from(v.data[0], 'base64')) }) : null))
    .filter((x): x is AddressLookupTableAccount => !!x)
}

export function jupIx(i: { programId: string; accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[]; data: string }): TransactionInstruction {
  return new TransactionInstruction({
    programId: new PublicKey(i.programId),
    keys: i.accounts.map((a) => ({ pubkey: new PublicKey(a.pubkey), isSigner: a.isSigner, isWritable: a.isWritable })),
    data: Buffer.from(i.data, 'base64'),
  })
}

export const explorer = (net: Net, sig: string) => `https://solscan.io/tx/${sig}${net === 'devnet' ? '?cluster=devnet' : ''}`

// ---- Phantom (and any wallet that injects window.solana) ----
type Provider = {
  publicKey?: PublicKey
  isPhantom?: boolean
  connect: () => Promise<{ publicKey: PublicKey }>
  signTransaction: (tx: VersionedTransaction) => Promise<VersionedTransaction>
}
export function provider(): Provider | null {
  const w = window as any
  return w.phantom?.solana ?? w.solflare ?? w.backpack ?? w.solana ?? null
}
export function openInPhantom(): string {
  return `https://phantom.app/ul/browse/${encodeURIComponent(location.href)}?ref=${encodeURIComponent(location.origin)}`
}
