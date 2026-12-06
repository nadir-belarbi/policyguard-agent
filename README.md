# PolicyGuard Agent

> **Live Demo (Read-Only Judge Console):** [https://policyguard-agent-dashboard.onrender.com/](https://policyguard-agent-dashboard.onrender.com/) *(1-click deploy via [`render.yaml`](render.yaml) — 100% read-only server, zero private keys, live Sepolia RPC)*

**PolicyGuard Agent** is an autonomous Ethereum Sepolia DeFi agent with a **two-layer defense-in-depth architecture**: dynamic economic risk rules live on-chain in **ENS** text records (`policyguard-nadir.eth`), swap pricing and calldata use live **Uniswap V3** (`Factory`, `QuoterV2`, `SwapRouter02`), and cryptographic execution boundaries live on-chain in a **Bloxchain Protocol** governed `BasicAccount` (`GuardController`, `RuntimeRBAC`, `SecureOwnable`) that locks allowed target contracts, function selectors, roles, and a 24-hour timelock veto window.

### Why This Is Real
- **Live Sepolia ENS Policy:** [`policyguard-nadir.eth`](https://app.ens.domains/policyguard-nadir.eth) stores `policyguard.max_swap_wei`, `policyguard.slippage_bps`, `policyguard.allowed_router`, and `description` with zero hardcoded fallbacks.
- **Confirmed Allowed Action (Queues 24h Timelock Request):** [`0xee1166d8b800b4bcb998aff8d7edda62b158fdcbdf9e20b05728a3782dc006a9`](https://sepolia.etherscan.io/tx/0xee1166d8b800b4bcb998aff8d7edda62b158fdcbdf9e20b05728a3782dc006a9) (Sepolia block `12278516`) — calls `GuardController.executeWithTimeLock(...)` for whitelisted `SwapRouter02` (`0x04e45aaf`). The 24-hour (`86400s`) timelock is a deliberate safety veto window allowing the owner/recovery wallet to inspect and cancel a queued swap before funds settle.
- **Confirmed Rejected Action (Reverted On-Chain: `TargetNotWhitelisted`):** [`0x7adcfaf319295b09b9d5e9017b97b96d2b36fa71b2c4ba13ef5b13c625e0f161`](https://sepolia.etherscan.io/tx/0x7adcfaf319295b09b9d5e9017b97b96d2b36fa71b2c4ba13ef5b13c625e0f161) (Sepolia block `12278517`) — proves Bloxchain `GuardController` reverts on-chain when an unwhitelisted router (`0x0000...dEaD`) is targeted.
- **Reproducible Verification:** Run `npm run verify` (46 tests + lint + build) and `npm run verify:all` (live Sepolia ENS, Uniswap V3, Bloxchain, and demo audit).

## Architecture

```mermaid
flowchart LR
  U["Agent Loop / Judge Console"] --> E["ENS Policy (Sepolia)\npolicyguard-nadir.eth"]
  E --> P["Layer 1: Off-Chain PolicyEngine\nsrc/agent/policyEngine.ts"]
  P -->|ALLOW| Q["Uniswap V3 QuoterV2 & SwapRouter02\n(Live Sepolia RPC)"]
  Q --> G["Layer 2: On-Chain Bloxchain GuardController\nexecuteWithTimeLock (24h Timelock)"]
  P -->|BLOCK| R["Off-Chain PolicyViolation[]\n(max_swap_wei / slippage_bps / router)"]
  R -.->|Unwhitelisted Target/Selector Backstop| G
```

### Defense-in-Depth Security Model (Enforcement Layers)

| Layer | Where Enforced | What It Blocks | Verifiable Proof |
|---|---|---|---|
| **Layer 1 — Off-Chain Policy Engine** | [`src/agent/policyEngine.ts`](src/agent/policyEngine.ts#L102-L157) | Dynamic ENS economic limits (`policyguard.max_swap_wei`, `policyguard.slippage_bps`, `policyguard.allowed_router`) and zero-liquidity Uniswap V3 `QuoterV2` outputs before any transaction is signed. | 46 passing unit & adversarial boundary tests in [`test/policyEngine.test.ts`](test/policyEngine.test.ts), [`test/agentLoop.test.ts`](test/agentLoop.test.ts), and [`test/stress.test.ts`](test/stress.test.ts). |
| **Layer 2 — On-Chain Bloxchain Guardrails** | Deployed `BasicAccount` [`0x45C1c19fB1e109c9841D691a30FD672CA38e94EF`](https://sepolia.etherscan.io/address/0x45C1c19fB1e109c9841D691a30FD672CA38e94EF) (`GuardController` + `RuntimeRBAC` + `SecureOwnable`) | Cryptographic execution boundaries even if the agent is compromised: non-whitelisted target contracts (`TargetNotWhitelisted`), unregistered selectors (`ResourceNotFound`), unauthorized callers/roles (`NoPermission`), and a **24-hour (`86400s`) timelock veto window** before funds move. | Allowed timelock tx [`0xee1166...`](https://sepolia.etherscan.io/tx/0xee1166d8b800b4bcb998aff8d7edda62b158fdcbdf9e20b05728a3782dc006a9); reverted `TargetNotWhitelisted` tx [`0x7adcfa...`](https://sepolia.etherscan.io/tx/0x7adcfaf319295b09b9d5e9017b97b96d2b36fa71b2c4ba13ef5b13c625e0f161); live Sepolia revert tests in [`test/stress.test.ts`](test/stress.test.ts). |

> **Honesty Note:** ENS numeric limits (`max_swap_wei`, `slippage_bps`) are enforced **off-chain** in `PolicyEngine`. The on-chain rejected transaction [`0x7adcfaf319295b09b9d5e9017b97b96d2b36fa71b2c4ba13ef5b13c625e0f161`](https://sepolia.etherscan.io/tx/0x7adcfaf319295b09b9d5e9017b97b96d2b36fa71b2c4ba13ef5b13c625e0f161) demonstrates Bloxchain's on-chain `TargetNotWhitelisted` backstop (not an on-chain numeric cap revert).

## Sponsor Integration Code Map

| Partner Track | Capability | Exact File & Line Pointers |
|---|---|---|
| **ENS** | Policy text record keys (`policyguard.max_swap_wei`, `policyguard.slippage_bps`, `policyguard.allowed_router`, `description`) | [src/core/ens.ts](src/core/ens.ts#L12-L17) |
| **ENS** | Strict parser with zero hardcoded fallbacks & EIP-55 canonicalization (`parseEnsPolicyRecords`) | [src/core/ens.ts](src/core/ens.ts#L56-L126) |
| **ENS** | Live Sepolia ENS address & text resolution (`resolveEnsPolicy`) | [src/core/ens.ts](src/core/ens.ts#L131-L168) |
| **Uniswap V3** | Official Sepolia `Factory`, `QuoterV2`, and `SwapRouter02` addresses & ABIs | [src/core/uniswap.ts](src/core/uniswap.ts#L12-L86) |
| **Uniswap V3** | Exact integer BPS minimum output math (`calculateMinAmountOut`) | [src/core/uniswap.ts](src/core/uniswap.ts#L119-L130) |
| **Uniswap V3** | Pool check (`Factory.getPool`) & `QuoterV2.quoteExactInputSingle` simulation (`getSepoliaQuote`) | [src/core/uniswap.ts](src/core/uniswap.ts#L135-L199) |
| **Uniswap V3** | `SwapRouter02.exactInputSingle` calldata encoding without `deadline` (`buildExactInputSingleCalldata`) | [src/core/uniswap.ts](src/core/uniswap.ts#L204-L235) |
| **Bloxchain Protocol** | Governed account inspection via `SecureOwnable`, `RuntimeRBAC`, `GuardController` (`inspectGovernedAccount`) | [src/core/bloxchain.ts](src/core/bloxchain.ts#L47-L166) |
| **Bloxchain Protocol** | Off-chain policy evaluation, `GuardController` payload prep, & live `executeWithTimeLock` + `explainError` | [src/agent/policyEngine.ts](src/agent/policyEngine.ts#L102-L447) |
| **Bloxchain Protocol** | Automated `BasicFactory.cloneBlox`, `GuardController` config batch, & `RuntimeRBAC` role batch | [src/scripts/setup-bloxchain.ts](src/scripts/setup-bloxchain.ts#L206-L451) |
| **Agent Loop & Live UI** | Deterministic autonomous rebalance loop (`runAgentCycle`, `artifacts/agent-log.jsonl`) | [src/agent/loop.ts](src/agent/loop.ts#L65-L336) |
| **Agent Loop & Live UI** | Read-only live Sepolia RPC simulator (`simulateSwapLiveForDashboard`) & `/health` server | [src/dashboard/server.ts](src/dashboard/server.ts#L382-L903) |

## Live Ethereum Sepolia Deployments & Verifiable Proofs

### ENS Identity & Policy Records (`policyguard-nadir.eth`)
- **ENS Name:** [`policyguard-nadir.eth`](https://app.ens.domains/policyguard-nadir.eth)
- **Resolved Owner Address:** [`0x3a4186184d48b04c5529455D3CE946613329b6C5`](https://sepolia.etherscan.io/address/0x3a4186184d48b04c5529455D3CE946613329b6C5)
- **`policyguard.max_swap_wei`:** `10000000000000000` (`0.01 ETH`)
- **`policyguard.slippage_bps`:** `100` (`1.00%`)
- **`policyguard.allowed_router`:** [`0x3bFA4769FB09eefC5a80d6E87c3B9C650f7Ae48E`](https://sepolia.etherscan.io/address/0x3bFA4769FB09eefC5a80d6E87c3B9C650f7Ae48E) (`SwapRouter02`)
- **`description`:** `"Autonomous Uniswap V3 swap agent governed by Bloxchain on-chain guardrails"`

### Contract Addresses & On-Chain Transactions (Sepolia `11155111`)

| Component | Address / Tx Hash | Sepolia Etherscan |
|---|---|---|
| **Bloxchain `BasicAccount` (PolicyGuard)** | `0x45C1c19fB1e109c9841D691a30FD672CA38e94EF` | [View Contract](https://sepolia.etherscan.io/address/0x45C1c19fB1e109c9841D691a30FD672CA38e94EF) |
| **Bloxchain `BasicFactory` Mint Tx** | `0x005163dcd4cf412ac4af63434e2c08553543afc89dab29404b088f0178a92ee2` | [View Tx](https://sepolia.etherscan.io/tx/0x005163dcd4cf412ac4af63434e2c08553543afc89dab29404b088f0178a92ee2) |
| **`GuardController` Whitelist + Register Batch Tx** | `0x211f8380e38565624d9b31840f6ceae4103e32bff435e489f42e1dcdc0add575` | [View Tx](https://sepolia.etherscan.io/tx/0x211f8380e38565624d9b31840f6ceae4103e32bff435e489f42e1dcdc0add575) |
| **`RuntimeRBAC` Role Grant Batch Tx** | `0xdeeb254ce949529c185f1ef33e269e98da68a8f297ed2b20a205bb0f1d77522c` | [View Tx](https://sepolia.etherscan.io/tx/0xdeeb254ce949529c185f1ef33e269e98da68a8f297ed2b20a205bb0f1d77522c) |
| **Uniswap V3 Factory** | `0x0227628f3F023bb0B980b67D528571c95c6DaC1c` | [View Contract](https://sepolia.etherscan.io/address/0x0227628f3F023bb0B980b67D528571c95c6DaC1c) |
| **Uniswap V3 QuoterV2** | `0xEd1f6473345F45b75F8179591dd5bA1888cf2FB3` | [View Contract](https://sepolia.etherscan.io/address/0xEd1f6473345F45b75F8179591dd5bA1888cf2FB3) |
| **Uniswap V3 SwapRouter02** | `0x3bFA4769FB09eefC5a80d6E87c3B9C650f7Ae48E` | [View Contract](https://sepolia.etherscan.io/address/0x3bFA4769FB09eefC5a80d6E87c3B9C650f7Ae48E) |
| **Uniswap V3 WETH/USDC Pool (0.3%)** | `0x6Ce0896eAE6D4BD668fDe41BB784548fb8F59b50` | [View Contract](https://sepolia.etherscan.io/address/0x6Ce0896eAE6D4BD668fDe41BB784548fb8F59b50) |
| **Allowed Action (Queues 24h Timelock Request)** | `0xee1166d8b800b4bcb998aff8d7edda62b158fdcbdf9e20b05728a3782dc006a9` | [View Allowed Tx (Block 12278516)](https://sepolia.etherscan.io/tx/0xee1166d8b800b4bcb998aff8d7edda62b158fdcbdf9e20b05728a3782dc006a9) |
| **Rejected Action (Reverted: `TargetNotWhitelisted`)** | `0x7adcfaf319295b09b9d5e9017b97b96d2b36fa71b2c4ba13ef5b13c625e0f161` | [View Rejected Tx (Block 12278517)](https://sepolia.etherscan.io/tx/0x7adcfaf319295b09b9d5e9017b97b96d2b36fa71b2c4ba13ef5b13c625e0f161) |

## Autonomous Agent Loop (`npm run agent:loop`)

[`src/agent/loop.ts`](src/agent/loop.ts) runs a **deterministic, rule-driven** autonomous evaluation loop (no LLM claims): each cycle resolves live Sepolia ENS policy, evaluates proposed trades via `PolicyEngine` + live `QuoterV2`, stays **DRY-RUN by default** (only submitting `executeWithTimeLock` when `--execute` is passed), and logs JSONL records to `artifacts/agent-log.jsonl`.

Example live Sepolia output (`npm run agent:loop -- --once`):
```text
[agent:loop] Cycle #1 (DRY-RUN) — ENS: policyguard-nadir.eth
  [ALLOW] rebalance-weth-usdc-small -> DRY_RUN_PREPARED (quoteOut=46756834 minOut=46523049)
  [BLOCK] oversized-swap-attempt -> DRY_RUN_BLOCKED (EXCEEDS_MAX_SWAP_WEI)
  [BLOCK] excessive-slippage-attempt -> DRY_RUN_BLOCKED (EXCEEDS_MAX_SLIPPAGE_BPS)
  [BLOCK] unwhitelisted-router-attempt -> DRY_RUN_BLOCKED (UNAUTHORIZED_ROUTER)
```

## Quickstart & Judge Verification

```bash
# 1. Install dependencies
npm install

# 2. Run typecheck, linter, unit + adversarial stress tests (46 tests), and production build
npm run verify

# 3. Run full live Sepolia verification suite (ENS, Uniswap V3, Bloxchain, and demo)
#    (Works without .env when ALLOW_PUBLIC_SEPOLIA_FALLBACK=1 is set)
ALLOW_PUBLIC_SEPOLIA_FALLBACK=1 npm run verify:all

# 4. Run 1 cycle of the deterministic agent loop (dry-run by default)
npm run agent:loop -- --once

# 5. Launch the read-only Judge Console Dashboard (live Sepolia RPC simulator)
npm run dashboard
# Or run the compiled production server:
node dist/dashboard/server.js
```

### 1-Click Cloud Deploy (Render / Railway)
1. Push this repository to GitHub.
2. On **Render**, click **New -> Blueprint** and select this repo (uses [`render.yaml`](render.yaml): `npm ci --include=dev && npm run build`, start `node dist/dashboard/server.js`, health check `GET /health`).
3. Environment variables (100% read-only — **never** add private keys):
   - `HOST=0.0.0.0`
   - `ALLOW_PUBLIC_SEPOLIA_FALLBACK=1`
   - `SEPOLIA_RPC_URL` *(optional dedicated Alchemy/Infura Sepolia RPC for higher rate limits)*
4. Verify `GET /health` returns `200 OK` and test all 5 live presets on the deployed dashboard.

## Known Limitations
- **24-Hour Timelock Settlement:** The allowed transaction creates a confirmed `PENDING` 24-hour (`86400s`) timelock request on `BasicAccount`; settling the swap via `approveTimeLockExecution` requires waiting 24h and funding/approving Sepolia WETH on `0x45C1c19fB1e109c9841D691a30FD672CA38e94EF`.
- **ENS Policy Scope:** Enforces `max_swap_wei`, `slippage_bps`, and `allowed_router`; per-token allowlists are not stored in ENS text records yet.
- **Read-Only Dashboard vs. CLI Signing:** The web console is 100% read-only (zero server private keys); on-chain writes run via CLI scripts using testnet burner keys in local `.env` (gitignored).

## Documentation & AI Tooling Attribution
- **Project Spec & Partner Feedback:** [SPEC.md](SPEC.md), [FEEDBACK.md](FEEDBACK.md) (5 Bloxchain SDK/Sepolia findings + 4 Uniswap V3 Sepolia findings), [DEMO_SCRIPT.md](DEMO_SCRIPT.md).
- **Developer Ownership (Nadir Belarbi):** Defined the system architecture and risk model in [SPEC.md](SPEC.md), registered and configured the Sepolia ENS policy records on `policyguard-nadir.eth`, managed testnet wallets and deployments, verified every Sepolia transaction on Etherscan, authored the developer feedback in [FEEDBACK.md](FEEDBACK.md), and reviewed all code and tests.
- **AI Assistance (Google Antigravity / Gemini):** Assisted with TypeScript/viem scaffolding, `@bloxchain/sdk` wrapper boilerplate, adversarial stress test generation, and documentation formatting under human spec review. Full milestone log in [AI_USAGE.md](AI_USAGE.md).
