import assert from 'node:assert/strict';
import { type AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import {
  type DashboardReport,
  type SimulationResponse,
  createDashboardServer,
  loadDashboardReport,
} from '../src/dashboard/server.js';

describe('PolicyGuard Dashboard Server', () => {
  const server = createDashboardServer();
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

  it('serves dashboard HTML at GET /', async () => {
    const res = await fetch(`${baseUrl}/`);
    const html = await res.text();
    assert.equal(res.status, 200);
    assert.ok(res.headers.get('content-type')?.includes('text/html'));
    assert.ok(html.includes('PolicyGuard Agent'));
    assert.ok(html.includes('Bloxchain Governed Account State'));
  });

  it('serves structured report JSON at GET /api/report', async () => {
    const res = await fetch(`${baseUrl}/api/report`);
    const report = (await res.json()) as DashboardReport;
    assert.equal(res.status, 200);
    assert.equal(report.chainId, 11155111);
    assert.ok(report.ens.name);
    assert.ok(report.contracts.uniswapV3SwapRouter02);
  });

  it('simulates allowed and blocked swap presets with accurate guardProof', async () => {
    const allowRes = await fetch(`${baseUrl}/api/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ preset: 'allowed' }),
    });
    const allowJson = (await allowRes.json()) as SimulationResponse;
    assert.equal(allowRes.status, 200);
    assert.equal(allowJson.decision, 'ALLOW');
    assert.equal(allowJson.violations.length, 0);
    assert.equal(allowJson.bloxchainCall.functionSelector, '0x04e45aaf');

    const blockAmountRes = await fetch(`${baseUrl}/api/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ preset: 'blocked_amount' }),
    });
    const blockAmountJson = (await blockAmountRes.json()) as SimulationResponse;
    assert.equal(blockAmountRes.status, 200);
    assert.equal(blockAmountJson.decision, 'BLOCK');
    assert.equal(blockAmountJson.violations[0]?.code, 'EXCEEDS_MAX_SWAP_WEI');
    assert.equal(
      blockAmountJson.guardProof.summary.includes('TargetNotWhitelisted'),
      false,
    );
    assert.ok(blockAmountJson.guardProof.summary.includes('max_swap_wei'));

    const blockRouterRes = await fetch(`${baseUrl}/api/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ preset: 'blocked_router' }),
    });
    const blockRouterJson = (await blockRouterRes.json()) as SimulationResponse;
    assert.equal(blockRouterRes.status, 200);
    assert.equal(blockRouterJson.decision, 'BLOCK');
    assert.equal(blockRouterJson.violations[0]?.code, 'UNAUTHORIZED_ROUTER');
    assert.ok(
      blockRouterJson.guardProof.summary.includes('TargetNotWhitelisted') ||
        blockRouterJson.guardProof.summary.includes('GuardController'),
    );
  });

  it('returns HTTP 400 on invalid simulation input or unknown preset', async () => {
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
  });

  it('returns labeled zero-key-fallback when artifact file is missing', async () => {
    const fallback = await loadDashboardReport('artifacts/nonexistent-demo.json');
    assert.equal(fallback.source, 'zero-key-fallback');
    assert.equal(fallback.executionMode, 'dry-run');
  });
});
