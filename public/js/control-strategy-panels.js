'use strict';

/**
 * Control Strategy Diagnostic Panels JavaScript - Phase 5.5-5.9
 *
 * Handles:
 * - 5.5: Order lifecycle intervals
 * - 5.6: Snapshot age display
 * - 5.7: Tripwire verification
 * - 5.8: P&L delta calculation
 * - 5.9: Cycle drill-down
 */

// =============================================================================
// Configuration
// =============================================================================

const REFRESH_INTERVAL = 5000; // 5 seconds
const API_BASE = '/control-strategy/api';

// =============================================================================
// State
// =============================================================================

let currentCycleNumber = null;
let sseConnection = null;

// =============================================================================
// SSE Connection
// =============================================================================

function connectSSE() {
  if (sseConnection) {
    sseConnection.close();
  }

  sseConnection = new EventSource(API_BASE + '/sse');

  sseConnection.addEventListener('connected', function(e) {
    console.log('SSE connected');
  });

  sseConnection.addEventListener('cycle-update', function(e) {
    const data = JSON.parse(e.data);
    refreshAllPanels();
  });

  sseConnection.addEventListener('error', function(e) {
    console.error('SSE error:', e);
    setTimeout(connectSSE, 5000);
  });
}

// =============================================================================
// 5.5 Order Lifecycle Panel
// =============================================================================

async function refreshLifecyclePanel() {
  try {
    const response = await fetch(API_BASE + '/lifecycle');
    const data = await response.json();

    document.getElementById('lifecycle-sample-count').textContent = data.samples + ' samples';

    // Update interval statistics
    if (data.intervals.decisionSubmit.p50 !== null) {
      document.getElementById('decision-submit-p50').textContent = data.intervals.decisionSubmit.p50 + ' ms';
      document.getElementById('decision-submit-p99').textContent = data.intervals.decisionSubmit.p99 + ' ms';
    }

    if (data.intervals.submitAck.p50 !== null) {
      document.getElementById('submit-ack-p50').textContent = data.intervals.submitAck.p50 + ' ms';
      document.getElementById('submit-ack-p99').textContent = data.intervals.submitAck.p99 + ' ms';
    }

    if (data.intervals.ackFill.p50 !== null) {
      document.getElementById('ack-fill-p50').textContent = data.intervals.ackFill.p50 + ' ms';
      document.getElementById('ack-fill-p99').textContent = data.intervals.ackFill.p99 + ' ms';
    }

    // Update slippage summary
    if (data.slippage.avgCents !== null) {
      document.getElementById('avg-slippage-cents').textContent = data.slippage.avgCents + '\u00A2';
    }
    if (data.slippage.avgBps !== null) {
      document.getElementById('avg-slippage-bps').textContent = data.slippage.avgBps + ' bps';
    }
    if (data.totalLatency.p50 !== null) {
      document.getElementById('total-latency-p50').textContent = data.totalLatency.p50 + ' ms';
    }

    // Check for degradation trend
    const p99 = data.intervals.decisionSubmit.p99;
    if (p99 !== null && p99 > 100) {
      const trendEl = document.getElementById('latency-trend');
      trendEl.classList.remove('d-none', 'alert-secondary');
      trendEl.classList.add('alert-warning');
      document.getElementById('latency-trend-text').textContent =
        'Decision\u2192Submit p99 (' + p99 + 'ms) is elevated. MIDAS may be degrading.';
    }

  } catch (err) {
    console.error('Error refreshing lifecycle panel:', err);
  }
}

// =============================================================================
// 5.6 Snapshot Age Panel
// =============================================================================

