import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GuardController, explainError } from '@bloxchain/sdk';
import {
  type Address,
  type PublicClient,
  getAddress,
  isAddress,
  zeroAddress,
} from 'viem';
import { sepolia } from 'viem/chains';
import {
  type EnsPolicy,
  type PolicyViolation,
  evaluateSwapPolicy,
  prepareBloxchainGuardCall,
} from '../agent/policyEngine.js';
import { type EnsResolutionResult, resolveEnsPolicy } from '../core/ens.js';
import { createVerifiedSepoliaClient } from '../core/env.js';
import {
  type SepoliaQuoteResult,
  UNISWAP_V3_SEPOLIA_FACTORY,
  UNISWAP_V3_SEPOLIA_QUOTER_V2,
  UNISWAP_V3_SEPOLIA_SWAP_ROUTER_02,
  buildExactInputSingleCalldata,
  calculateMinAmountOut,
  getSepoliaQuote,
} from '../core/uniswap.js';

export interface DashboardScenario {
  scenario: string;
  decision: 'ALLOW' | 'BLOCK';
  violations: PolicyViolation[];
  proposedSwap: {
    tokenIn: Address;
    tokenOut: Address;
    fee: number;
    amountInWei: string;
    routerAddress: Address;
    recipient: Address;
  };
  quote: {
    poolAddress: Address;
    amountOut: string;
    amountOutMinimum: string | null;
    gasEstimate: string;
    poolEtherscanUrl: string;
  } | null;
  bloxchainCall: {
    target: Address;
    value: string;
    functionSelector: string;
    gasLimit: string;
    operationType: string;
    calldataBytes: number;
  } | null;
  guardOutcome: {
    mode: 'live' | 'dry-run';
    accountAddress: Address | null;
    action: string;
    txHash?: string;
    blockNumber?: string;
    gasUsed?: string;
    etherscanUrl?: string;
    revertReason?: string;
    note: string;
  };
}

export interface DashboardBloxchainAccount {
  initialized: boolean;
  owner: Address;
  recovery: Address;
  broadcasters: Address[];
  timeLockPeriodSec: string;
  signerAddress: Address | null;
  signerRoles: Array<{ roleHash: string; roleName: string }>;
  interfaces: {
    secureOwnable: boolean;
    runtimeRBAC: boolean;
    guardController: boolean;
  };
}

export interface DashboardReport {
  generatedAt: string;
  source?: 'artifact' | 'zero-key-fallback';
  network: string;
  chainId: number;
  executionMode: 'live' | 'dry-run';
  ens: {
    name: string;
    resolvedAddress: Address | null;
    etherscanUrl: string | null;
    policy: {
      maxSwapWei: string;
      slippageBps: number;
      allowedRouter: Address;
      description: string | null;
    };
  };
  contracts: {
    uniswapV3Factory: Address;
    uniswapV3QuoterV2: Address;
    uniswapV3SwapRouter02: Address;
    bloxchainGovernedAccount: Address | null;
    bloxchainAccountEtherscanUrl: string | null;
  };
  bloxchainAccount?: DashboardBloxchainAccount | null;
  scenarios: DashboardScenario[];
}

export type SimulationPreset =
  | 'allowed'
  | 'blocked_amount'
  | 'blocked_slippage'
  | 'blocked_router'
  | 'blocked_both';

const VALID_PRESETS: readonly SimulationPreset[] = [
  'allowed',
  'blocked_amount',
  'blocked_slippage',
  'blocked_router',
  'blocked_both',
];

export interface SimulationRequest {
  preset?: string;
  ensName?: string;
  amountInWei?: string;
  routerAddress?: string;
  slippageBps?: number;
}

export interface OnChainGuardCheckResult {
  accountAddress: Address | null;
  selector: string;
  target: Address;
  targetWhitelisted: boolean | null;
  whitelistedTargets: Address[];
  timeLockPeriodSec: string | null;
  wouldRevertOnChain: boolean;
  revertReason: string | null;
  etherscanUrl: string | null;
  summary: string;
}

