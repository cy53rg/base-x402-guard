# Base Builder Grants Application Pack (`base-x402-guard`)

Target Program: **Base Builder Grants** (`https://docs.base.org/get-started/get-funded`, up to `$5,000 USD/ETH` + Builder Stack credits)
Builder / Team: **MeshFrontLab (Meshfront Ltd)**
GitHub Repo: `https://github.com/cy53rg/base-x402-guard`
Live Browser Workbench: `https://cy53rg.github.io/base-x402-guard/`
Payout EVM Address (EIP-55): `0x0EAa4D0e6776d78DEB6569c05563F45F22c16Db5`
Contact Email: `genesissolomondwh@gmail.com`
X Handle: `@o_optiq` (`https://x.com/o_optiq`)

## 1. One-Liner
Post-quantum hardened, open-source Base AI agent preflight verifier, ERC-8021 Builder Code encoder, hardened x402 v2 EIP-3009 USDC middleware, 8-tool MCP server (with NIST FIPS 203/204 PQ readiness & hybrid receipt signing), and non-custodial Solidity spend guard for Base Mainnet (`8453`).

## 2. Why Base & Ecosystem Fit
Base is the leading onchain home for x402 agentic commerce and Coinbase Smart Wallet adoption. `base-x402-guard` gives Base AI agent builders a single MIT-licensed security and attribution rail:
- **Live Base Preflight:** Verifies Coinbase Smart Wallet v1 / EIP-1271 readiness, EIP-1967 proxy targets, ETH gas, and native Base USDC (`0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`) before an agent pays.
- **Native ERC-8021 Base Builder Codes:** Every outgoing agent transaction or x402 challenge can embed verifiable ERC-8021 Schema 0 calldata attribution (`0x8021...8021`).
- **Production x402 v2 Protection:** Defends paid Base APIs against malformed untrusted headers, expired/underpaid EIP-3009 authorizations, and cross-restart replay attacks via atomic `FileReplayStore`.
- **Non-Custodial On-Chain Guardrail:** `contracts/BaseAgentSpendGuard.sol` caps per-transaction and 24-hour USDC spend without taking custody of user or agent funds.
- **Post-Quantum Security & Cryptographic Agility (`src/pq/index.ts`, `cbom.json`):** Ships NIST FIPS 203 (`X25519+ML-KEM-768` + `AES-256-GCM`) HNDL-resistant envelope encryption, hybrid NIST FIPS 204 (`Ed25519+ML-DSA-65`) + zero-dependency `WOTS+-SHA256` receipt co-signing with 32-byte `SHA3-256` `pqCommitment` anchors, deterministic Base EOA/Smart Account quantum-readiness scoring (`base_pq_readiness` MCP tool), CycloneDX 1.6 `cbom.json`, and automated CI tamper/downgrade/budget tests.

## 3. 3-Month GTM & Milestone Plan (`$5,000` Ask)
- **Month 1:** Deploy and verify `BaseAgentSpendGuard.sol` on Base Mainnet (`8453`) with live ERC-8021 Builder Code attribution, publish `base-x402-guard` v1.0 to npm, and list in public MCP registries.
- **Month 2:** Ship copy-paste Next.js App Router, Hono, and AgentKit starter templates demonstrating EIP-1271 Smart Wallet + x402 USDC settlement with Builder Code attribution.
- **Month 3:** Onboard 20+ Base agent developers and paid x402 endpoints using `base-x402-guard` preflight and Builder Code suffixes, publishing verifiable Base Mainnet usage metrics.

## 4. 60-Second Loom Walkthrough Script
1. Open `https://cy53rg.github.io/base-x402-guard/` and click **Probe Base Live** against Base Mainnet USDC (`0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`).
2. Append an ERC-8021 Base Builder Code suffix (`meshfrontlab`) and show the deterministic `0x8021...8021` marker.
3. Build a Base Mainnet x402 v2 `PAYMENT-REQUIRED` header and run `npm test` in terminal showing all unit, EIP-3009 signing/replay, policy, and 8-tool MCP E2E tests passing (including `base_pq_readiness` and PQ tamper, downgrade, and payload-budget checks).
