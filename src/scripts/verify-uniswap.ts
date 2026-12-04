import 'dotenv/config';
import { type Address } from 'viem';
import { createVerifiedSepoliaClient, requireEnv } from '../core/env.js';
import {
  UNISWAP_V3_SEPOLIA_FACTORY,
  UNISWAP_V3_SEPOLIA_QUOTER_V2,
  UNISWAP_V3_SEPOLIA_SWAP_ROUTER_02,
  buildExactInputSingleCalldata,
  calculateMinAmountOut,
  getSepoliaQuote,
} from '../core/uniswap.js';

// Official Sepolia WETH & USDC test tokens
const SEPOLIA_WETH: Address = '0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14';
const SEPOLIA_USDC: Address = '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238';
const DEFAULT_FEE_TIER = 3000;
const DEFAULT_AMOUNT_IN_WEI = 1_000_000_000_000_000n; // 0.001 WETH
const DEFAULT_SLIPPAGE_BPS = 50; // 0.50%
const DEFAULT_RECIPIENT: Address = '0x000000000000000000000000000000000000dEaD';

async function main(): Promise<void> {
  const allowPublicFallback = process.env.ALLOW_PUBLIC_SEPOLIA_FALLBACK === '1';
  if (!allowPublicFallback) {
    const env = requireEnv(['SEPOLIA_RPC_URL']);
    if (!env.ok) {
      console.error(
        `[verify:uniswap] Missing required environment variables: ${env.missing.join(', ')}`,
      );
      console.error(
        '[verify:uniswap] Copy .env.example to .env and populate SEPOLIA_RPC_URL.',
      );
      process.exitCode = 1;
      return;
    }
  }

  const { client: publicClient } = await createVerifiedSepoliaClient(
    process.env.SEPOLIA_RPC_URL,
    { allowPublicFallback },
  );

  const quote = await getSepoliaQuote({
    tokenIn: SEPOLIA_WETH,
    tokenOut: SEPOLIA_USDC,
    amountIn: DEFAULT_AMOUNT_IN_WEI,
    fee: DEFAULT_FEE_TIER,
    publicClient,
  });

  if (!quote.poolExists) {
    console.log(
      JSON.stringify(
        {
          network: 'sepolia',
          contracts: {
            factory: UNISWAP_V3_SEPOLIA_FACTORY,
            quoterV2: UNISWAP_V3_SEPOLIA_QUOTER_V2,
            swapRouter02: UNISWAP_V3_SEPOLIA_SWAP_ROUTER_02,
          },
          poolExists: false,
          poolAddress: quote.poolAddress,
          tokenIn: quote.tokenIn,
          tokenOut: quote.tokenOut,
          fee: quote.fee,
        },
        null,
        2,
      ),
    );
    process.exitCode = 1;
    return;
  }

  const amountOutMinimum = calculateMinAmountOut(
    quote.amountOut,
    DEFAULT_SLIPPAGE_BPS,
  );
  const calldata = buildExactInputSingleCalldata({
    tokenIn: quote.tokenIn,
    tokenOut: quote.tokenOut,
    fee: quote.fee,
    recipient: DEFAULT_RECIPIENT,
    amountIn: quote.amountIn,
    amountOutMinimum,
  });

  console.log(
    JSON.stringify(
      {
        network: 'sepolia',
        contracts: {
          factory: UNISWAP_V3_SEPOLIA_FACTORY,
          quoterV2: UNISWAP_V3_SEPOLIA_QUOTER_V2,
          swapRouter02: UNISWAP_V3_SEPOLIA_SWAP_ROUTER_02,
        },
        quote: {
          poolExists: true,
          poolAddress: quote.poolAddress,
          tokenIn: quote.tokenIn,
          tokenOut: quote.tokenOut,
          fee: quote.fee,
          amountIn: quote.amountIn.toString(),
          amountOut: quote.amountOut.toString(),
          slippageBps: DEFAULT_SLIPPAGE_BPS,
          amountOutMinimum: amountOutMinimum.toString(),
          sqrtPriceX96After: quote.sqrtPriceX96After.toString(),
          initializedTicksCrossed: quote.initializedTicksCrossed,
          gasEstimate: quote.gasEstimate.toString(),
        },
        encodedCall: {
          to: calldata.to,
          value: calldata.value.toString(),
          dataLengthBytes: (calldata.data.length - 2) / 2,
          dataPrefix: calldata.data.slice(0, 10),
          data: calldata.data,
        },
      },
      null,
      2,
    ),
  );
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[verify:uniswap] Verification failed: ${message}`);
  process.exitCode = 1;
});
