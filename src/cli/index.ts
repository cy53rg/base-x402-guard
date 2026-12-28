#!/usr/bin/env node
import { pathToFileURL } from "node:url";
import { parseEther } from "viem";
import {
  preflightBaseContract,
  preflightBaseNetwork,
  preflightBaseWallet
} from "../base/preflight.js";
import {
  appendBuilderCodeSuffix,
  encodeBuilderCodeSuffix,
  extractBuilderCodeSuffix
} from "../builder-code/index.js";
import { evaluateSpendPolicy } from "../policy/index.js";
import { buildBaseX402Challenge } from "../x402/index.js";
import { startStdioMcpServer } from "../mcp/server.js";

const VERSION = "0.1.0";

function printHelp(): void {
  const help = `base-x402-guard v${VERSION}
Preflight verifier, ERC-8021 Base Builder Code codec, x402 v2 EIP-3009 guard, and MCP server for Base agents.

Usage:
  base-x402-guard network [--network mainnet|sepolia] [--rpc URL]
  base-x402-guard contract <address> [--network mainnet|sepolia] [--rpc URL]
  base-x402-guard wallet <address> [--network mainnet|sepolia] [--min-eth 0.0002] [--required-usdc 1000000] [--rpc URL]
  base-x402-guard builder-code encode <codes...> [--calldata 0x...] [--replace]
  base-x402-guard builder-code decode <calldata>
  base-x402-guard x402 challenge --pay-to <address> --amount <atomic> [--network mainnet|sepolia] [--resource URL] [--builder-code CODE]
  base-x402-guard policy evaluate --policy <json> --request <json>
  base-x402-guard mcp
`;
  console.log(help);
}

function getFlag(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1 || idx + 1 >= args.length) {
    return undefined;
  }
  return args[idx + 1];
}

function hasFlag(args: string[], flag: string): boolean {
  return args.includes(flag);
}

export async function runCli(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;

  if (!command || command === "-h" || command === "--help" || command === "help") {
    printHelp();
    return 0;
  }

  if (command === "-v" || command === "--version") {
    console.log(VERSION);
    return 0;
  }

  if (command === "mcp") {
    await startStdioMcpServer();
    return 0;
  }

  if (command === "network") {
    const network = getFlag(rest, "--network") ?? "mainnet";
    const rpcUrl = getFlag(rest, "--rpc");
    const result = await preflightBaseNetwork(network, rpcUrl ? { rpcUrl } : undefined);
    console.log(JSON.stringify(result, null, 2));
    return result.ok ? 0 : 1;
  }

  if (command === "contract") {
    const address = rest[0];
    if (!address || address.startsWith("--")) {
      console.error("Error: contract address is required.");
      return 1;
    }
    const network = getFlag(rest, "--network") ?? "mainnet";
    const rpcUrl = getFlag(rest, "--rpc");
    const result = await preflightBaseContract(address, network, rpcUrl ? { rpcUrl } : undefined);
    console.log(JSON.stringify(result, null, 2));
    return result.ok ? 0 : 1;
  }

  if (command === "wallet") {
    const address = rest[0];
    if (!address || address.startsWith("--")) {
      console.error("Error: wallet address is required.");
      return 1;
    }
    const network = getFlag(rest, "--network") ?? "mainnet";
    const rpcUrl = getFlag(rest, "--rpc");
    const minEth = getFlag(rest, "--min-eth");
    const requiredUsdc = getFlag(rest, "--required-usdc");

    const result = await preflightBaseWallet(address, network, {
      ...(rpcUrl ? { rpcUrl } : {}),
      ...(minEth ? { minEthWei: parseEther(minEth) } : {}),
      ...(requiredUsdc ? { requiredUsdcAtomic: requiredUsdc } : {})
    });
    console.log(JSON.stringify(result, null, 2));
    return result.ok ? 0 : 1;
  }

  if (command === "builder-code") {
    const sub = rest[0];
    const subArgs = rest.slice(1);
    if (sub === "encode") {
      const calldata = getFlag(subArgs, "--calldata");
      const replaceExisting = hasFlag(subArgs, "--replace");
      const codes: string[] = [];
      for (let i = 0; i < subArgs.length; i++) {
        const token = subArgs[i];
        if (token === "--calldata") {
          i++;
          continue;
        }
        if (token === "--replace") {
          continue;
        }
        if (!token.startsWith("--")) {
          codes.push(token);
        }
      }
      if (codes.length === 0) {
        console.error("Error: provide at least one Base Builder Code to encode.");
        return 1;
      }
      const output = calldata
        ? appendBuilderCodeSuffix(calldata, codes, { replaceExisting })
        : encodeBuilderCodeSuffix(codes);
      console.log(JSON.stringify(output, null, 2));
      return 0;
    }

    if (sub === "decode") {
      const calldata = subArgs[0];
      if (!calldata) {
        console.error("Error: provide 0x-prefixed calldata hex to decode.");
        return 1;
      }
      const output = extractBuilderCodeSuffix(calldata);
      console.log(JSON.stringify(output, null, 2));
      return output.found ? 0 : 1;
    }

    console.error('Error: builder-code subcommand must be "encode" or "decode".');
    return 1;
  }

  if (command === "x402") {
    const sub = rest[0];
    const subArgs = rest.slice(1);
    if (sub === "challenge") {
      const payTo = getFlag(subArgs, "--pay-to");
      const amount = getFlag(subArgs, "--amount");
      const network = getFlag(subArgs, "--network") ?? "mainnet";
      const resourceUrl = getFlag(subArgs, "--resource") ?? "/api/resource";
      const description = getFlag(subArgs, "--description");
      const builderCode = getFlag(subArgs, "--builder-code");

      if (!payTo || !amount) {
        console.error("Error: --pay-to and --amount are required.");
        return 1;
      }

      const output = buildBaseX402Challenge({
        network,
        payTo,
        amountAtomic: amount,
        resourceUrl,
        description,
        builderCode
      });
      console.log(JSON.stringify(output, null, 2));
      return 0;
    }

    console.error('Error: x402 subcommand must be "challenge".');
    return 1;
  }

  if (command === "policy") {
    const sub = rest[0];
    const subArgs = rest.slice(1);
    if (sub === "evaluate") {
      const policyRaw = getFlag(subArgs, "--policy");
      const requestRaw = getFlag(subArgs, "--request");
      if (!policyRaw || !requestRaw) {
        console.error("Error: --policy and --request JSON strings are required.");
        return 1;
      }
      const result = evaluateSpendPolicy(JSON.parse(policyRaw), JSON.parse(requestRaw));
      console.log(JSON.stringify(result, null, 2));
      return result.allowed ? 0 : 1;
    }

    console.error('Error: policy subcommand must be "evaluate".');
    return 1;
  }

  console.error(`Unknown command: "${command}"`);
  printHelp();
  return 1;
}

const isMainModule =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMainModule) {
  runCli(process.argv.slice(2))
    .then((code) => {
      if (code !== 0) {
        process.exit(code);
      }
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
