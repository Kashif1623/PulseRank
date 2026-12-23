// The EURC approval: exactly the swap amount, only to the official V2 router, never unlimited.
import { decodeFunctionData, encodeFunctionData, erc20Abi, isAddressEqual, maxUint256, type Address, type Hex } from "viem";
import { EURC_ADDRESS, PEACH_V2_ROUTER } from "./constants";
import { PeachSwapError } from "./errors";

export interface ApprovalCall {
  to: Address;
  data: Hex;
  spender: Address;
  amount: bigint;
}

export function buildExactApproval(amountIn: bigint): ApprovalCall {
  if (amountIn <= 0n || amountIn >= maxUint256) throw new PeachSwapError("INVALID_INPUT", "Approval amount must be a positive, finite amount.");
  return {
    to: EURC_ADDRESS,
    spender: PEACH_V2_ROUTER,
    amount: amountIn,
    data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [PEACH_V2_ROUTER, amountIn] }),
  };
}

/** Decodes the calldata we are about to send and refuses anything that is not the exact swap approval. */
export function assertExactApproval(call: { to: Address; data: Hex }, amountIn: bigint): void {
  if (!isAddressEqual(call.to, EURC_ADDRESS)) throw new PeachSwapError("TOKEN_MISMATCH", "Approval is not for EURC.");
  let decoded;
  try {
    decoded = decodeFunctionData({ abi: erc20Abi, data: call.data });
  } catch {
    throw new PeachSwapError("UNLIMITED_APPROVAL", "Approval calldata could not be read.");
  }
  if (decoded.functionName !== "approve") throw new PeachSwapError("UNLIMITED_APPROVAL", "Call is not an approval.");
  const [spender, value] = decoded.args;
  if (!isAddressEqual(spender, PEACH_V2_ROUTER)) throw new PeachSwapError("INVALID_SPENDER", "Approval spender is not the official Peach V2 router.");
  if (value !== amountIn || value >= maxUint256 / 2n) throw new PeachSwapError("UNLIMITED_APPROVAL", "Approval amount is not exactly the swap amount.");
}

/** True when the router already has enough allowance, so no approval transaction is needed. */
export function allowanceCovers(currentAllowance: bigint, amountIn: bigint): boolean {
  return currentAllowance >= amountIn;
}
