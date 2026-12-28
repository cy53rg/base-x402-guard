import { describe, expect, it } from "vitest";
import {
  appendBuilderCodeSuffix,
  encodeBuilderCodeSuffix,
  extractBuilderCodeSuffix,
  hasBuilderCode,
} from "../src/builder-code/index.js";

describe("ERC-8021 Base Builder Code attribution", () => {
  it("encodes, appends, and decodes ERC-8021 Schema 0 suffixes cleanly", () => {
    const encoded = encodeBuilderCodeSuffix(["meshfrontlab", "x402guard"]);
    expect(encoded.schemaId).toBe(0);
    expect(encoded.codes).toEqual(["meshfrontlab", "x402guard"]);

    const baseCalldata = "0xa9059cbb0000000000000000000000000eaa4d0e6776d78deb6569c05563f45f22c16db5";
    const appended = appendBuilderCodeSuffix(baseCalldata, "meshfrontlab");
    expect(appended.alreadyAttributed).toBe(false);
    expect(hasBuilderCode(appended.calldata, "meshfrontlab")).toBe(true);

    const extracted = extractBuilderCodeSuffix(appended.calldata);
    expect(extracted.found).toBe(true);
    expect(extracted.codes).toEqual(["meshfrontlab"]);
    expect(extracted.originalCalldata).toBe(baseCalldata);
  });

  it("prevents accidental double attribution and supports explicit replacement", () => {
    const baseCalldata = "0x12345678";
    const first = appendBuilderCodeSuffix(baseCalldata, "code-a");
    const second = appendBuilderCodeSuffix(first.calldata, "code-b");
    expect(second.alreadyAttributed).toBe(true);
    expect(second.codes).toEqual(["code-a"]);

    const replaced = appendBuilderCodeSuffix(first.calldata, "code-b", { replaceExisting: true });
    expect(replaced.alreadyAttributed).toBe(false);
    expect(replaced.codes).toEqual(["code-b"]);
  });

  it("rejects empty or non-ASCII builder codes", () => {
    expect(() => encodeBuilderCodeSuffix("")).toThrow();
    expect(() => encodeBuilderCodeSuffix("bad code with spaces")).toThrow();
  });
});
