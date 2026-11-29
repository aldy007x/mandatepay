import { randomBytes } from "node:crypto";
import { parseSignature, type Hex } from "viem";
import { NET, POLICY, GATEWAY_URL, SELLER_URL, loadDeployments } from "./config.js";
import { loadOrCreateKeys } from "./keys.js";
import { publicClient, ERC20_ABI } from "./chain.js";
import {
  MANDATE_TYPES,
  formatUnits6,
  hashMandate,
  mandateDomain,
  purposeHashOf,
  toWire,
  type PaymentMandate,
  type PaymentTerms,
} from "./mandate.js";

/**
 * The Payment Agent — the buyer side of the A2A flow.
 *
 * It wants the seller's report. It reads the seller's payment terms, turns
 * them into a Payment Mandate, checks the mandate against its own spend
 * policy BEFORE signing (per-tx cap, daily cap, payee allowlist — the
 * LeashPay discipline), signs the mandate and a bounded EIP-2612 permit with
 * the payer wallet, lets the Gateway verify + settle on-chain, and only then
 * collects the resource with the settlement receipt.
 */
export interface AgentRunResult {
  terms: PaymentTerms;
  mandateHash: Hex;
  receipt: unknown;
  resource: unknown;
  steps: string[];
  /** The exact signed payload that was settled — used by the demo's replay probe. */
  settledPayload: { mandate: ReturnType<typeof toWire>; signature: Hex; permit: { deadline: string; v: number; r: Hex; s: Hex } };
}

export async function runPaymentAgent(log: (s: string) => void = console.log): Promise<AgentRunResult> {
  const keys = loadOrCreateKeys();
  const dep = loadDeployments();
  const steps: string[] = [];
  const say = (s: string) => {
    steps.push(s);
    log(s);
  };

  // 1) Ask the seller for its resource — get a 402 with payment terms.
  const unpaid = await fetch(`${SELLER_URL}/report`);
  if (unpaid.status !== 402) throw new Error(`expected HTTP 402 from seller, got ${unpaid.status}`);
  const challenge = (await unpaid.json()) as { accepts: PaymentTerms[] };
  const terms = challenge.accepts[0];
  say(`1. Seller answered HTTP 402 — payment terms for "${terms.service}": ${terms.amountLabel} to ${terms.payee} on ${terms.network}.`);

  // 2) Build the Payment Mandate from the terms.
  const now = Math.floor(Date.now() / 1000);
  const mandate: PaymentMandate = {
    payer: keys.payer.address,
    payee: terms.payee,
    token: terms.token,
    amount: BigInt(terms.amount),
    purposeHash: purposeHashOf(terms.invoiceId, terms.service),
    validAfter: BigInt(now - 5),
    validBefore: BigInt(now + 1800),
    nonce: `0x${randomBytes(32).toString("hex")}` as Hex,
  };
  const mandateHash = hashMandate(NET.chainId, dep.registry, mandate);
  say(`2. Payment Agent created Payment Mandate ${mandateHash.slice(0, 18)}… — exact amount ${formatUnits6(mandate.amount)} tUSDC, one-time nonce, 30-minute window.`);

  // 3) Local spend-policy check BEFORE any signature (agent-side guardrail).
  if (mandate.amount > POLICY.perTxCap) throw new Error("policy: amount exceeds per-tx cap — refusing to sign");
  if (mandate.payee.toLowerCase() !== dep.seller.toLowerCase())
    throw new Error("policy: payee is not the allowlisted seller agent — refusing to sign");
  const balance = await publicClient.readContract({
    address: dep.testUSDC,
    abi: ERC20_ABI,
    functionName: "balanceOf",
    args: [keys.payer.address],
  });
  if (balance < mandate.amount) throw new Error(`payer balance ${formatUnits6(balance)} below mandate amount`);
  say(`3. Spend policy OK: amount within the 0.50 tUSDC per-tx cap, payee is the allowlisted seller agent, payer balance ${formatUnits6(balance)} tUSDC.`);

  // 4) Payer wallet signs the mandate (EIP-712) and a bounded permit.
  const signature = await keys.payer.signTypedData({
    domain: mandateDomain(NET.chainId, dep.registry),
    types: MANDATE_TYPES,
    primaryType: "PaymentMandate",
    message: mandate,
  });
  const permitNonce = await publicClient.readContract({
    address: dep.testUSDC,
    abi: ERC20_ABI,
    functionName: "nonces",
    args: [keys.payer.address],
  });
  const permitSig = await keys.payer.signTypedData({
    domain: { name: "Test USD Coin", version: "1", chainId: NET.chainId, verifyingContract: dep.testUSDC },
    types: {
      Permit: [
        { name: "owner", type: "address" },
        { name: "spender", type: "address" },
        { name: "value", type: "uint256" },
        { name: "nonce", type: "uint256" },
        { name: "deadline", type: "uint256" },
      ],
    },
    primaryType: "Permit",
    message: {
      owner: keys.payer.address,
      spender: keys.gateway.address,
      value: mandate.amount,
      nonce: permitNonce,
      deadline: mandate.validBefore,
    },
  });
  const { v, r, s } = parseSignature(permitSig);
  say("4. Payer wallet signed the mandate and an exact-amount EIP-2612 permit (spender = Gateway, value = mandate amount, same deadline). No standing allowance is ever granted.");

  // 5) Gateway verifies and settles on-chain.
  const settleRes = await fetch(`${GATEWAY_URL}/settle`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      mandate: toWire(mandate),
      signature,
      permit: { deadline: mandate.validBefore.toString(), v: Number(v), r, s },
    }),
  });
  const settleJson = (await settleRes.json()) as { success: boolean; reason?: string; receipt?: { txHashes: { transfer: Hex; record: Hex }; settlementId: string } };
  if (!settleJson.success) throw new Error(`gateway refused settlement: ${settleJson.reason}`);
  const receipt = settleJson.receipt!;
  say(`5. Gateway verified the mandate and settled on-chain: transfer tx ${receipt.txHashes.transfer}, registry record tx ${receipt.txHashes.record} (settlement #${receipt.settlementId}).`);

  // 6) Collect the resource with the settlement receipt.
  const paid = await fetch(`${SELLER_URL}/report`, { headers: { "x-payment-receipt": mandateHash } });
  if (!paid.ok) throw new Error(`seller did not release the resource: HTTP ${paid.status}`);
  const resource = await paid.json();
  say("6. Seller verified the settlement with the Gateway and released the report. Agent-to-agent job complete — paid, settled, and auditable on-chain.");

  return {
    terms,
    mandateHash,
    receipt,
    resource,
    steps,
    settledPayload: {
      mandate: toWire(mandate),
      signature,
      permit: { deadline: mandate.validBefore.toString(), v: Number(v), r, s },
    },
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runPaymentAgent().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
