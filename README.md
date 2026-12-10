# Slice

**Gift someone a slice of Apple, gold or Bitcoin, as a link.**

Giving someone a piece of a stock usually means they need a broker account, an ID check, a supported bank and the right country. Slice turns it into a gift link: you pick a slice, choose the amount in your own currency (you pay in SOL from your Solana wallet and it's swapped into the gift on the way), wrap it with a note and a card, and share the link on WhatsApp, X or Telegram. Whoever opens it unwraps it, sees what it is in plain words, and keeps it in any Solana wallet. They don't need any SOL to claim it.

- **Live app:** https://slice-kjgf.onrender.com
- **Track:** Consumer Apps · Long Tail (CoinGecko API × Superteam)
- Data by [CoinGecko API](https://www.coingecko.com/en/api) · Built on Solana

| Home (scroll story) | Sending a gift | Opening a gift |
|---|---|---|
| ![Home](docs/home-scroll.jpg) | ![Send](docs/send.jpg) | ![Gift opened](docs/gift-opened.jpg) |

## How it works

1. **Pick a slice.** The shelf lists well-known tokenized stocks (Apple, Tesla, NVIDIA, the S&P 500…), tokenized gold, Bitcoin, SOL and US dollars, with live prices in the sender's currency.
2. **Wrap it.** Choose an amount in dollars, naira, pounds, pesos or any of CoinGecko's supported currencies, then add a name, a note and a card (birthday, Christmas, thank you…).
3. **Send the link.** Slice creates a fresh Solana keypair for the gift, funds it from the sender's wallet in one transaction, and gives you a link. The gift's secret lives only in the part of the link after `#`, so it is never sent to the server.
4. **Unwrap and keep it.** The recipient taps the box, sees what they got, what it's worth today, a 12-month chart and a plain explanation of the asset. They paste any Solana address (or connect a wallet) and claim. The gift pays its own network fee.

## How the CoinGecko API is used

CoinGecko data drives the whole product, not just a price label:

| What | Endpoint |
|---|---|
| Find the tokenized-stock and tokenized-gold categories | `/coins/categories/list` |
| Map every coin to its Solana mint | `/coins/list?include_platform=true` |
| Build the gift shelf (price, 24h change, image) | `/coins/markets?category=…` and `/coins/markets?ids=…` |
| **Only offer tokens with real money behind them**: check each mint's pools on Solana and drop thin or copycat tokens (below `MIN_LIQUIDITY_USD`) | `/onchain/networks/solana/tokens/multi/{mints}` (`total_reserve_in_usd`, `decimals`) |
| Price the gift in the sender's own money | `/simple/price` (many `vs_currencies` + 24h change), `/simple/supported_vs_currencies` |
| "Worth today" and "since it was sent" on the gift page | `/simple/price`, `/coins/{id}/market_chart/range` |
| 12-month chart on the gift page | `/coins/{id}/market_chart` |
| "What is this?" plain-language explanation | `/coins/{id}` (description) |
| Token details for a mint | `/onchain/networks/solana/tokens/{mint}` |

The key stays on the server (`src/coingecko.ts`): calls are cached in memory, retried on 429/5xx, and the key is masked in any error text. "Data by CoinGecko API" is shown wherever data appears.

## How Solana is used

- **Every gift link holds its own tiny wallet.** A new keypair is made in the browser; its 32-byte seed is encoded in the link's `#fragment` (with `Referrer-Policy: no-referrer`).
- **SOL gifts:** one transfer of the amount plus 5,000 lamports, so the gift can pay its own claim fee.
- **Stock and gold gifts:** one v0 transaction that funds the gift with 0.0035 SOL for fees, creates the gift's token account, and swaps SOL into the chosen token through **Jupiter** (`/swap/v1/quote` + `/swap-instructions`) straight into that account. It works with classic SPL and Token-2022 mints (xStocks are Token-2022; the program is read from the mint).
- **Claim:** the gift creates the recipient's token account if needed, moves the tokens with `transferChecked`, closes its own token account, and sweeps every lamport to the recipient, leaving the gift empty. The recipient needs no SOL.
- **Test mode** runs on devnet with free test SOL (SOL gifts only).

## Run it locally

Requires Node 22.

```bash
git clone https://github.com/k58v2hbzkk-del/slice
cd slice
npm install
cp .env.example .env    # then put your CoinGecko key in .env
npm run build
npm start               # http://localhost:3000
```

`npm test` runs the on-chain gift tests (send, claim to a new wallet, claim to a wallet that already holds the token, Token-2022 and classic tokens) against LiteSVM.

### Environment

See [`.env.example`](.env.example):

- `COINGECKO_API_KEY`: your CoinGecko key (Analyst/Pro or Demo). Never commit it.
- `COINGECKO_API_URL`: `https://pro-api.coingecko.com/api/v3` for paid keys, `https://api.coingecko.com/api/v3` for a Demo key.
- `SOLANA_RPC_MAINNET`, `SOLANA_RPC_DEVNET`: optional RPC URLs.
- `MIN_LIQUIDITY_USD`: the liquidity a stock or gold token needs on Solana to be offered (default 25000).

### Deploy

`render.yaml` deploys it as a Render web service: set `COINGECKO_API_KEY` in the dashboard.

## Project layout

```
src/        server: CoinGecko client, gift shelf, API + Solana RPC/Jupiter proxy
web/        app: pages, gift transactions (gift.ts), chain helpers, 3D home scene (stage.ts)
public/     static files
test/       LiteSVM tests for sending and claiming gifts
```

## Notes

Slice is a hackathon build. Tokenized stocks are issued by third parties (for example xStocks by Backed); availability depends on the recipient's country and the issuer's terms. Nothing here is financial advice.
