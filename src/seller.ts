import { createServer, type Server } from "node:http";
import { NET, SELLER_PORT, GATEWAY_URL, loadDeployments } from "./config.js";
import { purposeHashOf, type PaymentTerms } from "./mandate.js";

/**
 * The seller agent — "DataForge", an AI agent selling a market-data report.
 * It publishes payment terms, answers unpaid requests with HTTP 402
 * (x402-style), and releases the resource only after the Gateway confirms
 * on-chain settlement of a Payment Mandate for its invoice.
 */
export const INVOICE = {
  invoiceId: "INV-2026-001",
  service: "HSK Chain market microstructure report",
  description:
    "Pool depth, spread and flow analysis for the top HSKSwap pairs, generated on demand by the DataForge agent.",
  amount: 250_000n, // 0.25 tUSDC — inside the payer's 0.50 per-tx cap
  amountLabel: "0.25 tUSDC",
};

export function buildTerms(seller: `0x${string}`, token: `0x${string}`): PaymentTerms {
  return {
    invoiceId: INVOICE.invoiceId,
    service: INVOICE.service,
    description: INVOICE.description,
    payee: seller,
    token,
    tokenSymbol: "tUSDC",
    amount: INVOICE.amount.toString(),
    amountLabel: INVOICE.amountLabel,
    network: `eip155:${NET.chainId}`,
    scheme: "mandate-exact",
    expiresAt: Math.floor(Date.now() / 1000) + 3600,
  };
}

export function createSellerServer(): Server {
  const dep = loadDeployments();
  const terms = buildTerms(dep.seller, dep.testUSDC);

  return createServer(async (req, res) => {
    const send = (code: number, obj: unknown) => {
      res.writeHead(code, { "content-type": "application/json" });
      res.end(JSON.stringify(obj, null, 2));
    };
    try {
      if (req.url === "/terms") {
        return send(200, terms);
      }
      if (req.url === "/report") {
        const receipt = req.headers["x-payment-receipt"];
        if (!receipt) {
          // x402-style challenge: here is exactly how to pay me.
          return send(402, {
            x402Version: 1,
            error: "Payment required",
            accepts: [terms],
            hint: "Create a Payment Mandate for these terms, sign it with the payer wallet, and settle it via the Gateway.",
          });
        }
        // Ask the Gateway whether this mandate hash actually settled on-chain.
        const q = await fetch(`${GATEWAY_URL}/receipts/${receipt}`);
        if (!q.ok) return send(402, { error: "Receipt not found at Gateway", accepts: [terms] });
        const rec = (await q.json()) as { settled?: boolean; invoiceMatch?: boolean };
        if (!rec.settled) return send(402, { error: "Mandate not settled", accepts: [terms] });
        return send(200, {
          resource: INVOICE.service,
          invoiceId: INVOICE.invoiceId,
          paidWithMandate: receipt,
          report: {
            generatedAt: new Date().toISOString(),
            chain: NET.name,
            summary:
              "HSKSwap top pairs show tight spreads on the WHSK/USDT pool with depth concentrated within 2% of mid; flow is net-buy over the last 24h window.",
            pairs: [
              { pair: "WHSK/USDT", spreadBps: 8, depth2pct: "412,500 USDT", flow24h: "+3.1% net buy" },
              { pair: "WBTC/USDT", spreadBps: 11, depth2pct: "268,900 USDT", flow24h: "+0.7% net buy" },
              { pair: "WETH/USDT", spreadBps: 9, depth2pct: "301,200 USDT", flow24h: "-0.4% net sell" },
            ],
          },
        });
      }
      return send(404, { error: "not found" });
    } catch (e) {
      return send(500, { error: (e as Error).message });
    }
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  createSellerServer().listen(SELLER_PORT, () =>
    console.log(`DataForge seller agent on http://127.0.0.1:${SELLER_PORT} (terms: /terms, paid resource: /report)`)
  );
}

export { purposeHashOf };