async function refreshSnapshotAgePanel() {
  try {
    const response = await fetch(API_BASE + '/snapshot-age');
    const data = await response.json();

    document.getElementById('snapshot-sample-count').textContent = data.samples + ' cycles';

    // Update distribution
    if (data.distribution.min !== null) {
      document.getElementById('snapshot-min').textContent = data.distribution.min + ' ms';
      document.getElementById('snapshot-p50').textContent = data.distribution.p50 + ' ms';
      document.getElementById('snapshot-p90').textContent = data.distribution.p90 + ' ms';
      document.getElementById('snapshot-p99').textContent = data.distribution.p99 + ' ms';
      document.getElementById('snapshot-max').textContent = data.distribution.max + ' ms';

      document.getElementById('last-snapshot-age').textContent = data.distribution.p50 + ' ms';
      document.getElementById('p99-snapshot-age').textContent = data.distribution.p99 + ' ms';

      // Update status badges
      updateSnapshotStatus('snapshot-p50-status', data.distribution.p50, 500, 1000);
      updateSnapshotStatus('snapshot-p90-status', data.distribution.p90, 1000, 2000);
      updateSnapshotStatus('snapshot-p99-dist-status', data.distribution.p99, 2000, 3000);
      updateSnapshotStatus('snapshot-max-status', data.distribution.max, 3000, 5000);
    }

    // Update threshold counts
    document.getElementById('cycles-over-1s').textContent = data.overThreshold.over1s;
    document.getElementById('cycles-over-3s').textContent = data.overThreshold.over3s;

    if (data.samples > 0) {
      document.getElementById('cycles-over-1s-pct').textContent =
        ((data.overThreshold.over1s / data.samples) * 100).toFixed(1) + '%';
      document.getElementById('cycles-over-3s-pct').textContent =
        ((data.overThreshold.over3s / data.samples) * 100).toFixed(1) + '%';
    }

    // Update bar chart
    updateSnapshotBars(data.recent);

    // Show alert if stale
    const alertEl = document.getElementById('snapshot-stale-alert');
    if (data.distribution.p99 > 3000) {
      alertEl.classList.remove('d-none');
    } else {
      alertEl.classList.add('d-none');
    }

  } catch (err) {
    console.error('Error refreshing snapshot age panel:', err);
  }
}

function updateSnapshotStatus(elementId, value, warnThreshold, dangerThreshold) {
  const el = document.getElementById(elementId);
  if (!el) return;

  if (value > dangerThreshold) {
    el.className = 'badge badge-danger';
    el.textContent = 'STALE';
  } else if (value > warnThreshold) {
    el.className = 'badge badge-warning';
    el.textContent = 'WARN';
  } else {
    el.className = 'badge badge-success';
    el.textContent = 'OK';
  }
}

function updateSnapshotBars(recent) {
  const container = document.getElementById('snapshot-age-bars');
  if (!container || !recent || recent.length === 0) return;

  const maxAge = Math.max(...recent.map(r => r.age), 1000);
  const bars = recent.map(r => {
    const height = Math.min((r.age / maxAge) * 100, 100);
    let className = 'snapshot-age-bar';
    if (r.age > 3000) className += ' danger';
    else if (r.age > 1000) className += ' warning';

    return `<div class="${className}" style="height: ${height}%"
      title="Cycle #${r.cycle}: ${r.age}ms"></div>`;
  });

  container.innerHTML = bars.join('');
}

// =============================================================================
// 5.7 Tripwire Verification Panel
// =============================================================================

async function refreshTripwirePanel() {
  try {
    const response = await fetch(API_BASE + '/tripwires');
    const data = await response.json();

    // Update session counts
    document.getElementById('tripwires-armed-count').textContent = data.sessionCounts.armed;
    document.getElementById('tripwires-disarmed-count').textContent = data.sessionCounts.disarmed;

    // Check for leak
    const leakAlert = document.getElementById('tripwire-leak-alert');
    if (data.sessionCounts.leak !== 0) {
      leakAlert.classList.remove('d-none');
      document.getElementById('leak-armed').textContent = data.sessionCounts.armed;
      document.getElementById('leak-disarmed').textContent = data.sessionCounts.disarmed;
      document.getElementById('leak-gap').textContent = Math.abs(data.sessionCounts.leak);
    } else {
      leakAlert.classList.add('d-none');
    }

    // Update tripwires table
    const tbody = document.getElementById('tripwire-tbody');
    const emptyRow = document.getElementById('tripwire-empty-row');

    if (data.tripwires.length === 0) {
      emptyRow.classList.remove('d-none');
    } else {
      emptyRow.classList.add('d-none');
      // Would render tripwire rows here
    }

  } catch (err) {
    console.error('Error refreshing tripwire panel:', err);
  }
}

