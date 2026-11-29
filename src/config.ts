import { readFileSync, existsSync } from "node:fs";
import { defineChain, type Address } from "viem";

export interface NetDef {
  name: string;
  chainId: number;
  rpc: string;
  explorer: string;
}

export const NETWORKS: Record<string, NetDef> = {
  testnet: {
    name: "HSK Chain Testnet",
    chainId: 133,
    rpc: "https://testnet.hsk.xyz",
    explorer: "https://testnet-explorer.hskchain.net",
  },
  mainnet: {
    name: "HSK Chain",
    chainId: 177,
    rpc: "https://mainnet.hsk.xyz",
    explorer: "https://hashkey.blockscout.com",
  },
  local: {
    name: "Local Anvil (chain id 133)",
    chainId: 133,
    rpc: "http://127.0.0.1:8545",
    explorer: "http://127.0.0.1:8545",
  },
};

export const NET: NetDef = NETWORKS[process.env.NETWORK ?? "testnet"] ?? NETWORKS.testnet;

export function chainOf(net: NetDef) {
  return defineChain({
    id: net.chainId,
    name: net.name,
    nativeCurrency: { name: "HSK", symbol: "HSK", decimals: 18 },
    rpcUrls: { default: { http: [net.rpc] } },
    blockExplorers: { default: { name: "Explorer", url: net.explorer } },
  });
}

/** Spend guardrails enforced by BOTH the Payment Agent and the Gateway. */
export const POLICY = {
  /** Per-transaction cap: 0.50 tUSDC (mirrors published HSP-style guardrails). */
  perTxCap: 500_000n,
  /** Rolling daily cap per payer: 5.00 tUSDC. */
  dailyCap: 5_000_000n,
  /** A mandate may live at most one hour. */
  maxMandateLifetimeSec: 3600,
};

export interface Deployments {
  network: string;
  chainId: number;
  testUSDC: Address;
  registry: Address;
  deployer: Address;
  gateway: Address;
  payer: Address;
  seller: Address;
  txHashes: Record<string, string>;
}

export function loadDeployments(): Deployments {
  const path = new URL("../deployments.json", import.meta.url);
  if (!existsSync(path)) {
    throw new Error("deployments.json not found — run `npm run deploy` first.");
  }
  return JSON.parse(readFileSync(path, "utf8")) as Deployments;
}

export const GATEWAY_PORT = Number(process.env.GATEWAY_PORT ?? 8401);
export const SELLER_PORT = Number(process.env.SELLER_PORT ?? 8402);
export const GATEWAY_URL = process.env.GATEWAY_URL ?? `http://127.0.0.1:${GATEWAY_PORT}`;
export const SELLER_URL = process.env.SELLER_URL ?? `http://127.0.0.1:${SELLER_PORT}`;
