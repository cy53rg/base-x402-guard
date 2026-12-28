import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  getAddress,
  isAddress,
  isHex,
  recoverTypedDataAddress,
  type Address,
  type Hex
} from "viem";
import {
  ZERO_ADDRESS,
  getBaseNetwork,
  type BaseNetworkConfig,
  type BaseNetworkId
} from "../base/constants.js";

export const X402_VERSION = 2;
export const MAX_PAYMENT_HEADER_BYTES = 16_384;

export const EIP3009_TRANSFER_TYPES = {
  TransferWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" }
  ]
} as const;

export interface UsdcEip712Domain {
  name: string;
  version: string;
  chainId: number;
  verifyingContract: Address;
}

export interface X402PaymentRequirement {
  scheme: "exact";
  network: `eip155:${number}`;
  amount: string;
  asset: Address;
  payTo: Address;
  maxTimeoutSeconds: number;
  extra: {
    name: string;
    version: string;
    builderCode?: string;
  };
}

export interface X402PaymentChallenge {
  x402Version: 2;
  resource: {
    url: string;
    description?: string;
    mimeType?: string;
  };
  accepts: [X402PaymentRequirement];
}

export interface BuildBaseX402ChallengeOptions {
  network?: BaseNetworkId | string;
  payTo: string;
  amountAtomic: string | bigint;
  resourceUrl: string;
  description?: string;
  mimeType?: string;
  maxTimeoutSeconds?: number;
  builderCode?: string;
}

export interface BuiltBaseX402Challenge {
  challenge: X402PaymentChallenge;
  headerName: "PAYMENT-REQUIRED";
  headerValue: string;
  domain: UsdcEip712Domain;
}

export interface Eip3009Authorization {
  from: Address;
  to: Address;
  value: string;
  validAfter: string;
  validBefore: string;
  nonce: Hex;
}

export interface X402PaymentPayload {
  x402Version: number;
  scheme?: string;
  network?: string;
  asset?: string;
  payload: {
    signature: Hex;
    authorization: Eip3009Authorization;
  };
}

export interface ReplayStore {
  has(key: string, nowUnix?: number): boolean;
  consume(key: string, expiresAtUnix: number, nowUnix?: number): boolean;
}

export class MemoryReplayStore implements ReplayStore {
  private readonly entries = new Map<string, number>();

  private prune(nowUnix: number): void {
    for (const [k, exp] of this.entries.entries()) {
      if (exp > 0 && exp <= nowUnix) {
        this.entries.delete(k);
      }
    }
  }

  has(key: string, nowUnix = Math.floor(Date.now() / 1000)): boolean {
    this.prune(nowUnix);
    return this.entries.has(key);
  }

  consume(key: string, expiresAtUnix: number, nowUnix = Math.floor(Date.now() / 1000)): boolean {
    this.prune(nowUnix);
    if (this.entries.has(key)) {
      return false;
    }
    this.entries.set(key, expiresAtUnix);
    return true;
  }

  size(): number {
    return this.entries.size;
  }
}

interface PersistedReplayData {
  version: 1;
  entries: Record<string, number>;
}

/**
 * Crash-safe atomic file-backed replay protection store.
 * Writes serialized state to a unique temporary file in the same directory and atomically renames it.
 */
export class FileReplayStore implements ReplayStore {
  private readonly filePath: string;
  private entries: Record<string, number> = {};

  constructor(filePath: string) {
    this.filePath = filePath;
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    if (!existsSync(this.filePath)) {
      this.entries = {};
      return;
    }
    const raw = readFileSync(this.filePath, "utf8");
    if (raw.trim().length === 0) {
      this.entries = {};
      return;
    }
    const parsed = JSON.parse(raw) as Partial<PersistedReplayData>;
    if (parsed && typeof parsed.entries === "object" && parsed.entries !== null) {
      const clean: Record<string, number> = {};
      for (const [key, val] of Object.entries(parsed.entries)) {
        if (typeof val === "number" && Number.isFinite(val)) {
          clean[key] = val;
        }
      }
      this.entries = clean;
    } else {
      this.entries = {};
    }
  }