async function verifyTripwires() {
  try {
    const btn = document.getElementById('btn-verify-tripwires');
    btn.disabled = true;
    btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Verifying...';

    const response = await fetch(API_BASE + '/tripwires/verify', { method: 'POST' });
    const data = await response.json();

    document.getElementById('tripwire-last-verified').textContent =
      'Verified ' + new Date(data.timestamp).toLocaleTimeString();

    // Show unprotected alert if any missing
    const unprotectedAlert = document.getElementById('unprotected-position-alert');
    if (data.missing && data.missing.length > 0) {
      unprotectedAlert.classList.remove('d-none');
      document.getElementById('unprotected-detail').textContent =
        data.missing.length + ' tripwire(s) recorded locally but not found at IBKR.';
    } else {
      unprotectedAlert.classList.add('d-none');
    }

  } catch (err) {
    console.error('Error verifying tripwires:', err);
  } finally {
    const btn = document.getElementById('btn-verify-tripwires');
    btn.disabled = false;
    btn.innerHTML = '<i class="fas fa-sync-alt"></i> Verify Now';
  }
}

// =============================================================================
// 5.8 P&L Delta Panel
// =============================================================================

async function refreshPnlDeltaPanel() {
  try {
    const response = await fetch(API_BASE + '/pnl-delta');
    const data = await response.json();

    document.getElementById('pnl-verified-count').textContent = data.verified + ' cycles verified';

    // Update totals
    document.getElementById('expected-pnl').textContent = '$' + (data.totalExpected || '0.00');
    document.getElementById('recorded-pnl').textContent = '$' + (data.totalRecorded || '0.00');
    document.getElementById('total-pnl-delta').textContent = '$' + (data.totalDelta || '0.00');

    // Update delta card styling
    const deltaCard = document.getElementById('delta-card');
    const deltaIcon = document.getElementById('delta-icon');
    const deltaStatus = document.getElementById('delta-status-text');

    if (data.hasDelta) {
      deltaCard.classList.add('has-delta');
      deltaIcon.className = 'fas fa-exclamation-triangle fa-2x text-danger';
      deltaStatus.textContent = 'CALCULATION BUG DETECTED';
      deltaStatus.className = 'small text-danger font-weight-bold';
    } else {
      deltaCard.classList.remove('has-delta');
      deltaIcon.className = 'fas fa-check-circle fa-2x text-success';
      deltaStatus.textContent = 'All calculations match';
      deltaStatus.className = 'small text-muted';
    }

    // Update commission
    document.getElementById('commission-expected').textContent = '$' + (data.commission.expected || '0.00');
    document.getElementById('commission-actual').textContent = '$' + (data.commission.actual || '0.00');
    document.getElementById('commission-delta').textContent = '$' + (data.commission.delta || '0.00');

    // Update provisional/final counts
    document.getElementById('cycles-final-commission').textContent = data.final;
    document.getElementById('cycles-provisional-commission').textContent = data.provisional;

    if (data.verified > 0) {
      document.getElementById('cycles-final-pct').textContent =
        ((data.final / data.verified) * 100).toFixed(0) + '%';
      document.getElementById('cycles-provisional-pct').textContent =
        ((data.provisional / data.verified) * 100).toFixed(0) + '%';
    }

    // Update cycle table
    const tbody = document.getElementById('pnl-comparison-tbody');
    const emptyRow = document.getElementById('pnl-empty-row');

    if (data.cycles.length === 0) {
      emptyRow.classList.remove('d-none');
    } else {
      emptyRow.classList.add('d-none');
      tbody.innerHTML = data.cycles.map(c => `
        <tr>
          <td>#${c.cycle}</td>
          <td class="text-right font-monospace">$${c.entry || '--'}</td>
          <td class="text-right font-monospace">$${c.exit || '--'}</td>
          <td class="text-right">${c.qty || '--'}</td>
          <td class="text-right font-monospace">$${c.commission || '--'}</td>
          <td class="text-right font-monospace">$${c.expected || '--'}</td>
          <td class="text-right font-monospace">$${c.recorded || '--'}</td>
          <td class="text-center">
            <span class="badge ${c.hasDelta ? 'badge-danger' : 'badge-success'}">$${c.delta || '0.00'}</span>
          </td>
        </tr>
      `).join('');
    }

    // Show delta alert
    const alertEl = document.getElementById('pnl-delta-alert');
    if (data.hasDelta) {
      alertEl.classList.remove('d-none');
      document.getElementById('delta-alert-amount').textContent = '$' + data.totalDelta;
    } else {
      alertEl.classList.add('d-none');
    }

  } catch (err) {
    console.error('Error refreshing P&L delta panel:', err);
  }
}