export interface SimulationResponse {
  preset: SimulationPreset | 'custom';
  quoteSource: 'live-sepolia-rpc';
  blockNumber: string;
  ens: {
    name: string;
    resolvedAddress: Address | null;
    etherscanUrl: string | null;
    policy: {
      maxSwapWei: string;
      slippageBps: number;
      allowedRouter: Address;
      description: string | null;
    };
  };
  decision: 'ALLOW' | 'BLOCK';
  violations: PolicyViolation[];
  offChainCheck: {
    decision: 'ALLOW' | 'BLOCK';
    violations: PolicyViolation[];
    summary: string;
  };
  onChainGuardCheck: OnChainGuardCheckResult;
  proposedSwap: {
    tokenIn: Address;
    tokenOut: Address;
    fee: number;
    amountInWei: string;
    slippageBps: number;
    routerAddress: Address;
    recipient: Address;
  };
  quote: {
    poolAddress: Address;
    poolEtherscanUrl: string;
    amountOut: string;
    amountOutMinimum: string;
    gasEstimate: string;
  } | null;
  bloxchainCall: {
    target: Address;
    value: string;
    functionSelector: string;
    gasLimit: string;
    operationType: string;
    calldataBytes: number;
  };
  guardProof: {
    mode: 'live' | 'dry-run';
    summary: string;
    etherscanUrl: string | null;
  };
}

export interface LiveSimulationDeps {
  getClient?: () => Promise<PublicClient>;
  resolveEns?: (params: {
    ensName: string;
    publicClient: PublicClient;
  }) => Promise<EnsResolutionResult>;
  fetchQuote?: (params: {
    tokenIn: Address;
    tokenOut: Address;
    amountIn: bigint;
    fee: number;
    publicClient: PublicClient;
  }) => Promise<SepoliaQuoteResult>;
  inspectOnChainGuard?: (params: {
    accountAddress: Address;
    target: Address;
    selector: `0x${string}`;
    publicClient: PublicClient;
  }) => Promise<{
    whitelistedTargets: Address[];
    timeLockPeriodSec: bigint;
    owner: Address;
  }>;
}

const SEPOLIA_WETH: Address = '0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14';
const SEPOLIA_USDC: Address = '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238';
const UNAUTHORIZED_ROUTER: Address = '0x000000000000000000000000000000000000dEaD';
const DEFAULT_ENS_NAME = 'policyguard-nadir.eth';

const CURRENT_FILE = fileURLToPath(import.meta.url);
const CURRENT_DIR = dirname(CURRENT_FILE);
const DEFAULT_HTML_PATH = resolve(CURRENT_DIR, 'public/index.html');
const DEFAULT_ARTIFACT_PATH = resolve(process.cwd(), 'artifacts/demo-run.json');

export class HttpStatusError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

function createZeroKeyFallbackReport(): DashboardReport {
  return {
    generatedAt: new Date().toISOString(),
    source: 'zero-key-fallback',
    network: 'ethereum-sepolia',
    chainId: 11155111,
    executionMode: 'dry-run',
    ens: {
      name: DEFAULT_ENS_NAME,
      resolvedAddress: '0x3a4186184d48b04c5529455D3CE946613329b6C5',
      etherscanUrl:
        'https://sepolia.etherscan.io/address/0x3a4186184d48b04c5529455D3CE946613329b6C5',
      policy: {
        maxSwapWei: '10000000000000000',
        slippageBps: 100,
        allowedRouter: UNISWAP_V3_SEPOLIA_SWAP_ROUTER_02,
        description:
          'Demo Mode fallback (run npm run demo:policy to refresh from live Sepolia)',
      },
    },
    contracts: {
      uniswapV3Factory: UNISWAP_V3_SEPOLIA_FACTORY,
      uniswapV3QuoterV2: UNISWAP_V3_SEPOLIA_QUOTER_V2,
      uniswapV3SwapRouter02: UNISWAP_V3_SEPOLIA_SWAP_ROUTER_02,
      bloxchainGovernedAccount: null,
      bloxchainAccountEtherscanUrl: null,
    },
    bloxchainAccount: null,
    scenarios: [],
  };
}

