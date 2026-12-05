import { readFile } from 'node:fs/promises';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Address, getAddress, isAddress } from 'viem';
import {
  type EnsPolicy,
  type PolicyViolation,
  evaluateSwapPolicy,
  prepareBloxchainGuardCall,
} from '../agent/policyEngine.js';
import {
  UNISWAP_V3_SEPOLIA_FACTORY,
  UNISWAP_V3_SEPOLIA_QUOTER_V2,
  UNISWAP_V3_SEPOLIA_SWAP_ROUTER_02,
  buildExactInputSingleCalldata,
  calculateMinAmountOut,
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
  amountInWei?: string;
  routerAddress?: string;
  slippageBps?: number;
}

export interface SimulationResponse {
  preset: SimulationPreset | 'custom';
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

const SEPOLIA_WETH: Address = '0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14';
const SEPOLIA_USDC: Address = '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238';
const UNAUTHORIZED_ROUTER: Address = '0x000000000000000000000000000000000000dEaD';

const CURRENT_FILE = fileURLToPath(import.meta.url);
const CURRENT_DIR = dirname(CURRENT_FILE);
const DEFAULT_HTML_PATH = resolve(CURRENT_DIR, 'public/index.html');
const DEFAULT_ARTIFACT_PATH = resolve(process.cwd(), 'artifacts/demo-run.json');

function createZeroKeyFallbackReport(): DashboardReport {
  return {
    generatedAt: new Date().toISOString(),
    source: 'zero-key-fallback',
    network: 'ethereum-sepolia',
    chainId: 11155111,
    executionMode: 'dry-run',
    ens: {
      name: 'policyguard-nadir.eth',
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
      console.warn(`[dashboard] Failed to read ${artifactPath} (${msg}); using zero-key fallback.`);
    }
    return createZeroKeyFallbackReport();
  }
}

function isSimulationPreset(value: string): value is SimulationPreset {
  return (VALID_PRESETS as readonly string[]).includes(value);
}

/**
 * Runs a policy simulation against the loaded ENS policy and Uniswap quote
 * using the real PolicyEngine and Bloxchain calldata builder.
 */
export function simulateSwapForDashboard(
  report: DashboardReport,
  input: SimulationRequest,
): SimulationResponse {
  const maxSwapWei = BigInt(report.ens.policy.maxSwapWei);
  const policy: EnsPolicy = {
    maxSwapWei,
    slippageBps: report.ens.policy.slippageBps,
    allowedRouter: report.ens.policy.allowedRouter,
    description: report.ens.policy.description,
  };

  const rawPreset = input.preset ?? 'allowed';
  if (!isSimulationPreset(rawPreset)) {
    throw new Error(
      `Invalid preset "${rawPreset}". Expected one of: ${VALID_PRESETS.join(', ')}.`,
    );
  }
  const preset: SimulationPreset = rawPreset;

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
      throw new Error('amountInWei must be a non-negative integer string.');
    }
    amountInWei = BigInt(input.amountInWei.trim());
  }

  if (input.routerAddress !== undefined) {
    const trimmedRouter = input.routerAddress.trim();
    if (!isAddress(trimmedRouter, { strict: false })) {
      throw new Error('routerAddress must be a valid EVM address.');
    }
    routerAddress = getAddress(trimmedRouter.toLowerCase());
  }

  if (input.slippageBps !== undefined) {
    if (typeof input.slippageBps !== 'number' || !Number.isFinite(input.slippageBps)) {
      throw new Error('slippageBps must be a finite number.');
    }
    slippageBps = input.slippageBps;
  }

  const recipient = report.ens.resolvedAddress ?? UNAUTHORIZED_ROUTER;
  const evaluation = evaluateSwapPolicy(policy, {
    tokenIn: SEPOLIA_WETH,
    tokenOut: SEPOLIA_USDC,
    fee: 3000,
    amountInWei,
    routerAddress,
    recipient,
    slippageBps,
  });

  const allowedScenario = report.scenarios.find(
    (s) => s.decision === 'ALLOW' && s.quote !== null,
  );
  const baseQuote = allowedScenario?.quote ?? null;
  const baseAmountIn = allowedScenario
    ? BigInt(allowedScenario.proposedSwap.amountInWei)
    : 1_000_000_000_000_000n;

  const estimatedOut =
    evaluation.decision === 'ALLOW' && baseQuote
      ? (BigInt(baseQuote.amountOut) * amountInWei) / baseAmountIn
      : null;

  const amountOutMinimum =
    estimatedOut !== null
      ? calculateMinAmountOut(estimatedOut, policy.slippageBps)
      : null;

  const swapCalldata = buildExactInputSingleCalldata({
    tokenIn: SEPOLIA_WETH,
    tokenOut: SEPOLIA_USDC,
    fee: 3000,
    recipient,
    amountIn: amountInWei,
    amountOutMinimum: amountOutMinimum ?? 0n,
  });

  const bloxchainCall = prepareBloxchainGuardCall({
    target: routerAddress,
    value: swapCalldata.value,
    calldata: swapCalldata.data,
  });

  const hasUnauthorizedRouter = evaluation.violations.some(
    (v) => v.code === 'UNAUTHORIZED_ROUTER',
  );
  const hasSlippageViolation = evaluation.violations.some(
    (v) => v.code === 'EXCEEDS_MAX_SLIPPAGE_BPS',
  );
  const blockedScenario = report.scenarios.find((s) => s.decision === 'BLOCK');

  let guardSummary: string;
  let guardEtherscanUrl: string | null = null;

  if (evaluation.decision === 'ALLOW') {
    guardSummary =
      allowedScenario?.guardOutcome.note ??
      'Within ENS policy bounds; GuardController.executeWithTimeLock payload prepared.';
    guardEtherscanUrl = allowedScenario?.guardOutcome.etherscanUrl ?? null;
  } else if (hasUnauthorizedRouter) {
    const matchesArtifactBlockedRouter =
      blockedScenario &&
      blockedScenario.proposedSwap.routerAddress.toLowerCase() ===
        routerAddress.toLowerCase();
    guardSummary =
      (matchesArtifactBlockedRouter
        ? blockedScenario?.guardOutcome.revertReason
        : undefined) ??
      `Blocked by PolicyEngine (UNAUTHORIZED_ROUTER); Bloxchain GuardController rejects unwhitelisted target ${routerAddress} on-chain.`;
    guardEtherscanUrl = matchesArtifactBlockedRouter
      ? (blockedScenario?.guardOutcome.etherscanUrl ?? null)
      : null;
  } else if (hasSlippageViolation) {
    guardSummary =
      'Blocked off-chain by PolicyEngine before submission: requested slippage exceeds ENS policyguard.slippage_bps cap.';
  } else {
    guardSummary =
      'Blocked off-chain by PolicyEngine before submission: amountInWei violates ENS policyguard.max_swap_wei (router is whitelisted).';
  }

  return {
    preset:
      input.amountInWei !== undefined ||
      input.routerAddress !== undefined ||
      input.slippageBps !== undefined
        ? 'custom'
        : preset,
    decision: evaluation.decision,
    violations: evaluation.violations,
    proposedSwap: {
      tokenIn: SEPOLIA_WETH,
      tokenOut: SEPOLIA_USDC,
      fee: 3000,
      amountInWei: amountInWei.toString(),
      routerAddress,
      recipient,
    },
    quote:
      evaluation.decision === 'ALLOW' && baseQuote && estimatedOut !== null
        ? {
            poolAddress: baseQuote.poolAddress,
            amountOut: estimatedOut.toString(),
            amountOutMinimum: amountOutMinimum?.toString() ?? null,
            gasEstimate: baseQuote.gasEstimate,
          }
        : null,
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
      summary: guardSummary,
      etherscanUrl: guardEtherscanUrl,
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

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) {
    return {};
  }
  return JSON.parse(raw) as unknown;
}

/**
 * Creates the local HTTP server for the PolicyGuard Judge Dashboard.
 */
export function createDashboardServer(options?: {
  artifactPath?: string;
  htmlPath?: string;
}): http.Server {
  const artifactPath = options?.artifactPath ?? DEFAULT_ARTIFACT_PATH;
  const htmlPath = options?.htmlPath ?? DEFAULT_HTML_PATH;

  return http.createServer(async (req, res) => {
    try {
      const method = req.method ?? 'GET';
      const urlPath = (req.url ?? '/').split('?')[0] ?? '/';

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
          const result = simulateSwapForDashboard(report, body);
          sendJson(res, 200, result);
        } catch (error: unknown) {
          const msg = error instanceof Error ? error.message : String(error);
          sendJson(res, 400, { error: msg });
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
  const parsedPort = Number(process.env.PORT ?? 4173);
  const port =
    Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535
      ? parsedPort
      : 4173;
  const server = createDashboardServer();
  server.listen(port, '127.0.0.1', () => {
    console.log(`PolicyGuard Dashboard running at http://127.0.0.1:${port}`);
  });
}
