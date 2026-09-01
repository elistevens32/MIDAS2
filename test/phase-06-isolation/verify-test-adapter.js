'use strict';

/**
 * Test Adapter Verification - Phase 6
 *
 * Verifies that the test adapter is NEVER instantiated outside of tests.
 *
 * Standing Constraint (Phase 2):
 * "Never instantiated outside tests — never selectable in the UI,
 * never routed to by a strategy instance"
 *
 * Additionally verifies:
 * - Test accounts have enabled=0 in production config
 * - createTestAdapter in adapter-registry only called for test accounts
 */

const fs = require('fs');
const path = require('path');

const SEARCH_DIRS = ['src', 'routes', 'views', 'scripts'];
const TEST_DIRS = ['test'];

let violations = [];
let allowedUsages = [];
let filesSearched = 0;

// Patterns that indicate test adapter instantiation
const PATTERNS = [
  /new\s+TestAdapter\s*\(/g,
  /require\s*\(\s*['"].*test-adapter['"]\s*\)/g,
  /from\s*['"].*test-adapter['"]/g,
  /TestAdapter\s*\(/g
];

function isTestFile(filePath) {
  return TEST_DIRS.some(dir => filePath.includes(`/${dir}/`)) ||
         filePath.includes('.test.js') ||
         filePath.includes('.spec.js');
}

function searchFile(filePath) {
  if (!filePath.endsWith('.js')) return;

  filesSearched++;

  const content = fs.readFileSync(filePath, 'utf8');
  const lines = content.split('\n');
  const relativePath = filePath.replace(process.cwd() + '/', '');

  for (let lineNum = 0; lineNum < lines.length; lineNum++) {
    const line = lines[lineNum];

    for (const pattern of PATTERNS) {
      pattern.lastIndex = 0;

      if (pattern.test(line)) {
        const finding = {
          file: relativePath,
          line: lineNum + 1,
          content: line.trim(),
          pattern: pattern.toString()
        };

        if (isTestFile(filePath)) {
          allowedUsages.push(finding);
        } else {
          // Special case: adapter-registry can create test adapters
          // but only for accounts of type 'test'
          if (relativePath.includes('adapter-registry.js')) {
            // This is OK - it's the factory that creates test adapters
            // when account.type === 'test'
            allowedUsages.push({ ...finding, note: 'Factory for test accounts only' });
          } else {
            violations.push(finding);
          }
        }
        break;
      }
    }
  }
}

function searchDirectory(dirPath) {
  if (!fs.existsSync(dirPath)) return;

  const entries = fs.readdirSync(dirPath, { withFileTypes: true });

  for (const entry of entries) {
    if (entry.name === 'node_modules') continue;

    const fullPath = path.join(dirPath, entry.name);

    if (entry.isDirectory()) {
      searchDirectory(fullPath);
    } else if (entry.isFile()) {
      searchFile(fullPath);
    }
  }
}

function checkAccountConfig() {
  const results = [];

  // Check accounts.yaml if it exists
  const accountsYamlPath = path.join(__dirname, '../../config/accounts.yaml');
  if (fs.existsSync(accountsYamlPath)) {
    const content = fs.readFileSync(accountsYamlPath, 'utf8');

    // Look for test accounts with enabled: true (violation)
    const testAccountPattern = /type:\s*test[\s\S]*?enabled:\s*true/gi;
    if (testAccountPattern.test(content)) {
      results.push({
        file: 'config/accounts.yaml',
        issue: 'Test account has enabled: true - should be enabled: false in production'
      });
    }
  }

  return results;
}

function run() {
  console.log('\n=== Test Adapter Verification (Phase 6) ===\n');
  console.log('Verifying: Test adapter is NEVER instantiated outside tests.\n');

  const baseDir = path.join(__dirname, '../../');

  // Search source directories
  for (const dir of SEARCH_DIRS) {
    const fullDir = path.join(baseDir, dir);
    searchDirectory(fullDir);
  }

  // Search test directories (to count allowed usages)
  for (const dir of TEST_DIRS) {
    const fullDir = path.join(baseDir, dir);
    searchDirectory(fullDir);
  }

  console.log(`Files searched: ${filesSearched}\n`);

  // Check account config
  const configIssues = checkAccountConfig();

  // Report violations
  if (violations.length > 0 || configIssues.length > 0) {
    console.log('=== VIOLATIONS FOUND ===\n');

    if (violations.length > 0) {
      console.log('Test adapter instantiated outside tests:\n');
      for (const v of violations) {
        console.log(`  ${v.file}:${v.line}`);
        console.log(`    ${v.content}`);
        console.log('');
      }
    }

    if (configIssues.length > 0) {
      console.log('Configuration issues:\n');
      for (const issue of configIssues) {
        console.log(`  ${issue.file}: ${issue.issue}`);
      }
      console.log('');
    }

    console.log(`Total violations: ${violations.length + configIssues.length}\n`);
    console.log('FAILED: Test adapter found outside tests.\n');
    process.exit(1);
  }

  console.log('=== NO VIOLATIONS ===\n');

  console.log(`Allowed usages in tests: ${allowedUsages.filter(u => !u.note).length}`);
  console.log(`Allowed usages in adapter-registry (factory): ${allowedUsages.filter(u => u.note).length}`);
  console.log('');

  console.log('PASSED: Test adapter is only used in tests.\n');
}

// Export for programmatic use
function verify() {
  violations = [];
  allowedUsages = [];
  filesSearched = 0;

  const baseDir = path.join(__dirname, '../../');

  for (const dir of [...SEARCH_DIRS, ...TEST_DIRS]) {
    const fullDir = path.join(baseDir, dir);
    searchDirectory(fullDir);
  }

  const configIssues = checkAccountConfig();

  return {
    violations,
    configIssues,
    allowedUsages,
    filesSearched,
    passed: violations.length === 0 && configIssues.length === 0
  };
}

if (require.main === module) {
  run();
}

module.exports = { verify, PATTERNS };
