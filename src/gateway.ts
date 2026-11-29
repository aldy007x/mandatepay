import { createServer, type Server } from "node:http";
import {
  recoverTypedDataAddress,
  type Address,
  type Hex,
} from "viem";
import { NET, POLICY, GATEWAY_PORT, loadDeployments } from "./config.js";
import { loadOrCreateKeys } from "./keys.js";
import { publicClient, walletClient, ERC20_ABI, REGISTRY_ABI } from "./chain.js";
import {
  MANDATE_TYPES,
  fromWire,
  hashMandate,
  mandateDomain,
  type MandateWire,
  type PaymentMandate,
} from "./mandate.js";

/**
 * The Gateway — an HSP-compatible settlement gateway.
 *
 * Roles mirror HashKey's HSP: the Gateway never invents payment terms and
 * never moves money on its own initiative. It (1) VERIFIES a Payment Mandate
 * — signature, validity window, spend policy, one-time nonce, payer balance —
 * and (2) EXECUTES settlement on-chain: EIP-2612 permit + transferFrom, then
 * writes the mandate hash into the MandateRegistry so the payment leaves an
 * auditable on-chain document, exactly HSP's design goal.
 */
export interface SettlementReceipt {
  mandateHash: Hex;
  settlementId: string;
  payer: Address;
  payee: Address;
  token: Address;
  amount: string;
  purposeHash: Hex;
  txHashes: { permit: Hex; transfer: Hex; record: Hex };
  settledAt: number;
  explorer: { transfer: string; record: string };
}

const receipts = new Map<Hex, SettlementReceipt>();
const settledToday = new Map<Address, bigint>();

async function verifyMandate(m: PaymentMandate, signature: Hex): Promise<{ ok: true; mandateHash: Hex } | { ok: false; reason: string }> {
  const dep = loadDeployments();
  const mandateHash = hashMandate(NET.chainId, dep.registry, m);

  const signer = await recoverTypedDataAddress({
    domain: mandateDomain(NET.chainId, dep.registry),
    types: MANDATE_TYPES,
    primaryType: "PaymentMandate",
    message: m,
    signature,
  }).catch(() => null);
  if (!signer || signer.toLowerCase() !== m.payer.toLowerCase())
    return { ok: false, reason: "signature does not recover to the mandate payer" };

  const now = BigInt(Math.floor(Date.now() / 1000));
  if (now < m.validAfter) return { ok: false, reason: "mandate not yet valid" };
  if (now > m.validBefore) return { ok: false, reason: "mandate expired" };
  if (m.validBefore - m.validAfter > BigInt(POLICY.maxMandateLifetimeSec))
    return { ok: false, reason: "mandate lifetime exceeds policy maximum (1h)" };

  if (m.amount <= 0n) return { ok: false, reason: "amount must be positive" };
  if (m.amount > POLICY.perTxCap) return { ok: false, reason: "amount exceeds per-transaction cap (0.50 tUSDC)" };
  const spent = settledToday.get(m.payer) ?? 0n;
  if (spent + m.amount > POLICY.dailyCap) return { ok: false, reason: "amount exceeds daily cap (5.00 tUSDC)" };

  if (m.token.toLowerCase() !== dep.testUSDC.toLowerCase())
    return { ok: false, reason: "token is not the settlement token for this gateway" };

  const used = await publicClient.readContract({
    address: dep.registry,
    abi: REGISTRY_ABI,
    functionName: "nonceUsed",
    args: [m.payer, m.nonce],
  });
  if (used) return { ok: false, reason: "mandate nonce already settled (replay)" };

  const balance = await publicClient.readContract({
    address: dep.testUSDC,
    abi: ERC20_ABI,
    functionName: "balanceOf",
    args: [m.payer],
  });
  if (balance < m.amount) return { ok: false, reason: "payer balance below mandate amount" };

  return { ok: true, mandateHash };
}

