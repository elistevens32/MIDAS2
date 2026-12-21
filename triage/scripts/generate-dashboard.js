#!/usr/bin/env node
'use strict';

/**
 * Dashboard Generator
 *
 * Reads all registry.yaml files and produces dashboard-data.json
 *
 * Usage: node triage/scripts/generate-dashboard.js
 */

const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');

const TRIAGE_DIR = path.join(__dirname, '..');
const OUTPUT_FILE = path.join(TRIAGE_DIR, 'dashboard-data.json');

const MODULES = [
  'connectivity',
  'execution',
  'reconciliation',
  'risk',
  'market-data',
  'strategy',
  'persistence',
  'scheduler',
  'tripwire'
];

function loadRegistry(moduleName) {
  const registryPath = path.join(TRIAGE_DIR, moduleName, 'registry.yaml');

  if (!fs.existsSync(registryPath)) {
    console.warn(`Warning: No registry found for module ${moduleName}`);
    return { module: moduleName, failure_modes: [] };
  }

  const content = fs.readFileSync(registryPath, 'utf8');
  return yaml.load(content);
}

function isBlocked(mode) {
  // Prefer explicit blocked_by field, fall back to notes detection
  if (mode.blocked_by) {
    return true;
  }
  const notes = mode.notes || '';
  return notes.toLowerCase().includes('blocked pending') ||
         notes.toLowerCase().includes('do not proceed');
}

function getBlockedBy(mode) {
  // Return explicit blocked_by value or extract from notes
  if (mode.blocked_by) {
    return mode.blocked_by;
  }
  const notes = mode.notes || '';
  // Extract just the dependency name, not the full explanation
  const match = notes.match(/blocked pending ([^-–—.]+)/i);
  return match ? match[1].trim() : 'unknown';
}

function isSuperseded(mode) {
  return !!mode.superseded_by;
}

function generateDashboard() {
  const data = {
    generated_at: new Date().toISOString(),
    total: 0,
    actionable: 0,
    blocked: 0,
    superseded: 0,
    by_status: {
      planned: 0,
      cataloged: 0,
      response_drafted: 0,
      tested: 0,
      verified: 0
    },
    planned: 0,  // Separate count for entries with no detection
    by_module: {},
    by_tier: {
      0: { total: 0, actionable: 0, verified: 0 },
      1: { total: 0, actionable: 0, verified: 0 },
      2: { total: 0, actionable: 0, verified: 0 },
      3: { total: 0, actionable: 0, verified: 0, oldest_days: 0 }
    },
    blocked_reasons: {},
    orphaned_cause_keys: [],
    headlines: {
      progress: '',
      coverage: '',
      blocked: ''
    }
  };

  const tier3Entries = [];

  for (const moduleName of MODULES) {
    const registry = loadRegistry(moduleName);
    const modes = registry.failure_modes || [];

    const moduleStats = {
      total: modes.length,
      actionable: 0,
      blocked: 0,
      superseded: 0,
      planned: 0,
      cataloged: 0,
      response_drafted: 0,
      tested: 0,
      verified: 0
    };

    for (const mode of modes) {
      data.total++;

      const blocked = isBlocked(mode);
      const superseded = isSuperseded(mode);
      const status = mode.status || 'cataloged';
      const isPlanned = status === 'planned';

      if (superseded) {
        data.superseded++;
        moduleStats.superseded++;
      } else if (isPlanned) {
        // Planned entries have no detection - excluded from actionable
        data.planned++;
        moduleStats.planned++;
      } else if (blocked) {
        data.blocked++;
        moduleStats.blocked++;
        // Track blocked reasons
        const reason = getBlockedBy(mode);
        data.blocked_reasons[reason] = (data.blocked_reasons[reason] || 0) + 1;
      } else {
        data.actionable++;
        moduleStats.actionable++;
      }

      // Count by status (only non-superseded)
      if (!superseded) {
        if (data.by_status.hasOwnProperty(status)) {
          data.by_status[status]++;
          moduleStats[status]++;
        }
      }

      // Count by tier (support 0-3)
      const tier = mode.tier !== undefined ? mode.tier : 1;
      if (data.by_tier[tier]) {
        data.by_tier[tier].total++;
        // Planned and blocked entries are not actionable
        if (!blocked && !superseded && !isPlanned) {
          data.by_tier[tier].actionable++;
        }
        if (status === 'verified') {
          data.by_tier[tier].verified++;
        }

        // Track Tier 3 entries for age calculation
        if (tier === 3 && !superseded) {
          tier3Entries.push(mode);
        }
      }
    }

    data.by_module[moduleName] = moduleStats;
  }

  // Calculate oldest Tier 3 entry age
  if (tier3Entries.length > 0) {
    const now = new Date();
    let oldestDays = 0;
    for (const entry of tier3Entries) {
      if (entry.last_tested) {
        const tested = new Date(entry.last_tested);
        const days = Math.floor((now - tested) / (1000 * 60 * 60 * 24));
        if (days > oldestDays) oldestDays = days;
      }
    }
    data.by_tier[3].oldest_days = oldestDays;
  }

  // Generate headlines
  const verified = data.by_status.verified;
  const actionablePct = data.actionable > 0 ? ((verified / data.actionable) * 100).toFixed(1) : '0.0';
  const totalPct = data.total > 0 ? ((verified / data.total) * 100).toFixed(1) : '0.0';

  data.headlines.progress = `${verified} of ${data.actionable} actionable failure modes verified (${actionablePct}%)`;
  data.headlines.coverage = `${verified} of ${data.total} total failure modes verified (${totalPct}%)`;

  // Summarize blocked reasons
  const blockedReasons = Object.entries(data.blocked_reasons)
    .map(([reason, count]) => `${count} ${reason}`)
    .join(', ');
  data.headlines.blocked = data.blocked > 0 ? `${data.blocked} blocked (${blockedReasons})` : '';

  // Planned entries (no detection exists)
  data.headlines.planned = data.planned > 0 ? `${data.planned} planned (no detection)` : '';

  return data;
}

