import {
  GUARD_CONTROLLER_OPERATION_TYPES,
  GuardController,
  explainError,
} from '@bloxchain/sdk';
import {
  type Address,
  type Hex,
  type PublicClient,
  createPublicClient,
  createWalletClient,
  http,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';
import {
  type ExactInputSingleCalldata,
  type SepoliaQuoteResult,
  buildExactInputSingleCalldata,
  calculateMinAmountOut,
  getSepoliaQuote,
} from '../core/uniswap.js';

export interface EnsPolicy {
  maxSwapWei: bigint;
  slippageBps: number;
  allowedRouter: Address;
  description?: string | null;
}

export interface ProposedSwap {
  tokenIn: Address;
  tokenOut: Address;
  fee: number;
  amountInWei: bigint;
  routerAddress: Address;
  recipient: Address;
  slippageBps?: number;
  valueWei?: bigint;
  gasLimit?: bigint;
}

export type PolicyViolationCode =
  | 'EXCEEDS_MAX_SWAP_WEI'
  | 'EXCEEDS_MAX_SLIPPAGE_BPS'
  | 'UNAUTHORIZED_ROUTER'
  | 'INVALID_AMOUNT';

export interface PolicyViolation {
  code: PolicyViolationCode;
  message: string;
  actual: string;
  limitOrExpected: string;
}

export interface PolicyEvaluationResult {
  decision: 'ALLOW' | 'BLOCK';
  violations: PolicyViolation[];
  policy: EnsPolicy;
  proposedSwap: ProposedSwap;
}

export interface BloxchainExecutionPayload {
  target: Address;
  value: bigint;
  functionSelector: Hex;
  params: Hex;
  gasLimit: bigint;
  operationType: Hex;
  fullCalldata: Hex;
}

export interface PreparedSwapExecution {
  evaluation: PolicyEvaluationResult;
  quote: Extract<SepoliaQuoteResult, { poolExists: true }> | null;
  amountOutMinimum: bigint | null;
  swapCalldata: ExactInputSingleCalldata | null;
  bloxchainCall: BloxchainExecutionPayload | null;
}

export interface OnChainGuardOutcome {
  mode: 'live' | 'dry-run';
  accountAddress: Address | null;
  action:
    | 'EXECUTED_TIMELOCK_REQUEST'
    | 'REJECTED_ON_CHAIN'
    | 'DRY_RUN_PREPARED'
    | 'DRY_RUN_BLOCKED';
  txHash?: Hex;
  blockNumber?: string;
  gasUsed?: string;
  etherscanUrl?: string;
  revertReason?: string;
  note: string;
}

const DEFAULT_GUARD_GAS_LIMIT = 300_000n;

/**
 * Evaluates a proposed swap against the live ENS policy rules.
 */
export function evaluateSwapPolicy(
  policy: EnsPolicy,
  swap: ProposedSwap,
): PolicyEvaluationResult {
  const violations: PolicyViolation[] = [];

  if (swap.amountInWei <= 0n) {
    violations.push({
      code: 'INVALID_AMOUNT',
      message: 'Proposed swap amountInWei must be greater than 0.',
      actual: swap.amountInWei.toString(),
      limitOrExpected: '> 0',
    });
  } else if (swap.amountInWei > policy.maxSwapWei) {
    violations.push({
      code: 'EXCEEDS_MAX_SWAP_WEI',
      message: `Swap amount ${swap.amountInWei.toString()} wei exceeds ENS maxSwapWei cap of ${policy.maxSwapWei.toString()} wei.`,
      actual: swap.amountInWei.toString(),
      limitOrExpected: policy.maxSwapWei.toString(),
    });
  }

  if (
    swap.routerAddress.toLowerCase() !== policy.allowedRouter.toLowerCase()
  ) {
    violations.push({
      code: 'UNAUTHORIZED_ROUTER',
      message: `Proposed router ${swap.routerAddress} does not match ENS allowedRouter ${policy.allowedRouter}.`,
      actual: swap.routerAddress,
      limitOrExpected: policy.allowedRouter,
    });
  }

  if (swap.slippageBps !== undefined) {
    if (
      !Number.isInteger(swap.slippageBps) ||
      swap.slippageBps < 0 ||
      swap.slippageBps > 10_000 ||
      swap.slippageBps > policy.slippageBps
    ) {
      violations.push({
        code: 'EXCEEDS_MAX_SLIPPAGE_BPS',
        message: `Proposed slippage ${swap.slippageBps} bps exceeds ENS policyguard.slippage_bps cap of ${policy.slippageBps} bps.`,
        actual: String(swap.slippageBps),
        limitOrExpected: String(policy.slippageBps),
      });
    }
  }

  return {
    decision: violations.length === 0 ? 'ALLOW' : 'BLOCK',
    violations,
    policy,
    proposedSwap: swap,
  };
}

/**
 * Splits encoded calldata into a 4-byte selector + ABI-encoded parameters
 * for GuardController.executeWithTimeLock(...).
 */
export function prepareBloxchainGuardCall(params: {
  target: Address;
  value: bigint;
  calldata: Hex;
  gasLimit?: bigint;
}): BloxchainExecutionPayload {
  if (!params.calldata.startsWith('0x') || params.calldata.length < 10) {
    throw new Error(
      'Calldata must be a 0x-prefixed hex string containing at least a 4-byte function selector.',
    );
  }

  const functionSelector = params.calldata.slice(0, 10) as Hex;
  const encodedParams = `0x${params.calldata.slice(10)}` as Hex;

  return {
    target: params.target,
    value: params.value,
    functionSelector,
    params: encodedParams,
    gasLimit: params.gasLimit ?? DEFAULT_GUARD_GAS_LIMIT,
    operationType: GUARD_CONTROLLER_OPERATION_TYPES.CONTROLLER_OPERATION,
    fullCalldata: params.calldata,
  };
}

/**
 * Evaluates a proposed swap, fetches a live Uniswap V3 quote when allowed,
 * builds SwapRouter02 calldata, and prepares the Bloxchain GuardController call.
 */
export async function processProposedSwap(params: {
  policy: EnsPolicy;
  swap: ProposedSwap;
  quoteFetcher?: typeof getSepoliaQuote;
  rpcUrl?: string;
  publicClient?: PublicClient;
}): Promise<PreparedSwapExecution> {
  const evaluation = evaluateSwapPolicy(params.policy, params.swap);

  if (evaluation.decision === 'BLOCK') {
    // Prepare calldata targeting the proposed router so GuardController's
    // on-chain whitelist/policy rejection can be verified directly.
    const blockedCalldata = buildExactInputSingleCalldata({
      tokenIn: params.swap.tokenIn,
      tokenOut: params.swap.tokenOut,
      fee: params.swap.fee,
      recipient: params.swap.recipient,
      amountIn: params.swap.amountInWei,
      amountOutMinimum: 0n,
      value: params.swap.valueWei ?? 0n,
    });

    const bloxchainCall = prepareBloxchainGuardCall({
      target: params.swap.routerAddress,
      value: blockedCalldata.value,
      calldata: blockedCalldata.data,
      gasLimit: params.swap.gasLimit,
    });

    return {
      evaluation,
      quote: null,
      amountOutMinimum: null,
      swapCalldata: {
        ...blockedCalldata,
        to: params.swap.routerAddress,
      },
      bloxchainCall,
    };
  }

  const fetchQuote = params.quoteFetcher ?? getSepoliaQuote;
  const quote = await fetchQuote({
    tokenIn: params.swap.tokenIn,
    tokenOut: params.swap.tokenOut,
    amountIn: params.swap.amountInWei,
    fee: params.swap.fee,
    rpcUrl: params.rpcUrl,
    publicClient: params.publicClient,
  });

  if (!quote.poolExists) {
    throw new Error(
      `Uniswap V3 pool does not exist on Sepolia for (${params.swap.tokenIn}, ${params.swap.tokenOut}, fee=${params.swap.fee}).`,
    );
  }

  if (quote.amountOut <= 0n) {
    throw new Error(
      `Zero-liquidity Uniswap V3 quote returned 0 output for pool ${quote.poolAddress}.`,
    );
  }

  const effectiveSlippageBps =
    params.swap.slippageBps ?? params.policy.slippageBps;
  const amountOutMinimum = calculateMinAmountOut(
    quote.amountOut,
    effectiveSlippageBps,
  );

  const swapCalldata = buildExactInputSingleCalldata({
    tokenIn: params.swap.tokenIn,
    tokenOut: params.swap.tokenOut,
    fee: params.swap.fee,
    recipient: params.swap.recipient,
    amountIn: params.swap.amountInWei,
    amountOutMinimum,
    value: params.swap.valueWei ?? 0n,
  });

  const bloxchainCall = prepareBloxchainGuardCall({
    target: params.swap.routerAddress,
    value: swapCalldata.value,
    calldata: swapCalldata.data,
    gasLimit: params.swap.gasLimit,
  });

  return {
    evaluation,
    quote,
    amountOutMinimum,
    swapCalldata: {
      ...swapCalldata,
      to: params.swap.routerAddress,
    },
    bloxchainCall,
  };
}

/**
 * Executes the prepared GuardController call on Sepolia when credentials are
 * configured, or returns a structured dry-run outcome otherwise.
 */
export async function executeOrSimulateWithBloxchain(params: {
  prepared: PreparedSwapExecution;
  accountAddress?: Address;
  rpcUrl?: string;
  privateKey?: Hex;
  broadcastBlockedProof?: boolean;
}): Promise<OnChainGuardOutcome> {
  const { prepared, accountAddress, rpcUrl, privateKey, broadcastBlockedProof } =
    params;
  const call = prepared.bloxchainCall;

  if (!call) {
    throw new Error('PreparedSwapExecution is missing bloxchainCall.');
  }

  if (!accountAddress || !privateKey || !rpcUrl) {
    if (prepared.evaluation.decision === 'ALLOW') {
      return {
        mode: 'dry-run',
        accountAddress: null,
        action: 'DRY_RUN_PREPARED',
        note: 'BLOXCHAIN_ACCOUNT_ADDRESS or PRIVATE_KEY not configured; prepared GuardController.executeWithTimeLock payload in dry-run mode.',
      };
    }

    return {
      mode: 'dry-run',
      accountAddress: null,
      action: 'DRY_RUN_BLOCKED',
      note: 'Policy engine blocked swap off-chain; Bloxchain GuardController would also reject unwhitelisted target/selector on-chain (dry-run mode).',
    };
  }

  const account = privateKeyToAccount(privateKey);
  const publicClient = createPublicClient({
    chain: sepolia,
    transport: http(rpcUrl),
  });
  const walletClient = createWalletClient({
    account,
    chain: sepolia,
    transport: http(rpcUrl),
  });

  const guardController = new GuardController(
    publicClient,
    walletClient,
    accountAddress,
    sepolia,
  );

  try {
    const result = await guardController.executeWithTimeLock(
      call.target,
      call.value,
      call.functionSelector,
      call.params,
      call.gasLimit,
      call.operationType,
      { from: account.address, gas: 5_000_000n },
    );

    const receipt = await result.wait();
    if (receipt.status !== 'success') {
      throw new Error(`Transaction ${result.hash} reverted on-chain.`);
    }

    const etherscanUrl = `https://sepolia.etherscan.io/tx/${result.hash}`;

    if (prepared.evaluation.decision === 'ALLOW') {
      return {
        mode: 'live',
        accountAddress,
        action: 'EXECUTED_TIMELOCK_REQUEST',
        txHash: result.hash,
        blockNumber: receipt.blockNumber.toString(),
        gasUsed: receipt.gasUsed.toString(),
        etherscanUrl,
        note: 'Submitted and confirmed allowed swap request to Bloxchain GuardController.executeWithTimeLock on Sepolia.',
      };
    }

    return {
      mode: 'live',
      accountAddress,
      action: 'EXECUTED_TIMELOCK_REQUEST',
      txHash: result.hash,
      blockNumber: receipt.blockNumber.toString(),
      gasUsed: receipt.gasUsed.toString(),
      etherscanUrl,
      note: 'Warning: blocked swap request was not rejected at submission time.',
    };
  } catch (error: unknown) {
    const explained = explainError(error);
    const revertReason = explained.message.startsWith(`${explained.errorName}:`)
      ? explained.message
      : `${explained.errorName}: ${explained.message}`;
    if (prepared.evaluation.decision === 'BLOCK') {
      let broadcastFallbackDetail = '';
      if (broadcastBlockedProof) {
        try {
          const revertedTx = await guardController.executeWithTimeLock(
            call.target,
            call.value,
            call.functionSelector,
            call.params,
            call.gasLimit,
            call.operationType,
            { from: account.address, gas: 500_000n, simulationMode: 'skip' },
          );
          const revertedReceipt = await revertedTx.wait();
          if (revertedReceipt.status === 'reverted') {
            return {
              mode: 'live',
              accountAddress,
              action: 'REJECTED_ON_CHAIN',
              txHash: revertedTx.hash,
              blockNumber: revertedReceipt.blockNumber.toString(),
              gasUsed: revertedReceipt.gasUsed.toString(),
              etherscanUrl: `https://sepolia.etherscan.io/tx/${revertedTx.hash}`,
              revertReason,
              note: 'Bloxchain GuardController rejected the unauthorized/unwhitelisted execution on-chain (verified reverted Sepolia tx).',
            };
          }
          broadcastFallbackDetail = ` (unexpected broadcast status=${revertedReceipt.status})`;
        } catch (broadcastError: unknown) {
          const broadcastMsg =
            broadcastError instanceof Error
              ? broadcastError.message
              : String(broadcastError);
          broadcastFallbackDetail = ` (RPC declined reverted tx broadcast: ${broadcastMsg.slice(0, 120)})`;
        }
      }

      return {
        mode: 'live',
        accountAddress,
        action: 'REJECTED_ON_CHAIN',
        revertReason,
        note: `Bloxchain GuardController rejected the unauthorized/unwhitelisted execution on-chain as expected.${broadcastFallbackDetail}`,
      };
    }

    return {
      mode: 'live',
      accountAddress,
      action: 'REJECTED_ON_CHAIN',
      revertReason,
      note: 'Allowed swap failed on-chain GuardController submission.',
    };
  }
}
