# PolicyGuard Agent — 2-Minute Demo Script

**Target Duration:** 2:00 (one take)

---

### 0:00 – 0:25 | Hook & Problem
- **Say:** "Autonomous DeFi agents usually hold raw private keys—if a prompt injection or bug tells the agent to drain funds or call a malicious router, nothing stops it. **PolicyGuard Agent** solves this by putting risk rules in **ENS** on Sepolia, market quoting on **Uniswap V3**, and hard execution guardrails on-chain with **Bloxchain Protocol**."

### 0:25 – 1:00 | Live Terminal Verification (`verify` + `verify:all`)
- **Run:**
  ```bash
  npm run verify
  npm run verify:all
  ```
- **Show & Say:**
  1. "`npm run verify` confirms TypeScript, linter, production build, and all 46 unit and adversarial stress tests pass."
  2. "`verify:ens` resolves `policyguard-nadir.eth` (`0x3a4186184d48b04c5529455D3CE946613329b6C5`) live on Sepolia—reading `max_swap_wei` (0.01 ETH), `slippage_bps` (100 bps), and `allowed_router` (`SwapRouter02`: `0x3bFA4769FB09eefC5a80d6E87c3B9C650f7Ae48E`) with zero hardcoded fallbacks."
  3. "`verify:uniswap` checks the Sepolia WETH/USDC pool (`0x6Ce0896eAE6D4BD668fDe41BB784548fb8F59b50`) on Factory, quotes via `QuoterV2`, and encodes `SwapRouter02` calldata (`0x04e45aaf`)."
  4. "`demo:policy` runs against our Bloxchain governed account `0x45C1c19fB1e109c9841D691a30FD672CA38e94EF` (in `dry-run` without keys, or broadcasting fresh live txs with testnet keys). Our committed Sepolia proofs show an allowed 24h timelock `executeWithTimeLock` transaction (`0xee1166d8b800b4bcb998aff8d7edda62b158fdcbdf9e20b05728a3782dc006a9`) and a blocked swap reverting on-chain with `TargetNotWhitelisted` (`0x7adcfaf319295b09b9d5e9017b97b96d2b36fa71b2c4ba13ef5b13c625e0f161`)."

### 1:00 – 1:40 | Judge Console Dashboard (Live Render URL or `npm run dashboard`)
- **Open:** `https://policyguard-agent-dashboard.onrender.com/` *(or run `npm run dashboard` locally at `http://127.0.0.1:4173`)*.
- **Click & Say:**
  1. Point to **ENS Identity & Policy** and **Live Uniswap V3 Quote** cards.
  2. Click **Allowed Swap** -> "0.001 ETH to `SwapRouter02` evaluates to `ALLOW`, computes `amountOutMinimum` from ENS slippage, and prepares `GuardController.executeWithTimeLock`."
  3. Click **Blocked: Over Cap + Bad Router** -> "PolicyEngine flags `EXCEEDS_MAX_SWAP_WEI` and `UNAUTHORIZED_ROUTER`, and Bloxchain `GuardController` enforces the whitelist on-chain."

### 1:40 – 2:00 | Close
- **Show:** Clickable Sepolia Etherscan links in the dashboard / `artifacts/demo-run.json`.
- **Say:** "Every policy rule is public on ENS, every quote is live on Uniswap V3, and every execution is bounded on-chain by Bloxchain. Thank you."
