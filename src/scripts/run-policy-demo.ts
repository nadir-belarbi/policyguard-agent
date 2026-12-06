import 'dotenv/config';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { type Address, type Hex, zeroAddress } from 'viem';
import { sepolia } from 'viem/chains';
import {
  type EnsPolicy,
  type OnChainGuardOutcome,
  type PreparedSwapExecution,
  executeOrSimulateWithBloxchain,
  processProposedSwap,
} from '../agent/policyEngine.js';
import { inspectGovernedAccount } from '../core/bloxchain.js';
import { resolveEnsPolicy } from '../core/ens.js';
import {
  createVerifiedSepoliaClient,
  requireEnv,
  validateHexAddress,
  validatePrivateKey,
} from '../core/env.js';
import {
  UNISWAP_V3_SEPOLIA_FACTORY,
  UNISWAP_V3_SEPOLIA_QUOTER_V2,
  UNISWAP_V3_SEPOLIA_SWAP_ROUTER_02,
} from '../core/uniswap.js';

const SEPOLIA_WETH: Address = '0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14';
const SEPOLIA_USDC: Address = '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238';
const DEFAULT_FEE_TIER = 3000;
const ALLOWED_AMOUNT_IN_WEI = 1_000_000_000_000_000n; // 0.001 WETH
const UNAUTHORIZED_ROUTER: Address = '0x000000000000000000000000000000000000dEaD';

function serializeScenario(
  name: string,
  prepared: PreparedSwapExecution,
  guardOutcome: OnChainGuardOutcome,
): Record<string, unknown> {
  return {
    scenario: name,
    decision: prepared.evaluation.decision,
    violations: prepared.evaluation.violations,
    proposedSwap: {
      tokenIn: prepared.evaluation.proposedSwap.tokenIn,
      tokenOut: prepared.evaluation.proposedSwap.tokenOut,
      fee: prepared.evaluation.proposedSwap.fee,
      amountInWei: prepared.evaluation.proposedSwap.amountInWei.toString(),
      routerAddress: prepared.evaluation.proposedSwap.routerAddress,
      recipient: prepared.evaluation.proposedSwap.recipient,
    },
    quote: prepared.quote
      ? {
          poolAddress: prepared.quote.poolAddress,
          amountOut: prepared.quote.amountOut.toString(),
          amountOutMinimum: prepared.amountOutMinimum?.toString() ?? null,
          gasEstimate: prepared.quote.gasEstimate.toString(),
          poolEtherscanUrl: `https://sepolia.etherscan.io/address/${prepared.quote.poolAddress}`,
        }
      : null,
    bloxchainCall: prepared.bloxchainCall
      ? {
          target: prepared.bloxchainCall.target,
          value: prepared.bloxchainCall.value.toString(),
          functionSelector: prepared.bloxchainCall.functionSelector,
          gasLimit: prepared.bloxchainCall.gasLimit.toString(),
          operationType: prepared.bloxchainCall.operationType,
          calldataBytes: (prepared.bloxchainCall.fullCalldata.length - 2) / 2,
        }
      : null,
    guardOutcome,
  };
}

function resolveOptionalBloxchainCredentials(): {
  accountAddress?: Address;
  privateKey?: Hex;
} {
  const rawAddr = process.env.BLOXCHAIN_ACCOUNT_ADDRESS?.trim();
  const rawKey = process.env.PRIVATE_KEY?.trim();

  if (!rawAddr || rawAddr === zeroAddress || !rawKey || /^(0x)?0{64}$/.test(rawKey)) {
    return {};
  }

  return {
    accountAddress: validateHexAddress('BLOXCHAIN_ACCOUNT_ADDRESS', rawAddr),
    privateKey: validatePrivateKey(rawKey),
  };
}

const PUBLIC_DEMO_ENS_NAME = 'policyguard-nadir.eth';

