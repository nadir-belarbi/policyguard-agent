import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { type Address } from 'viem';
import {
  type AgentDecisionLogEntry,
  runAgentCycle,
} from '../src/agent/loop.js';
import { UNISWAP_V3_SEPOLIA_SWAP_ROUTER_02 } from '../src/core/uniswap.js';

const OWNER_ADDR: Address = '0x3a4186184d48b04c5529455D3CE946613329b6C5';
const POOL_ADDR: Address = '0x6Ce0896eAE6D4BD668fDe41BB784548fb8F59b50';

describe('Autonomous Agent Decision Loop (runAgentCycle)', () => {
  it('evaluates default proposals, logs ALLOW/BLOCK decisions to JSONL, and stays dry-run by default', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'policyguard-loop-'));
    const logPath = join(tempDir, 'agent-log.jsonl');
    let passedAccountAddress: Address | undefined = OWNER_ADDR;

    try {
      const entries = await runAgentCycle({
        cycle: 1,
        ensName: 'policyguard-nadir.eth',
        execute: false,
        accountAddress: '0x45C1c19fB1e109c9841D691a30FD672CA38e94EF',
        logPath,
        deps: {
          now: () => '2026-12-05T00:00:00.000Z',
          resolveEns: async ({ ensName }) => ({
            ensName,
            normalizedName: ensName,
            resolvedAddress: OWNER_ADDR,
            rawRecords: {
              maxSwapWei: '10000000000000000',
              slippageBps: '100',
              allowedRouter: UNISWAP_V3_SEPOLIA_SWAP_ROUTER_02,
              description: 'Test ENS policy',
            },
            policy: {
              maxSwapWei: 10_000_000_000_000_000n,
              slippageBps: 100,
              allowedRouter: UNISWAP_V3_SEPOLIA_SWAP_ROUTER_02,
              description: 'Test ENS policy',
              missingRecords: [],
              validationErrors: [],
              isComplete: true,
            },
          }),
          quoteFetcher: async ({ tokenIn, tokenOut, amountIn, fee }) => ({
            poolExists: true,
            poolAddress: POOL_ADDR,
            tokenIn,
            tokenOut,
            fee,
            amountIn,
            amountOut: 46_000_000n,
            sqrtPriceX96After: 1n,
            initializedTicksCrossed: 1,
            gasEstimate: 95_000n,
          }),
          executeGuard: async ({ prepared, accountAddress }) => {
            passedAccountAddress = accountAddress;
            return {
              mode: 'dry-run',
              accountAddress: null,
              action:
                prepared.evaluation.decision === 'ALLOW'
                  ? 'DRY_RUN_PREPARED'
                  : 'DRY_RUN_BLOCKED',
              note: 'Dry-run',
            };
          },
        },
      });

      assert.equal(passedAccountAddress, undefined);
      assert.equal(entries.length, 4);
      assert.equal(entries[0]?.decision, 'ALLOW');
      assert.equal(entries[0]?.guardAction, 'DRY_RUN_PREPARED');
      assert.equal(entries[1]?.decision, 'BLOCK');
      assert.equal(entries[1]?.violations[0]?.code, 'EXCEEDS_MAX_SWAP_WEI');
      assert.equal(entries[2]?.decision, 'BLOCK');
      assert.equal(entries[2]?.violations[0]?.code, 'EXCEEDS_MAX_SLIPPAGE_BPS');
      assert.equal(entries[3]?.decision, 'BLOCK');
      assert.equal(entries[3]?.violations[0]?.code, 'UNAUTHORIZED_ROUTER');

      const rawLog = await readFile(logPath, 'utf8');
      const lines = rawLog.trim().split('\n');
      assert.equal(lines.length, 4);
      const parsedFirst = JSON.parse(lines[0] ?? '{}') as AgentDecisionLogEntry;
      assert.equal(parsedFirst.proposalId, 'rebalance-weth-usdc-small');
      assert.equal(parsedFirst.mode, 'dry-run');
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('never submits Layer-1-blocked proposals to executeGuard even when execute=true', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'policyguard-loop-exec-'));
    const logPath = join(tempDir, 'agent-log.jsonl');
    const submittedProposalTargets: string[] = [];

    try {
      const entries = await runAgentCycle({
        cycle: 1,
        ensName: 'policyguard-nadir.eth',
        execute: true,
        accountAddress: '0x45C1c19fB1e109c9841D691a30FD672CA38e94EF',
        privateKey: `0x${'22'.repeat(32)}`,
        rpcUrl: 'https://sepolia.gateway.tenderly.co',
        logPath,
        deps: {
          now: () => '2026-12-06T00:00:00.000Z',
          resolveEns: async ({ ensName }) => ({
            ensName,
            normalizedName: ensName,
            resolvedAddress: OWNER_ADDR,
            rawRecords: {
              maxSwapWei: '10000000000000000',
              slippageBps: '100',
              allowedRouter: UNISWAP_V3_SEPOLIA_SWAP_ROUTER_02,
              description: 'Test ENS policy',
            },
            policy: {
              maxSwapWei: 10_000_000_000_000_000n,
              slippageBps: 100,
              allowedRouter: UNISWAP_V3_SEPOLIA_SWAP_ROUTER_02,
              description: 'Test ENS policy',
              missingRecords: [],
              validationErrors: [],
              isComplete: true,
            },
          }),
          quoteFetcher: async ({ tokenIn, tokenOut, amountIn, fee }) => ({
            poolExists: true,
            poolAddress: POOL_ADDR,
            tokenIn,
            tokenOut,
            fee,
            amountIn,
            amountOut: 46_000_000n,
            sqrtPriceX96After: 1n,
            initializedTicksCrossed: 1,
            gasEstimate: 95_000n,
          }),
          executeGuard: async ({ prepared, accountAddress }) => {
            assert.equal(prepared.evaluation.decision, 'ALLOW');
            assert.equal(
              accountAddress,
              '0x45C1c19fB1e109c9841D691a30FD672CA38e94EF',
            );
            submittedProposalTargets.push(
              prepared.evaluation.proposedSwap.routerAddress,
            );
            return {
              mode: 'live',
              accountAddress: accountAddress ?? null,
              action: 'EXECUTED_TIMELOCK_REQUEST',
              txHash: `0x${'ab'.repeat(32)}`,
              note: 'Stubbed live execution',
            };
          },
        },
      });

      assert.equal(submittedProposalTargets.length, 1);
      assert.equal(entries[0]?.decision, 'ALLOW');
      assert.equal(entries[0]?.guardAction, 'EXECUTED_TIMELOCK_REQUEST');
      assert.equal(entries[1]?.decision, 'BLOCK');
      assert.equal(entries[1]?.guardAction, 'DRY_RUN_BLOCKED');
      assert.equal(entries[2]?.decision, 'BLOCK');
      assert.equal(entries[2]?.guardAction, 'DRY_RUN_BLOCKED');
      assert.equal(entries[3]?.decision, 'BLOCK');
      assert.equal(entries[3]?.guardAction, 'DRY_RUN_BLOCKED');
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('refuses to evaluate trades when ENS policy is incomplete', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'policyguard-loop-bad-'));
    const logPath = join(tempDir, 'agent-log.jsonl');

    try {
      await assert.rejects(
        () =>
          runAgentCycle({
            cycle: 1,
            ensName: 'incomplete.eth',
            execute: false,
            logPath,
            deps: {
              resolveEns: async ({ ensName }) => ({
                ensName,
                normalizedName: ensName,
                resolvedAddress: null,
                rawRecords: {
                  maxSwapWei: null,
                  slippageBps: null,
                  allowedRouter: null,
                  description: null,
                },
                policy: {
                  maxSwapWei: null,
                  slippageBps: null,
                  allowedRouter: null,
                  description: null,
                  missingRecords: ['policyguard.max_swap_wei'],
                  validationErrors: [],
                  isComplete: false,
                },
              }),
            },
          }),
        /incomplete/,
      );
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});
