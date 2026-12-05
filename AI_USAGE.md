# AI Usage & Developer Transparency Log

This project uses a spec-driven workflow where I (Nadir Belarbi) define the architecture, choose the on-chain integrations, manage keys/deployments, verify every testnet transaction, and review all code.

## Tooling
- **AI Coding Assistant:** Google Antigravity (used for scaffolding, TypeScript/viem boilerplate, and test generation under my review).
- **Planning & Debugging:** Gemini.

## Milestone Log
- **Commit 1 (`SPEC.md`, `AI_USAGE.md`):** Written and structured by me before any application code generation.
- **Phase 1 (Core Sepolia Verification Layer):** Scaffolded Node.js + TypeScript project (`@bloxchain/sdk@2.0.2`, `@bloxchain/contracts@2.0.0`, `viem`, `dotenv`, `tsx`), implemented `src/core/ens.ts`, `src/core/uniswap.ts`, `src/core/bloxchain.ts`, `src/core/env.ts`, verification CLIs (`verify:ens`, `verify:uniswap`, `verify:bloxchain`), and unit tests.
- **Phase 2 (Agent Policy Engine & Guardrail Proof):** Implemented `src/agent/policyEngine.ts` (`evaluateSwapPolicy`, `prepareBloxchainGuardCall`, `processProposedSwap`, `executeOrSimulateWithBloxchain`) and `src/scripts/run-policy-demo.ts` generating `artifacts/demo-run.json` against live Sepolia ENS + Uniswap V3.
- **Phase 3 (Judge Dashboard, Verification Suite & Docs):** Built local Judge Console (`src/dashboard/server.ts`, `src/dashboard/public/index.html`), added `npm run verify:all` (`src/scripts/verify-all.ts`), expanded unit and dashboard integration tests, and wrote `README.md` and `DEMO_SCRIPT.md`.
- **Phase 4 (Live Sepolia Deployment, Guardrail Setup & Deep Hardening):** Implemented `src/scripts/setup-bloxchain.ts` to deploy and configure `BasicAccount` (`0x45C1c19fB1e109c9841D691a30FD672CA38e94EF`) on Sepolia, fixed audit findings across `env.ts`, `bloxchain.ts`, `policyEngine.ts`, `dashboard/`, and CLI scripts, and verified all 26 tests + live Sepolia transactions.
- **Phase 5 (Adversarial Stress Testing & ETHGlobal Submission Pack):** Added `npm run lint` and `npm run build` (`tsconfig.build.json`), enforced `slippage_bps` cap and zero-liquidity quote guards, hardened dashboard double-click and wrong-chain resilience, added `test/stress.test.ts` (41 total passing tests including live Sepolia ENS & Bloxchain `NoPermission`/`TargetNotWhitelisted`/`ResourceNotFound` checks), captured both allowed and rejected Sepolia Etherscan tx proofs, and wrote `FEEDBACK.md` + Sponsor Integration Code Map in `README.md`.