import test from 'node:test'
import assert from 'node:assert/strict'
import { LiteSVM } from 'litesvm'
import { Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction } from '@solana/web3.js'
import {
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  createInitializeMint2Instruction,
  createMintToInstruction,
  getAssociatedTokenAddressSync,
  getMintLen,
  unpackAccount,
} from '@solana/spl-token'
import { buildTx, claimIx, fromBaseUnits, giftLink, newGiftKey, parseGiftHash, prepTokenGiftIx, toBaseUnits, wrapSolIx, type GiftState, type Meta } from '../web/gift.ts'

const meta = (over: Partial<Meta> = {}): Meta => ({
  v: 1, net: 'devnet', id: 'solana', name: 'Solana', sym: 'SOL', kind: 'crypto', mint: 'native', dec: 9, amt: '1000',
  fiat: 15000, cur: 'ngn', to: 'Sarah', from: 'Tajudeen', msg: 'Merry Christmas 🎄 — ẹ ku odun', theme: 'christmas', ts: 1765400000, ...over,
})

function send(svm: LiteSVM, payer: Keypair, ixs: any[], signers: Keypair[] = [payer]) {
  const tx = buildTx(payer.publicKey, ixs, svm.latestBlockhash())
  tx.sign(signers)
  const r = svm.sendTransaction(tx)
  if ('err' in r && typeof (r as any).err === 'function') throw new Error(`tx failed: ${String((r as any).err())} ${(r as any).meta?.().logs?.().join('\n')}`)
  return r
}

function makeMint(svm: LiteSVM, payer: Keypair, program: PublicKey, decimals: number) {
  const mint = Keypair.generate()
  const len = getMintLen([])
  const ixs = [
    SystemProgram.createAccount({ fromPubkey: payer.publicKey, newAccountPubkey: mint.publicKey, lamports: Number(svm.minimumBalanceForRentExemption(BigInt(len))), space: len, programId: program }),
    createInitializeMint2Instruction(mint.publicKey, decimals, payer.publicKey, null, program),
  ]
  send(svm, payer, ixs, [payer, mint])
  return mint.publicKey
}

function giftState(svm: LiteSVM, gift: PublicKey, mint?: PublicKey, program?: PublicKey, decimals = 6): GiftState {
  const lamports = Number(svm.getBalance(gift) ?? 0n)
  if (!mint || !program) return { lamports }
  const ata = getAssociatedTokenAddressSync(mint, gift, false, program)
  const acc = svm.getAccount(ata)
  if (!acc) return { lamports }
  const parsed = unpackAccount(ata, { ...acc, data: Buffer.from(acc.data), owner: new PublicKey(acc.owner) } as any, program)
  return { lamports, token: { ata, mint, program, amount: parsed.amount, decimals, ataLamports: Number(acc.lamports) } }
}

test('link round-trips and keeps the secret only in the fragment', () => {
  const { seed, kp } = newGiftKey()
  const link = giftLink('https://slice.example', seed, meta())
  const u = new URL(link)
  assert.equal(u.pathname, '/g/')
  assert.ok(u.hash.length > 50)
  assert.equal(u.search, '')
  const back = parseGiftHash(u.hash)!
  assert.equal(back.kp.publicKey.toBase58(), kp.publicKey.toBase58())
  assert.equal(back.meta.msg, meta().msg)
  assert.equal(parseGiftHash('#garbage'), null)
})

test('fiat to base units and back', () => {
  // ₦15,000 at ₦250,000 per SOL = 0.06 SOL
  const raw = toBaseUnits(15000, 250000, 9)
  assert.equal(raw, 60_000_000n)
  assert.ok(Math.abs(fromBaseUnits(raw, 9) - 0.06) < 1e-12)
  assert.equal(toBaseUnits(10, 0, 6), 0n)
  // 18-decimal token keeps precision
  assert.equal(toBaseUnits(1, 2, 18), 500_000_000n * 10n ** 9n)
})