/**
 * Loads the latest audit report from artifacts/demo-run.json, or returns
 * a clearly labeled Zero-Key Demo fallback if the artifact has not been generated yet.
 */
export async function loadDashboardReport(
  artifactPath: string = DEFAULT_ARTIFACT_PATH,
): Promise<DashboardReport> {
  try {
    const raw = await readFile(artifactPath, 'utf8');
    const parsed = JSON.parse(raw) as DashboardReport;
    return {
      ...parsed,
      source: 'artifact',
    };
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT') {
      const msg = error instanceof Error ? error.message : String(error);
      console.warn(
        `[dashboard] Failed to read ${artifactPath} (${msg}); using zero-key fallback.`,
      );
    }
    return createZeroKeyFallbackReport();
  }
}

function isSimulationPreset(value: string): value is SimulationPreset {
  return (VALID_PRESETS as readonly string[]).includes(value);
}

function sanitizeRpcError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const stripped = raw
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return stripped.length > 220 ? `${stripped.slice(0, 217)}...` : stripped;
}

async function getDefaultSepoliaClient(): Promise<PublicClient> {
  const allowPublicFallback =
    process.env.ALLOW_PUBLIC_SEPOLIA_FALLBACK === '1' ||
    !process.env.SEPOLIA_RPC_URL?.trim();
  const { client } = await createVerifiedSepoliaClient(
    process.env.SEPOLIA_RPC_URL,
    { allowPublicFallback },
  );
  return client;
}

async function defaultInspectOnChainGuard(params: {
  accountAddress: Address;
  target: Address;
  selector: `0x${string}`;
  publicClient: PublicClient;
}): Promise<{
  whitelistedTargets: Address[];
  timeLockPeriodSec: bigint;
  owner: Address;
}> {
  const guardController = new GuardController(
    params.publicClient,
    undefined,
    params.accountAddress,
    sepolia,
  );
  const [owner, timeLockPeriodSec] = await Promise.all([
    guardController.owner(),
    guardController.getTimeLockPeriodSec(),
  ]);

  let whitelistedTargets: Address[] = [];
  if (owner.toLowerCase() !== zeroAddress) {
    try {
      whitelistedTargets = await guardController.getFunctionWhitelistTargets(
        params.selector,
        owner,
      );
    } catch (error: unknown) {
      const explained = explainError(error);
      if (explained.errorName !== 'ResourceNotFound') {
        throw error;
      }
      whitelistedTargets = [];
    }
  }

  return { whitelistedTargets, timeLockPeriodSec, owner };
}

/**
 * Runs a live, read-only Sepolia RPC policy simulation:
 * 1) Resolves ENS policy live via resolveEnsPolicy.
 * 2) Quotes Uniswap V3 live via Factory.getPool + QuoterV2.quoteExactInputSingle (no linear scaling).
 * 3) Evaluates Layer 1 (Off-Chain ENS PolicyEngine) and Layer 2 (On-Chain Bloxchain GuardController whitelist/selector/timelock).
 */
