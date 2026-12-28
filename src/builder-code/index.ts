import type { Hex } from "viem";
import { ERC8021_MARKER, ERC8021_MARKER_HEX, ERC8021_SCHEMA_CANONICAL } from "../base/constants.js";

export interface BuilderCodeSuffixResult {
  codes: string[];
  schemaId: number;
  codesByteLength: number;
  marker: Hex;
  suffix: Hex;
  totalSuffixBytes: number;
}

export interface AppendBuilderCodeOptions {
  replaceExisting?: boolean;
}

export interface AppendBuilderCodeResult {
  calldata: Hex;
  originalCalldata: Hex;
  suffix: Hex;
  codes: string[];
  schemaId: number;
  alreadyAttributed: boolean;
}

export interface ExtractBuilderCodeResult {
  found: boolean;
  schemaId: number | null;
  codes: string[];
  rawSuffix: Hex | null;
  originalCalldata: Hex;
  reason?: string;
}

const PRINTABLE_ASCII_CODE_RE = /^[\x21-\x2b\x2d-\x7e]+$/;

function normalizeCodes(codesInput: string | string[]): string[] {
  const rawList = Array.isArray(codesInput) ? codesInput : codesInput.split(",");
  const cleaned = rawList.map((entry) => entry.trim()).filter((entry) => entry.length > 0);

  if (cleaned.length === 0) {
    throw new Error("At least one non-empty Base Builder Code is required.");
  }

  for (const code of cleaned) {
    if (code.includes(",")) {
      throw new Error(`Builder code "${code}" must not contain commas.`);
    }
    if (!PRINTABLE_ASCII_CODE_RE.test(code)) {
      throw new Error(
        `Builder code "${code}" contains invalid characters. Only printable non-whitespace ASCII without commas is permitted by ERC-8021 Schema 0.`
      );
    }
  }

  return cleaned;
}

function assertValidHexCalldata(calldata: string): Hex {
  if (!calldata.startsWith("0x")) {
    throw new Error("Calldata must be a 0x-prefixed hex string.");
  }
  const body = calldata.slice(2);
  if (body.length % 2 !== 0) {
    throw new Error("Calldata hex string must have an even number of hex characters.");
  }
  if (!/^[0-9a-fA-F]*$/.test(body)) {
    throw new Error("Calldata contains non-hexadecimal characters.");
  }
  return `0x${body.toLowerCase()}` as Hex;
}

function asciiToHex(value: string): string {
  return Buffer.from(value, "ascii").toString("hex");
}

function hexToAscii(hex: string): string {
  return Buffer.from(hex, "hex").toString("ascii");
}

/**
 * Encodes one or more Base Builder Codes into an ERC-8021 Schema 0 calldata suffix.
 *
 * Byte layout (read backwards from end of calldata):
 * [ASCII comma-separated codes][codesLength (1 byte)][schemaId = 0x00 (1 byte)][ercMarker = 16 bytes of 0x8021]
 */
export function encodeBuilderCodeSuffix(codesInput: string | string[]): BuilderCodeSuffixResult {
  const codes = normalizeCodes(codesInput);
  const payload = codes.join(",");
  const payloadBytes = Buffer.byteLength(payload, "ascii");

  if (payloadBytes < 1 || payloadBytes > 255) {
    throw new Error(
      `Encoded ERC-8021 Schema 0 codes length (${payloadBytes} bytes) must be between 1 and 255 bytes.`
    );
  }

  const codesHex = asciiToHex(payload);
  const lengthHex = payloadBytes.toString(16).padStart(2, "0");
  const schemaHex = ERC8021_SCHEMA_CANONICAL.toString(16).padStart(2, "0");
  const suffix = `0x${codesHex}${lengthHex}${schemaHex}${ERC8021_MARKER_HEX}` as Hex;

  return {
    codes,
    schemaId: ERC8021_SCHEMA_CANONICAL,
    codesByteLength: payloadBytes,
    marker: ERC8021_MARKER,
    suffix,
    totalSuffixBytes: payloadBytes + 1 + 1 + 16
  };
}

/**
 * Extracts and validates an ERC-8021 Base Builder Code suffix from the tail of calldata.
 */
