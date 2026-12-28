import { getAddress, isAddress, type Address } from "viem";
import { ZERO_ADDRESS, ZERO_BYTES32, type BaseNetworkId } from "../base/constants.js";
import { extractBuilderCodeSuffix } from "../builder-code/index.js";

export interface AgentSpendPolicy {
  active?: boolean;
  maxPerTxAtomic: string | bigint;
  maxDailyAtomic: string | bigint;
  expiresAtUnix: number;
  enforceAllowlist?: boolean;
  allowedRecipients?: string[];
  allowedNetworks?: BaseNetworkId[];
  requireBuilderCode?: boolean;
  expectedBuilderCode?: string;
}

export interface AgentSpendRequest {
  network: BaseNetworkId;
  recipient: string;
  amountAtomic: string | bigint;
  paymentRef: string;
  timestampUnix?: number;
  currentDailySpentAtomic?: string | bigint;
  usedPaymentRefs?: string[];
  calldata?: string;
  builderCodes?: string[];
}

export interface PolicyEvaluationChecks {
  active: boolean;
  notExpired: boolean;
  networkAllowed: boolean;
  validRecipient: boolean;
  recipientAllowed: boolean;
  positiveAmount: boolean;
  withinPerTxCap: boolean;
  withinDailyCap: boolean;
  validPaymentRef: boolean;
  uniquePaymentRef: boolean;
  builderCodeSatisfied: boolean;
}

export interface PolicyEvaluationResult {
  allowed: boolean;
  decision: "ALLOW" | "DENY";
  reasons: string[];
  projectedDailySpentAtomic: string;
  remainingDailyAtomic: string;
  checks: PolicyEvaluationChecks;
}

const BYTES32_RE = /^0x[0-9a-fA-F]{64}$/;

function toBigIntStrict(value: string | bigint, label: string): bigint {
  if (typeof value === "bigint") {
    return value;
  }
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    return BigInt(value.trim());
  }
  throw new Error(`Invalid integer amount for ${label}: "${String(value)}"`);
}

/**
 * Deterministic off-chain spend policy evaluator mirroring contracts/BaseAgentSpendGuard.sol.
 */
