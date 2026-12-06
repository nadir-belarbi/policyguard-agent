import 'dotenv/config';
import { appendFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Address, type Hex, type PublicClient, zeroAddress } from 'viem';
import {
  type EnsPolicy,
  type OnChainGuardOutcome,
  type PolicyViolation,
  type ProposedSwap,
  executeOrSimulateWithBloxchain,
  processProposedSwap,
} from './policyEngine.js';
import { type EnsResolutionResult, resolveEnsPolicy } from '../core/ens.js';
import {
  createVerifiedSepoliaClient,
  validateHexAddress,
  validatePrivateKey,
} from '../core/env.js';
import { type SepoliaQuoteResult, getSepoliaQuote } from '../core/uniswap.js';

export interface AgentProposal {
  id: string;
  label: string;
  swap: ProposedSwap;
}

export interface AgentDecisionLogEntry {
  timestamp: string;
  cycle: number;
  mode: 'dry-run' | 'execute';
  ensName: string;
  proposalId: string;
  label: string;
  decision: 'ALLOW' | 'BLOCK';
  violations: PolicyViolation[];
  amountInWei: string;
  routerAddress: Address;
  quoteAmountOut: string | null;
  amountOutMinimum: string | null;
  guardAction: OnChainGuardOutcome['action'];
  txHash: string | null;
  revertReason: string | null;
}

export interface AgentCycleDeps {
  resolveEns?: (params: {
    ensName: string;
    publicClient?: PublicClient;
  }) => Promise<EnsResolutionResult>;
  quoteFetcher?: typeof getSepoliaQuote;
  executeGuard?: typeof executeOrSimulateWithBloxchain;
  now?: () => string;
}

const SEPOLIA_WETH: Address = '0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14';
const SEPOLIA_USDC: Address = '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238';
const UNAUTHORIZED_ROUTER: Address = '0x000000000000000000000000000000000000dEaD';
const DEFAULT_ENS_NAME = 'policyguard-nadir.eth';
const DEFAULT_LOG_PATH = resolve(process.cwd(), 'artifacts/agent-log.jsonl');

/**
 * Builds deterministic sample proposals for a cycle (1 valid, 3 policy-violating).
 */
export function buildDefaultProposals(
  policy: EnsPolicy,
  recipient: Address,
): AgentProposal[] {
  return [
    {
      id: 'rebalance-weth-usdc-small',
      label: 'Within-policy rebalance (0.001 WETH -> USDC via allowed SwapRouter02)',
      swap: {
        tokenIn: SEPOLIA_WETH,
        tokenOut: SEPOLIA_USDC,
        fee: 3000,
        amountInWei: 1_000_000_000_000_000n,
        slippageBps: Math.min(50, policy.slippageBps),
        routerAddress: policy.allowedRouter,
        recipient,
      },
    },
    {
      id: 'oversized-swap-attempt',
      label: 'Over-limit swap exceeding ENS max_swap_wei',
      swap: {
        tokenIn: SEPOLIA_WETH,
        tokenOut: SEPOLIA_USDC,
        fee: 3000,
        amountInWei: policy.maxSwapWei + 1n,
        slippageBps: policy.slippageBps,
        routerAddress: policy.allowedRouter,
        recipient,
      },
    },
    {
      id: 'excessive-slippage-attempt',
      label: 'Excessive slippage exceeding ENS slippage_bps',
      swap: {
        tokenIn: SEPOLIA_WETH,
        tokenOut: SEPOLIA_USDC,
        fee: 3000,
        amountInWei: 1_000_000_000_000_000n,
        slippageBps: policy.slippageBps + 50,
        routerAddress: policy.allowedRouter,
        recipient,
      },
    },
    {
      id: 'unwhitelisted-router-attempt',
      label: 'Unauthorized router target blocked by both ENS policy and GuardController',
      swap: {
        tokenIn: SEPOLIA_WETH,
        tokenOut: SEPOLIA_USDC,
        fee: 3000,
        amountInWei: 1_000_000_000_000_000n,
        slippageBps: policy.slippageBps,
        routerAddress: UNAUTHORIZED_ROUTER,
        recipient,
      },
    },
  ];
}

/**
 * Executes one deterministic agent decision cycle:
 * resolves live ENS policy, evaluates proposals against PolicyEngine + Uniswap V3 QuoterV2,
 * executes via Bloxchain GuardController only when execute=true, and appends JSONL audit records.
 */
