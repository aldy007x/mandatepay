import { createPublicClient, createWalletClient, http, parseAbi, type Account } from "viem";
import { NET, chainOf } from "./config.js";

export const publicClient = createPublicClient({
  chain: chainOf(NET),
  transport: http(NET.rpc),
});

export function walletClient(account: Account) {
  return createWalletClient({
    account,
    chain: chainOf(NET),
    transport: http(NET.rpc),
  });
}

export const ERC20_ABI = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function nonces(address owner) view returns (uint256)",
  "function permit(address owner, address spender, uint256 value, uint256 deadline, uint8 v, bytes32 r, bytes32 s)",
  "function transferFrom(address from, address to, uint256 amount) returns (bool)",
  "function faucet(uint256 amount)",
  "function name() view returns (string)",
]);

export const REGISTRY_ABI = parseAbi([
  "function record(bytes32 mandateHash, address payer, address payee, address token, uint256 amount, bytes32 purposeHash, bytes32 nonce) returns (uint256)",
  "function nonceUsed(address payer, bytes32 nonce) view returns (bool)",
  "function settlementCount() view returns (uint256)",
  "function settlements(uint256 id) view returns (bytes32 mandateHash, address payer, address payee, address token, uint256 amount, bytes32 purposeHash, uint256 settledAt)",
]);