export async function simulateSwapLiveForDashboard(
  report: DashboardReport,
  input: SimulationRequest,
  deps?: LiveSimulationDeps,
): Promise<SimulationResponse> {
  const rawPreset = input.preset ?? 'allowed';
  if (!isSimulationPreset(rawPreset)) {
    throw new HttpStatusError(
      400,
      'INVALID_PRESET',
      `Invalid preset "${rawPreset}". Expected one of: ${VALID_PRESETS.join(', ')}.`,
    );
  }
  const preset: SimulationPreset = rawPreset;

  const ensName = (input.ensName ?? report.ens.name ?? DEFAULT_ENS_NAME).trim();
  if (!ensName || !ensName.includes('.')) {
    throw new HttpStatusError(
      400,
      'INVALID_ENS_NAME',
      `Invalid ENS name "${ensName}". Expected a valid Sepolia ENS name such as ${DEFAULT_ENS_NAME}.`,
    );
  }

  let client: PublicClient;
  let blockNumber: bigint;
  try {
    client = await (deps?.getClient ?? getDefaultSepoliaClient)();
    blockNumber = await client.getBlockNumber();
  } catch (error: unknown) {
    throw new HttpStatusError(
      503,
      'RPC_UNAVAILABLE',
      `Live Sepolia RPC unavailable: ${sanitizeRpcError(error)}`,
    );
  }

  let ensResult: EnsResolutionResult;
  try {
    ensResult = await (deps?.resolveEns ?? resolveEnsPolicy)({
      ensName,
      publicClient: client,
    });
  } catch (error: unknown) {
    throw new HttpStatusError(
      503,
      'ENS_RESOLUTION_FAILED',
      `Live Sepolia ENS resolution failed for "${ensName}": ${sanitizeRpcError(error)}`,
    );
  }

  if (
    !ensResult.policy.isComplete ||
    ensResult.policy.maxSwapWei === null ||
    ensResult.policy.slippageBps === null ||
    ensResult.policy.allowedRouter === null ||
    ensResult.resolvedAddress === null
  ) {
    const details = [
      ensResult.resolvedAddress === null ? 'missing: ETH address record' : null,
      ensResult.policy.missingRecords.length > 0
        ? `missing: ${ensResult.policy.missingRecords.join(', ')}`
        : null,
      ensResult.policy.validationErrors.length > 0
        ? `errors: ${ensResult.policy.validationErrors.join('; ')}`
        : null,
    ]
      .filter(Boolean)
      .join(' | ');
    throw new HttpStatusError(
      422,
      'INCOMPLETE_ENS_POLICY',
      `ENS policy for "${ensResult.normalizedName}" is incomplete (${details}).`,
    );
  }

  const maxSwapWei = ensResult.policy.maxSwapWei;
  const policy: EnsPolicy = {
    maxSwapWei,
    slippageBps: ensResult.policy.slippageBps,
    allowedRouter: ensResult.policy.allowedRouter,
    description: ensResult.policy.description,
  };

  let amountInWei = 1_000_000_000_000_000n;
  let routerAddress: Address = policy.allowedRouter;
  let slippageBps: number | undefined;

  if (preset === 'blocked_amount') {
    amountInWei = maxSwapWei * 5n;
  } else if (preset === 'blocked_slippage') {
    slippageBps = policy.slippageBps + 50;
  } else if (preset === 'blocked_router') {
    routerAddress = UNAUTHORIZED_ROUTER;
  } else if (preset === 'blocked_both') {
    amountInWei = maxSwapWei * 5n;
    routerAddress = UNAUTHORIZED_ROUTER;
  }

  if (input.amountInWei !== undefined) {
    if (!/^\d+$/.test(input.amountInWei.trim())) {
      throw new HttpStatusError(
        400,
        'INVALID_AMOUNT',
        'amountInWei must be a non-negative integer string.',
      );
    }
    amountInWei = BigInt(input.amountInWei.trim());
  }

  if (input.routerAddress !== undefined) {
    const trimmedRouter = input.routerAddress.trim();
    if (!isAddress(trimmedRouter, { strict: false })) {
      throw new HttpStatusError(
        400,
        'INVALID_ROUTER',
        'routerAddress must be a valid EVM address.',
      );
    }
    routerAddress = getAddress(trimmedRouter.toLowerCase());
  }

  if (input.slippageBps !== undefined) {
    if (
      typeof input.slippageBps !== 'number' ||
      !Number.isFinite(input.slippageBps)
    ) {
      throw new HttpStatusError(
        400,
        'INVALID_SLIPPAGE',
        'slippageBps must be a finite number.',
      );
    }
    slippageBps = input.slippageBps;
  }

  const recipient = ensResult.resolvedAddress;
  const effectiveSlippageBps = slippageBps ?? policy.slippageBps;

  const evaluation = evaluateSwapPolicy(policy, {
    tokenIn: SEPOLIA_WETH,
    tokenOut: SEPOLIA_USDC,
    fee: 3000,
    amountInWei,
    routerAddress,
    recipient,
    slippageBps,
  });

  // Always fetch a real QuoterV2 quote live from Sepolia when amountInWei > 0
  let liveQuote: {
    poolAddress: Address;
    poolEtherscanUrl: string;
    amountOut: string;
    amountOutMinimum: string;
    gasEstimate: string;
  } | null = null;
  let amountOutMinimumBigInt = 0n;

  if (amountInWei > 0n) {
    try {
      const quoteRes = await (deps?.fetchQuote ?? getSepoliaQuote)({
        tokenIn: SEPOLIA_WETH,
        tokenOut: SEPOLIA_USDC,
        amountIn: amountInWei,
        fee: 3000,
        publicClient: client,
      });

      if (!quoteRes.poolExists) {
        throw new HttpStatusError(
          503,
          'POOL_NOT_FOUND',
          `Uniswap V3 Sepolia pool not found for WETH/USDC (fee=3000).`,
        );
      }

      if (quoteRes.amountOut <= 0n) {
        throw new HttpStatusError(
          503,
          'ZERO_LIQUIDITY_QUOTE',
          `Uniswap V3 QuoterV2 returned zero output for WETH/USDC (fee=3000).`,
        );
      }

      const clampedSlippage =
        Number.isInteger(effectiveSlippageBps) &&
        effectiveSlippageBps >= 0 &&
        effectiveSlippageBps <= 10_000
          ? effectiveSlippageBps
          : policy.slippageBps;
      amountOutMinimumBigInt = calculateMinAmountOut(
        quoteRes.amountOut,
        clampedSlippage,
      );

      liveQuote = {
        poolAddress: quoteRes.poolAddress,
        poolEtherscanUrl: `https://sepolia.etherscan.io/address/${quoteRes.poolAddress}`,
        amountOut: quoteRes.amountOut.toString(),
        amountOutMinimum: amountOutMinimumBigInt.toString(),
        gasEstimate: quoteRes.gasEstimate.toString(),
      };
    } catch (error: unknown) {
      if (error instanceof HttpStatusError) {
        throw error;
      }
      throw new HttpStatusError(
        503,
        'QUOTER_RPC_FAILED',
        `Live Uniswap V3 QuoterV2 call failed on Sepolia: ${sanitizeRpcError(error)}`,
      );
    }
  }

  const swapCalldata = buildExactInputSingleCalldata({
    tokenIn: SEPOLIA_WETH,
    tokenOut: SEPOLIA_USDC,
    fee: 3000,
    recipient,
    amountIn: amountInWei,
    amountOutMinimum: amountOutMinimumBigInt,
  });

  const bloxchainCall = prepareBloxchainGuardCall({
    target: routerAddress,
    value: swapCalldata.value,
    calldata: swapCalldata.data,
  });

  const accountAddress = report.contracts.bloxchainGovernedAccount;
  const allowedScenario = report.scenarios.find((s) => s.decision === 'ALLOW');
  const blockedScenario = report.scenarios.find((s) => s.decision === 'BLOCK');

  let onChainGuardCheck: OnChainGuardCheckResult;
  if (accountAddress) {
    try {
      const guardState = await (
        deps?.inspectOnChainGuard ?? defaultInspectOnChainGuard
      )({
        accountAddress,
        target: routerAddress,
        selector: bloxchainCall.functionSelector,
        publicClient: client,
      });

      const isWhitelisted = guardState.whitelistedTargets.some(
        (t) => t.toLowerCase() === routerAddress.toLowerCase(),
      );

      if (isWhitelisted) {
        onChainGuardCheck = {
          accountAddress,
          selector: bloxchainCall.functionSelector,
          target: routerAddress,
          targetWhitelisted: true,
          whitelistedTargets: guardState.whitelistedTargets,
          timeLockPeriodSec: guardState.timeLockPeriodSec.toString(),
          wouldRevertOnChain: false,
          revertReason: null,
          etherscanUrl:
            evaluation.decision === 'ALLOW'
              ? (allowedScenario?.guardOutcome.etherscanUrl ?? null)
              : null,
          summary:
            evaluation.decision === 'ALLOW'
              ? `Target ${routerAddress} is whitelisted for ${bloxchainCall.functionSelector} on ${accountAddress}; execution queues a ${guardState.timeLockPeriodSec.toString()}s timelock veto window.`
              : `Target ${routerAddress} is whitelisted on-chain, but Layer 1 ENS PolicyEngine blocked this swap off-chain before signing/submission (timelock veto window: ${guardState.timeLockPeriodSec.toString()}s).`,
        };
      } else {
        const matchesArtifactTarget =
          blockedScenario &&
          blockedScenario.proposedSwap.routerAddress.toLowerCase() ===
            routerAddress.toLowerCase();
        const revertReason = `TargetNotWhitelisted: Target ${routerAddress} is not whitelisted for function selector ${bloxchainCall.functionSelector}`;
        onChainGuardCheck = {
          accountAddress,
          selector: bloxchainCall.functionSelector,
          target: routerAddress,
          targetWhitelisted: false,
          whitelistedTargets: guardState.whitelistedTargets,
          timeLockPeriodSec: guardState.timeLockPeriodSec.toString(),
          wouldRevertOnChain: true,
          revertReason,
          etherscanUrl: matchesArtifactTarget
            ? (blockedScenario?.guardOutcome.etherscanUrl ?? null)
            : null,
          summary: `On-chain GuardController on ${accountAddress} rejects target ${routerAddress} for selector ${bloxchainCall.functionSelector} with TargetNotWhitelisted.`,
        };
      }
    } catch (error: unknown) {
      throw new HttpStatusError(
        503,
        'BLOXCHAIN_RPC_FAILED',
        `Live Bloxchain GuardController inspection failed on Sepolia: ${sanitizeRpcError(error)}`,
      );
    }
  } else {
    const isAllowedRouter =
      routerAddress.toLowerCase() === policy.allowedRouter.toLowerCase();
    onChainGuardCheck = {
      accountAddress: null,
      selector: bloxchainCall.functionSelector,
      target: routerAddress,
      targetWhitelisted: isAllowedRouter ? null : false,
      whitelistedTargets: [],
      timeLockPeriodSec: null,
      wouldRevertOnChain: !isAllowedRouter,
      revertReason: isAllowedRouter
        ? null
        : `TargetNotWhitelisted: Target ${routerAddress} is not whitelisted for function selector ${bloxchainCall.functionSelector}`,
      etherscanUrl: null,
      summary: isAllowedRouter
        ? 'No governed account configured in report; prepared GuardController.executeWithTimeLock payload.'
        : `Unwhitelisted target ${routerAddress} would revert TargetNotWhitelisted on Bloxchain GuardController.`,
    };
  }

  const offChainSummary =
    evaluation.decision === 'ALLOW'
      ? `PASS: amountInWei (${amountInWei.toString()}) <= max_swap_wei (${policy.maxSwapWei.toString()}), slippage (${effectiveSlippageBps} bps) <= ${policy.slippageBps} bps, router matches ENS allowed_router.`
      : `BLOCK: ${evaluation.violations.map((v) => v.code).join(', ')}.`;

  return {
    preset:
      input.amountInWei !== undefined ||
      input.routerAddress !== undefined ||
      input.slippageBps !== undefined
        ? 'custom'
        : preset,
    quoteSource: 'live-sepolia-rpc',
    blockNumber: blockNumber.toString(),
    ens: {
      name: ensResult.normalizedName,
      resolvedAddress: ensResult.resolvedAddress,
      etherscanUrl: ensResult.resolvedAddress
        ? `https://sepolia.etherscan.io/address/${ensResult.resolvedAddress}`
        : null,
      policy: {
        maxSwapWei: policy.maxSwapWei.toString(),
        slippageBps: policy.slippageBps,
        allowedRouter: policy.allowedRouter,
        description: policy.description ?? null,
      },
    },
    decision: evaluation.decision,
    violations: evaluation.violations,
    offChainCheck: {
      decision: evaluation.decision,
      violations: evaluation.violations,
      summary: offChainSummary,
    },
    onChainGuardCheck,
    proposedSwap: {
      tokenIn: SEPOLIA_WETH,
      tokenOut: SEPOLIA_USDC,
      fee: 3000,
      amountInWei: amountInWei.toString(),
      slippageBps: effectiveSlippageBps,
      routerAddress,
      recipient,
    },
    quote: liveQuote,
    bloxchainCall: {
      target: bloxchainCall.target,
      value: bloxchainCall.value.toString(),
      functionSelector: bloxchainCall.functionSelector,
      gasLimit: bloxchainCall.gasLimit.toString(),
      operationType: bloxchainCall.operationType,
      calldataBytes: (bloxchainCall.fullCalldata.length - 2) / 2,
    },
    guardProof: {
      mode: report.executionMode,
      summary: onChainGuardCheck.summary,
      etherscanUrl: onChainGuardCheck.etherscanUrl,
    },
  };
}

