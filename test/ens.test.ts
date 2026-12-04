import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseEnsPolicyRecords } from '../src/core/ens.js';

describe('parseEnsPolicyRecords', () => {
  it('parses complete valid policy records without fallbacks', () => {
    const parsed = parseEnsPolicyRecords({
      maxSwapWei: '100000000000000000',
      slippageBps: '50',
      allowedRouter: '0x3bfa4769fb09eefc5a80d6e87c3b9c650f7ae48e',
      description: 'PolicyGuard Sepolia autonomous rebalance agent',
    });

    assert.equal(parsed.isComplete, true);
    assert.deepEqual(parsed.missingRecords, []);
    assert.deepEqual(parsed.validationErrors, []);
    assert.equal(parsed.maxSwapWei, 100_000_000_000_000_000n);
    assert.equal(parsed.slippageBps, 50);
    assert.equal(
      parsed.allowedRouter,
      '0x3bFA4769FB09eefC5a80d6E87c3B9C650f7Ae48E',
    );
    assert.equal(
      parsed.description,
      'PolicyGuard Sepolia autonomous rebalance agent',
    );
  });

  it('reports missing or whitespace-only records explicitly with zero hardcoded fallbacks', () => {
    const parsed = parseEnsPolicyRecords({
      maxSwapWei: null,
      slippageBps: '   ',
      allowedRouter: null,
      description: '',
    });

    assert.equal(parsed.isComplete, false);
    assert.deepEqual(parsed.missingRecords, [
      'policyguard.max_swap_wei',
      'policyguard.slippage_bps',
      'policyguard.allowed_router',
      'description',
    ]);
    assert.deepEqual(parsed.validationErrors, []);
    assert.equal(parsed.maxSwapWei, null);
    assert.equal(parsed.slippageBps, null);
    assert.equal(parsed.allowedRouter, null);
    assert.equal(parsed.description, null);
  });

  it('flags invalid max_swap_wei, slippage_bps, and allowed_router values', () => {
    const parsed = parseEnsPolicyRecords({
      maxSwapWei: '0',
      slippageBps: '10001',
      allowedRouter: 'not-an-address',
      description: 'Valid description',
    });

    assert.equal(parsed.isComplete, false);
    assert.deepEqual(parsed.missingRecords, []);
    assert.equal(parsed.validationErrors.length, 3);
    assert.equal(parsed.maxSwapWei, null);
    assert.equal(parsed.slippageBps, null);
    assert.equal(parsed.allowedRouter, null);
    assert.equal(parsed.description, 'Valid description');
  });

  it('rejects non-integer or negative numeric strings', () => {
    const parsed = parseEnsPolicyRecords({
      maxSwapWei: '1.5e18',
      slippageBps: '-10',
      allowedRouter: '0x3bFA4769FB09eefC5a80d6E87c3B9C650f7Ae48E',
      description: 'Agent',
    });

    assert.equal(parsed.isComplete, false);
    assert.equal(parsed.validationErrors.length, 2);
    assert.equal(parsed.maxSwapWei, null);
    assert.equal(parsed.slippageBps, null);
  });

  it('accepts mixed-case valid EVM addresses and canonicalizes to EIP-55 checksum', () => {
    const parsed = parseEnsPolicyRecords({
      maxSwapWei: '10000000000000000',
      slippageBps: '100',
      allowedRouter: '0x3bFA4769FB09eefC5a80d6e87c3B9C650f7Ae48E',
      description: 'PolicyGuard Agent',
    });

    assert.equal(parsed.isComplete, true);
    assert.deepEqual(parsed.validationErrors, []);
    assert.equal(
      parsed.allowedRouter,
      '0x3bFA4769FB09eefC5a80d6E87c3B9C650f7Ae48E',
    );
  });
});
