import assert from 'node:assert/strict';
import { type AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { type Address, type PublicClient } from 'viem';
import { UNISWAP_V3_SEPOLIA_SWAP_ROUTER_02 } from '../src/core/uniswap.js';
import {
  type DashboardReport,
  type LiveSimulationDeps,
  type SimulationResponse,
  createDashboardServer,
  loadDashboardReport,
} from '../src/dashboard/server.js';

const OWNER_ADDR: Address = '0x3a4186184d48b04c5529455D3CE946613329b6C5';
const POOL_ADDR: Address = '0x6Ce0896eAE6D4BD668fDe41BB784548fb8F59b50';

describe('PolicyGuard Dashboard Server', () => {
  let quoteCalls = 0;
  let lastEnsNameQueried = '';

  const stubDeps: LiveSimulationDeps = {
    getClient: async () =>
      ({
        getBlockNumber: async () => 12_300_000n,
      }) as unknown as PublicClient,
    resolveEns: async ({ ensName }) => {
      lastEnsNameQueried = ensName;
      return {
        ensName,
        normalizedName: ensName.toLowerCase(),
        resolvedAddress: OWNER_ADDR,
        rawRecords: {
          maxSwapWei: '10000000000000000',
          slippageBps: '100',
          allowedRouter: UNISWAP_V3_SEPOLIA_SWAP_ROUTER_02,
          description: 'Stubbed live ENS policy',
        },
        policy: {
          maxSwapWei: 10_000_000_000_000_000n,
          slippageBps: 100,
          allowedRouter: UNISWAP_V3_SEPOLIA_SWAP_ROUTER_02,
          description: 'Stubbed live ENS policy',
          missingRecords: [],
          validationErrors: [],
          isComplete: true,
        },
      };
    },
    fetchQuote: async ({ tokenIn, tokenOut, amountIn, fee }) => {
      quoteCalls++;
      // Distinct non-linear curve to prove real QuoterV2 output is used (not linear scaling)
      const amountOut = amountIn > 1_000_000_000_000_000n ? 1_900_000_000n : 46_750_000n;
      return {
        poolExists: true,
        poolAddress: POOL_ADDR,
        tokenIn,
        tokenOut,
        fee,
        amountIn,
        amountOut,
        sqrtPriceX96After: 1n,
        initializedTicksCrossed: 1,
        gasEstimate: 98_000n,
      };
    },
    inspectOnChainGuard: async () => ({
      whitelistedTargets: [UNISWAP_V3_SEPOLIA_SWAP_ROUTER_02],
      timeLockPeriodSec: 86_400n,
      owner: OWNER_ADDR,
    }),
  };

  const server = createDashboardServer({ liveDeps: stubDeps });
  let baseUrl = '';

  before(async () => {
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  after(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it('returns 200 OK at GET /health with Sepolia read-only metadata', async () => {
    const res = await fetch(`${baseUrl}/health`);
    const body = (await res.json()) as {
      ok: boolean;
      chainId: number;
      mode: string;
    };
    assert.equal(res.status, 200);
    assert.deepEqual(body, { ok: true, chainId: 11155111, mode: 'read-only' });
  });

  it('serves dashboard HTML at GET /', async () => {
    const res = await fetch(`${baseUrl}/`);
    const html = await res.text();
    assert.equal(res.status, 200);
    assert.ok(res.headers.get('content-type')?.includes('text/html'));
    assert.ok(html.includes('PolicyGuard Agent'));
    assert.ok(html.includes('Layer 1: Off-Chain ENS Policy Check'));
    assert.ok(html.includes('Layer 2: On-Chain Bloxchain GuardController Check'));
  });

  it('serves structured report JSON at GET /api/report', async () => {
    const res = await fetch(`${baseUrl}/api/report`);
    const report = (await res.json()) as DashboardReport;
    assert.equal(res.status, 200);
    assert.equal(report.chainId, 11155111);
    assert.ok(report.ens.name);
    assert.ok(report.contracts.uniswapV3SwapRouter02);
  });

  it('quotes live via QuoterV2 (no linear scaling) and separates off-chain vs on-chain checks', async () => {
    quoteCalls = 0;

    const allowRes = await fetch(`${baseUrl}/api/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ preset: 'allowed', ensName: 'custom-judge.eth' }),
    });
    const allowJson = (await allowRes.json()) as SimulationResponse;
    assert.equal(allowRes.status, 200);
    assert.equal(allowJson.quoteSource, 'live-sepolia-rpc');
    assert.equal(allowJson.blockNumber, '12300000');
    assert.equal(lastEnsNameQueried, 'custom-judge.eth');
    assert.equal(allowJson.offChainCheck.decision, 'ALLOW');
    assert.equal(allowJson.onChainGuardCheck.targetWhitelisted, true);
    assert.equal(allowJson.onChainGuardCheck.wouldRevertOnChain, false);
    assert.equal(allowJson.quote?.amountOut, '46750000');
    assert.equal(allowJson.bloxchainCall.functionSelector, '0x04e45aaf');

    const blockAmountRes = await fetch(`${baseUrl}/api/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ preset: 'blocked_amount' }),
    });
    const blockAmountJson = (await blockAmountRes.json()) as SimulationResponse;
    assert.equal(blockAmountRes.status, 200);
    assert.equal(blockAmountJson.offChainCheck.decision, 'BLOCK');
    assert.equal(
      blockAmountJson.offChainCheck.violations[0]?.code,
      'EXCEEDS_MAX_SWAP_WEI',
    );
    assert.equal(blockAmountJson.onChainGuardCheck.targetWhitelisted, true);
    assert.equal(blockAmountJson.onChainGuardCheck.wouldRevertOnChain, false);
    assert.equal(blockAmountJson.quote?.amountOut, '1900000000');
    assert.equal(
      blockAmountJson.onChainGuardCheck.summary.includes('TargetNotWhitelisted'),
      false,
    );

    const blockSlippageRes = await fetch(`${baseUrl}/api/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ preset: 'blocked_slippage' }),
    });
    const blockSlippageJson =
      (await blockSlippageRes.json()) as SimulationResponse;
    assert.equal(blockSlippageRes.status, 200);
    assert.equal(
      blockSlippageJson.offChainCheck.violations[0]?.code,
      'EXCEEDS_MAX_SLIPPAGE_BPS',
    );

    const blockRouterRes = await fetch(`${baseUrl}/api/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ preset: 'blocked_router' }),
    });
    const blockRouterJson = (await blockRouterRes.json()) as SimulationResponse;
    assert.equal(blockRouterRes.status, 200);
    assert.equal(blockRouterJson.offChainCheck.decision, 'BLOCK');
    assert.equal(
      blockRouterJson.offChainCheck.violations[0]?.code,
      'UNAUTHORIZED_ROUTER',
    );
    assert.equal(blockRouterJson.onChainGuardCheck.targetWhitelisted, false);
    assert.equal(blockRouterJson.onChainGuardCheck.wouldRevertOnChain, true);
    assert.ok(
      blockRouterJson.onChainGuardCheck.revertReason?.includes(
        'TargetNotWhitelisted',
      ),
    );

    assert.equal(quoteCalls, 4);
  });

  it('returns HTTP 400 on invalid simulation input, unknown preset, or bad ENS name', async () => {
    const badAmountRes = await fetch(`${baseUrl}/api/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amountInWei: 'not-a-number' }),
    });
    assert.equal(badAmountRes.status, 400);

    const badPresetRes = await fetch(`${baseUrl}/api/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ preset: 'unknown_preset' }),
    });
    assert.equal(badPresetRes.status, 400);

    const badEnsRes = await fetch(`${baseUrl}/api/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ preset: 'allowed', ensName: 'not-a-domain' }),
    });
    assert.equal(badEnsRes.status, 400);
  });

  it('returns structured HTTP 503 error on RPC failure and strips raw HTML from upstream errors', async () => {
    const failingServer = createDashboardServer({
      liveDeps: {
        getClient: async () => {
          throw new Error(
            'HTTP 403 <html><head><style>body{color:red}</style></head><body><h1>Just a moment...</h1><script>alert(1)</script>Sepolia RPC blocked</body></html>',
          );
        },
      },
    });
    const failUrl = await new Promise<string>((resolveReady) => {
      failingServer.listen(0, '127.0.0.1', () => {
        const addr = failingServer.address() as AddressInfo;
        resolveReady(`http://127.0.0.1:${addr.port}`);
      });
    });

    try {
      const res = await fetch(`${failUrl}/api/simulate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ preset: 'allowed' }),
      });
      const body = (await res.json()) as { error: string; code: string };
      assert.equal(res.status, 503);
      assert.equal(body.code, 'RPC_UNAVAILABLE');
      assert.ok(body.error.includes('Sepolia RPC blocked'));
      assert.equal(body.error.includes('<html>'), false);
      assert.equal(body.error.includes('<style>'), false);
      assert.equal(body.error.includes('alert(1)'), false);
      assert.ok(body.error.length <= 260);
    } finally {
      await new Promise<void>((resolveClose, rejectClose) => {
        failingServer.close((err) => (err ? rejectClose(err) : resolveClose()));
      });
    }
  });

  it('returns labeled zero-key-fallback when artifact file is missing', async () => {
    const fallback = await loadDashboardReport('artifacts/nonexistent-demo.json');
    assert.equal(fallback.source, 'zero-key-fallback');
    assert.equal(fallback.executionMode, 'dry-run');
  });
});
