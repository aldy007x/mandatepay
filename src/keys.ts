import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import type { Hex } from "viem";

export interface KeySet {
  /** Deploys contracts; funds the gateway with gas. */
  deployer: PrivateKeyAccount;
  /** The Gateway's settlement wallet (submits permit/transfer/record txs). */
  gateway: PrivateKeyAccount;
  /** The buyer-side principal whose wallet signs Payment Mandates. */
  payer: PrivateKeyAccount;
  /** The seller agent's receiving wallet. */
  seller: PrivateKeyAccount;
}

const DIR = new URL("../.keys/", import.meta.url);
const FILE = new URL("../.keys/keys.json", import.meta.url);

/** Load the four demo keys, generating and persisting them on first run.
 *  Keys live ONLY in .keys/keys.json (gitignored, mode 600). Testnet only. */
export function loadOrCreateKeys(): KeySet {
  if (!existsSync(FILE)) {
    mkdirSync(DIR, { recursive: true });
    const fresh = {
      deployer: generatePrivateKey(),
      gateway: generatePrivateKey(),
      payer: generatePrivateKey(),
      seller: generatePrivateKey(),
    };
    writeFileSync(FILE, JSON.stringify(fresh, null, 2));
    chmodSync(FILE, 0o600);
    console.log("Generated new demo keys in .keys/keys.json (testnet only).");
  }
  const raw = JSON.parse(readFileSync(FILE, "utf8")) as Record<string, Hex>;
  return {
    deployer: privateKeyToAccount(raw.deployer),
    gateway: privateKeyToAccount(raw.gateway),
    payer: privateKeyToAccount(raw.payer),
    seller: privateKeyToAccount(raw.seller),
  };
}
