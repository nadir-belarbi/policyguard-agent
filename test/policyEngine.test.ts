import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ALL_ERROR_ABI,
  GUARD_CONTROLLER_OPERATION_TYPES,
  explainError,
} from '@bloxchain/sdk';
import { decodeFunctionData, encodeErrorResult } from 'viem';
import {
  type EnsPolicy,
  type ProposedSwap,
  evaluateSwapPolicy,
  executeOrSimulateWithBloxchain,
  prepareBloxchainGuardCall,
  processProposedSwap,
} from '../src/agent/policyEngine.js';
import { validatePrivateKey } from '../src/core/env.js';
import {
  SWAP_ROUTER_02_ABI,
  UNISWAP_V3_SEPOLIA_SWAP_ROUTER_02,
} from '../src/core/uniswap.js';

const BASE_POLICY: EnsPolicy = {
  maxSwapWei: 10_000_000_000_000_000n, // 0.01 ETH
  slippageBps: 100, // 1%
  allowedRouter: UNISWAP_V3_SEPOLIA_SWAP_ROUTER_02,
  description: 'Test PolicyGuard policy',
};

const BASE_SWAP: ProposedSwap = {
  tokenIn: '0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14',
  tokenOut: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238',
  fee: 3000,
  amountInWei: 1_000_000_000_000_000n, // 0.001 ETH
  routerAddress: UNISWAP_V3_SEPOLIA_SWAP_ROUTER_02,
  recipient: '0x3a4186184d48b04c5529455D3CE946613329b6C5',
};

describe('evaluateSwapPolicy', () => {
  it('allows a swap within maxSwapWei and targeting allowedRouter (case-insensitive)', () => {
    const res = evaluateSwapPolicy(BASE_POLICY, {
      ...BASE_SWAP,
      routerAddress: UNISWAP_V3_SEPOLIA_SWAP_ROUTER_02.toLowerCase() as `0x${string}`,
    });

    assert.equal(res.decision, 'ALLOW');
    assert.deepEqual(res.violations, []);
  });

  it('allows exact boundary amountInWei === maxSwapWei', () => {
    const res = evaluateSwapPolicy(BASE_POLICY, {
      ...BASE_SWAP,
      amountInWei: BASE_POLICY.maxSwapWei,
    });

    assert.equal(res.decision, 'ALLOW');
    assert.deepEqual(res.violations, []);
  });

  it('blocks a swap exceeding maxSwapWei', () => {
    const res = evaluateSwapPolicy(BASE_POLICY, {
      ...BASE_SWAP,
      amountInWei: BASE_POLICY.maxSwapWei + 1n,
    });

    assert.equal(res.decision, 'BLOCK');
    assert.equal(res.violations.length, 1);
    assert.equal(res.violations[0]?.code, 'EXCEEDS_MAX_SWAP_WEI');
  });

  it('blocks a swap targeting an unauthorized router', () => {
    const res = evaluateSwapPolicy(BASE_POLICY, {
      ...BASE_SWAP,
      routerAddress: '0x000000000000000000000000000000000000dEaD',
    });

    assert.equal(res.decision, 'BLOCK');
    assert.equal(res.violations.length, 1);
    assert.equal(res.violations[0]?.code, 'UNAUTHORIZED_ROUTER');
  });

  it('blocks zero or negative amounts', () => {
    const res = evaluateSwapPolicy(BASE_POLICY, {
      ...BASE_SWAP,
      amountInWei: 0n,
    });

    assert.equal(res.decision, 'BLOCK');
    assert.equal(res.violations[0]?.code, 'INVALID_AMOUNT');
  });

  it('records multiple violations when both amount and router fail policy', () => {
    const res = evaluateSwapPolicy(BASE_POLICY, {
      ...BASE_SWAP,
      amountInWei: BASE_POLICY.maxSwapWei * 2n,
      routerAddress: '0x000000000000000000000000000000000000dEaD',
    });

    assert.equal(res.decision, 'BLOCK');
    assert.equal(res.violations.length, 2);
    assert.deepEqual(
      res.violations.map((v) => v.code),
      ['EXCEEDS_MAX_SWAP_WEI', 'UNAUTHORIZED_ROUTER'],
    );
  });
});

