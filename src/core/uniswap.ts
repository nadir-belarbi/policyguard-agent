import {
  type Address,
  type Hex,
  type PublicClient,
  createPublicClient,
  encodeFunctionData,
  http,
  zeroAddress,
} from 'viem';
import { sepolia } from 'viem/chains';

export const UNISWAP_V3_SEPOLIA_FACTORY: Address =
  '0x0227628f3F023bb0B980b67D528571c95c6DaC1c';
export const UNISWAP_V3_SEPOLIA_QUOTER_V2: Address =
  '0xEd1f6473345F45b75F8179591dd5bA1888cf2FB3';
export const UNISWAP_V3_SEPOLIA_SWAP_ROUTER_02: Address =
  '0x3bFA4769FB09eefC5a80d6E87c3B9C650f7Ae48E';

export const UNISWAP_V3_FACTORY_ABI = [
  {
    type: 'function',
    name: 'getPool',
    stateMutability: 'view',
    inputs: [
      { name: 'tokenA', type: 'address' },
      { name: 'tokenB', type: 'address' },
      { name: 'fee', type: 'uint24' },
    ],
    outputs: [{ name: 'pool', type: 'address' }],
  },
] as const;

export const UNISWAP_V3_QUOTER_V2_ABI = [
  {
    type: 'function',
    name: 'quoteExactInputSingle',
    stateMutability: 'nonpayable',
    inputs: [
      {
        name: 'params',
        type: 'tuple',
        components: [
          { name: 'tokenIn', type: 'address' },
          { name: 'tokenOut', type: 'address' },
          { name: 'amountIn', type: 'uint256' },
          { name: 'fee', type: 'uint24' },
          { name: 'sqrtPriceLimitX96', type: 'uint160' },
        ],
      },
    ],
    outputs: [
      { name: 'amountOut', type: 'uint256' },
      { name: 'sqrtPriceX96After', type: 'uint160' },
      { name: 'initializedTicksCrossed', type: 'uint32' },
      { name: 'gasEstimate', type: 'uint256' },
    ],
  },
] as const;

/**
 * SwapRouter02 exactInputSingle ABI.
 * Note: SwapRouter02 ExactInputSingleParams omits `deadline`.
 */
export const SWAP_ROUTER_02_ABI = [
  {
    type: 'function',
    name: 'exactInputSingle',
    stateMutability: 'payable',
    inputs: [
      {
        name: 'params',
        type: 'tuple',
        components: [
          { name: 'tokenIn', type: 'address' },
          { name: 'tokenOut', type: 'address' },
          { name: 'fee', type: 'uint24' },
          { name: 'recipient', type: 'address' },
          { name: 'amountIn', type: 'uint256' },
          { name: 'amountOutMinimum', type: 'uint256' },
          { name: 'sqrtPriceLimitX96', type: 'uint160' },
        ],
      },
    ],
    outputs: [{ name: 'amountOut', type: 'uint256' }],
  },
] as const;

export type SepoliaQuoteResult =
  | {
      poolExists: false;
      poolAddress: Address;
      tokenIn: Address;
      tokenOut: Address;
      fee: number;
      amountIn: bigint;
    }
  | {
      poolExists: true;
      poolAddress: Address;
      tokenIn: Address;
      tokenOut: Address;
      fee: number;
      amountIn: bigint;
      amountOut: bigint;
      sqrtPriceX96After: bigint;
      initializedTicksCrossed: number;
      gasEstimate: bigint;
    };

export interface ExactInputSingleCalldata {
  to: Address;
  data: Hex;
  value: bigint;
}

/**
 * Computes minimum acceptable output amount given a quoted output and slippage in bps.
 */
export function calculateMinAmountOut(
  amountOut: bigint,
  slippageBps: number,
): bigint {
  if (amountOut < 0n) {
    throw new Error('amountOut must be non-negative.');
  }
  if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > 10_000) {
    throw new Error('slippageBps must be an integer between 0 and 10000.');
  }
  return (amountOut * BigInt(10_000 - slippageBps)) / 10_000n;
}

/**
 * Checks pool existence on Uniswap V3 Factory and quotes exactInputSingle via QuoterV2.
 */
export async function getSepoliaQuote(params: {
  tokenIn: Address;
  tokenOut: Address;
  amountIn: bigint;
  fee: number;
  sqrtPriceLimitX96?: bigint;
  rpcUrl?: string;
  publicClient?: PublicClient;
}): Promise<SepoliaQuoteResult> {
  const client =
    params.publicClient ??
    createPublicClient({
      chain: sepolia,
      transport: http(params.rpcUrl),
    });

  const poolAddress = await client.readContract({
    address: UNISWAP_V3_SEPOLIA_FACTORY,
    abi: UNISWAP_V3_FACTORY_ABI,
    functionName: 'getPool',
    args: [params.tokenIn, params.tokenOut, params.fee],
  });

  if (poolAddress.toLowerCase() === zeroAddress) {
    return {
      poolExists: false,
      poolAddress: zeroAddress,
      tokenIn: params.tokenIn,
      tokenOut: params.tokenOut,
      fee: params.fee,
      amountIn: params.amountIn,
    };
  }

  const { result } = await client.simulateContract({
    address: UNISWAP_V3_SEPOLIA_QUOTER_V2,
    abi: UNISWAP_V3_QUOTER_V2_ABI,
    functionName: 'quoteExactInputSingle',
    args: [
      {
        tokenIn: params.tokenIn,
        tokenOut: params.tokenOut,
        amountIn: params.amountIn,
        fee: params.fee,
        sqrtPriceLimitX96: params.sqrtPriceLimitX96 ?? 0n,
      },
    ],
  });

  const [amountOut, sqrtPriceX96After, initializedTicksCrossed, gasEstimate] =
    result;

  return {
    poolExists: true,
    poolAddress,
    tokenIn: params.tokenIn,
    tokenOut: params.tokenOut,
    fee: params.fee,
    amountIn: params.amountIn,
    amountOut,
    sqrtPriceX96After,
    initializedTicksCrossed,
    gasEstimate,
  };
}

/**
 * Encodes a SwapRouter02 exactInputSingle call without broadcasting a transaction.
 */
export function buildExactInputSingleCalldata(params: {
  tokenIn: Address;
  tokenOut: Address;
  fee: number;
  recipient: Address;
  amountIn: bigint;
  amountOutMinimum: bigint;
  sqrtPriceLimitX96?: bigint;
  value?: bigint;
}): ExactInputSingleCalldata {
  const data = encodeFunctionData({
    abi: SWAP_ROUTER_02_ABI,
    functionName: 'exactInputSingle',
    args: [
      {
        tokenIn: params.tokenIn,
        tokenOut: params.tokenOut,
        fee: params.fee,
        recipient: params.recipient,
        amountIn: params.amountIn,
        amountOutMinimum: params.amountOutMinimum,
        sqrtPriceLimitX96: params.sqrtPriceLimitX96 ?? 0n,
      },
    ],
  });

  return {
    to: UNISWAP_V3_SEPOLIA_SWAP_ROUTER_02,
    data,
    value: params.value ?? 0n,
  };
}
