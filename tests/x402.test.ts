import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { privateKeyToAccount } from "viem/accounts";
import {
  EIP3009_TRANSFER_TYPES,
  FileReplayStore,
  MemoryReplayStore,
  buildBaseX402Challenge,
  verifyBaseX402Eip3009,
  withBaseX402,
  type X402PaymentPayload,
} from "../src/x402/index.js";

const SIGNER = privateKeyToAccount(
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
);
const PAY_TO = "0x0EAa4D0e6776d78DEB6569c05563F45F22c16Db5";

async function signBaseX402(
  network: "mainnet" | "sepolia",
  amountAtomic: string,
  nonce: `0x${string}`,
  validBefore = "2000000000",
): Promise<X402PaymentPayload> {
  const built = buildBaseX402Challenge({
    network,
    payTo: PAY_TO,
    amountAtomic,
    resourceUrl: "https://api.example.org/base-agent",
    builderCode: "meshfrontlab",
  });
  const authorization = {
    from: SIGNER.address,
    to: built.challenge.accepts[0].payTo,
    value: amountAtomic,
    validAfter: "0",
    validBefore,
    nonce,
  };
  const signature = await SIGNER.signTypedData({
    domain: built.domain,
    types: EIP3009_TRANSFER_TYPES,
    primaryType: "TransferWithAuthorization",
    message: {
      from: authorization.from,
      to: authorization.to,
      value: BigInt(authorization.value),
      validAfter: BigInt(authorization.validAfter),
      validBefore: BigInt(authorization.validBefore),
      nonce: authorization.nonce,
    },
  });
  return {
    x402Version: 2,
    scheme: "exact",
    network: built.challenge.accepts[0].network,
    asset: built.challenge.accepts[0].asset,
    payload: {
      signature,
      authorization,
    },
  };
}

describe("Base x402 v2 EIP-3009 rail & middleware", () => {
  it("verifies signed EIP-3009 authorization and rejects replays", async () => {
    const nonce = `0x${"aa".repeat(32)}` as `0x${string}`;
    const payload = await signBaseX402("mainnet", "1000000", nonce);
    const replay = new MemoryReplayStore();

    const first = await verifyBaseX402Eip3009(
      payload,
      { network: "mainnet", payTo: PAY_TO, requiredAmountAtomic: "1000000" },
      { nowUnix: 1_750_000_000, replayStore: replay },
    );
    expect(first.valid).toBe(true);
    expect(first.payer).toBe(SIGNER.address);

    const second = await verifyBaseX402Eip3009(
      payload,
      { network: "mainnet", payTo: PAY_TO, requiredAmountAtomic: "1000000" },
      { nowUnix: 1_750_000_000, replayStore: replay },
    );
    expect(second.valid).toBe(false);
  });

  it("gates HTTP requests cleanly: 402 -> valid EIP-3009 200 -> persistent FileReplayStore 402 -> malformed header 402", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "base-x402-"));
    const replayPath = path.join(tmp, "replays.json");
    const handler = withBaseX402(
      async (_req, ctx) =>
        new Response(JSON.stringify({ ok: true, payer: ctx.verification.payer }), {
          headers: { "content-type": "application/json" },
        }),
      {
        network: "mainnet",
        payTo: PAY_TO,
        amountAtomic: "500000",
        builderCode: "meshfrontlab",
        replayStore: new FileReplayStore(replayPath),
        nowUnix: () => 1_750_000_000,
      },
    );

    const unpaid = await handler(new Request("https://api.example.org/base-agent"));
    expect(unpaid.status).toBe(402);
    expect(unpaid.headers.get("PAYMENT-REQUIRED")).toBeTruthy();

    const malformed = await handler(
      new Request("https://api.example.org/base-agent", {
        headers: { "payment-signature": "not-valid-base64-or-json" },
      }),
    );
    expect(malformed.status).toBe(402);

    const nonce = `0x${"bb".repeat(32)}` as `0x${string}`;
    const signed = await signBaseX402("mainnet", "500000", nonce);
    const header = Buffer.from(JSON.stringify(signed), "utf8").toString("base64");

    const okRes = await handler(
      new Request("https://api.example.org/base-agent", {
        headers: { "payment-signature": header },
      }),
    );
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("PAYMENT-RESPONSE")).toBeTruthy();

    const replayRes = await handler(
      new Request("https://api.example.org/base-agent", {
        headers: { "payment-signature": header },
      }),
    );
    expect(replayRes.status).toBe(402);

    fs.rmSync(tmp, { recursive: true, force: true });
  });
});
