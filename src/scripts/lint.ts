import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';

interface LintRule {
  id: string;
  regex: RegExp;
  message: string;
}

const RULES: LintRule[] = [
  {
    id: 'no-explicit-any',
    regex: /(?:^|[^A-Za-z0-9_'"`])(?::\s*any\b|as\s+any\b|<any>)/,
    message: 'Disallowed explicit `any` type.',
  },
  {
    id: 'no-ts-suppress',
    regex: /@ts-(?:ignore|expect-error|nocheck)/,
    message: 'Disallowed TypeScript suppression directive.',
  },
  {
    id: 'no-eslint-disable',
    regex: /eslint-disable/,
    message: 'Disallowed eslint-disable comment.',
  },
  {
    id: 'no-test-skip-only',
    regex: /\b(?:it|describe|test)\.(?:skip|only)\s*\(/,
    message: 'Disallowed .skip() or .only() in test suite.',
  },
  {
    id: 'no-empty-catch',
    regex: /catch(?:\s*\([^)]*\))?\s*\{\s*\}/,
    message: 'Disallowed empty catch block.',
  },
  {
    id: 'no-or-true',
    regex: /\|\|\s*true\b/,
    message: 'Disallowed `|| true` shortcut.',
  },
];

async function collectTsFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectTsFiles(full)));
    } else if (entry.isFile() && entry.name.endsWith('.ts')) {
      files.push(full);
    }
  }
  return files;
}

async function main(): Promise<void> {
  const root = process.cwd();
  const files = [
    ...(await collectTsFiles(join(root, 'src'))),
    ...(await collectTsFiles(join(root, 'test'))),
  ];

  const violations: string[] = [];

  for (const file of files) {
    const rel = relative(root, file).replace(/\\/g, '/');
    if (rel === 'src/scripts/lint.ts') {
      continue;
    }
    const content = await readFile(file, 'utf8');
    const lines = content.split(/\r?\n/);

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i] ?? '';
      const trimmed = line.trim();
      if (trimmed.startsWith('*') || trimmed.startsWith('//')) {
        continue;
      }
      for (const rule of RULES) {
        if (rule.regex.test(line)) {
          violations.push(`${rel}:${i + 1} [${rule.id}] ${rule.message}`);
        }
      }
    }

    const multilineEmptyCatchRegex =
      /\bcatch(?:\s*\([^)]*\))?\s*\{(?:\s|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*\}/g;
    for (const match of content.matchAll(multilineEmptyCatchRegex)) {
      const index = match.index ?? 0;
      const lineNumber = content.slice(0, index).split(/\r?\n/).length;
      violations.push(
        `${rel}:${lineNumber} [no-empty-catch] Disallowed empty or comment-only catch block.`,
      );
    }
  }

  if (violations.length > 0) {
    console.error(`[lint] Found ${violations.length} violation(s):`);
    for (const v of violations) {
      console.error(`  - ${v}`);
    }
    process.exitCode = 1;
    return;
  }

  console.log(`[lint] PASS: ${files.length} TypeScript files checked, 0 violations.`);
}

main().catch((error: unknown) => {
  const msg = error instanceof Error ? error.message : String(error);
  console.error(`[lint] Failed: ${msg}`);
  process.exitCode = 1;
});
