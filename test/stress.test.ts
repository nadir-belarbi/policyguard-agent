import 'dotenv/config';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { type AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  ABIS,
  ALL_ERROR_ABI,
  GUARD_CONTROLLER_OPERATION_TYPES,
  explainError,
} from '@bloxchain/sdk';
import {
  type Address,
  type PublicClient,
  encodeErrorResult,
  zeroAddress,
} from 'viem';
import {
  type EnsPolicy,
  type ProposedSwap,
  evaluateSwapPolicy,
  prepareBloxchainGuardCall,
  processProposedSwap,
} from '../src/agent/policyEngine.js';
import { parseEnsPolicyRecords, resolveEnsPolicy } from '../src/core/ens.js';
import {
  PUBLIC_SEPOLIA_RPC_URLS,
  createVerifiedSepoliaClient,
} from '../src/core/env.js';
import {
  UNISWAP_V3_SEPOLIA_SWAP_ROUTER_02,
  buildExactInputSingleCalldata,
  calculateMinAmountOut,
  getSepoliaQuote,
} from '../src/core/uniswap.js';
import {
  type SimulationResponse,
  createDashboardServer,
} from '../src/dashboard/server.js';

const WETH: Address = '0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14';
const USDC: Address = '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238';
const OWNER_ADDRESS: Address = '0x3a4186184d48b04c5529455D3CE946613329b6C5';
const BROADCASTER_ADDRESS: Address = '0x40698677b7B3bdcd960052df05bAd7A83D0858Db';
const GOVERNED_ACCOUNT: Address = '0x45C1c19fB1e109c9841D691a30FD672CA38e94EF';
const UNAUTHORIZED_CALLER: Address = '0x000000000000000000000000000000000000bEEF';
const UNAUTHORIZED_ROUTER: Address = '0x000000000000000000000000000000000000dEaD';

const POLICY: EnsPolicy = {
  maxSwapWei: 10_000_000_000_000_000n, // 0.01 ETH
  slippageBps: 100, // 1.00%
  allowedRouter: UNISWAP_V3_SEPOLIA_SWAP_ROUTER_02,
  description: 'Adversarial stress test policy',
};

const VALID_SWAP: ProposedSwap = {
  tokenIn: WETH,
  tokenOut: USDC,
  fee: 3000,
  amountInWei: 1_000_000_000_000_000n,
  routerAddress: UNISWAP_V3_SEPOLIA_SWAP_ROUTER_02,
  recipient: OWNER_ADDRESS,
  slippageBps: 50,
};