async function main(): Promise<void> {
  const allowPublicFallback = process.env.ALLOW_PUBLIC_SEPOLIA_FALLBACK === '1';
  if (!allowPublicFallback) {
    const env = requireEnv(['SEPOLIA_RPC_URL', 'ENS_NAME']);
    if (!env.ok) {
      console.error(
        `[demo:policy] Missing required environment variables: ${env.missing.join(', ')}`,
      );
      console.error(
        '[demo:policy] Copy .env.example to .env and populate the missing values.',
      );
      process.exitCode = 1;
      return;
    }
  }

  const ensName = process.env.ENS_NAME?.trim() || PUBLIC_DEMO_ENS_NAME;
  if (!process.env.ENS_NAME?.trim()) {
    console.warn(
      `[demo:policy] ENS_NAME unset; using ${PUBLIC_DEMO_ENS_NAME} because ALLOW_PUBLIC_SEPOLIA_FALLBACK=1.`,
    );
  }

  const { client: publicClient, rpcUrl } = await createVerifiedSepoliaClient(
    process.env.SEPOLIA_RPC_URL,
    { allowPublicFallback },
  );

  const ensResult = await resolveEnsPolicy({
    ensName,
    publicClient,
  });

  if (
    !ensResult.policy.isComplete ||
    ensResult.policy.maxSwapWei === null ||
    ensResult.policy.slippageBps === null ||
    ensResult.policy.allowedRouter === null
  ) {
    console.error(
      `[demo:policy] ENS policy for ${ensResult.normalizedName} is incomplete or invalid.`,
    );
    console.error(
      JSON.stringify(
        {
          missingRecords: ensResult.policy.missingRecords,
          validationErrors: ensResult.policy.validationErrors,
        },
        null,
        2,
      ),
    );
    process.exitCode = 1;
    return;
  }

  const policy: EnsPolicy = {
    maxSwapWei: ensResult.policy.maxSwapWei,
    slippageBps: ensResult.policy.slippageBps,
    allowedRouter: ensResult.policy.allowedRouter,
    description: ensResult.policy.description,
  };

  if (!ensResult.resolvedAddress) {
    console.error(
      `ENS name "${ensResult.normalizedName}" has no resolved ETH address; refusing to default swap recipient.`,
    );
    process.exitCode = 1;
    return;
  }

  const recipient = ensResult.resolvedAddress;
  const bloxchainCreds = resolveOptionalBloxchainCredentials();
  const executionMode =
    bloxchainCreds.accountAddress && bloxchainCreds.privateKey
      ? 'live'
      : 'dry-run';

  const allowedPrepared = await processProposedSwap({
    policy,
    swap: {
      tokenIn: SEPOLIA_WETH,
      tokenOut: SEPOLIA_USDC,
      fee: DEFAULT_FEE_TIER,
      amountInWei: ALLOWED_AMOUNT_IN_WEI,
      routerAddress: policy.allowedRouter,
      recipient,
    },
    publicClient,
  });

  const allowedOutcome = await executeOrSimulateWithBloxchain({
    prepared: allowedPrepared,
    accountAddress: bloxchainCreds.accountAddress,
    privateKey: bloxchainCreds.privateKey,
    rpcUrl,
  });

  const blockedPrepared = await processProposedSwap({
    policy,
    swap: {
      tokenIn: SEPOLIA_WETH,
      tokenOut: SEPOLIA_USDC,
      fee: DEFAULT_FEE_TIER,
      amountInWei: policy.maxSwapWei * 5n,
      routerAddress: UNAUTHORIZED_ROUTER,
      recipient,
    },
    publicClient,
  });

  const blockedOutcome = await executeOrSimulateWithBloxchain({
    prepared: blockedPrepared,
    accountAddress: bloxchainCreds.accountAddress,
    privateKey: bloxchainCreds.privateKey,
    rpcUrl,
    broadcastBlockedProof: true,
  });

  const bloxchainInspection = bloxchainCreds.accountAddress
    ? await inspectGovernedAccount({
        accountAddress: bloxchainCreds.accountAddress,
        rpcUrl,
        privateKey: bloxchainCreds.privateKey,
        publicClient,
      })
    : null;

  const report = {
    generatedAt: new Date().toISOString(),
    network: 'ethereum-sepolia',
    chainId: sepolia.id,
    executionMode,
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
    contracts: {
      uniswapV3Factory: UNISWAP_V3_SEPOLIA_FACTORY,
      uniswapV3QuoterV2: UNISWAP_V3_SEPOLIA_QUOTER_V2,
      uniswapV3SwapRouter02: UNISWAP_V3_SEPOLIA_SWAP_ROUTER_02,
      bloxchainGovernedAccount: bloxchainCreds.accountAddress ?? null,
      bloxchainAccountEtherscanUrl: bloxchainCreds.accountAddress
        ? `https://sepolia.etherscan.io/address/${bloxchainCreds.accountAddress}`
        : null,
    },
    bloxchainAccount: bloxchainInspection
      ? {
          initialized: bloxchainInspection.initialized,
          owner: bloxchainInspection.owner,
          recovery: bloxchainInspection.recovery,
          broadcasters: bloxchainInspection.broadcasters,
          timeLockPeriodSec: bloxchainInspection.timeLockPeriodSec.toString(),
          signerAddress: bloxchainInspection.signerAddress,
          signerRoles: bloxchainInspection.signerRoles.map((r) => ({
            roleHash: r.roleHash,
            roleName: r.roleName,
          })),
          interfaces: {
            secureOwnable: bloxchainInspection.supportsSecureOwnable,
            runtimeRBAC: bloxchainInspection.supportsRuntimeRBAC,
            guardController: bloxchainInspection.supportsGuardController,
          },
        }
      : null,
    scenarios: [
      serializeScenario('ALLOWED_TRADE', allowedPrepared, allowedOutcome),
      serializeScenario('BLOCKED_TRADE', blockedPrepared, blockedOutcome),
    ],
  };

  const artifactsDir = resolve(process.cwd(), 'artifacts');
  const primaryArtifactPath = resolve(artifactsDir, 'demo-run.json');
  let targetArtifactPath = primaryArtifactPath;
  let relativeArtifactPath = 'artifacts/demo-run.json';

  if (
    executionMode === 'dry-run' &&
    process.env.FORCE_OVERWRITE_DEMO_ARTIFACT !== '1'
  ) {
    try {
      const existingRaw = await readFile(primaryArtifactPath, 'utf8');
      const existingParsed = JSON.parse(existingRaw) as { executionMode?: string };
      if (existingParsed.executionMode === 'live') {
        targetArtifactPath = resolve(artifactsDir, 'demo-run-dry.json');
        relativeArtifactPath = 'artifacts/demo-run-dry.json';
      }
    } catch (error: unknown) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT') {
        const msg = error instanceof Error ? error.message : String(error);
        console.warn(
          `[demo:policy] Could not inspect existing artifact (${msg}); writing to ${relativeArtifactPath}.`,
        );
      }
    }
  }

  await mkdir(artifactsDir, { recursive: true });
  await writeFile(
    targetArtifactPath,
    `${JSON.stringify(report, null, 2)}\n`,
    'utf8',
  );

  console.log(
    JSON.stringify(
      {
        artifactPath: relativeArtifactPath,
        executionMode,
        ensName: report.ens.name,
        allowedDecision: allowedPrepared.evaluation.decision,
        allowedAction: allowedOutcome.action,
        blockedDecision: blockedPrepared.evaluation.decision,
        blockedAction: blockedOutcome.action,
      },
      null,
      2,
    ),
  );
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[demo:policy] Demo failed: ${message}`);
  process.exitCode = 1;
});
