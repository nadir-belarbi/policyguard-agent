import {
  type Address,
  type Hex,
  type PublicClient,
  createPublicClient,
  fallback,
  getAddress,
  http,
  isAddress,
} from 'viem';
import { sepolia } from 'viem/chains';

export const PUBLIC_SEPOLIA_RPC_URLS = [
  'https://sepolia.gateway.tenderly.co',
  'https://ethereum-sepolia-rpc.publicnode.com',
  'https://1rpc.io/sepolia',
] as const;

export const PUBLIC_SEPOLIA_RPC_URL = PUBLIC_SEPOLIA_RPC_URLS[0];

export type EnvCheckResult<K extends string> =
  | { ok: true; values: Record<K, string> }
  | { ok: false; missing: K[] };

/**
 * Validates that all required environment variables are present and non-empty.
 */
export function requireEnv<const K extends readonly string[]>(
  names: K,
  source: NodeJS.ProcessEnv = process.env,
): EnvCheckResult<K[number]> {
  const missing: K[number][] = [];
  const values: Record<string, string> = {};

  for (const name of names) {
    const raw = source[name];
    if (typeof raw !== 'string' || raw.trim().length === 0) {
      missing.push(name);
    } else {
      values[name] = raw.trim();
    }
  }

  if (missing.length > 0) {
    return { ok: false, missing };
  }

  return { ok: true, values: values as Record<K[number], string> };
}

/**
 * Validates an EVM address string without throwing raw stack traces.
 */
export function validateHexAddress(label: string, value: string): Address {
  const trimmed = value.trim();
  if (!isAddress(trimmed, { strict: false })) {
    throw new Error(`${label} must be a valid 20-byte hex EVM address (got "${value}").`);
  }
  return getAddress(trimmed.toLowerCase());
}

/**
 * Validates a 32-byte hex private key without ever echoing its value in errors.
 */
export function validatePrivateKey(value: string): Hex {
  const trimmed = value.trim();
  if (/^(0x)?0{64}$/.test(trimmed)) {
    throw new Error(
      'PRIVATE_KEY cannot be the all-zero placeholder; set a real testnet burner key.',
    );
  }
  if (/^0x[0-9a-fA-F]{64}$/.test(trimmed)) {
    return trimmed as Hex;
  }
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return `0x${trimmed}` as Hex;
  }
  throw new Error(
    'PRIVATE_KEY must be a 64-character hex string (with or without 0x prefix).',
  );
}

/**
 * Ensures the configured RPC endpoint is Ethereum Sepolia (chainId 11155111).
 */
export async function assertSepoliaChain(client: PublicClient): Promise<void> {
  const chainId = await client.getChainId();
  if (chainId !== sepolia.id) {
    throw new Error(
      `SEPOLIA_RPC_URL returned chainId ${chainId}, expected Ethereum Sepolia (${sepolia.id}).`,
    );
  }
}

/**
 * Creates a Sepolia PublicClient and verifies chainId === 11155111.
 * Only falls back to PUBLIC_SEPOLIA_RPC_URL when allowPublicFallback is explicitly true.
 */
export async function createVerifiedSepoliaClient(
  rpcUrl: string | undefined,
  options?: {
    allowPublicFallback?: boolean;
    logger?: (msg: string) => void;
  },
): Promise<{
  client: PublicClient;
  rpcUrl: string;
  usedPublicFallback: boolean;
}> {
  const trimmed = rpcUrl?.trim();
  const log = options?.logger ?? console.warn;

  if (trimmed) {
    const client = createPublicClient({
      chain: sepolia,
      transport: http(trimmed, { timeout: 8_000, retryCount: 0 }),
    });
    try {
      await assertSepoliaChain(client);
      return { client, rpcUrl: trimmed, usedPublicFallback: false };
    } catch (error: unknown) {
      if (!options?.allowPublicFallback) {
        throw error;
      }
      const msg = error instanceof Error ? error.message : String(error);
      log(
        `[sepolia] Primary RPC failed (${msg.slice(0, 140)}); trying public Sepolia fallbacks because ALLOW_PUBLIC_SEPOLIA_FALLBACK=1.`,
      );
    }
  } else if (!options?.allowPublicFallback) {
    throw new Error('SEPOLIA_RPC_URL is missing.');
  } else {
    log(
      '[sepolia] SEPOLIA_RPC_URL missing; trying public Sepolia fallbacks because ALLOW_PUBLIC_SEPOLIA_FALLBACK=1.',
    );
  }

  let lastError: unknown;
  for (const fallbackUrl of PUBLIC_SEPOLIA_RPC_URLS) {
    if (trimmed && fallbackUrl === trimmed) {
      continue;
    }
    const probeClient = createPublicClient({
      chain: sepolia,
      transport: http(fallbackUrl, { timeout: 5_000, retryCount: 0 }),
    });
    try {
      await assertSepoliaChain(probeClient);
      const orderedUrls = [
        fallbackUrl,
        ...PUBLIC_SEPOLIA_RPC_URLS.filter((u) => u !== fallbackUrl),
      ];
      const resilientClient = createPublicClient({
        chain: sepolia,
        transport: fallback(
          orderedUrls.map((u) => http(u, { timeout: 8_000, retryCount: 0 })),
          { retryCount: 0 },
        ),
      });
      return {
        client: resilientClient,
        rpcUrl: fallbackUrl,
        usedPublicFallback: true,
      };
    } catch (error: unknown) {
      lastError = error;
    }
  }

  const lastMsg =
    lastError instanceof Error ? lastError.message : String(lastError);
  throw new Error(
    `All public Sepolia fallback RPCs failed. Last error: ${lastMsg.slice(0, 160)}`,
  );
}