// =============================================================================
// 5.9 Cycle Drill-Down
// =============================================================================

async function openCycleDrilldown(cycleNumber) {
  currentCycleNumber = cycleNumber;

  try {
    const response = await fetch(API_BASE + '/cycle/' + cycleNumber);
    const data = await response.json();

    // Update header
    document.getElementById('drilldown-cycle-number').textContent = '#' + data.cycle.number;
    document.getElementById('drilldown-direction').textContent = data.cycle.direction.toUpperCase();

    const outcomeBadge = document.getElementById('drilldown-outcome');
    outcomeBadge.textContent = data.cycle.outcome;
    outcomeBadge.className = 'badge ' + getOutcomeBadgeClass(data.cycle.outcome);

    // Populate checks tab
    populateChecksTab(data.checks);

    // Populate timeline tab
    populateTimelineTab(data.timeline);

    // Populate reconciliation tab
    populateReconTab(data.reconciliation);

    // Show modal
    $('#cycleDrilldownModal').modal('show');

  } catch (err) {
    console.error('Error loading cycle drilldown:', err);
  }
}

function getOutcomeBadgeClass(outcome) {
  switch (outcome) {
    case 'completed': return 'badge-success';
    case 'stopped_out':
    case 'session_end': return 'badge-warning';
    case 'failed':
    case 'entry_failed':
    case 'timeout':
    case 'interrupted': return 'badge-danger';
    default: return 'badge-secondary';
  }
}

function populateChecksTab(checks) {
  const tbody = document.getElementById('checks-tbody');
  const allChecks = [
    { name: 'entry_filled', desc: 'Entry order filled within timeout' },
    { name: 'position_correct', desc: 'Position quantity matches intended size' },
    { name: 'tripwires_armed', desc: 'Both tripwires armed and live at IBKR' },
    { name: 'slippage_captured', desc: 'All 6 slippage fields captured on entry fill' },
    { name: 'recon_open_clean', desc: 'Reconciliation clean while position open' },
    { name: 'one_entry_only', desc: 'Exactly one entry order per cycle' },
    { name: 'exit_filled', desc: 'Exit order filled, position exactly zero' },
    { name: 'tripwires_disarmed', desc: 'All tripwires disarmed' },
    { name: 'recon_flat_clean', desc: 'Reconciliation clean when flat' },
    { name: 'decision_log_complete', desc: 'Decision log contains complete chain' }
  ];

  tbody.innerHTML = allChecks.map(check => {
    const passed = checks.passed.includes(check.name);
    const failed = checks.failed.find(f => f.name === check.name);

    let icon, result;
    if (passed) {
      icon = '<i class="fas fa-check-circle text-success"></i>';
      result = '<span class="text-success">Pass</span>';
    } else if (failed) {
      icon = '<i class="fas fa-times-circle text-danger"></i>';
      result = `<span class="text-danger">Fail</span><br><small class="text-muted">Expected: ${failed.expected}, Actual: ${failed.actual}</small>`;
    } else {
      icon = '<i class="fas fa-minus-circle text-secondary"></i>';
      result = '<span class="text-secondary">Not run</span>';
    }

    return `
      <tr>
        <td class="text-center">${icon}</td>
        <td class="font-weight-bold">${check.name}</td>
        <td class="small text-muted">${check.desc}</td>
        <td class="small">${result}</td>
      </tr>
    `;
  }).join('');

  document.getElementById('checks-pass-count').textContent =
    checks.passed.length + ' / ' + allChecks.length + ' passed';
}

