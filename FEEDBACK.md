# Bloxchain Protocol Developer Feedback (`@bloxchain/sdk@2.0.2` + `@bloxchain/contracts@2.0.0`)

**Project:** PolicyGuard Agent (ETHGlobal Agentic Markets)  
**Network:** Ethereum Sepolia (`chainId: 11155111`)  
**Deployed Governed Account:** [`0x45C1c19fB1e109c9841D691a30FD672CA38e94EF`](https://sepolia.etherscan.io/address/0x45C1c19fB1e109c9841D691a30FD672CA38e94EF)

---

## What Worked Really Well

1. **Official CreateX Address Catalog (`official-deployed-addresses.json`):**  
   `resolveOfficialNetwork`, `getOfficialBasicMint`, and `basicFactorySendGasLimit` eliminated guessing factory or definition library addresses on Sepolia. The Glamsterdam gas overlay (`sendWithGasLimit: 100000000`) was accurate and explicitly documented.
2. **Clear Security Separation (`GuardController` + `RuntimeRBAC` + `SecureOwnable`):**  
   Enforcing distinct `owner`, `broadcaster`, and `recovery` roles at `BasicFactory.cloneBlox` time and gating target contracts + function selectors (`TargetNotWhitelisted`, `NoPermission`, `ResourceNotFound`) mapped cleanly onto an autonomous trading agent threat model.
3. **Diagnostic Helpers (`explainError`, `waitForTransactionAndAssertInner`, `resolveHandlerForSelectors`):**  
   - `explainError` accurately decoded `TargetNotWhitelisted`, `NoPermission`, and `ResourceNotFound` from nested viem errors without regex hacks.
   - `waitForTransactionAndAssertInner` immediately caught our silent inner batch out-of-gas reverts instead of letting us assume a mined outer tx succeeded.
   - `resolveHandlerForSelectors` prevented `HandlerForSelectorMismatch` when granting `OWNER_ROLE` permissions on the runtime-registered `0x04e45aaf` selector.

---

## Concrete Bugs & Friction Points Encountered

### 1. `ROLES.OWNER_ROLE` Export Encoding Bug (`@bloxchain/sdk@2.0.2`)
- **What happened:** `ROLES.OWNER_ROLE` evaluates to a 134-character double-hex-encoded string (`0x307862313935...`, i.e. UTF-8 hex of the `"0xb195..."` string) instead of the 32-byte `bytes32` hash `0xb19546dff01e856fb3f010c267a7b1c60363cf8a4664e21cc89c26224620214e`.
- **Impact:** Passing `ROLES.OWNER_ROLE` into `getActiveRolePermissions` or `encodeAddFunctionToRole` threw a viem `bytes66 does not match expected size (bytes32)` error.
- **Workaround:** Computed `keccak256(toBytes('OWNER_ROLE'))` directly in `src/scripts/setup-bloxchain.ts`.
- **Suggested fix:** Export `ROLES.OWNER_ROLE`, `BROADCASTER_ROLE`, and `RECOVERY_ROLE` as canonical 32-byte `Hex` (`0x` + 64 hex chars) and add a unit test asserting `size(ROLES.OWNER_ROLE) === 32`.

### 2. `BaseStateMachine.getRole()` TypeScript Return Type vs. Runtime Shape
- **What happened:** `BaseStateMachine.d.ts` declares `getRole(roleHash): Promise<{ roleName, roleHashReturn, maxWallets, walletCount, isProtected }>`, but at runtime viem decodes the multi-return Solidity view as a 5-element tuple array `[roleName, roleHashReturn, maxWallets, walletCount, isProtected]`.
- **Impact:** Accessing `roleInfo.maxWallets.toString()` threw `Cannot read properties of undefined (reading 'toString')` despite passing strict `tsc --noEmit`.
- **Workaround:** Added an `Array.isArray(roleInfo)` runtime branch in `src/core/bloxchain.ts`.
- **Suggested fix:** Map the tuple inside `BaseStateMachine.getRole()` before returning, or type the return value as the exact tuple viem returns.

### 3. Glamsterdam Sepolia `cloneBlox` vs. RPC `eth_call` Gas Caps
- **What happened:** On Sepolia, `BasicFactory.cloneBlox` needs ~76.7M gas, which exceeds Alchemy and PublicNode's `eth_call` simulation cap (~50M–55M). Default `simulationMode: 'strict'` aborted with `OperationFailed()` even though the on-chain tx succeeded when sent with `simulationMode: 'warn-only'` and `basicFactorySendGasLimit(network)` (`100M`).
- **Suggested fix:** When `sendGasLimit > 50_000_000n` (e.g. Glamsterdam Sepolia), either warn and fall back cleanly or document `simulationMode: 'warn-only'` directly in `BasicFactory.cloneBlox` JSDoc.

### 4. `EngineBlox` Caught Inner Reverts + `viem` `estimateGas` Under-Estimation
- **What happened:** Because `EngineBlox._completeTransaction` catches inner reverts and still completes the outer tx with `status: 'success'`, `viem`'s `estimateGas` binary-searched to ~5.3M gas for `guardConfigBatchRequestAndApprove`, causing the inner batch to run out of gas with empty revert data `0x` on Sepolia until we passed an explicit outer `{ gas: 15_000_000n }` and `txParams.gasLimit: 0n`.
- **Suggested fix:** Document recommended outer `gas` floors for config batches (or expose a `batchGasFloor` helper alongside `basicFactorySendGasLimit`), especially for raised-storage-cost testnets like Glamsterdam Sepolia.

### 5. `readAs` Ergonomics on Role-Gated Views
- **What happened:** Role-gated reads like `getWalletRoles` and `getFunctionWhitelistTargets` revert `NoPermission(0x0)` unless `readAs` is supplied, which is well-documented in JSDoc—an optional `inspectAccountSummary()` helper that automatically uses `owner()` as `readAs` when `owner !== address(0)` would save boilerplate for read-only dashboards.

---

## Uniswap V3 Developer Feedback (Ethereum Sepolia)

Based strictly on our integration in [`src/core/uniswap.ts`](src/core/uniswap.ts) and stress tests in [`test/stress.test.ts`](test/stress.test.ts):

1. **`SwapRouter02` vs. `SwapRouter` `deadline` Struct Drift (`0x04e45aaf`):**  
   `SwapRouter02` (`0x3bFA4769FB09eefC5a80d6E87c3B9C650f7Ae48E`) uses a 7-field `ExactInputSingleParams` tuple **without** a `deadline` field (`0x04e45aaf`), whereas many older tutorials/snippets still show the 8-field `ISwapRouter` struct (`0x414bf389`). Calling out the selector difference prominently on the Sepolia deployments page prevents silent selector mismatches when registering external function schemas in smart-account guardrails.
2. **EIP-55 Checksum Casing in Docs:**  
   The Sepolia `SwapRouter02` address commonly appears in docs with lowercase `e` (`...d6e87...`), which fails strict EIP-55 validation (`viem`'s default `isAddress(addr)`). Canonicalizing to `0x3bFA4769FB09eefC5a80d6E87c3B9C650f7Ae48E` avoids checksum friction for on-chain registries like ENS text records.
3. **`QuoterV2` Requires `simulateContract` (`eth_call`) + `Factory.getPool` Pre-Check:**  
   Because `QuoterV2.quoteExactInputSingle` is `nonpayable` and reverts internally to return the quote, checking `Factory.getPool(tokenIn, tokenOut, fee) !== address(0)` first and rejecting `amountOut === 0n` quotes cleanly separates missing pools / zero-liquidity pairs from RPC errors.
4. **Active Sepolia Liquidity Verification:**  
   The 0.3% WETH (`0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14`) / USDC (`0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238`) pool (`0x6Ce0896eAE6D4BD668fDe41BB784548fb8F59b50`) reliably returns live AMM quotes with real price impact (e.g., `46,756,834` raw USDC for `0.001 WETH` vs. `2,335,037,036` raw USDC for `0.05 WETH` at Sepolia block `12278625`).

