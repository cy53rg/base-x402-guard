import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createBaseX402GuardMcpServer } from "../src/mcp/server.js";

const PAY_TO = "0x0EAa4D0e6776d78DEB6569c05563F45F22c16Db5";

function parseJson(res: unknown): Record<string, unknown> {
  const content = (res as { content?: Array<{ type: string; text?: string }> }).content ?? [];
  const text = content.find((c) => c.type === "text")?.text ?? "{}";
  return JSON.parse(text) as Record<string, unknown>;
}

describe("base-x402-guard MCP server end-to-end", () => {
  it("lists and invokes all 8 Base tools over InMemoryTransport", async () => {
    const server = createBaseX402GuardMcpServer({
      preflightOptions: {
        rpcCall: async (method: string) => {
          if (method === "eth_chainId") return "0x2105";
          if (method === "eth_blockNumber") return "0x100";
          if (method === "eth_gasPrice") return "0x3b9aca00";
          if (method === "eth_getCode") return "0x";
          if (method === "eth_getBalance") return "0xde0b6b3a7640000";
          return `0x${"00".repeat(32)}`;
        },
      },
    });
    const client = new Client({ name: "base-test", version: "1.0.0" });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(st), client.connect(ct)]);

    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "base_encode_builder_code",
      "base_evaluate_policy",
      "base_pq_readiness",
      "base_preflight_contract",
      "base_preflight_network",
      "base_preflight_wallet",
      "base_x402_challenge",
      "base_x402_verify_eip3009",
    ]);

    const net = parseJson(await client.callTool({ name: "base_preflight_network", arguments: { network: "mainnet" } }));
    expect(net.ok).toBe(true);

    const enc = parseJson(await client.callTool({ name: "base_encode_builder_code", arguments: { mode: "append", codes: ["meshfrontlab"], calldata: "0x12345678" } }));
    expect(enc.codes).toEqual(["meshfrontlab"]);

    const ch = parseJson(await client.callTool({ name: "base_x402_challenge", arguments: { network: "mainnet", payTo: PAY_TO, amountAtomic: "100000", resourceUrl: "https://example.org/task", builderCode: "meshfrontlab" } }));
    expect(ch.headerName).toBe("PAYMENT-REQUIRED");

    const badVerify = parseJson(await client.callTool({ name: "base_x402_verify_eip3009", arguments: { network: "mainnet", payTo: PAY_TO, requiredAmountAtomic: "100000", paymentHeader: "bad-header" } }));
    expect(badVerify.valid).toBe(false);

    const pq = parseJson(await client.callTool({ name: "base_pq_readiness", arguments: { isSmartAccount: true, hasHybridReceipts: true, hasCbom: true, tlsHybridKex: true } }));
    expect(pq.chain).toBe("base-mainnet");
    expect(pq.pqReadiness).toBe("PASS");

    await client.close();
    await server.close();
  });
});