export function extractBuilderCodeSuffix(calldataInput: string): ExtractBuilderCodeResult {
  const calldata = assertValidHexCalldata(calldataInput);
  const body = calldata.slice(2);
  const totalBytes = body.length / 2;

  // Minimum valid Schema 0 suffix: 1 byte code + 1 byte length + 1 byte schemaId + 16 bytes marker = 19 bytes
  if (totalBytes < 19) {
    return {
      found: false,
      schemaId: null,
      codes: [],
      rawSuffix: null,
      originalCalldata: calldata,
      reason: "Calldata is shorter than minimum 19-byte ERC-8021 suffix"
    };
  }

  const markerHex = body.slice(-32);
  if (markerHex !== ERC8021_MARKER_HEX) {
    return {
      found: false,
      schemaId: null,
      codes: [],
      rawSuffix: null,
      originalCalldata: calldata,
      reason: "ERC-8021 trailing 16-byte marker not present"
    };
  }

  const schemaId = parseInt(body.slice(-34, -32), 16);
  if (schemaId !== ERC8021_SCHEMA_CANONICAL) {
    return {
      found: false,
      schemaId,
      codes: [],
      rawSuffix: null,
      originalCalldata: calldata,
      reason: `Unsupported ERC-8021 schemaId 0x${schemaId.toString(16).padStart(2, "0")} (expected canonical Schema 0)`
    };
  }

  const codesLength = parseInt(body.slice(-36, -34), 16);
  const totalSuffixBytes = codesLength + 18;
  if (codesLength === 0 || totalSuffixBytes > totalBytes) {
    return {
      found: false,
      schemaId,
      codes: [],
      rawSuffix: null,
      originalCalldata: calldata,
      reason: `Invalid ERC-8021 codesLength (${codesLength}) for ${totalBytes}-byte calldata`
    };
  }

  const suffixStartHexIndex = body.length - totalSuffixBytes * 2;
  const codesHex = body.slice(suffixStartHexIndex, body.length - 36);
  const decodedPayload = hexToAscii(codesHex);
  const parsedCodes = decodedPayload.split(",");

  if (parsedCodes.some((c) => c.length === 0 || !PRINTABLE_ASCII_CODE_RE.test(c))) {
    return {
      found: false,
      schemaId,
      codes: [],
      rawSuffix: null,
      originalCalldata: calldata,
      reason: "ERC-8021 suffix contains invalid or empty ASCII builder code entries"
    };
  }

  const originalCalldata = `0x${body.slice(0, suffixStartHexIndex)}` as Hex;
  const rawSuffix = `0x${body.slice(suffixStartHexIndex)}` as Hex;

  return {
    found: true,
    schemaId,
    codes: parsedCodes,
    rawSuffix,
    originalCalldata
  };
}

/**
 * Appends an ERC-8021 Base Builder Code suffix to transaction or ERC-4337 userOp calldata.
 * Prevents accidental double-attribution unless replaceExisting is explicitly enabled.
 */
export function appendBuilderCodeSuffix(
  calldataInput: string,
  codesInput: string | string[],
  options?: AppendBuilderCodeOptions
): AppendBuilderCodeResult {
  const normalizedCalldata = assertValidHexCalldata(calldataInput);
  const existing = extractBuilderCodeSuffix(normalizedCalldata);
  const encoded = encodeBuilderCodeSuffix(codesInput);

  if (existing.found) {
    if (!options?.replaceExisting) {
      return {
        calldata: normalizedCalldata,
        originalCalldata: existing.originalCalldata,
        suffix: existing.rawSuffix ?? encoded.suffix,
        codes: existing.codes,
        schemaId: existing.schemaId ?? ERC8021_SCHEMA_CANONICAL,
        alreadyAttributed: true
      };
    }

    const baseBody = existing.originalCalldata.slice(2);
    const updatedCalldata = `0x${baseBody}${encoded.suffix.slice(2)}` as Hex;
    return {
      calldata: updatedCalldata,
      originalCalldata: existing.originalCalldata,
      suffix: encoded.suffix,
      codes: encoded.codes,
      schemaId: encoded.schemaId,
      alreadyAttributed: false
    };
  }

  const updatedCalldata = `0x${normalizedCalldata.slice(2)}${encoded.suffix.slice(2)}` as Hex;
  return {
    calldata: updatedCalldata,
    originalCalldata: normalizedCalldata,
    suffix: encoded.suffix,
    codes: encoded.codes,
    schemaId: encoded.schemaId,
    alreadyAttributed: false
  };
}

export function hasBuilderCode(calldataInput: string, expectedCode?: string): boolean {
  const extracted = extractBuilderCodeSuffix(calldataInput);
  if (!extracted.found) {
    return false;
  }
  if (!expectedCode) {
    return extracted.codes.length > 0;
  }
  return extracted.codes.includes(expectedCode.trim());
}
