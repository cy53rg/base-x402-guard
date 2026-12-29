# base-x402-guard

Open-source TypeScript SDK, 7-tool Model Context Protocol (MCP) server, CLI, ERC-8021 Base Builder Code encoder, hardened x402 v2 EIP-3009 USDC middleware, non-custodial Solidity spend guard (`contracts/BaseAgentSpendGuard.sol`), and live browser workbench for autonomous AI agents on **Base Mainnet (`8453`)** and **Base Sepolia (`84532`)**.

Built by **MeshFrontLab**.

## Capabilities

1. **Base RPC & Smart Wallet Preflight (`src/base/preflight.ts`)**: Verifies Base Mainnet (`8453`) and Base Sepolia (`84532`) chain ID, gas, EIP-1967 proxies, EIP-1167 minimal clones, Coinbase Smart Wallet v1 detection, EIP-1271 signature support, ETH gas readiness, and USDC balances (`0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`).
2. **ERC-8021 Base Builder Code Attribution (`src/builder-code/index.ts`)**: Encodes, appends, extracts, and validates ERC-8021 Schema 0 calldata suffixes (`0x8021...8021`) while preventing accidental double attribution.
3. **Hardened x402 v2 EIP-3009 USDC Rail (`src/x402/index.ts`)**: Builds `PAYMENT-REQUIRED` headers, cryptographically verifies `TransferWithAuthorization` signatures with `viem` (plus optional EIP-1271 verifier hook), enforces crash-safe atomic `FileReplayStore` nonce replay protection, and handles untrusted malformed headers cleanly as HTTP 402 via `withBaseX402()`.
4. **Non-Custodial Spend Guard (`contracts/BaseAgentSpendGuard.sol` + `src/policy/index.ts`)**: Enforces per-tx USDC caps, rolling 24-hour budgets, expiry timestamps, recipient allowlists, non-zero unique paymentRef guards, and optional ERC-8021 Builder Code enforcement.
5. **7-Tool Stdio MCP Server (`src/mcp/server.ts`)**: Exposes `base_preflight_network`, `base_preflight_contract`, `base_preflight_wallet`, `base_encode_builder_code`, `base_x402_challenge`, `base_x402_verify_eip3009`, and `base_evaluate_policy`.

## Quick Start

```bash
npm install
npm run typecheck
npm run build
npm test
```

## Interactive Workbench

Live on GitHub Pages at https://cy53rg.github.io/base-x402-guard/.

## License

MIT

## Post-Quantum Security & Cryptographic Agility (NIST FIPS 203/204)

This repository ships MeshFrontLab's zero-dependency Post-Quantum security layer (`src/pq/index.ts`) and a machine-readable CycloneDX 1.6 Cryptographic Bill of Materials ([cbom.json](cbom.json)):

- **HNDL Defense (NIST FIPS 203):** Native Node.js 24+ hybrid `X25519+ML-KEM-768` + `HKDF-SHA-256` + `AES-256-GCM` envelope encryption with AAD-bound suite headers and algorithm-downgrade rejection.
- **Hybrid Agile Receipts (NIST FIPS 204 + Hash-Based Fallback):** Dual-signed `Ed25519+ML-DSA-65` and zero-dependency `Ed25519+WOTS+-SHA256` envelopes with 32-byte `SHA3-256` `pqCommitment` anchors and payload-size budget guards.
- **Quantum-Readiness Auditing & CI Verification:** Deterministic `PASS / WARN / FAIL` scoring (Base Mainnet EOA and Coinbase Smart Wallet quantum-readiness auditing, hybrid Ed25519+ML-DSA-65 / WOTS+-SHA256 receipt co-signing, and X25519+ML-KEM-768 HNDL envelope encryption, exposed via MCP tool `base_pq_readiness`) backed by automated CI round-trip, 1-bit tamper, downgrade, payload-budget, and `cbom.json` validation tests.
