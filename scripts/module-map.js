#!/usr/bin/env node
'use strict';

/**
 * Module map: which files under src/ are reachable from app.js.
 *
 *   node scripts/module-map.js            # summary + unreachable list
 *   node scripts/module-map.js --all      # also list reachable modules
 *   node scripts/module-map.js --json     # machine-readable output
 *
 * The scan (same as the 2026-12-22 baseline in docs/HOOKUP_PLAN_V2.md):
 *   1. Start at app.js and follow every require() whose argument is a
 *      relative string literal ('./x', '../x'), transitively.
 *   2. Modules loaded by name are added as extra roots when their loader is
 *      reachable: src/strategies/*.js (src/assay/strategy-loader.js) and
 *      rules/*.js (src/rules/loader.js).
 * Only files under src/ are counted; app.js, routes/ and rules/ are walked
 * but not counted. The headline count uses the plan's unit, a module is
 * src/<area>/<name>.js (156 on 2026-12-22); nested files such as
 * src/scheduler/handlers/*.js are counted separately.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const ENTRY = path.join(ROOT, 'app.js');
const SRC = path.join(ROOT, 'src');

// loader module (relative to ROOT) -> directory whose *.js files it loads by name
const NAMED_LOADERS = [
  { loader: 'src/assay/strategy-loader.js', dir: 'src/strategies' },
  { loader: 'src/rules/loader.js', dir: 'rules' },
];

const REQUIRE_RE = /require\(\s*(['"`])(\.{1,2}\/[^'"`$]+)\1\s*\)/g;

function stripComments(src) {
  // Good enough for require() scanning: drop block and line comments.
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
}

function resolveFile(fromFile, spec) {
  const base = path.resolve(path.dirname(fromFile), spec);
  const candidates = [base, `${base}.js`, `${base}.json`, path.join(base, 'index.js')];
  for (const c of candidates) {
    try {
      if (fs.statSync(c).isFile()) return c;
    } catch (_) { /* not found */ }
  }
  return null;
}

function requiresOf(file) {
  if (!file.endsWith('.js')) return [];
  const src = stripComments(fs.readFileSync(file, 'utf8'));
  const out = [];
  let m;
  REQUIRE_RE.lastIndex = 0;
  while ((m = REQUIRE_RE.exec(src)) !== null) {
    const resolved = resolveFile(file, m[2]);
    if (resolved) out.push(resolved);
  }
  return out;
}

function listJs(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listJs(full));
    else if (entry.name.endsWith('.js')) out.push(full);
  }
  return out.sort();
}

function scan({ root = ROOT, entry = ENTRY } = {}) {
  const seen = new Set();
  const queue = [entry];
  const loadersDone = new Set();

  const walk = () => {
    while (queue.length) {
      const f = queue.pop();
      if (seen.has(f)) continue;
      seen.add(f);
      for (const r of requiresOf(f)) if (!seen.has(r)) queue.push(r);
    }
  };

  walk();
  // Named loaders may become reachable only through another named root, so loop.
  let changed = true;
  while (changed) {
    changed = false;
    for (const { loader, dir } of NAMED_LOADERS) {
      const loaderPath = path.join(root, loader);
      if (loadersDone.has(loader) || !seen.has(loaderPath)) continue;
      loadersDone.add(loader);
      for (const f of listJs(path.join(root, dir))) {
        if (path.basename(f).startsWith('_')) continue;
        queue.push(f);
      }
      walk();
      changed = true;
    }
  }

  const srcDir = path.join(root, 'src');
  const all = listJs(srcDir).map(f => path.relative(root, f));
  const reachableSet = new Set([...seen].map(f => path.relative(root, f)));
  const reachable = all.filter(f => reachableSet.has(f));
  const unreachable = all.filter(f => !reachableSet.has(f));
  const isModule = f => f.split('/').length === 3; // src/<area>/<name>.js
  const modules = all.filter(isModule);
  return {
    total: all.length,
    reachable,
    unreachable,
    modules: {
      total: modules.length,
      reachable: reachable.filter(isModule).length,
      unreachable: unreachable.filter(isModule).length,
    },
  };
}

/** 'src/core/system-state.js' -> 'core/system-state' (the naming used in the plan) */
function moduleName(rel) {
  return rel.replace(/^src\//, '').replace(/\.js$/, '');
}

module.exports = { scan, moduleName };

if (require.main === module) {
  const args = process.argv.slice(2);
  const result = scan();
  if (args.includes('--json')) {
    process.stdout.write(JSON.stringify({
      modules: result.modules,
      total: result.total,
      reachableCount: result.reachable.length,
      unreachableCount: result.unreachable.length,
      reachable: result.reachable.map(moduleName),
      unreachable: result.unreachable.map(moduleName),
    }, null, 2) + '\n');
  } else {
    console.log(`Modules reachable from app.js: ${result.modules.reachable} / ${result.modules.total}` +
      `  (all files incl. nested: ${result.reachable.length} / ${result.total})`);
    if (args.includes('--all')) {
      console.log('\nReachable:');
      for (const f of result.reachable) console.log(`  ${moduleName(f)}`);
    }
    console.log(`\nNot reachable (${result.unreachable.length}):`);
    for (const f of result.unreachable) console.log(`  ${moduleName(f)}`);
  }
}
