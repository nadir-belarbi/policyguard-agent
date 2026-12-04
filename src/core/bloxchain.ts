import {
  GuardController,
  RuntimeRBAC,
  SecureOwnable,
} from '@bloxchain/sdk';
import {
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
  createPublicClient,
  createWalletClient,
  http,
  zeroAddress,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';

export interface RoleDetail {
  roleHash: Hex;
  roleName: string;
  maxWallets: bigint;
  walletCount: bigint;
  isProtected: boolean;
}

export interface GovernedAccountInspection {
  accountAddress: Address;
  chainId: number;
  initialized: boolean;
  owner: Address;
  recovery: Address;
  broadcasters: Address[];
  timeLockPeriodSec: bigint;
  signerAddress: Address | null;
  signerRoleHashes: Hex[];
  signerRoles: RoleDetail[];
  supportsSecureOwnable: boolean;
  supportsRuntimeRBAC: boolean;
  supportsGuardController: boolean;
}

/**
 * Inspects a Bloxchain governed account on Ethereum Sepolia using
 * SecureOwnable, RuntimeRBAC, and GuardController from @bloxchain/sdk.
 */
export async function inspectGovernedAccount(params: {
  accountAddress: Address;
  rpcUrl: string;
  privateKey?: Hex;
  signerAddress?: Address;
  publicClient?: PublicClient;
}): Promise<GovernedAccountInspection> {
  const publicClient =
    params.publicClient ??
    createPublicClient({
      chain: sepolia,
      transport: http(params.rpcUrl),
    });

  let walletClient: WalletClient | undefined;
  let resolvedSigner: Address | null = params.signerAddress ?? null;

  if (params.privateKey !== undefined) {
    const account = privateKeyToAccount(params.privateKey);
    resolvedSigner = account.address;
    walletClient = createWalletClient({
      account,
      chain: sepolia,
      transport: http(params.rpcUrl),
    });
  }

  const secureOwnable = new SecureOwnable(
    publicClient,
    walletClient,
    params.accountAddress,
    sepolia,
  );
  const runtimeRbac = new RuntimeRBAC(
    publicClient,
    walletClient,
    params.accountAddress,
    sepolia,
  );
  const guardController = new GuardController(
    publicClient,
    walletClient,
    params.accountAddress,
    sepolia,
  );

  const [
    initialized,
    owner,
    recovery,
    broadcasters,
    timeLockPeriodSec,
    supportsSecureOwnable,
    supportsRuntimeRBAC,
    supportsGuardController,
  ] = await Promise.all([
    secureOwnable.initialized(),
    secureOwnable.owner(),
    secureOwnable.getRecovery(),
    secureOwnable.getBroadcasters(),
    secureOwnable.getTimeLockPeriodSec(),
    secureOwnable.supportsSecureOwnableInterface(),
    runtimeRbac.supportsRuntimeRBACInterface(),
    guardController.supportsGuardControllerInterface(),
  ]);

  let signerRoleHashes: Hex[] = [];
  let signerRoles: RoleDetail[] = [];

  if (resolvedSigner !== null && owner.toLowerCase() !== zeroAddress) {
    // Use owner as readAs fallback so role-gated reads succeed even if the queried signer has 0 roles.
    const readAs = owner;
    signerRoleHashes = await runtimeRbac.getWalletRoles(resolvedSigner, readAs);
    signerRoles = await Promise.all(
      signerRoleHashes.map(async (roleHash) => {
        const roleInfo = (await runtimeRbac.getRole(roleHash, readAs)) as
          | {
              roleName: string;
              roleHashReturn: Hex;
              maxWallets: bigint;
              walletCount: bigint;
              isProtected: boolean;
            }
          | [string, Hex, bigint, bigint, boolean];
        if (Array.isArray(roleInfo)) {
          return {
            roleHash: roleInfo[1],
            roleName: roleInfo[0],
            maxWallets: roleInfo[2],
            walletCount: roleInfo[3],
            isProtected: roleInfo[4],
          };
        }
        return {
          roleHash: roleInfo.roleHashReturn,
          roleName: roleInfo.roleName,
          maxWallets: roleInfo.maxWallets,
          walletCount: roleInfo.walletCount,
          isProtected: roleInfo.isProtected,
        };
      }),
    );
  }

  return {
    accountAddress: params.accountAddress,
    chainId: sepolia.id,
    initialized,
    owner,
    recovery,
    broadcasters,
    timeLockPeriodSec,
    signerAddress: resolvedSigner,
    signerRoleHashes,
    signerRoles,
    supportsSecureOwnable,
    supportsRuntimeRBAC,
    supportsGuardController,
  };
}
