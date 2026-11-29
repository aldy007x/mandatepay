import {
  hashTypedData,
  keccak256,
  toBytes,
  type Address,
  type Hex,
} from "viem";

/**
 * The Payment Mandate — the heart of the HSP flow.
 *
 * The receiving (seller) agent publishes payment terms. The paying side turns
 * those terms into a Payment Mandate: a precise, bounded authorization —
 * this payer, this payee, this token, this exact amount, this purpose, valid
 * only inside a short window, usable exactly once (nonce). The payer's wallet
 * signs it (EIP-712). The Gateway will not settle anything that is not backed
 * by a valid, in-policy, unexpired, unspent mandate.
 */
export interface PaymentMandate {
  payer: Address;
  payee: Address;
  token: Address;
  amount: bigint;
  purposeHash: Hex;
  validAfter: bigint;
  validBefore: bigint;
  nonce: Hex;
}

export const MANDATE_TYPES = {
  PaymentMandate: [
    { name: "payer", type: "address" },
    { name: "payee", type: "address" },
    { name: "token", type: "address" },
    { name: "amount", type: "uint256" },
    { name: "purposeHash", type: "bytes32" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
} as const;

export function mandateDomain(chainId: number, registry: Address) {
  return {
    name: "MandatePay Gateway",
    version: "1",
    chainId,
    verifyingContract: registry,
  } as const;
}

export function purposeHashOf(invoiceId: string, purpose: string): Hex {
  return keccak256(toBytes(`${invoiceId}:${purpose}`));
}

export function hashMandate(chainId: number, registry: Address, m: PaymentMandate): Hex {
  return hashTypedData({
    domain: mandateDomain(chainId, registry),
    types: MANDATE_TYPES,
    primaryType: "PaymentMandate",
    message: m,
  });
}

/** JSON wire form (bigints as strings) used between agent, gateway and seller. */
export interface MandateWire {
  payer: Address;
  payee: Address;
  token: Address;
  amount: string;
  purposeHash: Hex;
  validAfter: string;
  validBefore: string;
  nonce: Hex;
}

export function toWire(m: PaymentMandate): MandateWire {
  return {
    payer: m.payer,
    payee: m.payee,
    token: m.token,
    amount: m.amount.toString(),
    purposeHash: m.purposeHash,
    validAfter: m.validAfter.toString(),
    validBefore: m.validBefore.toString(),
    nonce: m.nonce,
  };
}

export function fromWire(w: MandateWire): PaymentMandate {
  return {
    payer: w.payer,
    payee: w.payee,
    token: w.token,
    amount: BigInt(w.amount),
    purposeHash: w.purposeHash,
    validAfter: BigInt(w.validAfter),
    validBefore: BigInt(w.validBefore),
    nonce: w.nonce,
  };
}

/** Payment terms published by a seller agent (x402-style `accepts` entry). */
export interface PaymentTerms {
  invoiceId: string;
  service: string;
  description: string;
  payee: Address;
  token: Address;
  tokenSymbol: string;
  amount: string; // smallest unit, decimal string
  amountLabel: string;
  network: string; // CAIP-2, e.g. eip155:133
  scheme: "mandate-exact";
  expiresAt: number; // unix seconds
}

export function formatUnits6(amount: bigint): string {
  const whole = amount / 1_000_000n;
  const frac = (amount % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : `${whole}`;
}