export function evaluateSpendPolicy(
  policy: AgentSpendPolicy,
  request: AgentSpendRequest
): PolicyEvaluationResult {
  const reasons: string[] = [];
  const now = request.timestampUnix ?? Math.floor(Date.now() / 1000);

  const active = policy.active ?? true;
  const maxPerTx = toBigIntStrict(policy.maxPerTxAtomic, "maxPerTxAtomic");
  const maxDaily = toBigIntStrict(policy.maxDailyAtomic, "maxDailyAtomic");
  const amount = toBigIntStrict(request.amountAtomic, "amountAtomic");
  const currentDailySpent = toBigIntStrict(
    request.currentDailySpentAtomic ?? 0n,
    "currentDailySpentAtomic"
  );

  if (!active) {
    reasons.push("POLICY_INACTIVE: Agent spend policy is paused or inactive.");
  }

  const notExpired = policy.expiresAtUnix === 0 || now <= policy.expiresAtUnix;
  if (!notExpired) {
    reasons.push(`POLICY_EXPIRED: Current timestamp ${now} exceeds expiry ${policy.expiresAtUnix}.`);
  }

  const allowedNetworks = policy.allowedNetworks ?? ["mainnet", "sepolia"];
  const networkAllowed = allowedNetworks.includes(request.network);
  if (!networkAllowed) {
    reasons.push(`NETWORK_NOT_ALLOWED: Network "${request.network}" is not permitted by policy.`);
  }

  let normalizedRecipient: Address | null = null;
  let validRecipient = false;
  if (isAddress(request.recipient)) {
    normalizedRecipient = getAddress(request.recipient);
    validRecipient = normalizedRecipient.toLowerCase() !== ZERO_ADDRESS;
  }
  if (!validRecipient) {
    reasons.push("INVALID_RECIPIENT: Recipient must be a valid non-zero EVM address.");
  }

  const enforceAllowlist =
    policy.enforceAllowlist ?? (policy.allowedRecipients !== undefined && policy.allowedRecipients.length > 0);
  let recipientAllowed = true;
  if (enforceAllowlist) {
    const normalizedAllowlist = new Set(
      (policy.allowedRecipients ?? [])
        .filter((addr) => isAddress(addr))
        .map((addr) => getAddress(addr).toLowerCase())
    );
    recipientAllowed =
      normalizedRecipient !== null && normalizedAllowlist.has(normalizedRecipient.toLowerCase());
    if (!recipientAllowed) {
      reasons.push(`RECIPIENT_NOT_ALLOWED: Recipient ${request.recipient} is not on the policy allowlist.`);
    }
  }

  const positiveAmount = amount > 0n;
  if (!positiveAmount) {
    reasons.push("ZERO_AMOUNT: Spend amount must be strictly greater than zero.");
  }

  const withinPerTxCap = amount <= maxPerTx;
  if (!withinPerTxCap) {
    reasons.push(`PER_TX_CAP_EXCEEDED: Amount ${amount.toString()} exceeds per-tx cap ${maxPerTx.toString()}.`);
  }

  const projectedDailySpent = currentDailySpent + amount;
  const withinDailyCap = projectedDailySpent <= maxDaily;
  if (!withinDailyCap) {
    reasons.push(
      `DAILY_CAP_EXCEEDED: Projected 24h spend ${projectedDailySpent.toString()} exceeds daily cap ${maxDaily.toString()}.`
    );
  }

  const refNormalized = request.paymentRef.trim().toLowerCase();
  const validPaymentRef = BYTES32_RE.test(refNormalized) && refNormalized !== ZERO_BYTES32;
  if (!validPaymentRef) {
    reasons.push("INVALID_PAYMENT_REF: paymentRef must be a non-zero 32-byte hex string (0x + 64 hex chars).");
  }

  const usedSet = new Set((request.usedPaymentRefs ?? []).map((r) => r.trim().toLowerCase()));
  const uniquePaymentRef = validPaymentRef && !usedSet.has(refNormalized);
  if (validPaymentRef && !uniquePaymentRef) {
    reasons.push(`PAYMENT_REF_REPLAYED: paymentRef ${request.paymentRef} has already been consumed.`);
  }

  let builderCodeSatisfied = true;
  if (policy.requireBuilderCode) {
    const detectedCodes = new Set<string>(request.builderCodes ?? []);
    if (request.calldata) {
      const extracted = extractBuilderCodeSuffix(request.calldata);
      if (extracted.found) {
        for (const c of extracted.codes) {
          detectedCodes.add(c);
        }
      }
    }
    if (policy.expectedBuilderCode) {
      builderCodeSatisfied = detectedCodes.has(policy.expectedBuilderCode.trim());
      if (!builderCodeSatisfied) {
        reasons.push(
          `BUILDER_CODE_MISSING: Expected ERC-8021 Base Builder Code "${policy.expectedBuilderCode}" was not found.`
        );
      }
    } else {
      builderCodeSatisfied = detectedCodes.size > 0;
      if (!builderCodeSatisfied) {
        reasons.push("BUILDER_CODE_MISSING: Policy requires at least one ERC-8021 Base Builder Code.");
      }
    }
  }

  const remainingDaily = maxDaily > projectedDailySpent ? maxDaily - projectedDailySpent : 0n;
  const allowed = reasons.length === 0;

  return {
    allowed,
    decision: allowed ? "ALLOW" : "DENY",
    reasons,
    projectedDailySpentAtomic: projectedDailySpent.toString(),
    remainingDailyAtomic: remainingDaily.toString(),
    checks: {
      active,
      notExpired,
      networkAllowed,
      validRecipient,
      recipientAllowed,
      positiveAmount,
      withinPerTxCap,
      withinDailyCap,
      validPaymentRef,
      uniquePaymentRef,
      builderCodeSatisfied
    }
  };
}