  private prune(nowUnix: number): boolean {
    let changed = false;
    for (const [key, exp] of Object.entries(this.entries)) {
      if (exp > 0 && exp <= nowUnix) {
        delete this.entries[key];
        changed = true;
      }
    }
    return changed;
  }

  private persistAtomic(): void {
    const dir = dirname(this.filePath);
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }
    const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.${randomBytes(4).toString("hex")}.tmp`;
    const payload: PersistedReplayData = {
      version: 1,
      entries: this.entries
    };
    const json = JSON.stringify(payload, null, 2);

    try {
      writeFileSync(tmpPath, json, { encoding: "utf8", mode: 0o600 });
      try {
        renameSync(tmpPath, this.filePath);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code === "EPERM" || code === "EACCES" || code === "EBUSY") {
          // Retry once on transient Windows file lock before replacing directly.
          writeFileSync(this.filePath, json, { encoding: "utf8", mode: 0o600 });
          if (existsSync(tmpPath)) {
            unlinkSync(tmpPath);
          }
        } else {
          throw err;
        }
      }
    } catch (err) {
      if (existsSync(tmpPath)) {
        try {
          unlinkSync(tmpPath);
        } catch {
          // Ignore cleanup errors on secondary path.
        }
      }
      throw err;
    }
  }

  has(key: string, nowUnix = Math.floor(Date.now() / 1000)): boolean {
    this.loadFromDisk();
    if (this.prune(nowUnix)) {
      this.persistAtomic();
    }
    return Object.prototype.hasOwnProperty.call(this.entries, key);
  }

  consume(key: string, expiresAtUnix: number, nowUnix = Math.floor(Date.now() / 1000)): boolean {
    this.loadFromDisk();
    this.prune(nowUnix);
    if (Object.prototype.hasOwnProperty.call(this.entries, key)) {
      return false;
    }
    this.entries[key] = expiresAtUnix;
    this.persistAtomic();
    return true;
  }
}

export function getUsdcEip712Domain(networkId: BaseNetworkId | string = "mainnet"): UsdcEip712Domain {
  const network: BaseNetworkConfig = getBaseNetwork(networkId);
  return {
    name: network.usdc.eip712Name,
    version: network.usdc.eip712Version,
    chainId: network.chainId,
    verifyingContract: network.usdc.address
  };
}

export function buildBaseX402Challenge(options: BuildBaseX402ChallengeOptions): BuiltBaseX402Challenge {
  const network = getBaseNetwork(options.network ?? "mainnet");
  if (!isAddress(options.payTo) || options.payTo.toLowerCase() === ZERO_ADDRESS) {
    throw new Error(`Invalid payTo address: "${options.payTo}"`);
  }
  const payTo = getAddress(options.payTo);
  const amount = BigInt(options.amountAtomic);
  if (amount <= 0n) {
    throw new Error("x402 amountAtomic must be strictly greater than zero.");
  }

  const maxTimeoutSeconds = options.maxTimeoutSeconds ?? 300;
  if (!Number.isInteger(maxTimeoutSeconds) || maxTimeoutSeconds <= 0) {
    throw new Error("maxTimeoutSeconds must be a positive integer.");
  }

  const extra: X402PaymentRequirement["extra"] = {
    name: network.usdc.eip712Name,
    version: network.usdc.eip712Version
  };
  if (options.builderCode && options.builderCode.trim().length > 0) {
    extra.builderCode = options.builderCode.trim();
  }

  const challenge: X402PaymentChallenge = {
    x402Version: X402_VERSION,
    resource: {
      url: options.resourceUrl,
      ...(options.description ? { description: options.description } : {}),
      ...(options.mimeType ? { mimeType: options.mimeType } : {})
    },
    accepts: [
      {
        scheme: "exact",
        network: network.caip2,
        amount: amount.toString(),
        asset: network.usdc.address,
        payTo,
        maxTimeoutSeconds,
        extra
      }
    ]
  };

  const headerValue = Buffer.from(JSON.stringify(challenge), "utf8").toString("base64");

  return {
    challenge,
    headerName: "PAYMENT-REQUIRED",
    headerValue,
    domain: getUsdcEip712Domain(network.id)
  };
}

export interface VerifyBaseX402Expected {
  network?: BaseNetworkId | string;
  payTo: string;
  requiredAmountAtomic: string | bigint;
}

export interface VerifyBaseX402Options {
  nowUnix?: number;
  replayStore?: ReplayStore;
  consumeNonce?: boolean;
  eip1271Verifier?: (args: {
    address: Address;
    domain: UsdcEip712Domain;
    message: {
      from: Address;
      to: Address;
      value: bigint;
      validAfter: bigint;
      validBefore: bigint;
      nonce: Hex;
    };
    signature: Hex;
  }) => Promise<boolean>;
}

export interface VerifyBaseX402Result {
  valid: boolean;
  reason?: string;
  network: BaseNetworkId;
  caip2: string;
  payer?: Address;
  recoveredSigner?: Address;
  verifiedVia?: "eoa-ecrecover" | "eip1271";
  amountAtomic?: string;
  nonce?: Hex;
  validAfter?: string;
  validBefore?: string;
}

const BYTES32_RE = /^0x[0-9a-fA-F]{64}$/;
const DECIMAL_UINT_RE = /^\d+$/;

export function parsePaymentHeaderSafe(
  rawHeader: string | null | undefined
): { ok: true; payload: X402PaymentPayload } | { ok: false; reason: string } {
  if (!rawHeader || typeof rawHeader !== "string") {
    return { ok: false, reason: "Missing payment header" };
  }
  const trimmed = rawHeader.trim();
  if (trimmed.length === 0) {
    return { ok: false, reason: "Empty payment header" };
  }
  if (Buffer.byteLength(trimmed, "utf8") > MAX_PAYMENT_HEADER_BYTES) {
    return { ok: false, reason: "Payment header exceeds maximum allowed size" };
  }

  let jsonText: string;
  if (trimmed.startsWith("{")) {
    jsonText = trimmed;
  } else {
    if (!/^[A-Za-z0-9+/=_-]+$/.test(trimmed)) {
      return { ok: false, reason: "Payment header is neither JSON nor valid Base64" };
    }
    try {
      const normalized = trimmed.replace(/-/g, "+").replace(/_/g, "/");
      jsonText = Buffer.from(normalized, "base64").toString("utf8");
    } catch {
      return { ok: false, reason: "Failed to decode Base64 payment header" };
    }
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return { ok: false, reason: "Payment header contains malformed JSON" };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, reason: "Payment payload must be a JSON object" };
  }

  const obj = parsed as Record<string, unknown>;
  const inner = obj.payload;
  if (!inner || typeof inner !== "object" || Array.isArray(inner)) {
    return { ok: false, reason: "Payment payload missing payload object" };
  }
  const innerObj = inner as Record<string, unknown>;
  const auth = innerObj.authorization;
  if (!auth || typeof auth !== "object" || Array.isArray(auth)) {
    return { ok: false, reason: "Payment payload missing authorization object" };
  }

  const authObj = auth as Record<string, unknown>;
  if (
    typeof innerObj.signature !== "string" ||
    typeof authObj.from !== "string" ||
    typeof authObj.to !== "string" ||
    typeof authObj.value !== "string" ||
    typeof authObj.validAfter !== "string" ||
    typeof authObj.validBefore !== "string" ||
    typeof authObj.nonce !== "string"
  ) {
    return { ok: false, reason: "Payment authorization fields must be strings" };
  }

  return {
    ok: true,
    payload: {
      x402Version: typeof obj.x402Version === "number" ? obj.x402Version : 0,
      scheme: typeof obj.scheme === "string" ? obj.scheme : undefined,
      network: typeof obj.network === "string" ? obj.network : undefined,
      asset: typeof obj.asset === "string" ? obj.asset : undefined,
      payload: {
        signature: innerObj.signature as Hex,
        authorization: {
          from: authObj.from as Address,
          to: authObj.to as Address,
          value: authObj.value,
          validAfter: authObj.validAfter,
          validBefore: authObj.validBefore,
          nonce: authObj.nonce as Hex
        }
      }
    }
  };
}

export async function verifyBaseX402Eip3009(
  payment: X402PaymentPayload,
  expected: VerifyBaseX402Expected,
  options?: VerifyBaseX402Options
): Promise<VerifyBaseX402Result> {
  const network = getBaseNetwork(expected.network ?? "mainnet");
  const now = options?.nowUnix ?? Math.floor(Date.now() / 1000);
  const consumeNonce = options?.consumeNonce ?? true;

  if (!isAddress(expected.payTo) || expected.payTo.toLowerCase() === ZERO_ADDRESS) {
    return {
      valid: false,
      reason: "Server misconfiguration: expected payTo address is invalid",
      network: network.id,
      caip2: network.caip2
    };
  }
  const expectedPayTo = getAddress(expected.payTo);
  const requiredAmount = BigInt(expected.requiredAmountAtomic);
  if (requiredAmount <= 0n) {
    return {
      valid: false,
      reason: "Server misconfiguration: requiredAmountAtomic must be strictly greater than zero",
      network: network.id,
      caip2: network.caip2
    };
  }

  if (payment.x402Version !== X402_VERSION && payment.x402Version !== 1) {
    return {
      valid: false,
      reason: `Unsupported x402Version ${String(payment.x402Version)}`,
      network: network.id,
      caip2: network.caip2
    };
  }

  if (payment.scheme && payment.scheme !== "exact") {
    return {
      valid: false,
      reason: `Unsupported x402 scheme "${payment.scheme}" (expected "exact")`,
      network: network.id,
      caip2: network.caip2
    };
  }

  if (payment.network) {
    const normNet = payment.network.toLowerCase().trim();
    const validNetAliases = new Set([
      network.caip2.toLowerCase(),
      network.id,
      `base-${network.id}`,
      String(network.chainId)
    ]);
    if (network.id === "mainnet") {
      validNetAliases.add("base");
    }
    if (!validNetAliases.has(normNet)) {
      return {
        valid: false,
        reason: `Network mismatch: expected ${network.caip2}, got "${payment.network}"`,
        network: network.id,
        caip2: network.caip2
      };
    }
  }

  if (payment.asset) {
    if (!isAddress(payment.asset) || getAddress(payment.asset) !== network.usdc.address) {
      return {
        valid: false,
        reason: `Asset mismatch: expected verified Base USDC ${network.usdc.address}, got "${payment.asset}"`,
        network: network.id,
        caip2: network.caip2
      };
    }
  }

  const auth = payment.payload?.authorization;
  const signature = payment.payload?.signature;

  if (!auth || !signature || !isHex(signature) || signature.length < 132) {
    return {
      valid: false,
      reason: "Missing or malformed EIP-3009 signature hex",
      network: network.id,
      caip2: network.caip2
    };
  }

  if (!isAddress(auth.from) || auth.from.toLowerCase() === ZERO_ADDRESS) {
    return {
      valid: false,
      reason: "Invalid authorization.from address",
      network: network.id,
      caip2: network.caip2
    };
  }

  if (!isAddress(auth.to) || getAddress(auth.to) !== expectedPayTo) {
    return {
      valid: false,
      reason: `Recipient mismatch: expected ${expectedPayTo}, got "${auth.to}"`,
      network: network.id,
      caip2: network.caip2
    };
  }

  if (
    !DECIMAL_UINT_RE.test(auth.value) ||
    !DECIMAL_UINT_RE.test(auth.validAfter) ||
    !DECIMAL_UINT_RE.test(auth.validBefore)
  ) {
    return {
      valid: false,
      reason: "Authorization value, validAfter, and validBefore must be unsigned decimal integers",
      network: network.id,
      caip2: network.caip2
    };
  }

  if (!BYTES32_RE.test(auth.nonce)) {
    return {
      valid: false,
      reason: "Authorization nonce must be a 32-byte hex string (0x + 64 hex chars)",
      network: network.id,
      caip2: network.caip2
    };
  }

  const from = getAddress(auth.from);
  const to = getAddress(auth.to);
  const value = BigInt(auth.value);
  const validAfter = BigInt(auth.validAfter);
  const validBefore = BigInt(auth.validBefore);
  const nowBig = BigInt(now);

  if (value < requiredAmount) {
    return {
      valid: false,
      reason: `Insufficient payment value: authorized ${value.toString()}, required ${requiredAmount.toString()}`,
      network: network.id,
      caip2: network.caip2,
      payer: from,
      amountAtomic: value.toString(),
      nonce: auth.nonce
    };
  }

  if (nowBig < validAfter) {
    return {
      valid: false,
      reason: `Authorization not yet valid (validAfter=${validAfter.toString()}, now=${now})`,
      network: network.id,
      caip2: network.caip2,
      payer: from,
      amountAtomic: value.toString(),
      nonce: auth.nonce
    };
  }

  if (nowBig >= validBefore) {
    return {
      valid: false,
      reason: `Authorization expired (validBefore=${validBefore.toString()}, now=${now})`,
      network: network.id,
      caip2: network.caip2,
      payer: from,
      amountAtomic: value.toString(),
      nonce: auth.nonce
    };
  }

  const domain = getUsdcEip712Domain(network.id);
  const message = {
    from,
    to,
    value,
    validAfter,
    validBefore,
    nonce: auth.nonce
  };

  let recoveredSigner: Address | undefined;
  let verifiedVia: "eoa-ecrecover" | "eip1271" | undefined;

  try {
    recoveredSigner = await recoverTypedDataAddress({
      domain,
      types: EIP3009_TRANSFER_TYPES,
      primaryType: "TransferWithAuthorization",
      message,
      signature
    });
    if (recoveredSigner.toLowerCase() === from.toLowerCase()) {
      verifiedVia = "eoa-ecrecover";
    }
  } catch {
    recoveredSigner = undefined;
  }

  if (!verifiedVia && options?.eip1271Verifier) {
    try {
      const smartValid = await options.eip1271Verifier({
        address: from,
        domain,
        message,
        signature
      });
      if (smartValid) {
        verifiedVia = "eip1271";
        recoveredSigner = from;
      }
    } catch {
      verifiedVia = undefined;
    }
  }

  if (!verifiedVia) {
    return {
      valid: false,
      reason: `Invalid EIP-3009 signature: expected signer ${from}, recovered ${recoveredSigner ?? "none"}`,
      network: network.id,
      caip2: network.caip2,
      payer: from,
      recoveredSigner,
      amountAtomic: value.toString(),
      nonce: auth.nonce
    };
  }

  const replayKey = `${network.caip2}:${from.toLowerCase()}:${auth.nonce.toLowerCase()}`;
  if (options?.replayStore) {
    const expNum = validBefore > BigInt(Number.MAX_SAFE_INTEGER) ? 0 : Number(validBefore);
    if (consumeNonce) {
      const accepted = options.replayStore.consume(replayKey, expNum, now);
      if (!accepted) {
        return {
          valid: false,
          reason: `Replay detected: EIP-3009 nonce ${auth.nonce} was already consumed for ${from}`,
          network: network.id,
          caip2: network.caip2,
          payer: from,
          recoveredSigner,
          verifiedVia,
          amountAtomic: value.toString(),
          nonce: auth.nonce
        };
      }
    } else if (options.replayStore.has(replayKey, now)) {
      return {
        valid: false,
        reason: `Replay detected: EIP-3009 nonce ${auth.nonce} was already consumed for ${from}`,
        network: network.id,
        caip2: network.caip2,
        payer: from,
        recoveredSigner,
        verifiedVia,
        amountAtomic: value.toString(),
        nonce: auth.nonce
      };
    }
  }

  return {
    valid: true,
    network: network.id,
    caip2: network.caip2,
    payer: from,
    recoveredSigner,
    verifiedVia,
    amountAtomic: value.toString(),
    nonce: auth.nonce,
    validAfter: validAfter.toString(),
    validBefore: validBefore.toString()
  };
}

export interface VerifiedBaseX402Context {
  verification: VerifyBaseX402Result;
  payload: X402PaymentPayload;
  challenge: X402PaymentChallenge;
}

export interface WithBaseX402Config {
  network?: BaseNetworkId | string;
  payTo: string;
  amountAtomic: string | bigint;
  description?: string;
  mimeType?: string;
  maxTimeoutSeconds?: number;
  builderCode?: string;
  replayStore?: ReplayStore;
  nowUnix?: () => number;
  eip1271Verifier?: VerifyBaseX402Options["eip1271Verifier"];
}

/**
 * Web Fetch API middleware compatible with Next.js App Router, Hono, and Fetch-based runtimes.
 * Untrusted or malformed payment headers always produce a clean HTTP 402 response instead of throwing.
 */
export function withBaseX402(
  handler: (request: Request, context: VerifiedBaseX402Context) => Response | Promise<Response>,
  config: WithBaseX402Config
): (request: Request) => Promise<Response> {
  const replayStore = config.replayStore ?? new MemoryReplayStore();

  return async (request: Request): Promise<Response> => {
    const built = buildBaseX402Challenge({
      network: config.network,
      payTo: config.payTo,
      amountAtomic: config.amountAtomic,
      resourceUrl: request.url,
      description: config.description,
      mimeType: config.mimeType,
      maxTimeoutSeconds: config.maxTimeoutSeconds,
      builderCode: config.builderCode
    });

    const paymentRequiredResponse = (reason: string): Response =>
      new Response(
        JSON.stringify({
          error: "payment_required",
          reason,
          x402Version: X402_VERSION,
          accepts: built.challenge.accepts
        }),
        {
          status: 402,
          headers: {
            "content-type": "application/json; charset=utf-8",
            "cache-control": "no-store",
            [built.headerName]: built.headerValue
          }
        }
      );

    const rawHeader =
      request.headers.get("payment-signature") ?? request.headers.get("x-payment");

    if (!rawHeader) {
      return paymentRequiredResponse("Missing PAYMENT-SIGNATURE header");
    }

    const parsed = parsePaymentHeaderSafe(rawHeader);
    if (!parsed.ok) {
      return paymentRequiredResponse(parsed.reason);
    }

    let verification: VerifyBaseX402Result;
    try {
      verification = await verifyBaseX402Eip3009(
        parsed.payload,
        {
          network: config.network,
          payTo: config.payTo,
          requiredAmountAtomic: config.amountAtomic
        },
        {
          nowUnix: config.nowUnix ? config.nowUnix() : undefined,
          replayStore,
          consumeNonce: true,
          eip1271Verifier: config.eip1271Verifier
        }
      );
    } catch {
      return paymentRequiredResponse("Failed to verify x402 payment authorization");
    }

    if (!verification.valid) {
      return paymentRequiredResponse(verification.reason ?? "Invalid x402 payment authorization");
    }

    const innerResponse = await handler(request, {
      verification,
      payload: parsed.payload,
      challenge: built.challenge
    });

    const receipt = {
      success: true,
      network: verification.caip2,
      payer: verification.payer,
      amount: verification.amountAtomic,
      nonce: verification.nonce,
      verifiedVia: verification.verifiedVia
    };

    const headers = new Headers(innerResponse.headers);
    headers.set(
      "PAYMENT-RESPONSE",
      Buffer.from(JSON.stringify(receipt), "utf8").toString("base64")
    );
    if (verification.payer) {
      headers.set("X-Base-X402-Payer", verification.payer);
    }
    if (verification.nonce) {
      headers.set("X-Base-X402-Nonce", verification.nonce);
    }

    return new Response(innerResponse.body, {
      status: innerResponse.status,
      statusText: innerResponse.statusText,
      headers
    });
  };
}