describe('Stress: Exact Boundary Enforcement (max_swap_wei, slippage_bps, allowed_router)', () => {
  it('enforces exact max_swap_wei boundary (limit - 1, exact limit ALLOW; limit + 1 BLOCK)', () => {
    assert.equal(
      evaluateSwapPolicy(POLICY, {
        ...VALID_SWAP,
        amountInWei: POLICY.maxSwapWei - 1n,
      }).decision,
      'ALLOW',
    );
    assert.equal(
      evaluateSwapPolicy(POLICY, {
        ...VALID_SWAP,
        amountInWei: POLICY.maxSwapWei,
      }).decision,
      'ALLOW',
    );

    const overByOne = evaluateSwapPolicy(POLICY, {
      ...VALID_SWAP,
      amountInWei: POLICY.maxSwapWei + 1n,
    });
    assert.equal(overByOne.decision, 'BLOCK');
    assert.equal(overByOne.violations.length, 1);
    assert.equal(overByOne.violations[0]?.code, 'EXCEEDS_MAX_SWAP_WEI');
  });

  it('enforces exact slippage_bps boundary (0 and cap ALLOW; cap + 1, negative, fractional, >10000 BLOCK)', () => {
    assert.equal(
      evaluateSwapPolicy(POLICY, { ...VALID_SWAP, slippageBps: 0 }).decision,
      'ALLOW',
    );
    assert.equal(
      evaluateSwapPolicy(POLICY, {
        ...VALID_SWAP,
        slippageBps: POLICY.slippageBps,
      }).decision,
      'ALLOW',
    );

    for (const badSlippage of [POLICY.slippageBps + 1, -1, 10_001, 50.5]) {
      const res = evaluateSwapPolicy(POLICY, {
        ...VALID_SWAP,
        slippageBps: badSlippage,
      });
      assert.equal(res.decision, 'BLOCK');
      assert.equal(res.violations[0]?.code, 'EXCEEDS_MAX_SLIPPAGE_BPS');
    }
  });

  it('blocks 1-nibble-mutated unauthorized router address', () => {
    const mutatedRouter: Address = '0x3bFA4769FB09eefC5a80d6E87c3B9C650f7Ae48f';
    const res = evaluateSwapPolicy(POLICY, {
      ...VALID_SWAP,
      routerAddress: mutatedRouter,
    });
    assert.equal(res.decision, 'BLOCK');
    assert.equal(res.violations[0]?.code, 'UNAUTHORIZED_ROUTER');
  });

  it('reports all three policy violations simultaneously when amount, slippage, and router all fail', () => {
    const res = evaluateSwapPolicy(POLICY, {
      ...VALID_SWAP,
      amountInWei: POLICY.maxSwapWei + 1n,
      slippageBps: POLICY.slippageBps + 1,
      routerAddress: UNAUTHORIZED_ROUTER,
    });
    assert.equal(res.decision, 'BLOCK');
    assert.deepEqual(
      res.violations.map((v) => v.code),
      ['EXCEEDS_MAX_SWAP_WEI', 'UNAUTHORIZED_ROUTER', 'EXCEEDS_MAX_SLIPPAGE_BPS'],
    );
  });
});

describe('Stress: ENS Resolution, Invalid Records & RPC Fallback', () => {
  it('flags missing, malformed, and wrong-router ENS text records with zero fallbacks', () => {
    const parsed = parseEnsPolicyRecords({
      maxSwapWei: '-500',
      slippageBps: '99999',
      allowedRouter: '0x1234',
      description: '   ',
    });
    assert.equal(parsed.isComplete, false);
    assert.deepEqual(parsed.missingRecords, ['description']);
    assert.equal(parsed.validationErrors.length, 3);
    assert.equal(parsed.maxSwapWei, null);
    assert.equal(parsed.slippageBps, null);
    assert.equal(parsed.allowedRouter, null);
  });

  it('fails loudly on broken RPC when allowPublicFallback=false and falls back when allowPublicFallback=true', async () => {
    await assert.rejects(
      () =>
        createVerifiedSepoliaClient('http://127.0.0.1:1', {
          allowPublicFallback: false,
        }),
    );

    const warnings: string[] = [];
    const verified = await createVerifiedSepoliaClient('http://127.0.0.1:1', {
      allowPublicFallback: true,
      logger: (msg) => warnings.push(msg),
    });
    assert.equal(verified.usedPublicFallback, true);
    assert.ok(
      (PUBLIC_SEPOLIA_RPC_URLS as readonly string[]).includes(verified.rpcUrl),
    );
    assert.equal(warnings.length, 1);
  });

  it('resolves live Sepolia ENS records for policyguard-nadir.eth', async () => {
    const { client } = await createVerifiedSepoliaClient(
      process.env.SEPOLIA_RPC_URL,
      { allowPublicFallback: true },
    );
    const ens = await resolveEnsPolicy({
      ensName: 'policyguard-nadir.eth',
      publicClient: client,
    });
    assert.equal(ens.policy.isComplete, true);
    assert.equal(ens.resolvedAddress, OWNER_ADDRESS);
    assert.equal(ens.policy.allowedRouter, UNISWAP_V3_SEPOLIA_SWAP_ROUTER_02);
    assert.ok(ens.policy.maxSwapWei && ens.policy.maxSwapWei > 0n);
    assert.ok(ens.policy.slippageBps !== null && ens.policy.slippageBps <= 10_000);
  });
});