function sendJson(
  res: ServerResponse,
  statusCode: number,
  payload: unknown,
): void {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(payload, null, 2));
}

const MAX_JSON_BODY_BYTES = 64 * 1024;

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.length;
    if (totalBytes > MAX_JSON_BODY_BYTES) {
      throw new HttpStatusError(
        413,
        'PAYLOAD_TOO_LARGE',
        'Request body exceeds 64 KiB limit.',
      );
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) {
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    throw new HttpStatusError(400, 'INVALID_JSON', 'Request body must be valid JSON.');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new HttpStatusError(
      400,
      'INVALID_JSON',
      'Request body must be a JSON object.',
    );
  }
  return parsed as Record<string, unknown>;
}

/**
 * Creates the read-only HTTP server for the PolicyGuard Judge Dashboard.
 * Zero private keys are loaded or accepted on the server.
 */
export function createDashboardServer(options?: {
  artifactPath?: string;
  htmlPath?: string;
  liveDeps?: LiveSimulationDeps;
}): http.Server {
  const artifactPath = options?.artifactPath ?? DEFAULT_ARTIFACT_PATH;
  const htmlPath = options?.htmlPath ?? DEFAULT_HTML_PATH;

  return http.createServer(async (req, res) => {
    try {
      const method = req.method ?? 'GET';
      const urlPath = (req.url ?? '/').split('?')[0] ?? '/';

      if (method === 'GET' && urlPath === '/health') {
        sendJson(res, 200, {
          ok: true,
          chainId: sepolia.id,
          mode: 'read-only',
        });
        return;
      }

      if (method === 'GET' && urlPath === '/') {
        const html = await readFile(htmlPath, 'utf8');
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(html);
        return;
      }

      if (method === 'GET' && urlPath === '/api/report') {
        const report = await loadDashboardReport(artifactPath);
        sendJson(res, 200, report);
        return;
      }

      if (method === 'POST' && urlPath === '/api/simulate') {
        try {
          const body = (await readJsonBody(req)) as SimulationRequest;
          const report = await loadDashboardReport(artifactPath);
          const result = await simulateSwapLiveForDashboard(
            report,
            body,
            options?.liveDeps,
          );
          sendJson(res, 200, result);
        } catch (error: unknown) {
          if (error instanceof HttpStatusError) {
            sendJson(res, error.statusCode, {
              error: error.message,
              code: error.code,
            });
            return;
          }
          const msg = error instanceof Error ? error.message : String(error);
          sendJson(res, 400, { error: msg, code: 'SIMULATION_ERROR' });
        }
        return;
      }

      sendJson(res, 404, { error: `Route not found: ${method} ${urlPath}` });
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      if (!res.headersSent) {
        sendJson(res, 500, { error: `Internal server error: ${msg}` });
      } else {
        res.end();
      }
    }
  });
}

const isEntrypoint =
  typeof process.argv[1] === 'string' &&
  resolve(process.argv[1]).toLowerCase() === CURRENT_FILE.toLowerCase();

if (isEntrypoint) {
  const host = process.env.HOST?.trim() || '0.0.0.0';
  const parsedPort = Number(process.env.PORT ?? 4173);
  const port =
    Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535
      ? parsedPort
      : 4173;
  const server = createDashboardServer();
  server.listen(port, host, () => {
    console.log(`PolicyGuard Dashboard (read-only) running at http://${host}:${port}`);
  });
}
