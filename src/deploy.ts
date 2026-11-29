import { writeFileSync } from "node:fs";
import { parseEther, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { NET, type Deployments } from "./config.js";
import { loadOrCreateKeys } from "./keys.js";
import { publicClient, walletClient, ERC20_ABI } from "./chain.js";

// Compiled artifacts produced by `forge build` in contracts/.
import TestUSDCArtifact from "../contracts/out/TestUSDC.sol/TestUSDC.json" with { type: "json" };
import RegistryArtifact from "../contracts/out/MandateRegistry.sol/MandateRegistry.json" with { type: "json" };

const ANVIL_FUNDER = privateKeyToAccount(
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as Hex // anvil default account 0 — LOCAL ONLY
);

async function main() {
  const keys = loadOrCreateKeys();
  const deployer = walletClient(keys.deployer);
  const txHashes: Record<string, string> = {};

  if (NET.name.includes("Local")) {
    // Fund the demo keys from anvil's default account so the local E2E works.
    const funder = walletClient(ANVIL_FUNDER);
    for (const acct of [keys.deployer, keys.gateway, keys.payer]) {
      const h = await funder.sendTransaction({ to: acct.address, value: parseEther("5") });
      await publicClient.waitForTransactionReceipt({ hash: h });
    }
    console.log("Local: funded deployer/gateway/payer from anvil account 0.");
  }

  const bal = await publicClient.getBalance({ address: keys.deployer.address });
  if (bal === 0n) {
    console.error(
      `\nDeployer ${keys.deployer.address} holds 0 HSK on ${NET.name} (chain ${NET.chainId}).\n` +
        `Fund it with testnet HSK first — official faucet: https://faucet.hskchain.net/faucet (browser, reCAPTCHA) ` +
        `or the thirdweb faucet for chain 133 — then re-run.`
    );
    process.exit(2);
  }

  console.log(`Deploying on ${NET.name} (chain ${NET.chainId}) from ${keys.deployer.address} …`);

  const usdcHash = await deployer.deployContract({
    abi: TestUSDCArtifact.abi,
    bytecode: TestUSDCArtifact.bytecode.object as Hex,
  });
  const usdcRcpt = await publicClient.waitForTransactionReceipt({ hash: usdcHash });
  const testUSDC = usdcRcpt.contractAddress!;
  txHashes.testUSDC = usdcHash;
  console.log(`TestUSDC: ${testUSDC} (tx ${usdcHash})`);

  const regHash = await deployer.deployContract({
    abi: RegistryArtifact.abi,
    bytecode: RegistryArtifact.bytecode.object as Hex,
    args: [keys.gateway.address],
  });
  const regRcpt = await publicClient.waitForTransactionReceipt({ hash: regHash });
  const registry = regRcpt.contractAddress!;
  txHashes.registry = regHash;
  console.log(`MandateRegistry: ${registry} (gateway = ${keys.gateway.address}, tx ${regHash})`);

  // The payer needs a little gas money to call the token faucet on testnet:
  // on local anvil it was funded above; on public testnet the deployer tops it up.
  const payerBal = await publicClient.getBalance({ address: keys.payer.address });
  if (payerBal < parseEther("0.05")) {
    const top = await deployer.sendTransaction({ to: keys.payer.address, value: parseEther("0.05") });
    await publicClient.waitForTransactionReceipt({ hash: top });
    txHashes.payerTopUp = top;
    console.log(`Topped up payer gas: ${top}`);
  }

  // Fund the payer with demo tUSDC from the token's testnet faucet.
  const payerWallet = walletClient(keys.payer);
  const mintHash = await payerWallet.writeContract({
    address: testUSDC,
    abi: ERC20_ABI,
    functionName: "faucet",
    args: [100_000_000n], // 100 tUSDC
  });
  await publicClient.waitForTransactionReceipt({ hash: mintHash });
  txHashes.payerMint = mintHash;
  console.log(`Minted 100 tUSDC to payer ${keys.payer.address} (tx ${mintHash})`);

  // The gateway needs a little gas money for settlement txs on testnet:
  // on local anvil it was funded above; on public testnet the deployer tops it up.
  const gwBal = await publicClient.getBalance({ address: keys.gateway.address });
  if (gwBal < parseEther("0.05")) {
    const top = await deployer.sendTransaction({ to: keys.gateway.address, value: parseEther("0.05") });
    await publicClient.waitForTransactionReceipt({ hash: top });
    txHashes.gatewayTopUp = top;
    console.log(`Topped up gateway gas: ${top}`);
  }

  const dep: Deployments = {
    network: NET.name,
    chainId: NET.chainId,
    testUSDC,
    registry,
    deployer: keys.deployer.address,
    gateway: keys.gateway.address,
    payer: keys.payer.address,
    seller: keys.seller.address,
    txHashes,
  };
  writeFileSync(new URL("../deployments.json", import.meta.url), JSON.stringify(dep, null, 2));
  console.log("Wrote deployments.json");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