describe('Stress: Uniswap V3 QuoterV2 + SwapRouter02 Edge Cases', () => {
  it('returns poolExists=false when Factory.getPool returns zeroAddress (zero liquidity)', async () => {
    const mockClient = {
      readContract: async () => zeroAddress,
    } as unknown as PublicClient;

    const quote = await getSepoliaQuote({
      tokenIn: WETH,
      tokenOut: USDC,
      amountIn: 1_000_000_000_000_000n,
      fee: 100,
      publicClient: mockClient,
    });
    assert.equal(quote.poolExists, false);
    assert.equal(quote.poolAddress, zeroAddress);
  });

  it('propagates reverted QuoterV2 simulation errors cleanly', async () => {
    const mockClient = {
      readContract: async () => '0x6Ce0896eAE6D4BD668fDe41BB784548fb8F59b50',
      simulateContract: async () => {
        throw new Error('execution reverted: SPL');
      },
    } as unknown as PublicClient;

    await assert.rejects(
      () =>
        getSepoliaQuote({
          tokenIn: WETH,
          tokenOut: USDC,
          amountIn: 10n ** 28n,
          fee: 3000,
          publicClient: mockClient,
        }),
      /SPL/,
    );
  });

  it('rejects zero-liquidity quote returning 0 output in processProposedSwap', async () => {
    await assert.rejects(
      () =>
        processProposedSwap({
          policy: POLICY,
          swap: VALID_SWAP,
          quoteFetcher: async () => ({
            poolExists: true,
            poolAddress: '0x6Ce0896eAE6D4BD668fDe41BB784548fb8F59b50',
            tokenIn: WETH,
            tokenOut: USDC,
            fee: 3000,
            amountIn: VALID_SWAP.amountInWei,
            amountOut: 0n,
            sqrtPriceX96After: 0n,
            initializedTicksCrossed: 0,
            gasEstimate: 50_000n,
          }),
        }),
      /Zero-liquidity/,
    );
  });

  it('preserves exact BigInt floor math across 18-decimal dust and huge balances', () => {
    // 6-decimal USDC dust: 1 raw unit at 100 bps floors to 0n (never negative)
    assert.equal(calculateMinAmountOut(1n, 100), 0n);
    assert.equal(calculateMinAmountOut(100n, 100), 99n);
    // 10^30 wei at 50 bps = 9950 / 10000 * 10^30 = 995 * 10^27
    assert.equal(calculateMinAmountOut(10n ** 30n, 50), 995n * 10n ** 27n);
  });
});

