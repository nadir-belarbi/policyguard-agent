import 'dotenv/config';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  BasicFactory,
  GUARD_CONTROLLER_FUNCTION_SELECTORS,
  GUARD_CONTROLLER_OPERATION_TYPES,
  GuardConfigActionType,
  GuardController,
  MetaTransactionSigner,
  type OfficialAddressesFile,
  RUNTIME_RBAC_FUNCTION_SELECTORS,
  RUNTIME_RBAC_OPERATION_TYPES,
  RoleConfigActionType,
  RuntimeRBAC,
  TxAction,
  basicFactorySendGasLimit,
  createBitmapFromActions,
  encodeAddFunctionToRole,
  encodeAddTargetToWhitelist,
  encodeRegisterFunction,
  explainError,
  getOfficialBasicMint,
  guardConfigBatchExecutionParams,
  metaTxDeadlineFor,
  resolveHandlerForSelectors,
  resolveOfficialNetwork,
  roleConfigBatchExecutionParams,
  toContractValue,
} from '@bloxchain/sdk';
import {
  type Address,
  type Hex,
  type PublicClient,
  createWalletClient,
  http,
  keccak256,
  parseEther,
  toBytes,
} from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';
import {
  createVerifiedSepoliaClient,
  requireEnv,
  validatePrivateKey,
} from '../core/env.js';
import { UNISWAP_V3_SEPOLIA_SWAP_ROUTER_02 } from '../core/uniswap.js';

const DEFAULT_RECOVERY_ADDRESS: Address =
  '0xCb334C0909cAd7EBb59C77E2702dc33462ca87F3';
const TIMELOCK_PERIOD_SEC = 86_400n;
const EXACT_INPUT_SINGLE_SIG =
  'exactInputSingle((address,address,uint24,address,uint256,uint256,uint160))';
const EXACT_INPUT_SINGLE_SELECTOR: Hex = '0x04e45aaf';

async function upsertEnvVar(key: string, value: string): Promise<void> {
  const envPath = resolve(process.cwd(), '.env');
  let existing = '';
  try {
    existing = await readFile(envPath, 'utf8');
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT') {
      throw error;
    }
  }
  const lines = existing.length > 0 ? existing.split(/\r?\n/) : [];
  let replaced = false;
  const updatedLines = lines.map((line) => {
    if (line.startsWith(`${key}=`)) {
      replaced = true;
      return `${key}=${value}`;
    }
    return line;
  });
  if (!replaced) {
    updatedLines.push(`${key}=${value}`);
  }
  await writeFile(envPath, updatedLines.join('\n'), 'utf8');
}

