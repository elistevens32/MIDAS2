'use strict';

/**
 * Account-Type Conditional Search - Phase 6
 *
 * Standing Constraint 28:
 * "No module branches on account type. Account-aware components are instantiated
 * per account with an injected context. A conditional on paper-versus-live
 * inside shared logic is a defect."
 *
 * This script searches for any conditionals on account type in shared modules.
 * A finding here indicates a violation of the isolation property.
 */

const fs = require('fs');
const path = require('path');

// Directories to search
const SEARCH_DIRS = [
  'src/core',
  'src/risk',
  'src/safety',
  'src/orders',
  'src/pipeline',
  'src/assay',
  'src/analytics',
  'src/logging'
];

// Directories to exclude (tests, configs, etc.)
const EXCLUDE_DIRS = [
  'test',
  'node_modules',
  'config'
];

// Patterns that indicate account-type conditionals
const PATTERNS = [
  // Direct type checks
  /if\s*\(\s*.*(?:isPaper|isLive|accountType\s*===?\s*['"](?:paper|live)['"])/gi,
  /if\s*\(\s*.*\.type\s*===?\s*['"](?:paper|live)['"]/gi,
  /accountType\s*===?\s*['"](?:paper|live)['"]/gi,
  /\.type\s*===?\s*['"]paper['"]/gi,
  /\.type\s*===?\s*['"]live['"]/gi,

  // Ternary with account type
  /accountType\s*===?\s*['"]paper['"].*\?/gi,
  /accountType\s*===?\s*['"]live['"].*\?/gi,

  // Switch on account type
  /switch\s*\(\s*.*accountType\s*\)/gi,
  /case\s*['"]paper['"]\s*:/gi,
  /case\s*['"]live['"]\s*:/gi,

  // Function that branches on isPaper/isLive
  /isPaper\s*\(\s*\)/gi,
  /isLive\s*\(\s*\)/gi
];

// Allowed patterns (in specific contexts)
const ALLOWED_PATTERNS = [
  // Test files
  /\.test\.js$/,
  // Config validation
  /schema/,
  // Account registry (needs to know types for validation)
  /account-registry\.js$/,
  // Adapter registry (needs to route by type)
  /adapter-registry\.js$/,
  // Live guard (its job is to check type)
  /live-guard\.js$/,
  // Clock module (uses 'live' for clock mode, not account type)
  /clock\.js$/
];

let violations = [];
let filesSearched = 0;
let allowedFindings = [];

function isExcluded(filePath) {
  return EXCLUDE_DIRS.some(dir => filePath.includes(`/${dir}/`));
}

function isAllowedContext(filePath) {
  return ALLOWED_PATTERNS.some(pattern => {
    if (pattern instanceof RegExp) {
      return pattern.test(filePath);
    }
    return filePath.includes(pattern);
  });
}

function searchFile(filePath) {
  if (!filePath.endsWith('.js')) return;
  if (isExcluded(filePath)) return;

  filesSearched++;

  const content = fs.readFileSync(filePath, 'utf8');
  const lines = content.split('\n');
  const relativePath = filePath.replace(process.cwd() + '/', '');

  for (let lineNum = 0; lineNum < lines.length; lineNum++) {
    const line = lines[lineNum];

    for (const pattern of PATTERNS) {
      // Reset regex state
      pattern.lastIndex = 0;

      if (pattern.test(line)) {
        const finding = {
          file: relativePath,
          line: lineNum + 1,
          content: line.trim(),
          pattern: pattern.toString()
        };

        if (isAllowedContext(filePath)) {
          allowedFindings.push(finding);
        } else {
          violations.push(finding);
        }
        break; // Only report once per line
      }
    }
  }
}

function searchDirectory(dirPath) {
  if (!fs.existsSync(dirPath)) return;

  const entries = fs.readdirSync(dirPath, { withFileTypes: true });

  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);

    if (entry.isDirectory()) {
      searchDirectory(fullPath);
    } else if (entry.isFile()) {
      searchFile(fullPath);
    }
  }
}

function run() {
  console.log('\n=== Account-Type Conditional Search (Phase 6) ===\n');
  console.log('Standing Constraint 28: No module branches on account type.\n');

  const baseDir = path.join(__dirname, '../../');

  for (const dir of SEARCH_DIRS) {
    const fullDir = path.join(baseDir, dir);
    searchDirectory(fullDir);
  }

  console.log(`Files searched: ${filesSearched}\n`);

  if (violations.length > 0) {
    console.log('=== VIOLATIONS FOUND ===\n');
    console.log('The following account-type conditionals violate Standing Constraint 28:\n');

    for (const v of violations) {
      console.log(`  ${v.file}:${v.line}`);
      console.log(`    ${v.content}`);
      console.log('');
    }

    console.log(`Total violations: ${violations.length}\n`);
    console.log('FAILED: Account-type conditionals found in shared modules.\n');
    process.exit(1);
  }

  console.log('=== NO VIOLATIONS ===\n');

  if (allowedFindings.length > 0) {
    console.log('Allowed findings (in appropriate contexts):\n');
    for (const f of allowedFindings) {
      console.log(`  ${f.file}:${f.line} (allowed context)`);
    }
    console.log('');
  }

  console.log('PASSED: No account-type conditionals in shared modules.\n');
}

// Also export for programmatic use
function search() {
  violations = [];
  allowedFindings = [];
  filesSearched = 0;

  const baseDir = path.join(__dirname, '../../');

  for (const dir of SEARCH_DIRS) {
    const fullDir = path.join(baseDir, dir);
    searchDirectory(fullDir);
  }

  return {
    violations,
    allowedFindings,
    filesSearched,
    passed: violations.length === 0
  };
}

if (require.main === module) {
  run();
}

module.exports = { search, PATTERNS, ALLOWED_PATTERNS };
