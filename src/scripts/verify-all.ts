import 'dotenv/config';
import { spawnSync } from 'node:child_process';
import { zeroAddress } from 'viem';

interface VerificationStep {
  label: string;
  command: string;
  args: string[];
  optionalSkipped?: string;
}

function runCommand(command: string, args: string[]): {
  exitCode: number;
  errorMessage?: string;
} {
  if (process.platform === 'win32') {
    const cmdLine = [command, ...args].join(' ');
    const res = spawnSync('cmd.exe', ['/d', '/s', '/c', cmdLine], {
      stdio: 'inherit',
      env: process.env,
      shell: false,
    });
    return {
      exitCode: res.status ?? 1,
      errorMessage: res.error?.message,
    };
  }

  const res = spawnSync(command, args, {
    stdio: 'inherit',
    env: process.env,
    shell: false,
  });
  return {
    exitCode: res.status ?? 1,
    errorMessage: res.error?.message,
  };
}

function main(): void {
  const bloxAddr = process.env.BLOXCHAIN_ACCOUNT_ADDRESS?.trim();
  const hasBloxchainAddress = Boolean(bloxAddr && bloxAddr !== zeroAddress);

  const steps: VerificationStep[] = [
    {
      label: 'TypeScript Typecheck',
      command: 'npx',
      args: ['tsc', '--noEmit'],
    },
    {
      label: 'Unit & Integration Tests',
      command: 'npm',
      args: ['test'],
    },
    {
      label: 'Sepolia ENS Verification',
      command: 'npm',
      args: ['run', 'verify:ens'],
    },
    {
      label: 'Sepolia Uniswap V3 Verification',
      command: 'npm',
      args: ['run', 'verify:uniswap'],
    },
    hasBloxchainAddress
      ? {
          label: 'Sepolia Bloxchain Account Verification',
          command: 'npm',
          args: ['run', 'verify:bloxchain'],
        }
      : {
          label: 'Sepolia Bloxchain Account Verification',
          command: 'npm',
          args: ['run', 'verify:bloxchain'],
          optionalSkipped: 'BLOXCHAIN_ACCOUNT_ADDRESS not set',
        },
    {
      label: 'PolicyGuard Demo & Audit Report',
      command: 'npm',
      args: ['run', 'demo:policy'],
    },
  ];

  const results: Array<{ label: string; status: string }> = [];

  for (const step of steps) {
    if (step.optionalSkipped) {
      console.log(
        `\n=== [verify:all] ${step.label} (SKIPPED: ${step.optionalSkipped}) ===`,
      );
      results.push({ label: step.label, status: `SKIP (${step.optionalSkipped})` });
      continue;
    }

    console.log(`\n=== [verify:all] ${step.label} ===`);
    const { exitCode, errorMessage } = runCommand(step.command, step.args);
    if (errorMessage) {
      console.error(`[verify:all] Spawn error: ${errorMessage}`);
    }

    if (exitCode !== 0) {
      console.error(
        `\n[verify:all] Failed at "${step.label}" with exit code ${exitCode}.`,
      );
      process.exitCode = exitCode;
      return;
    }

    results.push({ label: step.label, status: 'PASS (0)' });
  }

  console.log('\n=== [verify:all] Summary ===');
  for (const r of results) {
    console.log(`${r.status}: ${r.label}`);
  }
}

main();
