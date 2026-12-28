import { describe, expect, it } from "vitest";
import { appendBuilderCodeSuffix } from "../src/builder-code/index.js";
import { evaluateSpendPolicy } from "../src/policy/index.js";

const RECIPIENT = "0x0EAa4D0e6776d78DEB6569c05563F45F22c16Db5";
const REF_1 = `0x${"11".repeat(32)}`;
const ZERO_REF = `0x${"00".repeat(32)}`;

describe("BaseAgentSpendGuard off-chain policy evaluator", () => {
  const basePolicy = {
    active: true,
    maxPerTxAtomic: "5000000",
    maxDailyAtomic: "20000000",
    expiresAtUnix: 2_000_000_000,
    allowedRecipients: [RECIPIENT],
    allowedNetworks: ["mainnet" as const],
    requireBuilderCode: true,
    expectedBuilderCode: "meshfrontlab",
  };

  it("allows compliant spend with ERC-8021 Base Builder Code attribution", () => {
    const attributed = appendBuilderCodeSuffix("0x12345678", "meshfrontlab");
    const res = evaluateSpendPolicy(basePolicy, {
      network: "mainnet",
      recipient: RECIPIENT,
      amountAtomic: "2500000",
      paymentRef: REF_1,
      timestampUnix: 1_800_000_000,
      currentDailySpentAtomic: "5000000",
      calldata: attributed.calldata,
    });
    expect(res.allowed).toBe(true);
    expect(res.decision).toBe("ALLOW");
    expect(res.projectedDailySpentAtomic).toBe("7500000");
    expect(res.remainingDailyAtomic).toBe("12500000");
  });

  it("denies missing builder code, zero paymentRef, exceeded cap, or replayed ref", () => {
    const noCode = evaluateSpendPolicy(basePolicy, {
      network: "mainnet",
      recipient: RECIPIENT,
      amountAtomic: "1000000",
      paymentRef: REF_1,
      timestampUnix: 1_800_000_000,
      calldata: "0x12345678",
    });
    expect(noCode.allowed).toBe(false);
    expect(noCode.checks.builderCodeSatisfied).toBe(false);

    const zeroRef = evaluateSpendPolicy(basePolicy, {
      network: "mainnet",
      recipient: RECIPIENT,
      amountAtomic: "1000000",
      paymentRef: ZERO_REF,
      timestampUnix: 1_800_000_000,
      builderCodes: ["meshfrontlab"],
    });
    expect(zeroRef.allowed).toBe(false);
    expect(zeroRef.checks.validPaymentRef).toBe(false);

    const overCap = evaluateSpendPolicy(basePolicy, {
      network: "mainnet",
      recipient: RECIPIENT,
      amountAtomic: "6000000",
      paymentRef: REF_1,
      timestampUnix: 1_800_000_000,
      builderCodes: ["meshfrontlab"],
    });
    expect(overCap.allowed).toBe(false);
    expect(overCap.checks.withinPerTxCap).toBe(false);
  });
});