function main() {
  console.log('Generating triage dashboard data...');

  const data = generateDashboard();

  fs.writeFileSync(OUTPUT_FILE, JSON.stringify(data, null, 2));

  console.log(`\nDashboard data written to ${OUTPUT_FILE}`);

  // Dual headline metrics
  console.log('\n' + '═'.repeat(60));
  console.log(`VERIFIED / ACTIONABLE    ${data.headlines.progress}`);
  console.log(`VERIFIED / TOTAL         ${data.headlines.coverage}`);
  if (data.headlines.blocked) {
    console.log(`BLOCKED                  ${data.headlines.blocked}`);
  }
  if (data.headlines.planned) {
    console.log(`PLANNED                  ${data.headlines.planned}`);
  }
  if (data.superseded > 0) {
    console.log(`SUPERSEDED               ${data.superseded} (historical, excluded from metrics)`);
  }
  console.log('═'.repeat(60));

  console.log('\nBy status:');
  for (const [status, count] of Object.entries(data.by_status)) {
    console.log(`  ${status}: ${count}`);
  }
  console.log('\nBy tier:');
  for (const [tier, stats] of Object.entries(data.by_tier)) {
    let extra = '';
    if (tier === '3' && stats.oldest_days > 0) {
      extra = ` (oldest: ${stats.oldest_days} days)`;
    }
    console.log(`  Tier ${tier}: ${stats.verified}/${stats.actionable} actionable verified${extra}`);
  }
  console.log('\nBy module:');
  for (const [mod, stats] of Object.entries(data.by_module)) {
    const blockedInfo = stats.blocked > 0 ? ` (${stats.blocked} blocked)` : '';
    const plannedInfo = stats.planned > 0 ? ` (${stats.planned} planned)` : '';
    const supersededInfo = stats.superseded > 0 ? ` (${stats.superseded} superseded)` : '';
    console.log(`  ${mod}: ${stats.verified}/${stats.actionable} actionable verified${blockedInfo}${plannedInfo}${supersededInfo}`);
  }
}

main();