test('SOL gift: wrap, then claim empties the gift to exactly 0', () => {
  const svm = new LiteSVM()
  const sender = Keypair.generate()
  svm.airdrop(sender.publicKey, BigInt(2 * LAMPORTS_PER_SOL))
  const { kp: gift } = newGiftKey()
  const amount = 60_000_000n
  send(svm, sender, wrapSolIx(sender.publicKey, gift.publicKey, amount))
  assert.equal(svm.getBalance(gift.publicKey), amount + 5000n)

  const receiver = Keypair.generate().publicKey // brand-new wallet with 0 SOL
  const s = giftState(svm, gift.publicKey)
  send(svm, gift, claimIx(gift.publicKey, receiver, s, false), [gift])
  assert.equal(svm.getBalance(gift.publicKey) ?? 0n, 0n)
  assert.equal(svm.getBalance(receiver), amount)
})

test('too-small SOL gift is refused', () => {
  assert.throws(() => wrapSolIx(Keypair.generate().publicKey, Keypair.generate().publicKey, 100_000n), /too small/)
})

for (const [label, program] of [['Token-2022 (xStocks style)', TOKEN_2022_PROGRAM_ID], ['classic SPL', TOKEN_PROGRAM_ID]] as const) {
  test(`token gift (${label}): prep, fill, claim to a brand-new wallet, gift ends empty`, () => {
    const svm = new LiteSVM()
    const sender = Keypair.generate()
    svm.airdrop(sender.publicKey, BigInt(2 * LAMPORTS_PER_SOL))
    const mint = makeMint(svm, sender, program, 8)
    const { kp: gift } = newGiftKey()

    const { ixs, giftAta } = prepTokenGiftIx(sender.publicKey, gift.publicKey, mint, program)
    // In the app the Jupiter swap lands tokens in giftAta; here the sender mints them in directly.
    send(svm, sender, [...ixs, createMintToInstruction(mint, giftAta, sender.publicKey, 12_345_678n, [], program)])

    const receiver = Keypair.generate().publicKey
    const before = giftState(svm, gift.publicKey, mint, program, 8)
    assert.equal(before.token?.amount, 12_345_678n)
    send(svm, gift, claimIx(gift.publicKey, receiver, before, false), [gift])

    assert.equal(svm.getBalance(gift.publicKey) ?? 0n, 0n, 'gift SOL fully swept')
    assert.equal(svm.getAccount(giftAta)?.lamports ?? 0, 0, 'gift token account closed')
    const recvAta = getAssociatedTokenAddressSync(mint, receiver, true, program)
    const acc = svm.getAccount(recvAta)!
    const parsed = unpackAccount(recvAta, { ...acc, data: Buffer.from(acc.data), owner: new PublicKey(acc.owner) } as any, program)
    assert.equal(parsed.amount, 12_345_678n)
    // receiver also got the leftover SOL from the fee buffer
    assert.equal(svm.getBalance(receiver), BigInt(3_500_000 - 5000))
  })

  test(`token gift (${label}): claim to a wallet that already holds the token`, () => {
    const svm = new LiteSVM()
    const sender = Keypair.generate()
    svm.airdrop(sender.publicKey, BigInt(2 * LAMPORTS_PER_SOL))
    const mint = makeMint(svm, sender, program, 6)
    const receiver = Keypair.generate()
    svm.airdrop(receiver.publicKey, BigInt(LAMPORTS_PER_SOL))
    // receiver already has an account for this token
    const { ixs: rIxs } = prepTokenGiftIx(sender.publicKey, receiver.publicKey, mint, program)
    send(svm, sender, [rIxs[1]])

    const { kp: gift } = newGiftKey()
    const { ixs, giftAta } = prepTokenGiftIx(sender.publicKey, gift.publicKey, mint, program)
    send(svm, sender, [...ixs, createMintToInstruction(mint, giftAta, sender.publicKey, 500n, [], program)])
    const before = giftState(svm, gift.publicKey, mint, program, 6)
    send(svm, gift, claimIx(gift.publicKey, receiver.publicKey, before, true), [gift])
    assert.equal(svm.getBalance(gift.publicKey) ?? 0n, 0n)
  })
}