async function waitForContractCode(
  client: PublicClient,
  address: Address,
  maxAttempts = 10,
): Promise<void> {
  for (let i = 0; i < maxAttempts; i++) {
    const code = await client.getCode({ address });
    if (code && code !== '0x') {
      return;
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  throw new Error(`Timed out waiting for contract bytecode at ${address}.`);
}

async function main(): Promise<void> {
  const env = requireEnv(['SEPOLIA_RPC_URL', 'PRIVATE_KEY']);
  if (!env.ok) {
    console.error(
      `[setup:bloxchain] Missing required environment variables: ${env.missing.join(', ')}`,
    );
    process.exitCode = 1;
    return;
  }

  let ownerPrivateKey: Hex;
  try {
    ownerPrivateKey = validatePrivateKey(env.values.PRIVATE_KEY);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[setup:bloxchain] Invalid PRIVATE_KEY: ${message}`);
    process.exitCode = 1;
    return;
  }

  let broadcasterPrivateKey: Hex;
  const existingBroadcasterKey = process.env.BROADCASTER_PRIVATE_KEY?.trim();
  if (existingBroadcasterKey && !/^(0x)?0{64}$/.test(existingBroadcasterKey)) {
    broadcasterPrivateKey = validatePrivateKey(existingBroadcasterKey);
  } else {
    broadcasterPrivateKey = generatePrivateKey();
    await upsertEnvVar('BROADCASTER_PRIVATE_KEY', broadcasterPrivateKey);
  }

  const { client: publicClient, rpcUrl } = await createVerifiedSepoliaClient(
    env.values.SEPOLIA_RPC_URL,
  );
  const ownerAccount = privateKeyToAccount(ownerPrivateKey);
  const broadcasterAccount = privateKeyToAccount(broadcasterPrivateKey);

  if (ownerAccount.address.toLowerCase() === broadcasterAccount.address.toLowerCase()) {
    throw new Error('Owner and broadcaster addresses must be distinct.');
  }

  const ownerWalletClient = createWalletClient({
    account: ownerAccount,
    chain: sepolia,
    transport: http(rpcUrl),
  });
  const broadcasterWalletClient = createWalletClient({
    account: broadcasterAccount,
    chain: sepolia,
    transport: http(rpcUrl),
  });

  // Ensure broadcaster has gas to relay GuardController & RuntimeRBAC config batches
  const broadcasterBalance = await publicClient.getBalance({
    address: broadcasterAccount.address,
  });
  if (broadcasterBalance < parseEther('0.01')) {
    console.log(
      `[setup:bloxchain] Funding broadcaster ${broadcasterAccount.address} with 0.015 Sepolia ETH...`,
    );
    const fundHash = await ownerWalletClient.sendTransaction({
      to: broadcasterAccount.address,
      value: parseEther('0.015'),
    });
    await publicClient.waitForTransactionReceipt({ hash: fundHash });
    console.log(`[setup:bloxchain] Broadcaster funded (tx: ${fundHash})`);
  }

  const officialPath = resolve(
    process.cwd(),
    'node_modules/@bloxchain/contracts/official-deployed-addresses.json',
  );
  const officialJson = JSON.parse(
    await readFile(officialPath, 'utf8'),
  ) as OfficialAddressesFile;
  const network = resolveOfficialNetwork(officialJson, sepolia.id);
  const { factory } = getOfficialBasicMint(network);
  const sendGasLimit = basicFactorySendGasLimit(network);

  const guardDefAddr = network.contracts.GuardControllerDefinitions?.address;
  const rbacDefAddr = network.contracts.RuntimeRBACDefinitions?.address;
  if (!guardDefAddr || !rbacDefAddr) {
    throw new Error(
      'Official Sepolia catalog is missing GuardControllerDefinitions or RuntimeRBACDefinitions.',
    );
  }

  let newAccountAddress: Address;
  let mintTxHash: Hex | null = null;
  const existingTarget = process.env.SETUP_EXISTING_ACCOUNT?.trim();

  if (existingTarget && /^0x[0-9a-fA-F]{40}$/.test(existingTarget)) {
    newAccountAddress = existingTarget as Address;
    console.log(
      `[setup:bloxchain] Configuring existing BasicAccount: ${newAccountAddress}`,
    );
  } else {
    console.log(
      `[setup:bloxchain] Minting BasicAccount via BasicFactory (${factory}) with owner=${ownerAccount.address}, broadcaster=${broadcasterAccount.address}...`,
    );
    const basicFactory = new BasicFactory(
      publicClient,
      ownerWalletClient,
      factory,
      sepolia,
      sendGasLimit,
    );
    const recoveryAddress =
      (process.env.RECOVERY_ADDRESS?.trim() as Address | undefined) ||
      DEFAULT_RECOVERY_ADDRESS;
    const mintTx = await basicFactory.cloneBlox(
      {
        initialOwner: ownerAccount.address,
        broadcaster: broadcasterAccount.address,
        recovery: recoveryAddress,
        timeLockPeriodSec: TIMELOCK_PERIOD_SEC,
      },
      { from: ownerAccount.address, simulationMode: 'warn-only' },
    );
    const mintReceipt = await mintTx.wait();
    const cloned = basicFactory.cloneAddressFromReceipt(mintReceipt);
    if (!cloned) {
      throw new Error('Mint succeeded but BloxCloned event address was not found.');
    }
    newAccountAddress = cloned;
    mintTxHash = mintTx.hash;
    console.log(
      `[setup:bloxchain] Minted BasicAccount: ${newAccountAddress} (tx: ${mintTx.hash})`,
    );
    await waitForContractCode(publicClient, newAccountAddress);
  }

  // Broadcaster submits the owner-signed config batches
  const guardController = new GuardController(
    publicClient,
    broadcasterWalletClient,
    newAccountAddress,
    sepolia,
    ownerAccount.address,
  );
  const runtimeRbac = new RuntimeRBAC(
    publicClient,
    broadcasterWalletClient,
    newAccountAddress,
    sepolia,
    ownerAccount.address,
  );
  const metaSigner = new MetaTransactionSigner(
    publicClient,
    ownerWalletClient,
    newAccountAddress,
    sepolia,
  );

  // 1. Register exactInputSingle (0x04e45aaf) & whitelist Uniswap SwapRouter02 (idempotent)
  let isFunctionRegistered = false;
  try {
    await guardController.getFunctionSchema(EXACT_INPUT_SINGLE_SELECTOR);
    isFunctionRegistered = true;
  } catch (error: unknown) {
    const explained = explainError(error);
    if (explained.errorName !== 'ResourceNotFound') {
      throw error;
    }
    isFunctionRegistered = false;
  }

  let isTargetWhitelisted = false;
  if (isFunctionRegistered) {
    const targets = await guardController.getFunctionWhitelistTargets(
      EXACT_INPUT_SINGLE_SELECTOR,
    );
    isTargetWhitelisted = targets.some(
      (t) => t.toLowerCase() === UNISWAP_V3_SEPOLIA_SWAP_ROUTER_02.toLowerCase(),
    );
  }

  const guardActions = [];
  if (!isFunctionRegistered) {
    guardActions.push({
      actionType: GuardConfigActionType.REGISTER_FUNCTION,
      data: encodeRegisterFunction(
        publicClient,
        guardDefAddr as Address,
        EXACT_INPUT_SINGLE_SIG,
        'CONTROLLER_OPERATION',
        [TxAction.EXECUTE_TIME_DELAY_REQUEST],
      ),
    });
  }
  if (!isTargetWhitelisted) {
    guardActions.push({
      actionType: GuardConfigActionType.ADD_TARGET_TO_WHITELIST,
      data: encodeAddTargetToWhitelist(
        publicClient,
        guardDefAddr as Address,
        EXACT_INPUT_SINGLE_SELECTOR,
        UNISWAP_V3_SEPOLIA_SWAP_ROUTER_02,
      ),
    });
  }

  let guardConfigTxHash: Hex | null = null;
  if (guardActions.length > 0) {
    const guardExecParams = guardConfigBatchExecutionParams(
      publicClient,
      guardDefAddr as Address,
      guardActions,
    );
    const guardDeadline = await metaTxDeadlineFor(publicClient, 600n);
    const guardMetaTxParams = await guardController.createMetaTxParams(
      newAccountAddress,
      GUARD_CONTROLLER_FUNCTION_SELECTORS.GUARD_CONFIG_BATCH_META_SELECTOR,
      TxAction.SIGN_META_REQUEST_AND_APPROVE,
      guardDeadline,
      0n,
      ownerAccount.address,
    );
    const signedGuardMetaTx = await metaSigner.createSignedMetaTransactionForNew(
      {
        requester: ownerAccount.address,
        target: newAccountAddress,
        value: 0n,
        gasLimit: 0n,
        operationType: GUARD_CONTROLLER_OPERATION_TYPES.CONTROLLER_CONFIG_BATCH,
        executionSelector:
          GUARD_CONTROLLER_FUNCTION_SELECTORS.GUARD_CONFIG_BATCH_EXECUTE_SELECTOR,
        executionParams: guardExecParams,
      },
      guardMetaTxParams,
      ownerAccount.address,
      ownerPrivateKey,
    );

    console.log('[setup:bloxchain] Submitting GuardController config batch...');
    const guardTx = await guardController.guardConfigBatchRequestAndApprove(
      signedGuardMetaTx,
      { from: broadcasterAccount.address, gas: 15_000_000n },
    );
    await guardController.waitForTransactionAndAssertInner(guardTx);
    guardConfigTxHash = guardTx.hash;
    console.log(`[setup:bloxchain] GuardController configured (tx: ${guardTx.hash})`);
    await new Promise((r) => setTimeout(r, 2000));
  } else {
    console.log(
      '[setup:bloxchain] GuardController already has 0x04e45aaf registered and SwapRouter02 whitelisted.',
    );
  }

  // 2. Grant OWNER_ROLE EXECUTE_TIME_DELAY_REQUEST on 0x04e45aaf (and executeWithTimeLock if needed)
  const ownerRoleHash = keccak256(toBytes('OWNER_ROLE'));
  const existingPerms = (await runtimeRbac.getActiveRolePermissions(
    ownerRoleHash,
    ownerAccount.address,
  )) as Array<{ functionSelector?: string }>;
  const hasSwapPerm = existingPerms.some(
    (p) =>
      p.functionSelector?.toLowerCase() ===
      EXACT_INPUT_SINGLE_SELECTOR.toLowerCase(),
  );
  const hasExecuteWithTimeLock = existingPerms.some(
    (p) =>
      p.functionSelector?.toLowerCase() ===
      GUARD_CONTROLLER_FUNCTION_SELECTORS.EXECUTE_WITH_TIMELOCK_SELECTOR.toLowerCase(),
  );

  const roleActions = [];
  if (!hasSwapPerm) {
    const swapHandler = await resolveHandlerForSelectors(
      guardController,
      EXACT_INPUT_SINGLE_SELECTOR,
    );
    roleActions.push({
      actionType: RoleConfigActionType.ADD_FUNCTION_TO_ROLE,
      data: encodeAddFunctionToRole(
        publicClient,
        rbacDefAddr as Address,
        ownerRoleHash,
        {
          functionSelector: EXACT_INPUT_SINGLE_SELECTOR,
          grantedActionsBitmap: toContractValue(
            createBitmapFromActions([TxAction.EXECUTE_TIME_DELAY_REQUEST]),
          ),
          handlerForSelectors: swapHandler,
        },
      ),
    });
  }
  if (!hasExecuteWithTimeLock) {
    const timelockHandler = await resolveHandlerForSelectors(
      guardController,
      GUARD_CONTROLLER_FUNCTION_SELECTORS.EXECUTE_WITH_TIMELOCK_SELECTOR,
    );
    roleActions.push({
      actionType: RoleConfigActionType.ADD_FUNCTION_TO_ROLE,
      data: encodeAddFunctionToRole(
        publicClient,
        rbacDefAddr as Address,
        ownerRoleHash,
        {
          functionSelector:
            GUARD_CONTROLLER_FUNCTION_SELECTORS.EXECUTE_WITH_TIMELOCK_SELECTOR,
          grantedActionsBitmap: toContractValue(
            createBitmapFromActions([TxAction.EXECUTE_TIME_DELAY_REQUEST]),
          ),
          handlerForSelectors: timelockHandler,
        },
      ),
    });
  }

  let roleConfigTxHash: Hex | null = null;
  if (roleActions.length > 0) {
    const roleExecParams = roleConfigBatchExecutionParams(
      publicClient,
      rbacDefAddr as Address,
      roleActions,
    );
    const roleDeadline = await metaTxDeadlineFor(publicClient, 600n);
    const roleMetaTxParams = await runtimeRbac.createMetaTxParams(
      newAccountAddress,
      RUNTIME_RBAC_FUNCTION_SELECTORS.ROLE_CONFIG_BATCH_META_SELECTOR,
      TxAction.SIGN_META_REQUEST_AND_APPROVE,
      roleDeadline,
      0n,
      ownerAccount.address,
    );
    const signedRoleMetaTx = await metaSigner.createSignedMetaTransactionForNew(
      {
        requester: ownerAccount.address,
        target: newAccountAddress,
        value: 0n,
        gasLimit: 0n,
        operationType: RUNTIME_RBAC_OPERATION_TYPES.ROLE_CONFIG_BATCH,
        executionSelector:
          RUNTIME_RBAC_FUNCTION_SELECTORS.ROLE_CONFIG_BATCH_EXECUTE_SELECTOR,
        executionParams: roleExecParams,
      },
      roleMetaTxParams,
      ownerAccount.address,
      ownerPrivateKey,
    );

    console.log('[setup:bloxchain] Submitting RuntimeRBAC role config batch...');
    const roleTx = await runtimeRbac.roleConfigBatchRequestAndApprove(
      signedRoleMetaTx,
      { from: broadcasterAccount.address, gas: 15_000_000n },
    );
    await runtimeRbac.waitForTransactionAndAssertInner(roleTx);
    roleConfigTxHash = roleTx.hash;
    console.log(`[setup:bloxchain] RuntimeRBAC configured (tx: ${roleTx.hash})`);
  } else {
    console.log(
      '[setup:bloxchain] RuntimeRBAC already has OWNER_ROLE permissions configured.',
    );
  }

  await upsertEnvVar('BLOXCHAIN_ACCOUNT_ADDRESS', newAccountAddress);

  console.log(
    JSON.stringify(
      {
        network: 'sepolia',
        newAccountAddress,
        ownerAddress: ownerAccount.address,
        broadcasterAddress: broadcasterAccount.address,
        accountEtherscanUrl: `https://sepolia.etherscan.io/address/${newAccountAddress}`,
        mintTxHash,
        mintEtherscanUrl: mintTxHash
          ? `https://sepolia.etherscan.io/tx/${mintTxHash}`
          : null,
        guardConfigTxHash,
        guardConfigEtherscanUrl: guardConfigTxHash
          ? `https://sepolia.etherscan.io/tx/${guardConfigTxHash}`
          : null,
        roleConfigTxHash,
        roleConfigEtherscanUrl: roleConfigTxHash
          ? `https://sepolia.etherscan.io/tx/${roleConfigTxHash}`
          : null,
      },
      null,
      2,
    ),
  );
}

main().catch((error: unknown) => {
  const explained = explainError(error);
  console.error(
    `[setup:bloxchain] Failed (${explained.kind} / ${explained.errorName}): ${explained.message}`,
  );
  process.exitCode = 1;
});
