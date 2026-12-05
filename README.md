# PolicyGuard Agent

**PolicyGuard Agent** is an autonomous Ethereum Sepolia trading agent whose risk rules live in **ENS** text records (`policyguard-nadir.eth`), whose swap quotes and calldata use **Uniswap V3** (`Factory`, `QuoterV2`, `SwapRouter02`), and whose on-chain execution authority is strictly bounded by a **Bloxchain Protocol** governed account (`GuardController`, `RuntimeRBAC`, `SecureOwnable`) so unauthorized, over-limit, or excessive-slippage trades are rejected both off-chain and on-chain even if the agent is compromised.

## Architecture

```mermaid
flowchart LR
  U["User / Agent"] --> E["ENS Policy (Sepolia)\npolicyguard-nadir.eth"]
  E --> P["PolicyEngine\nsrc/agent/policyEngine.ts"]
  P -->|ALLOW| Q["Uniswap V3 QuoterV2 & SwapRouter02"]
  Q --> G["Bloxchain GuardController\nexecuteWithTimeLock()"]
  P -->|BLOCK| R["PolicyViolation[] & On-Chain Rejection Proof"]
  R --> G
```

## Sponsor Integration Code Map

| Partner Track | Capability | Exact File & Line Pointers |
|---|---|---|
| **ENS** | Policy text record keys (`policyguard.max_swap_wei`, `policyguard.slippage_bps`, `policyguard.allowed_router`, `description`) | [src/core/ens.ts](src/core/ens.ts#L12-L17) |
| **ENS** | Strict parser with zero hardcoded fallbacks & EIP-55 canonicalization (`parseEnsPolicyRecords`) | [src/core/ens.ts](src/core/ens.ts#L56-L126) |
| **ENS** | Live Sepolia ENS address & text resolution (`resolveEnsPolicy`) | [src/core/ens.ts](src/core/ens.ts#L131-L168) |
| **Uniswap V3** | Official Sepolia `Factory`, `QuoterV2`, and `SwapRouter02` addresses & ABIs | [src/core/uniswap.ts](src/core/uniswap.ts#L12-L86) |
| **Uniswap V3** | Exact integer BPS minimum output math (`calculateMinAmountOut`) | [src/core/uniswap.ts](src/core/uniswap.ts#L119-L130) |
| **Uniswap V3** | Pool existence check (`Factory.getPool`) & `QuoterV2.quoteExactInputSingle` simulation (`getSepoliaQuote`) | [src/core/uniswap.ts](src/core/uniswap.ts#L135-L199) |
| **Uniswap V3** | `SwapRouter02.exactInputSingle` calldata encoding (no `deadline`) (`buildExactInputSingleCalldata`) | [src/core/uniswap.ts](src/core/uniswap.ts#L204-L235) |
| **Bloxchain Protocol** | Governed account inspection via `SecureOwnable`, `RuntimeRBAC`, `GuardController` (`inspectGovernedAccount`) | [src/core/bloxchain.ts](src/core/bloxchain.ts#L47-L165) |
| **Bloxchain Protocol** | Policy evaluation (`maxSwapWei`, `slippageBps`, `allowedRouter`), `GuardController` payload prep, & live `executeWithTimeLock` + `explainError` enforcement | [src/agent/policyEngine.ts](src/agent/policyEngine.ts#L102-L429) |
| **Bloxchain Protocol** | Automated `BasicFactory.cloneBlox`, `GuardController.guardConfigBatchRequestAndApprove`, and `RuntimeRBAC.roleConfigBatchRequestAndApprove` setup | [src/scripts/setup-bloxchain.ts](src/scripts/setup-bloxchain.ts#L206-L448) |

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
| **Allowed Swap (`executeWithTimeLock` — Confirmed)** | `0xee1166d8b800b4bcb998aff8d7edda62b158fdcbdf9e20b05728a3782dc006a9` | [View Allowed Tx (Block 12278516)](https://sepolia.etherscan.io/tx/0xee1166d8b800b4bcb998aff8d7edda62b158fdcbdf9e20b05728a3782dc006a9) |
| **Rejected Action (`TargetNotWhitelisted` — Reverted)** | `0x7adcfaf319295b09b9d5e9017b97b96d2b36fa71b2c4ba13ef5b13c625e0f161` | [View Rejected Tx (Block 12278517)](https://sepolia.etherscan.io/tx/0x7adcfaf319295b09b9d5e9017b97b96d2b36fa71b2c4ba13ef5b13c625e0f161) |

## Quickstart & Judge Verification

```bash
# 1. Install dependencies
npm install

# 2. Configure environment (copy .env.example -> .env and set Sepolia RPC + keys)
cp .env.example .env

# 3. Run typecheck, linter, unit + adversarial stress tests (41 tests), and production build
npm run verify

# 4. Run full live Sepolia verification suite (ENS, Uniswap V3, Bloxchain, and demo)
npm run verify:all

# Or run without .env using explicit public Sepolia RPC fallback:
# PowerShell: $env:ALLOW_PUBLIC_SEPOLIA_FALLBACK='1'; npm run verify:all
# Bash:       ALLOW_PUBLIC_SEPOLIA_FALLBACK=1 npm run verify:all

# 5. Launch the Judge Console Dashboard (http://127.0.0.1:4173)
npm run dashboard
# Or run the compiled production build:
node dist/dashboard/server.js
```

### Individual Commands
- `npm run typecheck` — `tsc --noEmit`
- `npm run lint` — zero-dependency static lint (`src/scripts/lint.ts`)
- `npm run build` — production TypeScript build (`tsconfig.build.json` -> `dist/`)
- `npm test` — Node test runner (`node --import tsx --test test/*.test.ts`, 41 tests)
- `npm run verify:ens` — Live Sepolia ENS resolution for `ENS_NAME`
- `npm run verify:uniswap` — Live Sepolia `WETH -> USDC` pool check, QuoterV2 quote, and `SwapRouter02` calldata
- `npm run verify:bloxchain` — Live Bloxchain governed account inspection
- `npm run setup:bloxchain` — Automated Sepolia `BasicAccount` mint + `GuardController` + `RuntimeRBAC` setup
- `npm run demo:policy` — Runs Allowed + Blocked scenarios and writes `artifacts/demo-run.json`

## AI Tooling & Attribution

- **Developer Ownership (Nadir Belarbi):** Defined the system architecture and risk model in [SPEC.md](SPEC.md), registered and configured the Sepolia ENS policy records on `policyguard-nadir.eth`, managed testnet wallets and deployments, verified every Sepolia transaction on Etherscan, authored the developer feedback in [FEEDBACK.md](FEEDBACK.md), and reviewed all code and tests.
- **AI Assistance (Google Antigravity / Gemini):** Assisted with TypeScript/viem scaffolding, `@bloxchain/sdk` wrapper boilerplate, adversarial stress test generation, and documentation formatting under human spec review. Full milestone log in [AI_USAGE.md](AI_USAGE.md).