describe('Stress: Bloxchain GuardController + RuntimeRBAC On-Chain Enforcement', () => {
  it('decodes NoPermission, TargetNotWhitelisted, and ResourceNotFound ABI reverts accurately', () => {
    const noPerm = explainError({
      data: encodeErrorResult({
        abi: ALL_ERROR_ABI,
        errorName: 'NoPermission',
        args: [UNAUTHORIZED_CALLER],
      }),
    });
    assert.equal(noPerm.kind, 'revert');
    assert.equal(noPerm.errorName, 'NoPermission');

    const notWhitelisted = explainError({
      data: encodeErrorResult({
        abi: ALL_ERROR_ABI,
        errorName: 'TargetNotWhitelisted',
        args: [UNAUTHORIZED_ROUTER, '0x04e45aaf'],
      }),
    });
    assert.equal(notWhitelisted.kind, 'revert');
    assert.equal(notWhitelisted.errorName, 'TargetNotWhitelisted');

    const notFound = explainError({
      data: encodeErrorResult({
        abi: ALL_ERROR_ABI,
        errorName: 'ResourceNotFound',
        args: ['0xdeadbeef00000000000000000000000000000000000000000000000000000000'],
      }),
    });
    assert.equal(notFound.kind, 'revert');
    assert.equal(notFound.errorName, 'ResourceNotFound');
  });

  it('enforces NoPermission, TargetNotWhitelisted, and ResourceNotFound live on Sepolia GuardController', async () => {
    const { client } = await createVerifiedSepoliaClient(
      process.env.SEPOLIA_RPC_URL,
      { allowPublicFallback: true },
    );

    const swapCalldata = buildExactInputSingleCalldata({
      tokenIn: WETH,
      tokenOut: USDC,
      fee: 3000,
      recipient: OWNER_ADDRESS,
      amountIn: 1_000_000_000_000_000n,
      amountOutMinimum: 1n,
    });
    const guardCall = prepareBloxchainGuardCall({
      target: UNISWAP_V3_SEPOLIA_SWAP_ROUTER_02,
      value: 0n,
      calldata: swapCalldata.data,
    });

    // 1. Unauthorized random caller -> NoPermission
    await assert.rejects(
      async () => {
        await client.simulateContract({
          address: GOVERNED_ACCOUNT,
          abi: ABIS.GuardController,
          functionName: 'executeWithTimeLock',
          args: [
            guardCall.target,
            guardCall.value,
            guardCall.functionSelector,
            guardCall.params,
            guardCall.gasLimit,
            GUARD_CONTROLLER_OPERATION_TYPES.CONTROLLER_OPERATION,
          ],
          account: UNAUTHORIZED_CALLER,
        });
      },
      (err: unknown) => {
        const explained = explainError(err);
        assert.equal(explained.errorName, 'NoPermission');
        return true;
      },
    );

    // 2. Role without swap permission (Broadcaster lacks EXECUTE_TIME_DELAY_REQUEST on 0x04e45aaf) -> NoPermission
    await assert.rejects(
      async () => {
        await client.simulateContract({
          address: GOVERNED_ACCOUNT,
          abi: ABIS.GuardController,
          functionName: 'executeWithTimeLock',
          args: [
            guardCall.target,
            guardCall.value,
            guardCall.functionSelector,
            guardCall.params,
            guardCall.gasLimit,
            GUARD_CONTROLLER_OPERATION_TYPES.CONTROLLER_OPERATION,
          ],
          account: BROADCASTER_ADDRESS,
        });
      },
      (err: unknown) => {
        const explained = explainError(err);
        assert.equal(explained.errorName, 'NoPermission');
        return true;
      },
    );

    // 3. Direct bypass attempt by Owner targeting unwhitelisted router -> TargetNotWhitelisted
    await assert.rejects(
      async () => {
        await client.simulateContract({
          address: GOVERNED_ACCOUNT,
          abi: ABIS.GuardController,
          functionName: 'executeWithTimeLock',
          args: [
            UNAUTHORIZED_ROUTER,
            0n,
            guardCall.functionSelector,
            guardCall.params,
            guardCall.gasLimit,
            GUARD_CONTROLLER_OPERATION_TYPES.CONTROLLER_OPERATION,
          ],
          account: OWNER_ADDRESS,
        });
      },
      (err: unknown) => {
        const explained = explainError(err);
        assert.equal(explained.errorName, 'TargetNotWhitelisted');
        return true;
      },
    );

    // 4. Direct bypass attempt by Owner calling unregistered selector -> ResourceNotFound
    await assert.rejects(
      async () => {
        await client.simulateContract({
          address: GOVERNED_ACCOUNT,
          abi: ABIS.GuardController,
          functionName: 'executeWithTimeLock',
          args: [
            UNISWAP_V3_SEPOLIA_SWAP_ROUTER_02,
            0n,
            '0xdeadbeef',
            '0x',
            guardCall.gasLimit,
            GUARD_CONTROLLER_OPERATION_TYPES.CONTROLLER_OPERATION,
          ],
          account: OWNER_ADDRESS,
        });
      },
      (err: unknown) => {
        const explained = explainError(err);
        assert.equal(explained.errorName, 'ResourceNotFound');
        return true;
      },
    );
  });
});