describe('prepareBloxchainGuardCall', () => {
  it('splits calldata into 4-byte selector and params with CONTROLLER_OPERATION', () => {
    const calldata = '0x04e45aaf0000000000000000000000001111111111111111111111111111111111111111';
    const payload = prepareBloxchainGuardCall({
      target: UNISWAP_V3_SEPOLIA_SWAP_ROUTER_02,
      value: 0n,
      calldata,
      gasLimit: 250_000n,
    });

    assert.equal(payload.target, UNISWAP_V3_SEPOLIA_SWAP_ROUTER_02);
    assert.equal(payload.functionSelector, '0x04e45aaf');
    assert.equal(
      payload.params,
      '0x0000000000000000000000001111111111111111111111111111111111111111',
    );
    assert.equal(payload.gasLimit, 250_000n);
    assert.equal(
      payload.operationType,
      GUARD_CONTROLLER_OPERATION_TYPES.CONTROLLER_OPERATION,
    );
  });

  it('rejects malformed or short calldata', () => {
    assert.throws(() =>
      prepareBloxchainGuardCall({
        target: UNISWAP_V3_SEPOLIA_SWAP_ROUTER_02,
        value: 0n,
        calldata: '0x1234',
      }),
    );
  });
});

describe('processProposedSwap & executeOrSimulateWithBloxchain', () => {
  it('fetches quote, calculates minOut, builds SwapRouter02 calldata, and prepares Bloxchain call for allowed swap', async () => {
    const prepared = await processProposedSwap({
      policy: BASE_POLICY,
      swap: BASE_SWAP,
      quoteFetcher: async () => ({
        poolExists: true,
        poolAddress: '0x6Ce0896eAE6D4BD668fDe41BB784548fb8F59b50',
        tokenIn: BASE_SWAP.tokenIn,
        tokenOut: BASE_SWAP.tokenOut,
        fee: BASE_SWAP.fee,
        amountIn: BASE_SWAP.amountInWei,
        amountOut: 50_000_000n,
        sqrtPriceX96After: 1n,
        initializedTicksCrossed: 1,
        gasEstimate: 100_000n,
      }),
    });

    assert.equal(prepared.evaluation.decision, 'ALLOW');
    assert.equal(prepared.quote?.amountOut, 50_000_000n);
    // 100 bps (1%) slippage -> 49_500_000n
    assert.equal(prepared.amountOutMinimum, 49_500_000n);
    assert.ok(prepared.swapCalldata);
    assert.ok(prepared.bloxchainCall);
    assert.equal(prepared.bloxchainCall.functionSelector, '0x04e45aaf');

    const decoded = decodeFunctionData({
      abi: SWAP_ROUTER_02_ABI,
      data: prepared.swapCalldata.data,
    });
    assert.equal(decoded.functionName, 'exactInputSingle');
    assert.equal(decoded.args[0].amountOutMinimum, 49_500_000n);

    const outcome = await executeOrSimulateWithBloxchain({ prepared });
    assert.equal(outcome.mode, 'dry-run');
    assert.equal(outcome.action, 'DRY_RUN_PREPARED');
  });

  it('skips quote, records violations, and prepares blocked Bloxchain payload for unauthorized swap', async () => {
    let quoteCalled = false;
    const prepared = await processProposedSwap({
      policy: BASE_POLICY,
      swap: {
        ...BASE_SWAP,
        amountInWei: BASE_POLICY.maxSwapWei * 5n,
        routerAddress: '0x000000000000000000000000000000000000dEaD',
      },
      quoteFetcher: async () => {
        quoteCalled = true;
        throw new Error('quoteFetcher should not be called for blocked swap');
      },
    });

    assert.equal(quoteCalled, false);
    assert.equal(prepared.evaluation.decision, 'BLOCK');
    assert.equal(prepared.quote, null);
    assert.equal(prepared.amountOutMinimum, null);
    assert.equal(
      prepared.bloxchainCall?.target,
      '0x000000000000000000000000000000000000dEaD',
    );

    const outcome = await executeOrSimulateWithBloxchain({ prepared });
    assert.equal(outcome.mode, 'dry-run');
    assert.equal(outcome.action, 'DRY_RUN_BLOCKED');
  });

  it('decodes Bloxchain revert errors cleanly via explainError', () => {
    const revertData = encodeErrorResult({
      abi: ALL_ERROR_ABI,
      errorName: 'TargetNotWhitelisted',
      args: ['0x000000000000000000000000000000000000dEaD', '0x04e45aaf'],
    });
    const explained = explainError({ data: revertData });
    assert.equal(explained.kind, 'revert');
    assert.equal(explained.errorName, 'TargetNotWhitelisted');
    assert.ok(explained.message.includes('TargetNotWhitelisted'));
  });

  it('normalizes bare 64-hex PRIVATE_KEY values and rejects zero/invalid keys', () => {
    const bare = 'ab'.repeat(32);
    assert.equal(validatePrivateKey(bare), `0x${bare}`);
    assert.equal(validatePrivateKey(`0x${bare}`), `0x${bare}`);
    assert.throws(() => validatePrivateKey('0x1234'));
    assert.throws(() => validatePrivateKey(`0x${'0'.repeat(64)}`));
    assert.throws(() => validatePrivateKey('0'.repeat(64)));
  });
});
