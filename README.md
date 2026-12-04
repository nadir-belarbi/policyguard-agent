# PolicyGuard Agent

**PolicyGuard Agent** is an autonomous Ethereum Sepolia trading agent whose risk rules live in **ENS** text records (`policyguard-nadir.eth`), whose swap quotes and calldata use **Uniswap V3** (`Factory`, `QuoterV2`, `SwapRouter02`), and whose on-chain execution authority is strictly bounded by a **Bloxchain Protocol** governed account (`GuardController`, `RuntimeRBAC`, `SecureOwnable`) so unauthorized or over-limit trades are rejected on-chain even if the agent is compromised.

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

## Partner Track Alignment

| Partner Track | Live Sepolia Integration | Key Files |
|---|---|---|
| **ENS** | Resolves [`policyguard-nadir.eth`](https://app.ens.domains/policyguard-nadir.eth) ([`0x3a4186184d48b04c5529455D3CE946613329b6C5`](https://sepolia.etherscan.io/address/0x3a4186184d48b04c5529455D3CE946613329b6C5)) and live text records (`policyguard.max_swap_wei = 10000000000000000`, `policyguard.slippage_bps = 100`, `policyguard.allowed_router = 0x3bFA4769FB09eefC5a80d6E87c3B9C650f7Ae48E`, `description`) with zero hardcoded fallbacks. | [src/core/ens.ts](src/core/ens.ts), [src/scripts/verify-ens.ts](src/scripts/verify-ens.ts) |
| **Uniswap Foundation** | Checks WETH/USDC pool ([`0x6Ce0896eAE6D4BD668fDe41BB784548fb8F59b50`](https://sepolia.etherscan.io/address/0x6Ce0896eAE6D4BD668fDe41BB784548fb8F59b50)) on Sepolia Factory ([`0x0227628f3F023bb0B980b67D528571c95c6DaC1c`](https://sepolia.etherscan.io/address/0x0227628f3F023bb0B980b67D528571c95c6DaC1c)), quotes via QuoterV2 ([`0xEd1f6473345F45b75F8179591dd5bA1888cf2FB3`](https://sepolia.etherscan.io/address/0xEd1f6473345F45b75F8179591dd5bA1888cf2FB3)), and encodes `SwapRouter02` ([`0x3bFA4769FB09eefC5a80d6E87c3B9C650f7Ae48E`](https://sepolia.etherscan.io/address/0x3bFA4769FB09eefC5a80d6E87c3B9C650f7Ae48E)) `exactInputSingle` calldata (`0x04e45aaf`). | [src/core/uniswap.ts](src/core/uniswap.ts), [src/scripts/verify-uniswap.ts](src/scripts/verify-uniswap.ts) |
| **ParticleCS / Bloxchain Protocol** | Deployed & configured live Sepolia `BasicAccount` [`0x45C1c19fB1e109c9841D691a30FD672CA38e94EF`](https://sepolia.etherscan.io/address/0x45C1c19fB1e109c9841D691a30FD672CA38e94EF) ([mint tx](https://sepolia.etherscan.io/tx/0x005163dcd4cf412ac4af63434e2c08553543afc89dab29404b088f0178a92ee2), [GuardController config](https://sepolia.etherscan.io/tx/0x211f8380e38565624d9b31840f6ceae4103e32bff435e489f42e1dcdc0add575), [RuntimeRBAC config](https://sepolia.etherscan.io/tx/0xdeeb254ce949529c185f1ef33e269e98da68a8f297ed2b20a205bb0f1d77522c)). Live allowed `GuardController.executeWithTimeLock(...)` tx: [`0xaeb917211b4fbfc5fe04cb056ded9ce96ab13eee1efd46e720d2c61523b7f193`](https://sepolia.etherscan.io/tx/0xaeb917211b4fbfc5fe04cb056ded9ce96ab13eee1efd46e720d2c61523b7f193) (block `12268729`); blocked swap rejected on-chain with `TargetNotWhitelisted`. | [src/core/bloxchain.ts](src/core/bloxchain.ts), [src/agent/policyEngine.ts](src/agent/policyEngine.ts), [src/scripts/setup-bloxchain.ts](src/scripts/setup-bloxchain.ts) |

## Quickstart & Judge Verification

```bash
# 1. Install dependencies
npm install

# 2. Configure environment (copy .env.example -> .env and set Sepolia RPC + keys)
cp .env.example .env

# 3. Run full verification suite (typecheck, unit/integration tests, live Sepolia ENS + Uniswap + demo)
npm run verify:all

# Or run with explicit public Sepolia RPC fallback (if SEPOLIA_RPC_URL is unset):
# PowerShell: $env:ALLOW_PUBLIC_SEPOLIA_FALLBACK='1'; npm run verify:all
# Bash:       ALLOW_PUBLIC_SEPOLIA_FALLBACK=1 npm run verify:all

# 4. Launch the Judge Console Dashboard (http://127.0.0.1:4173)
npm run dashboard
```

### Individual Verification Commands
- `npm run typecheck` — `tsc --noEmit`
- `npm test` — Node test runner (`node --import tsx --test test/*.test.ts`)
- `npm run verify:ens` — Live Sepolia ENS resolution for `ENS_NAME`
- `npm run verify:uniswap` — Live Sepolia `WETH -> USDC` pool check, QuoterV2 quote, and `SwapRouter02` calldata
- `npm run verify:bloxchain` — Live Bloxchain governed account inspection (`owner`, `recovery`, `broadcasters`, `timeLockPeriodSec`, `getWalletRoles`)
- `npm run demo:policy` — Runs Allowed + Blocked scenarios and writes `artifacts/demo-run.json`
