import 'dotenv/config';
import { resolveEnsPolicy } from '../core/ens.js';
import { createVerifiedSepoliaClient, requireEnv } from '../core/env.js';

const PUBLIC_DEMO_ENS_NAME = 'policyguard-nadir.eth';

async function main(): Promise<void> {
  const allowPublicFallback = process.env.ALLOW_PUBLIC_SEPOLIA_FALLBACK === '1';
  if (!allowPublicFallback) {
    const env = requireEnv(['SEPOLIA_RPC_URL', 'ENS_NAME']);
    if (!env.ok) {
      console.error(
        `[verify:ens] Missing required environment variables: ${env.missing.join(', ')}`,
      );
      console.error(
        '[verify:ens] Copy .env.example to .env and populate the missing values.',
      );
      process.exitCode = 1;
      return;
    }
  }

  const ensName = process.env.ENS_NAME?.trim() || PUBLIC_DEMO_ENS_NAME;
  if (!process.env.ENS_NAME?.trim()) {
    console.warn(
      `[verify:ens] ENS_NAME unset; using ${PUBLIC_DEMO_ENS_NAME} because ALLOW_PUBLIC_SEPOLIA_FALLBACK=1.`,
    );
  }

  const { client: publicClient } = await createVerifiedSepoliaClient(
    process.env.SEPOLIA_RPC_URL,
    { allowPublicFallback },
  );

  const result = await resolveEnsPolicy({
    ensName,
    publicClient,
  });

  console.log(
    JSON.stringify(
      {
        network: 'sepolia',
        ensName: result.ensName,
        normalizedName: result.normalizedName,
        resolvedAddress: result.resolvedAddress,
        rawRecords: result.rawRecords,
        policy: {
          maxSwapWei: result.policy.maxSwapWei?.toString() ?? null,
          slippageBps: result.policy.slippageBps,
          allowedRouter: result.policy.allowedRouter,
          description: result.policy.description,
          isComplete: result.policy.isComplete,
          missingRecords: result.policy.missingRecords,
          validationErrors: result.policy.validationErrors,
        },
      },
      null,
      2,
    ),
  );

  if (!result.policy.isComplete) {
    process.exitCode = 1;
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[verify:ens] Verification failed: ${message}`);
  process.exitCode = 1;
});
