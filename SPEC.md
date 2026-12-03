# PolicyGuard Agent — ETHGlobal Agentic Markets Spec

## Overview
PolicyGuard Agent is an autonomous EVM trading/rebalance agent whose identity and risk rules live on-chain via **ENS** (Sepolia), whose execution authority is enforced on-chain via **ParticleCS / Bloxchain Protocol** (`@bloxchain/sdk` + `@bloxchain/contracts`), and whose market quoting/execution uses **Uniswap**.

## Target Partner Tracks (3/3)
1. **ParticleCS (Bloxchain Protocol):** Non-custodial governed account (`BasicAccount` via `BasicFactory` on Sepolia) using `GuardController` target whitelists and `RuntimeRBAC` roles so the agent can only execute policy-approved calls. Demonstrates **1 allowed action** and **1 rejected action** enforced on-chain, with verifiable Sepolia explorer links.
2. **ENS:** Real Sepolia ENS name storing the agent's identity and policy text records (allowed target/tokens, max swap cap, slippage cap), resolved live on-chain with zero hardcoded fallbacks, exposed in a live deployed web UI.
3. **Uniswap Foundation:** Integrates Uniswap quoting/execution on Sepolia for agent-proposed swaps, with exact contract addresses and code references documented in `README.md`.

## Architecture & Milestones
- **Phase 1 (Core On-Chain Slice):** Node/TypeScript (`viem`, `@bloxchain/sdk`, `@bloxchain/contracts`). Resolve live Sepolia ENS text records, mint/connect a Bloxchain governed account on Sepolia, and fetch a real Uniswap quote.
- **Phase 2 (Agent Policy Loop & Guardrail Proof):** Build the agent decision loop that reads ENS policy + Uniswap quote and executes two real testnet transactions: one allowed (whitelisted target/within policy) and one rejected on-chain by Bloxchain.
- **Phase 3 (Live Web Console):** Clean React/Next.js or Vite frontend deployed to Netlify/Vercel showing live ENS resolution, Bloxchain account state, agent decisions, and clickable Sepolia Etherscan transaction links.
- **Phase 4 (Hardening, README & Demo):** End-to-end verification, README with exact code/contract pointers, Bloxchain Builder Feedback Form, and 2–4 minute voiced demo video.