import {
  type Address,
  type PublicClient,
  createPublicClient,
  getAddress,
  http,
  isAddress,
} from 'viem';
import { sepolia } from 'viem/chains';
import { normalize } from 'viem/ens';

export const POLICYGUARD_TEXT_KEYS = [
  'policyguard.max_swap_wei',
  'policyguard.slippage_bps',
  'policyguard.allowed_router',
  'description',
] as const;

export interface RawEnsPolicyRecords {
  maxSwapWei: string | null;
  slippageBps: string | null;
  allowedRouter: string | null;
  description: string | null;
}

export interface ParsedEnsPolicy {
  maxSwapWei: bigint | null;
  slippageBps: number | null;
  allowedRouter: Address | null;
  description: string | null;
  missingRecords: string[];
  validationErrors: string[];
  isComplete: boolean;
}

export interface EnsResolutionResult {
  ensName: string;
  normalizedName: string;
  resolvedAddress: Address | null;
  rawRecords: RawEnsPolicyRecords;
  policy: ParsedEnsPolicy;
}

function normalizeTextRecord(value: string | null): string | null {
  if (value === null) {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Parses and validates raw ENS text records with zero hardcoded fallbacks.
 * Any missing or invalid record is reported explicitly.
 */
export function parseEnsPolicyRecords(raw: RawEnsPolicyRecords): ParsedEnsPolicy {
  const missingRecords: string[] = [];
  const validationErrors: string[] = [];

  const maxSwapRaw = normalizeTextRecord(raw.maxSwapWei);
  const slippageRaw = normalizeTextRecord(raw.slippageBps);
  const routerRaw = normalizeTextRecord(raw.allowedRouter);
  const descriptionRaw = normalizeTextRecord(raw.description);

  let maxSwapWei: bigint | null = null;
  if (maxSwapRaw === null) {
    missingRecords.push('policyguard.max_swap_wei');
  } else if (!/^\d+$/.test(maxSwapRaw)) {
    validationErrors.push(
      `policyguard.max_swap_wei must be a positive integer string in wei (got "${maxSwapRaw}").`,
    );
  } else {
    const parsed = BigInt(maxSwapRaw);
    if (parsed <= 0n) {
      validationErrors.push('policyguard.max_swap_wei must be greater than 0.');
    } else {
      maxSwapWei = parsed;
    }
  }

  let slippageBps: number | null = null;
  if (slippageRaw === null) {
    missingRecords.push('policyguard.slippage_bps');
  } else if (!/^\d+$/.test(slippageRaw)) {
    validationErrors.push(
      `policyguard.slippage_bps must be an integer between 0 and 10000 (got "${slippageRaw}").`,
    );
  } else {
    const parsed = Number(slippageRaw);
    if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > 10_000) {
      validationErrors.push(
        `policyguard.slippage_bps must be between 0 and 10000 inclusive (got "${slippageRaw}").`,
      );
    } else {
      slippageBps = parsed;
    }
  }

  let allowedRouter: Address | null = null;
  if (routerRaw === null) {
    missingRecords.push('policyguard.allowed_router');
  } else if (!isAddress(routerRaw, { strict: false })) {
    validationErrors.push(
      `policyguard.allowed_router must be a valid EVM address (got "${routerRaw}").`,
    );
  } else {
    allowedRouter = getAddress(routerRaw.toLowerCase());
  }

  let description: string | null = null;
  if (descriptionRaw === null) {
    missingRecords.push('description');
  } else {
    description = descriptionRaw;
  }

  return {
    maxSwapWei,
    slippageBps,
    allowedRouter,
    description,
    missingRecords,
    validationErrors,
    isComplete: missingRecords.length === 0 && validationErrors.length === 0,
  };
}

/**
 * Resolves an ENS name and PolicyGuard text records live on Ethereum Sepolia.
 */
export async function resolveEnsPolicy(params: {
  ensName: string;
  rpcUrl?: string;
  publicClient?: PublicClient;
}): Promise<EnsResolutionResult> {
  const client =
    params.publicClient ??
    createPublicClient({
      chain: sepolia,
      transport: http(params.rpcUrl),
    });

  const normalizedName = normalize(params.ensName.trim());

  const [resolvedAddress, maxSwapWei, slippageBps, allowedRouter, description] =
    await Promise.all([
      client.getEnsAddress({ name: normalizedName }),
      client.getEnsText({ name: normalizedName, key: 'policyguard.max_swap_wei' }),
      client.getEnsText({ name: normalizedName, key: 'policyguard.slippage_bps' }),
      client.getEnsText({ name: normalizedName, key: 'policyguard.allowed_router' }),
      client.getEnsText({ name: normalizedName, key: 'description' }),
    ]);

  const rawRecords: RawEnsPolicyRecords = {
    maxSwapWei,
    slippageBps,
    allowedRouter,
    description,
  };

  return {
    ensName: params.ensName,
    normalizedName,
    resolvedAddress,
    rawRecords,
    policy: parseEnsPolicyRecords(rawRecords),
  };
}