function populateTimelineTab(timeline) {
  const container = document.getElementById('timeline-container');

  if (!timeline || timeline.length === 0) {
    container.innerHTML = '<div class="text-center text-muted py-3">No timeline data available</div>';
    return;
  }

  container.innerHTML = timeline.map(event => `
    <div class="timeline-event ${event.detail?.includes('error') ? 'error' : ''}">
      <div class="timeline-marker"></div>
      <div class="timeline-content">
        <div class="d-flex justify-content-between">
          <span class="timeline-stage font-weight-bold">${event.stage}</span>
          <span class="timeline-time text-muted small">${formatTimestamp(event.timestamp)}</span>
        </div>
        <div class="timeline-detail small">${event.detail || ''}</div>
        ${event.durationUs ? `<div class="timeline-duration text-muted small">${(event.durationUs / 1000).toFixed(2)}ms</div>` : ''}
      </div>
    </div>
  `).join('');
}

function populateReconTab(recon) {
  const openEl = document.getElementById('recon-open');
  const flatEl = document.getElementById('recon-flat');

  openEl.innerHTML = recon.open
    ? `<pre class="mb-0 small">${JSON.stringify(JSON.parse(recon.open), null, 2)}</pre>`
    : '<div class="text-center text-muted">No data</div>';

  flatEl.innerHTML = recon.flat
    ? `<pre class="mb-0 small">${JSON.stringify(JSON.parse(recon.flat), null, 2)}</pre>`
    : '<div class="text-center text-muted">No data</div>';
}

function formatTimestamp(ts) {
  if (!ts) return '--';
  return new Date(ts).toISOString().substr(11, 12);
}

// =============================================================================
// Refresh All Panels
// =============================================================================

async function refreshAllPanels() {
  await Promise.all([
    refreshLifecyclePanel(),
    refreshSnapshotAgePanel(),
    refreshTripwirePanel(),
    refreshPnlDeltaPanel()
  ]);
}

// =============================================================================
// Initialization
// =============================================================================

document.addEventListener('DOMContentLoaded', function() {
  // Initial load
  refreshAllPanels();

  // Connect SSE
  connectSSE();

  // Periodic refresh
  setInterval(refreshAllPanels, REFRESH_INTERVAL);

  // Verify tripwires button
  const verifyBtn = document.getElementById('btn-verify-tripwires');
  if (verifyBtn) {
    verifyBtn.addEventListener('click', verifyTripwires);
  }

  // Cycle row click handlers (delegated)
  document.addEventListener('click', function(e) {
    const row = e.target.closest('[data-cycle-number]');
    if (row) {
      openCycleDrilldown(parseInt(row.dataset.cycleNumber, 10));
    }
  });

  // Drilldown navigation
  document.getElementById('btn-prev-cycle')?.addEventListener('click', function() {
    if (currentCycleNumber > 1) {
      openCycleDrilldown(currentCycleNumber - 1);
    }
  });

  document.getElementById('btn-next-cycle')?.addEventListener('click', function() {
    openCycleDrilldown(currentCycleNumber + 1);
  });
});

// Export for external use
window.ControlStrategyPanels = {
  refreshAllPanels,
  openCycleDrilldown,
  verifyTripwires
};
