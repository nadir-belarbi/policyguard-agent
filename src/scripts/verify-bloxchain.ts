import 'dotenv/config';
import { type Hex } from 'viem';
import { inspectGovernedAccount } from '../core/bloxchain.js';
import {
  createVerifiedSepoliaClient,
  requireEnv,
  validateHexAddress,
  validatePrivateKey,
} from '../core/env.js';

async function main(): Promise<void> {
  const allowPublicFallback = process.env.ALLOW_PUBLIC_SEPOLIA_FALLBACK === '1';
  const required = allowPublicFallback
    ? (['BLOXCHAIN_ACCOUNT_ADDRESS'] as const)
    : (['SEPOLIA_RPC_URL', 'BLOXCHAIN_ACCOUNT_ADDRESS'] as const);
  const env = requireEnv(required);
  if (!env.ok) {
    console.error(
      `[verify:bloxchain] Missing required environment variables: ${env.missing.join(', ')}`,
    );
    console.error(
      '[verify:bloxchain] Copy .env.example to .env and populate the missing values.',
    );
    process.exitCode = 1;
    return;
  }

  let accountAddress;
  let privateKey: Hex | undefined;
  try {
    accountAddress = validateHexAddress(
      'BLOXCHAIN_ACCOUNT_ADDRESS',
      env.values.BLOXCHAIN_ACCOUNT_ADDRESS,
    );
    const rawKey = process.env.PRIVATE_KEY?.trim();
    if (rawKey && !/^(0x)?0{64}$/.test(rawKey)) {
      privateKey = validatePrivateKey(rawKey);
    }
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[verify:bloxchain] Invalid configuration: ${message}`);
    process.exitCode = 1;
    return;
  }

  const { client: publicClient, rpcUrl } = await createVerifiedSepoliaClient(
    process.env.SEPOLIA_RPC_URL,
    { allowPublicFallback },
  );

  const inspection = await inspectGovernedAccount({
    accountAddress,
    rpcUrl,
    privateKey,
    publicClient,
  });

  console.log(
    JSON.stringify(
      {
        network: 'sepolia',
        chainId: inspection.chainId,
        accountAddress: inspection.accountAddress,
        initialized: inspection.initialized,
        owner: inspection.owner,
        recovery: inspection.recovery,
        broadcasters: inspection.broadcasters,
        timeLockPeriodSec: inspection.timeLockPeriodSec.toString(),
        signerAddress: inspection.signerAddress,
        signerRoleHashes: inspection.signerRoleHashes,
        signerRoles: inspection.signerRoles.map((role) => ({
          roleHash: role.roleHash,
          roleName: role.roleName,
          maxWallets: role.maxWallets.toString(),
          walletCount: role.walletCount.toString(),
          isProtected: role.isProtected,
        })),
        interfaces: {
          secureOwnable: inspection.supportsSecureOwnable,
          runtimeRBAC: inspection.supportsRuntimeRBAC,
          guardController: inspection.supportsGuardController,
        },
      },
      null,
      2,
    ),
  );
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[verify:bloxchain] Verification failed: ${message}`);
  process.exitCode = 1;
});
