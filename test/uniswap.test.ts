import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { decodeFunctionData } from 'viem';
import {
  SWAP_ROUTER_02_ABI,
  UNISWAP_V3_SEPOLIA_SWAP_ROUTER_02,
  buildExactInputSingleCalldata,
  calculateMinAmountOut,
} from '../src/core/uniswap.js';

describe('calculateMinAmountOut', () => {
  it('computes exact min output for standard bps values', () => {
    assert.equal(calculateMinAmountOut(1_000_000n, 0), 1_000_000n);
    assert.equal(calculateMinAmountOut(1_000_000n, 50), 995_000n);
    assert.equal(calculateMinAmountOut(1_000_000n, 100), 990_000n);
    assert.equal(calculateMinAmountOut(1_000_000n, 10_000), 0n);
  });

  it('floors fractional wei correctly', () => {
    // 999 * 9950 / 10000 = 994.005 -> 994n
    assert.equal(calculateMinAmountOut(999n, 50), 994n);
  });

  it('rejects negative amountOut or invalid slippageBps', () => {
    assert.throws(() => calculateMinAmountOut(-1n, 50));
    assert.throws(() => calculateMinAmountOut(1000n, -1));
    assert.throws(() => calculateMinAmountOut(1000n, 10_001));
    assert.throws(() => calculateMinAmountOut(1000n, 12.5));
  });
});

describe('buildExactInputSingleCalldata', () => {
  it('encodes SwapRouter02 exactInputSingle without deadline field', () => {
    const tokenIn = '0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14';
    const tokenOut = '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238';
    const recipient = '0x1111111111111111111111111111111111111111';
    const amountIn = 1_000_000_000_000_000n;
    const amountOutMinimum = 2_500_000n;

    const encoded = buildExactInputSingleCalldata({
      tokenIn,
      tokenOut,
      fee: 3000,
      recipient,
      amountIn,
      amountOutMinimum,
      value: amountIn,
    });

    assert.equal(encoded.to, UNISWAP_V3_SEPOLIA_SWAP_ROUTER_02);
    assert.equal(encoded.value, amountIn);
    assert.ok(encoded.data.startsWith('0x'));

    const decoded = decodeFunctionData({
      abi: SWAP_ROUTER_02_ABI,
      data: encoded.data,
    });

    assert.equal(decoded.functionName, 'exactInputSingle');
    const [params] = decoded.args;
    assert.equal(params.tokenIn, tokenIn);
    assert.equal(params.tokenOut, tokenOut);
    assert.equal(params.fee, 3000);
    assert.equal(params.recipient, recipient);
    assert.equal(params.amountIn, amountIn);
    assert.equal(params.amountOutMinimum, amountOutMinimum);
    assert.equal(params.sqrtPriceLimitX96, 0n);

    // Ensure SwapRouter02 ABI struct has 7 fields and no `deadline`
    const structFields = SWAP_ROUTER_02_ABI[0].inputs[0].components.map(
      (c) => c.name,
    );
    assert.equal(structFields.length, 7);
    assert.equal(
      (structFields as readonly string[]).includes('deadline'),
      false,
    );
  });
});
