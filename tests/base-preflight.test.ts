import { describe, expect, it } from "vitest";
import {
  BASE_NETWORKS,
  EIP1271_MAGIC_VALUE,
  preflightBaseContract,
  preflightBaseNetwork,
  preflightBaseWallet,
  type RpcCallFn,
} from "../src/base/index.js";

function makeRpc(overrides: Partial<Record<string, unknown>> = {}): RpcCallFn {
  return async (method: string, params?: unknown[]) => {
    if (method in overrides) {
      const val = overrides[method];
      return typeof val === "function" ? (val as (p?: unknown[]) => unknown)(params) : val;
    }
    if (method === "eth_chainId") return "0x2105"; // 8453
    if (method === "eth_blockNumber") return "0x186a00";
    if (method === "eth_gasPrice") return "0x3b9aca00";
    if (method === "eth_maxPriorityFeePerGas") return "0x5f5e100";
    if (method === "eth_getCode") return "0x60806040526004361061004157";
    if (method === "eth_getStorageAt") return `0x${"00".repeat(32)}`;
    if (method === "eth_getBalance") return "0xde0b6b3a7640000"; // 1 ETH
    if (method === "eth_call") {
      const callObj = (params?.[0] ?? {}) as { data?: string };
      if (callObj.data?.startsWith("0x1626ba7e")) {
        return `${EIP1271_MAGIC_VALUE}${"00".repeat(28)}`;
      }
      // balanceOf -> 25 USDC (25_000_000)
      return `0x${(25_000_000n).toString(16).padStart(64, "0")}`;
    }
    return "0x";
  };
}

describe("Base Mainnet & Sepolia preflight verifier", () => {
  it("verifies Base Mainnet chainId 8453 and USDC address", async () => {
    const res = await preflightBaseNetwork("mainnet", { rpcCall: makeRpc() });
    expect(res.ok).toBe(true);
    expect(res.actualChainId).toBe(8453);
    expect(res.usdcAddress).toBe("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913");
  });

  it("flags chainId mismatch cleanly", async () => {
    const res = await preflightBaseNetwork("mainnet", {
      rpcCall: makeRpc({ eth_chainId: "0x1" }),
    });
    expect(res.ok).toBe(false);
    expect(res.chainIdMatches).toBe(false);
  });

  it("detects EIP-1967 proxy and EIP-1271 smart wallet support", async () => {
    const implSlot = "0x000000000000000000000000000100aba0000000000000000000000000000001";
    const res = await preflightBaseContract(
      "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      "mainnet",
      {
        rpcCall: makeRpc({
          eth_getStorageAt: (p?: unknown[]) =>
            p?.[1] === "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc"
              ? implSlot
              : `0x${"00".repeat(32)}`,
        }),
      },
    );
    expect(res.ok).toBe(true);
    expect(res.isContract).toBe(true);
    expect(res.proxyKind).toBe("eip1967-transparent-or-uups");
    expect(res.eip1271Supported).toBe(true);
  });

  it("verifies wallet ETH gas readiness and USDC balance", async () => {
    const res = await preflightBaseWallet(
      "0x0EAa4D0e6776d78DEB6569c05563F45F22c16Db5",
      "mainnet",
      {
        rpcCall: makeRpc({ eth_getCode: "0x" }),
        requiredUsdcAtomic: "10000000",
      },
    );
    expect(res.ok).toBe(true);
    expect(res.walletType).toBe("eoa");
    expect(res.gasReady).toBe(true);
    expect(res.usdcReady).toBe(true);
    expect(res.usdcBalanceAtomic).toBe("25000000");
  });
});
