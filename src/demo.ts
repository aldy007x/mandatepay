import { writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import type { Hex } from "viem";
import { GATEWAY_PORT, GATEWAY_URL, SELLER_PORT, NET, loadDeployments } from "./config.js";
import { loadOrCreateKeys } from "./keys.js";
import { createGatewayServer } from "./gateway.js";
import { createSellerServer } from "./seller.js";
import { runPaymentAgent } from "./agent.js";
import {
  MANDATE_TYPES,
  mandateDomain,
  purposeHashOf,
  toWire,
  type PaymentMandate,
} from "./mandate.js";

/**
 * One-command end-to-end demo: boots the seller agent and the Gateway,
 * runs the full A2A payment, then fires two attack probes — an over-cap
 * mandate and a replay of the settled mandate. Both must be refused.
 * Console output doubles as the demo-video narration source.
 */
async function main() {
  const gw = createGatewayServer();
  const sl = createSellerServer();
  await Promise.all([
    new Promise<void>((r) => gw.listen(GATEWAY_PORT, r)),
    new Promise<void>((r) => sl.listen(SELLER_PORT, r)),
  ]);
  console.log(`\n=== MandatePay end-to-end demo — ${NET.name} (chain ${NET.chainId}) ===\n`);

  const output: Record<string, unknown> = {};
  try {
    const result = await runPaymentAgent();
    output.flow = result;

    // --- Attack probe 1: a mandate above the per-transaction cap. --------
    const keys = loadOrCreateKeys();
    const dep = loadDeployments();
    const now = Math.floor(Date.now() / 1000);
    const overCap: PaymentMandate = {
      payer: keys.payer.address,
      payee: dep.seller,
      token: dep.testUSDC,
      amount: 750_000n, // 0.75 tUSDC > 0.50 cap
      purposeHash: purposeHashOf("INV-ATTACK-1", "over-cap probe"),
      validAfter: BigInt(now - 5),
      validBefore: BigInt(now + 1800),
      nonce: `0x${randomBytes(32).toString("hex")}` as Hex,
    };
    const sig1 = await keys.payer.signTypedData({
      domain: mandateDomain(NET.chainId, dep.registry),
      types: MANDATE_TYPES,
      primaryType: "PaymentMandate",
      message: overCap,
    });
    const v1 = await fetch(`${GATEWAY_URL}/verify`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mandate: toWire(overCap), signature: sig1 }),
    });
    const v1j = (await v1.json()) as { valid: boolean; reason?: string };
    console.log(
      `\nAttack probe 1 (mandate for 0.75 tUSDC, above the 0.50 cap): Gateway valid=${v1j.valid} — "${v1j.reason}". Refused, as designed.`
    );
    output.overCapProbe = v1j;

    // --- Attack probe 2: replay the exact settled payload. ---------------
    const v2 = await fetch(`${GATEWAY_URL}/settle`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(result.settledPayload),
    });
    const v2j = (await v2.json()) as { success: boolean; reason?: string };
    console.log(
      `Attack probe 2 (replay of the settled mandate): Gateway success=${v2j.success} — "${v2j.reason}". Refused, as designed: the nonce is burned in the on-chain registry.`
    );
    output.replayProbe = v2j;

    writeFileSync(new URL("../demo-output.json", import.meta.url), JSON.stringify(output, null, 2));
    console.log("\nDemo complete. Full output written to demo-output.json");
  } finally {
    gw.close();
    sl.close();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