export function createGatewayServer(): Server {
  const keys = loadOrCreateKeys();
  const gw = walletClient(keys.gateway);

  return createServer(async (req, res) => {
    const send = (code: number, obj: unknown) => {
      res.writeHead(code, { "content-type": "application/json" });
      res.end(JSON.stringify(obj, null, 2));
    };
    const body = async () => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      return JSON.parse(Buffer.concat(chunks).toString() || "{}");
    };
    try {
      const dep = loadDeployments();

      if (req.url === "/supported" && req.method === "GET") {
        return send(200, {
          gateway: "MandatePay Gateway (HSP-compatible)",
          schemes: ["mandate-exact"],
          networks: [`eip155:${NET.chainId}`],
          settlementToken: dep.testUSDC,
          registry: dep.registry,
          policy: {
            perTxCap: POLICY.perTxCap.toString(),
            dailyCap: POLICY.dailyCap.toString(),
            maxMandateLifetimeSec: POLICY.maxMandateLifetimeSec,
          },
        });
      }

      if (req.url === "/verify" && req.method === "POST") {
        const { mandate, signature } = await body();
        const m = fromWire(mandate as MandateWire);
        const v = await verifyMandate(m, signature as Hex);
        return send(v.ok ? 200 : 400, v.ok ? { valid: true, mandateHash: v.mandateHash } : { valid: false, reason: v.reason });
      }

      if (req.url === "/settle" && req.method === "POST") {
        const { mandate, signature, permit } = await body();
        const m = fromWire(mandate as MandateWire);
        const v = await verifyMandate(m, signature as Hex);
        if (!v.ok) return send(400, { success: false, reason: v.reason });

        // 1) Gasless authorization: the payer's signed EIP-2612 permit lets
        //    the Gateway pull exactly the mandate amount, nothing more.
        const permitTx = await gw.writeContract({
          address: dep.testUSDC,
          abi: ERC20_ABI,
          functionName: "permit",
          args: [m.payer, keys.gateway.address, m.amount, BigInt(permit.deadline), permit.v, permit.r, permit.s],
        });
        await publicClient.waitForTransactionReceipt({ hash: permitTx });

        // 2) Settlement transfer payer -> payee.
        const transferTx = await gw.writeContract({
          address: dep.testUSDC,
          abi: ERC20_ABI,
          functionName: "transferFrom",
          args: [m.payer, m.payee, m.amount],
        });
        await publicClient.waitForTransactionReceipt({ hash: transferTx });

        // 3) Auditable on-chain record of the mandate (HSP's core idea).
        const countBefore = await publicClient.readContract({
          address: dep.registry,
          abi: REGISTRY_ABI,
          functionName: "settlementCount",
        });
        const recordTx = await gw.writeContract({
          address: dep.registry,
          abi: REGISTRY_ABI,
          functionName: "record",
          args: [v.mandateHash, m.payer, m.payee, m.token, m.amount, m.purposeHash, m.nonce],
        });
        await publicClient.waitForTransactionReceipt({ hash: recordTx });

        settledToday.set(m.payer, (settledToday.get(m.payer) ?? 0n) + m.amount);
        const receipt: SettlementReceipt = {
          mandateHash: v.mandateHash,
          settlementId: countBefore.toString(),
          payer: m.payer,
          payee: m.payee,
          token: m.token,
          amount: m.amount.toString(),
          purposeHash: m.purposeHash,
          txHashes: { permit: permitTx, transfer: transferTx, record: recordTx },
          settledAt: Math.floor(Date.now() / 1000),
          explorer: {
            transfer: `${NET.explorer}/tx/${transferTx}`,
            record: `${NET.explorer}/tx/${recordTx}`,
          },
        };
        receipts.set(v.mandateHash, receipt);
        return send(200, { success: true, receipt });
      }

      if (req.url?.startsWith("/receipts/") && req.method === "GET") {
        const hash = req.url.split("/")[2] as Hex;
        const rec = receipts.get(hash);
        if (!rec) return send(404, { settled: false });
        return send(200, { settled: true, receipt: rec });
      }

      if (req.url === "/settlements.json" && req.method === "GET") {
        return send(200, [...receipts.values()]);
      }

      if (req.url === "/" && req.method === "GET") {
        res.writeHead(200, { "content-type": "text/html" });
        return res.end(DASHBOARD_HTML);
      }

      return send(404, { error: "not found" });
    } catch (e) {
      return send(500, { success: false, error: (e as Error).message });
    }
  });
}

const DASHBOARD_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>MandatePay — Settlements</title>
<style>body{font-family:system-ui;background:#0b0e14;color:#e6e6e6;margin:2rem}h1{font-size:1.4rem}table{border-collapse:collapse;width:100%}td,th{border:1px solid #2a2f3a;padding:.45rem .6rem;font-size:.85rem}a{color:#7dd3fc}.muted{color:#9aa4b2}</style></head>
<body><h1>MandatePay — A2A Settlement Dashboard</h1>
<p class="muted">Every row is a Payment Mandate settled on-chain by the Gateway and recorded in the MandateRegistry. Refresh to update.</p>
<table><thead><tr><th>#</th><th>Mandate hash</th><th>Payer</th><th>Payee</th><th>Amount (tUSDC)</th><th>Settlement tx</th><th>Registry tx</th></tr></thead><tbody id="rows"></tbody></table>
<script>fetch('/settlements.json').then(r=>r.json()).then(rows=>{document.getElementById('rows').innerHTML=rows.map(r=>'<tr><td>'+r.settlementId+'</td><td>'+r.mandateHash.slice(0,14)+'…</td><td>'+r.payer.slice(0,10)+'…</td><td>'+r.payee.slice(0,10)+'…</td><td>'+(Number(r.amount)/1e6).toFixed(2)+'</td><td><a href="'+r.explorer.transfer+'" target="_blank">view</a></td><td><a href="'+r.explorer.record+'" target="_blank">view</a></td></tr>').join('')||'<tr><td colspan=7>No settlements yet</td></tr>'})</script>
</body></html>`;

if (import.meta.url === `file://${process.argv[1]}`) {
  createGatewayServer().listen(GATEWAY_PORT, () =>
    console.log(`MandatePay Gateway on http://127.0.0.1:${GATEWAY_PORT} (dashboard: /, verify: /verify, settle: /settle)`)
  );
}