describe('Stress: Frontend & Dashboard Resilience', () => {
  const server = createDashboardServer({
    liveDeps: {
      getClient: async () =>
        ({
          getBlockNumber: async () => 12_300_000n,
        }) as unknown as PublicClient,
      resolveEns: async ({ ensName }) => ({
        ensName,
        normalizedName: ensName.toLowerCase(),
        resolvedAddress: OWNER_ADDRESS,
        rawRecords: {
          maxSwapWei: '10000000000000000',
          slippageBps: '100',
          allowedRouter: UNISWAP_V3_SEPOLIA_SWAP_ROUTER_02,
          description: 'Concurrency stress policy',
        },
        policy: {
          maxSwapWei: 10_000_000_000_000_000n,
          slippageBps: 100,
          allowedRouter: UNISWAP_V3_SEPOLIA_SWAP_ROUTER_02,
          description: 'Concurrency stress policy',
          missingRecords: [],
          validationErrors: [],
          isComplete: true,
        },
      }),
      fetchQuote: async ({ tokenIn, tokenOut, amountIn, fee }) => ({
        poolExists: true,
        poolAddress: '0x6Ce0896eAE6D4BD668fDe41BB784548fb8F59b50',
        tokenIn,
        tokenOut,
        fee,
        amountIn,
        amountOut: amountIn > 1_000_000_000_000_000n ? 2_335_000_000n : 46_770_000n,
        sqrtPriceX96After: 1n,
        initializedTicksCrossed: 1,
        gasEstimate: 98_300n,
      }),
      inspectOnChainGuard: async () => ({
        whitelistedTargets: [UNISWAP_V3_SEPOLIA_SWAP_ROUTER_02],
        timeLockPeriodSec: 86_400n,
        owner: OWNER_ADDRESS,
      }),
    },
  });
  let baseUrl = '';

  before(async () => {
    await new Promise<void>((resolveReady) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolveReady();
      });
    });
  });

  after(async () => {
    await new Promise<void>((resolveClose, rejectClose) => {
      server.close((err) => (err ? rejectClose(err) : resolveClose()));
    });
  });

  it('handles 10 concurrent double-click simulation requests without errors', async () => {
    const presets = [
      'allowed',
      'blocked_amount',
      'blocked_slippage',
      'blocked_router',
      'blocked_both',
      'allowed',
      'blocked_amount',
      'blocked_slippage',
      'blocked_router',
      'blocked_both',
    ];
    const responses = await Promise.all(
      presets.map(async (preset) => {
        const res = await fetch(`${baseUrl}/api/simulate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ preset }),
        });
        assert.equal(res.status, 200);
        return (await res.json()) as SimulationResponse;
      }),
    );

    assert.equal(responses[0]?.decision, 'ALLOW');
    assert.equal(responses[1]?.violations[0]?.code, 'EXCEEDS_MAX_SWAP_WEI');
    assert.equal(responses[2]?.violations[0]?.code, 'EXCEEDS_MAX_SLIPPAGE_BPS');
    assert.equal(responses[3]?.violations[0]?.code, 'UNAUTHORIZED_ROUTER');
    assert.equal(responses[4]?.violations.length, 2);
  });

  it('dashboard HTML contains valid JS syntax, double-click lock, wrong-chain guard, ENS input, and dual-layer panels', async () => {
    const htmlPath = resolve(process.cwd(), 'src/dashboard/public/index.html');
    const html = await readFile(htmlPath, 'utf8');
    const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
    assert.ok(scriptMatch && scriptMatch[1], 'Expected inline <script> block in index.html');

    // Compiles the inline client JS with zero syntax errors
    new Function(scriptMatch[1]);

    assert.ok(html.includes('isSimulating'));
    assert.ok(html.includes('Wrong Chain'));
    assert.ok(html.includes('Read-Only Server'));
    assert.ok(html.includes('ens-input'));
    assert.ok(html.includes('Layer 1: Off-Chain ENS Policy Check'));
    assert.ok(html.includes('Layer 2: On-Chain Bloxchain GuardController Check'));
    assert.ok(html.includes('blocked_slippage'));
  });
});
