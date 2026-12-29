import { pathToFileURL } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import {
  preflightBaseContract,
  preflightBaseNetwork,
  preflightBaseWallet,
  type BasePreflightOptions
} from "../base/preflight.js";
import {
  appendBuilderCodeSuffix,
  encodeBuilderCodeSuffix,
  extractBuilderCodeSuffix
} from "../builder-code/index.js";
import { evaluateSpendPolicy } from "../policy/index.js";
import { evaluatePqReadiness } from "../pq/index.js";
import {
  MemoryReplayStore,
  buildBaseX402Challenge,
  parsePaymentHeaderSafe,
  verifyBaseX402Eip3009,
  type ReplayStore
} from "../x402/index.js";

export interface BaseX402GuardMcpOptions {
  preflightOptions?: BasePreflightOptions;
  replayStore?: ReplayStore;
}

function asJsonText(value: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(value, null, 2)
      }
    ]
  };
}

export function createBaseX402GuardMcpServer(options?: BaseX402GuardMcpOptions): McpServer {
  const server = new McpServer({
    name: "base-x402-guard",
    version: "0.1.0"
  });

  const replayStore = options?.replayStore ?? new MemoryReplayStore();

  // 1. base_preflight_network
  server.tool(
    "base_preflight_network",
    "Verify Base Mainnet (8453) or Base Sepolia (84532) RPC health, chainId match, block height, gas price, and USDC config.",
    {
      network: z.enum(["mainnet", "sepolia"]).default("mainnet"),
      rpcUrl: z.string().url().optional()
    },
    async ({ network, rpcUrl }) => {
      const result = await preflightBaseNetwork(network, {
        ...options?.preflightOptions,
        ...(rpcUrl ? { rpcUrl } : {})
      });
      return asJsonText(result);
    }
  );

  // 2. base_preflight_contract
  server.tool(
    "base_preflight_contract",
    "Inspect a Base contract for deployed bytecode, EIP-1967 proxy/beacon slots, EIP-1167 clones, Coinbase Smart Wallet v1 implementation, and EIP-1271 support.",
    {
      address: z.string().min(42),
      network: z.enum(["mainnet", "sepolia"]).default("mainnet"),
      rpcUrl: z.string().url().optional()
    },
    async ({ address, network, rpcUrl }) => {
      const result = await preflightBaseContract(address, network, {
        ...options?.preflightOptions,
        ...(rpcUrl ? { rpcUrl } : {})
      });
      return asJsonText(result);
    }
  );

  // 3. base_preflight_wallet
  server.tool(
    "base_preflight_wallet",
    "Verify Base wallet ETH gas readiness, USDC balance, EOA vs Coinbase Smart Wallet / EIP-1271 classification, and payment readiness.",
    {
      address: z.string().min(42),
      network: z.enum(["mainnet", "sepolia"]).default("mainnet"),
      minEthWei: z.string().regex(/^\d+$/).optional(),
      requiredUsdcAtomic: z.string().regex(/^\d+$/).optional(),
      rpcUrl: z.string().url().optional()
    },
    async ({ address, network, minEthWei, requiredUsdcAtomic, rpcUrl }) => {
      const result = await preflightBaseWallet(address, network, {
        ...options?.preflightOptions,
        ...(rpcUrl ? { rpcUrl } : {}),
        ...(minEthWei ? { minEthWei } : {}),
        ...(requiredUsdcAtomic ? { requiredUsdcAtomic } : {})
      });
      return asJsonText(result);
    }
  );

  // 4. base_encode_builder_code
  server.tool(
    "base_encode_builder_code",
    "Encode Base Builder Codes into an ERC-8021 Schema 0 calldata suffix, optionally append to transaction calldata, or decode an existing suffix.",
    {
      mode: z.enum(["encode", "append", "decode"]).default("encode"),
      codes: z.array(z.string().min(1)).optional(),
      calldata: z.string().startsWith("0x").optional(),
      replaceExisting: z.boolean().optional()
    },
    async ({ mode, codes, calldata, replaceExisting }) => {
      if (mode === "decode") {
        if (!calldata) {
          throw new Error("calldata is required when mode is 'decode'.");
        }
        return asJsonText(extractBuilderCodeSuffix(calldata));
      }
      if (!codes || codes.length === 0) {
        throw new Error("codes array with at least one Base Builder Code is required.");
      }
      if (mode === "append") {
        const result = appendBuilderCodeSuffix(calldata ?? "0x", codes, { replaceExisting });
        return asJsonText(result);
      }
      const result = encodeBuilderCodeSuffix(codes);
      return asJsonText(result);
    }
  );

  // 5. base_x402_challenge
  server.tool(
    "base_x402_challenge",
    "Construct an x402 v2 PAYMENT-REQUIRED challenge and EIP-712 domain for Base Mainnet or Base Sepolia USDC.",
    {
      network: z.enum(["mainnet", "sepolia"]).default("mainnet"),
      payTo: z.string().min(42),
      amountAtomic: z.string().regex(/^\d+$/),
      resourceUrl: z.string().min(1),
      description: z.string().optional(),
      mimeType: z.string().optional(),
      maxTimeoutSeconds: z.number().int().positive().optional(),
      builderCode: z.string().optional()
    },
    async (args) => {
      const result = buildBaseX402Challenge(args);
      return asJsonText(result);
    }
  );

  // 6. base_x402_verify_eip3009
  server.tool(
    "base_x402_verify_eip3009",
    "Cryptographically verify a Base x402 v2 EIP-3009 TransferWithAuthorization USDC signature with replay protection.",
    {
      network: z.enum(["mainnet", "sepolia"]).default("mainnet"),
      payTo: z.string().min(42),
      requiredAmountAtomic: z.string().regex(/^\d+$/),
      paymentHeader: z.string().min(1),
      nowUnix: z.number().int().optional(),
      consumeNonce: z.boolean().default(true)
    },
    async ({ network, payTo, requiredAmountAtomic, paymentHeader, nowUnix, consumeNonce }) => {
      const parsed = parsePaymentHeaderSafe(paymentHeader);
      if (!parsed.ok) {
        return asJsonText({
          valid: false,
          reason: parsed.reason,
          network
        });
      }
      const result = await verifyBaseX402Eip3009(
        parsed.payload,
        { network, payTo, requiredAmountAtomic },
        { nowUnix, replayStore, consumeNonce }
      );
      return asJsonText(result);
    }
  );

  // 7. base_evaluate_policy
  server.tool(
    "base_evaluate_policy",
    "Evaluate a proposed Base agent USDC spend against BaseAgentSpendGuard caps, expiry, allowlist, paymentRef replay, and ERC-8021 Builder Code rules.",
    {
      policy: z.object({
        active: z.boolean().optional(),
        maxPerTxAtomic: z.string().regex(/^\d+$/),
        maxDailyAtomic: z.string().regex(/^\d+$/),
        expiresAtUnix: z.number().int().nonnegative(),
        enforceAllowlist: z.boolean().optional(),
        allowedRecipients: z.array(z.string()).optional(),
        allowedNetworks: z.array(z.enum(["mainnet", "sepolia"])).optional(),
        requireBuilderCode: z.boolean().optional(),
        expectedBuilderCode: z.string().optional()
      }),
      request: z.object({
        network: z.enum(["mainnet", "sepolia"]),
        recipient: z.string(),
        amountAtomic: z.string().regex(/^\d+$/),
        paymentRef: z.string(),
        timestampUnix: z.number().int().optional(),
        currentDailySpentAtomic: z.string().regex(/^\d+$/).optional(),
        usedPaymentRefs: z.array(z.string()).optional(),
        calldata: z.string().optional(),
        builderCodes: z.array(z.string()).optional()
      })
    },
    async ({ policy, request }) => {
      const result = evaluateSpendPolicy(policy, request);
      return asJsonText(result);
    }
  );

  // 8. base_pq_readiness
  server.tool(
    "base_pq_readiness",
    "Evaluate post-quantum readiness for a Base account, smart wallet, or x402 payment rail and return a deterministic PASS/WARN/FAIL score, findings, and ERC-4337/EIP-7932/ML-DSA migration guidance.",
    {
      address: z.string().optional(),
      chain: z.string().default("base-mainnet"),
      outboundTxCount: z.number().int().nonnegative().default(0),
      isSmartAccount: z.boolean().default(false),
      staticUpgradeAdmin: z.boolean().default(false),
      hardcodedEcrecoverOrBn254: z.boolean().default(false),
      hasHybridReceipts: z.boolean().default(false),
      hasCbom: z.boolean().default(false),
      tlsHybridKex: z.boolean().default(false)
    },
    async (args) => {
      const result = evaluatePqReadiness({ ...args, chain: args.chain ?? "base-mainnet" });
      return asJsonText(result);
    }
  );

  return server;
}

export async function startStdioMcpServer(options?: BaseX402GuardMcpOptions): Promise<void> {
  const server = createBaseX402GuardMcpServer(options);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

const isMainModule =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMainModule) {
  startStdioMcpServer().catch((err) => {
    console.error("Failed to start base-x402-guard MCP server:", err);
    process.exit(1);
  });
}