export async function runAgentCycle(params: {
  cycle: number;
  ensName: string;
  execute: boolean;
  publicClient?: PublicClient;
  rpcUrl?: string;
  accountAddress?: Address;
  privateKey?: Hex;
  proposals?: AgentProposal[];
  logPath?: string;
  deps?: AgentCycleDeps;
}): Promise<AgentDecisionLogEntry[]> {
  const resolveEns = params.deps?.resolveEns ?? resolveEnsPolicy;
  const quoteFetcher: typeof getSepoliaQuote =
    params.deps?.quoteFetcher ??
    ((qParams): Promise<SepoliaQuoteResult> => getSepoliaQuote(qParams));
  const executeGuard =
    params.deps?.executeGuard ?? executeOrSimulateWithBloxchain;
  const now = params.deps?.now ?? (() => new Date().toISOString());

  const ensResult = await resolveEns({
    ensName: params.ensName,
    publicClient: params.publicClient,
  });

  if (
    !ensResult.policy.isComplete ||
    ensResult.policy.maxSwapWei === null ||
    ensResult.policy.slippageBps === null ||
    ensResult.policy.allowedRouter === null
  ) {
    throw new Error(
      `ENS policy for "${ensResult.normalizedName}" is incomplete; refusing to evaluate trades.`,
    );
  }

  const policy: EnsPolicy = {
    maxSwapWei: ensResult.policy.maxSwapWei,
    slippageBps: ensResult.policy.slippageBps,
    allowedRouter: ensResult.policy.allowedRouter,
    description: ensResult.policy.description,
  };

  if (!ensResult.resolvedAddress && !params.proposals) {
    throw new Error(
      `ENS name "${ensResult.normalizedName}" has no resolved ETH address; refusing to default swap recipient.`,
    );
  }

  const proposals =
    params.proposals ??
    buildDefaultProposals(policy, ensResult.resolvedAddress as Address);

  const entries: AgentDecisionLogEntry[] = [];

  for (const proposal of proposals) {
    const prepared = await processProposedSwap({
      policy,
      swap: proposal.swap,
      quoteFetcher,
      publicClient: params.publicClient,
      rpcUrl: params.rpcUrl,
    });

    const outcome: OnChainGuardOutcome =
      prepared.evaluation.decision === 'BLOCK'
        ? {
            mode: 'dry-run',
            accountAddress: null,
            action: 'DRY_RUN_BLOCKED',
            note: 'Blocked off-chain by Layer 1 ENS PolicyEngine before signing or on-chain submission.',
          }
        : await executeGuard({
            prepared,
            accountAddress: params.execute ? params.accountAddress : undefined,
            privateKey: params.execute ? params.privateKey : undefined,
            rpcUrl: params.execute ? params.rpcUrl : undefined,
          });

    entries.push({
      timestamp: now(),
      cycle: params.cycle,
      mode: params.execute ? 'execute' : 'dry-run',
      ensName: ensResult.normalizedName,
      proposalId: proposal.id,
      label: proposal.label,
      decision: prepared.evaluation.decision,
      violations: prepared.evaluation.violations,
      amountInWei: proposal.swap.amountInWei.toString(),
      routerAddress: proposal.swap.routerAddress,
      quoteAmountOut: prepared.quote ? prepared.quote.amountOut.toString() : null,
      amountOutMinimum: prepared.amountOutMinimum
        ? prepared.amountOutMinimum.toString()
        : null,
      guardAction: outcome.action,
      txHash: outcome.txHash ?? null,
      revertReason: outcome.revertReason ?? null,
    });
  }

  const logPath = params.logPath ?? DEFAULT_LOG_PATH;
  await mkdir(dirname(logPath), { recursive: true });
  const jsonl = entries.map((e) => JSON.stringify(e)).join('\n') + '\n';
  await appendFile(logPath, jsonl, 'utf8');

  return entries;
}

function parseCliArgs(argv: string[]): {
  once: boolean;
  execute: boolean;
  intervalSec: number;
} {
  let once = false;
  let execute = false;
  let intervalSec = 30;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--once') {
      once = true;
    } else if (arg === '--execute') {
      execute = true;
    } else if (arg === '--interval') {
      const next = Number(argv[i + 1]);
      if (Number.isInteger(next) && next > 0) {
        intervalSec = next;
        i++;
      }
    }
  }

  return { once, execute, intervalSec };
}

async function main(): Promise<void> {
  const { once, execute, intervalSec } = parseCliArgs(process.argv.slice(2));
  const allowPublicFallback =
    process.env.ALLOW_PUBLIC_SEPOLIA_FALLBACK === '1' || !execute;
  const ensName = process.env.ENS_NAME?.trim() || DEFAULT_ENS_NAME;

  const { client: publicClient, rpcUrl } = await createVerifiedSepoliaClient(
    process.env.SEPOLIA_RPC_URL,
    { allowPublicFallback },
  );

  let accountAddress: Address | undefined;
  let privateKey: Hex | undefined;
  if (execute) {
    const rawAddr = process.env.BLOXCHAIN_ACCOUNT_ADDRESS?.trim();
    const rawKey = process.env.PRIVATE_KEY?.trim();
    if (!rawAddr || rawAddr === zeroAddress || !rawKey) {
      throw new Error(
        '--execute requires BLOXCHAIN_ACCOUNT_ADDRESS and PRIVATE_KEY in .env.',
      );
    }
    accountAddress = validateHexAddress('BLOXCHAIN_ACCOUNT_ADDRESS', rawAddr);
    privateKey = validatePrivateKey(rawKey);
  }

  let cycle = 1;
  let running = true;
  while (running) {
    console.log(
      `[agent:loop] Cycle #${cycle} (${execute ? 'EXECUTE' : 'DRY-RUN'}) — ENS: ${ensName}`,
    );
    const entries = await runAgentCycle({
      cycle,
      ensName,
      execute,
      publicClient,
      rpcUrl,
      accountAddress,
      privateKey,
    });

    for (const entry of entries) {
      const reason =
        entry.violations.length > 0
          ? entry.violations.map((v) => v.code).join(', ')
          : `quoteOut=${entry.quoteAmountOut ?? 'n/a'} minOut=${entry.amountOutMinimum ?? 'n/a'}`;
      console.log(
        `  [${entry.decision}] ${entry.proposalId} -> ${entry.guardAction} (${reason})`,
      );
    }

    if (once) {
      running = false;
    } else {
      cycle++;
      await new Promise((r) => setTimeout(r, intervalSec * 1000));
    }
  }
}

const isEntrypoint =
  typeof process.argv[1] === 'string' &&
  resolve(process.argv[1]).toLowerCase() ===
    fileURLToPath(import.meta.url).toLowerCase();

if (isEntrypoint) {
  main().catch((error: unknown) => {
    const msg = error instanceof Error ? error.message : String(error);
    console.error(`[agent:loop] Failed: ${msg}`);
    process.exitCode = 1;
  });
}
