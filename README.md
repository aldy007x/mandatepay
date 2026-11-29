# MandatePay — Agent-to-Agent Payments with HSP-Style Payment Mandates

**HSK Chain Horizon Hackathon · Seoul — Track 2: Agent Payments & A2A Settlement**

AI agents can ask each other for work, but they cannot safely pay each other:
a raw wallet key in an agent's hands means unbounded spend, and a bare token
transfer leaves no auditable record of *why* money moved. HashKey's HSP
(HashKey Settlement Platform) answers this with the **Payment Mandate** — a
bounded, signed authorization — verified and settled by a Gateway.

MandatePay implements that flow end-to-end on HSK Chain:

1. **Terms.** A seller agent (DataForge, selling a market-data report) answers
   unpaid requests with **HTTP 402** and x402-style payment terms.
2. **Mandate.** The buyer-side Payment Agent turns the terms into a
   **Payment Mandate** (EIP-712): payer, payee, token, exact amount, purpose
   hash, a ≤1-hour validity window, and a one-time nonce.
3. **Guardrails before signatures.** The agent checks its own spend policy —
   0.50 tUSDC per-transaction cap, 5.00 tUSDC daily cap, payee allowlist —
   before the payer wallet signs anything. No standing allowances, ever: the
   payer signs the mandate plus an exact-amount EIP-2612 permit.
4. **Gateway verify + settle.** The Gateway (HSP-compatible) verifies the
   signature, window, policy, unused nonce and balance, then settles on-chain:
   `permit` → `transferFrom` → records the mandate hash in the
   **MandateRegistry** contract, turning the payment into an auditable
   on-chain financial document — HSP's core design goal.
5. **Delivery.** The seller confirms settlement with the Gateway and releases
   the resource. Replays and over-cap mandates are refused (proven in the
   demo's attack probes).

> Note on HSP access: the official HSP manual is portal-gated (HashFans) and
> no self-serve HSP sandbox endpoint is publicly available, so the Gateway in
> this repo is our own faithful implementation of the documented HSP flow —
> same roles, same message shapes — settling for real on HSK Chain testnet.
> It is labeled "HSP-compatible" everywhere for exactly that reason.

## Quick start

```bash
npm install
cd contracts && forge build && cd ..

# local end-to-end (anvil, chain id 133)
anvil --chain-id 133 --port 8545
NETWORK=local npm run deploy
NETWORK=local npm run demo

# public HSK Chain testnet (chain 133) — fund the printed deployer address
# with test HSK first (https://faucet.hskchain.net/faucet), then:
npm run deploy   # NETWORK defaults to testnet
npm run demo
```

Run the pieces separately with `npm run gateway` (dashboard on
http://127.0.0.1:8401), `npm run seller`, and `npm run agent`.

## Layout

- `contracts/src/TestUSDC.sol` — testnet settlement token (ERC-20 + EIP-2612 permit)
- `contracts/src/MandateRegistry.sol` — on-chain settlement record with replay protection
- `src/mandate.ts` — Payment Mandate types, EIP-712 domain, wire format
- `src/agent.ts` — the Payment Agent (buyer)
- `src/seller.ts` — the DataForge seller agent (HTTP 402 terms + paid resource)
- `src/gateway.ts` — verify + settle gateway and settlements dashboard
- `src/demo.ts` — one-command E2E demo including over-cap and replay attack probes

Demo keys are generated locally into `.keys/` (gitignored) and are testnet-only.
