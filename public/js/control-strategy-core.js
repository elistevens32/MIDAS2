/**
 * Control Strategy Diagnostic Page - Core JavaScript (5.1-5.4)
 *
 * Handles:
 * - 5.1: SSE connection and page lifecycle
 * - 5.2: Harness control (start/stop, seed restart)
 * - 5.3: Cycle table population, filtering, row coloring
 * - 5.4: Pipeline funnel with clickable dropouts
 */

'use strict';

window.ControlStrategyCore = (function() {
    // ==========================================================================
    // State
    // ==========================================================================

    let eventSource = null;
    let cycles = [];
    let funnelData = {};
    let harnessState = {
        running: false,
        startedAt: null,
        seed: null,
        cycleNumber: 0,
        phase: 'IDLE',
        direction: null,
        consecutiveFailures: 0
    };

    // Filter state
    let filters = {
        outcome: 'all',      // 'all' | 'failed'
        direction: 'all',    // 'all' | 'long' | 'short' | 'flip'
        instance: 'all'
    };

    // Pipeline stages (20 total)
    const PIPELINE_STAGES = [
        'evaluations',
        'context_built',
        'strategy_evaluated',
        'signal_produced',
        'passed_rules',
        'passed_risk_gate',
        'sized',
        'reserved',
        'intent_translated',
        'order_built',
        'bracket_validated',
        'journalled',
        'submitted',
        'acknowledged',
        'filled',
        'position_updated',
        'tripwires_armed',
        'exit_sequence',
        'tripwires_disarmed',
        'reconciled'
    ];

    // ==========================================================================
    // Initialization
    // ==========================================================================

    function init() {
        console.log('ControlStrategyCore initializing...');

        // Connect SSE
        connectSSE();

        // Load initial data
        loadCycles();
        loadFunnel();
        loadHarnessStatus();

        // Set up filter event handlers
        setupFilters();

        // Set up cycle row click handlers
        setupCycleRowHandlers();

        // Set up funnel click handlers
        setupFunnelHandlers();

        // Start uptime timer
        setInterval(updateUptime, 1000);

        console.log('ControlStrategyCore initialized');
    }

    // ==========================================================================
    // 5.1 SSE Connection
    // ==========================================================================

    function connectSSE() {
        const indicator = document.getElementById('sse-indicator');
        const status = document.getElementById('sse-status');

        if (indicator) indicator.className = 'sse-indicator connecting';
        if (status) status.textContent = 'Connecting...';

        eventSource = new EventSource('/control-strategy/api/sse');

        eventSource.onopen = function() {
            if (indicator) indicator.className = 'sse-indicator connected';
            if (status) status.textContent = 'Connected';
        };

        eventSource.onerror = function() {
            if (indicator) indicator.className = 'sse-indicator disconnected';
            if (status) status.textContent = 'Disconnected';
            // Reconnect after 5 seconds
            setTimeout(connectSSE, 5000);
        };

        // Handle cycle updates
        eventSource.addEventListener('cycle', function(e) {
            const cycle = JSON.parse(e.data);
            handleCycleUpdate(cycle);
        });

        // Handle funnel updates
        eventSource.addEventListener('funnel', function(e) {
            const data = JSON.parse(e.data);
            updateFunnel(data);
        });

        // Handle harness status updates
        eventSource.addEventListener('harness', function(e) {
            const data = JSON.parse(e.data);
            updateHarnessStatus(data);
        });

        // Handle stuck state
        eventSource.addEventListener('stuck', function(e) {
            const data = JSON.parse(e.data);
            showStuckBanner(data);
        });
    }

    // ==========================================================================
    // 5.2 Harness Control
    // ==========================================================================

    function startHarness() {
        const instance = document.getElementById('harness-instance').value;

        fetch('/controls/harness/start', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ instance })
        })
        .then(r => r.json())
        .then(data => {
            if (data.success) {
                updateHarnessStatus({ running: true, seed: data.seed, startedAt: Date.now() });
            } else {
                alert('Failed to start harness: ' + data.error);
            }
        })
        .catch(err => {
            alert('Error starting harness: ' + err.message);
        });
    }

    function stopHarness() {
        fetch('/controls/harness/stop', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' }
        })
        .then(r => r.json())
        .then(data => {
            if (data.success) {
                updateHarnessStatus({ running: false });
            } else {
                alert('Failed to stop harness: ' + data.error);
            }
        })
        .catch(err => {
            alert('Error stopping harness: ' + err.message);
        });
    }

    function restartWithSeed() {
        const seedInput = document.getElementById('restart-seed');
        const seed = seedInput ? seedInput.value.trim() : '';

        if (!seed) {
            alert('Please enter a seed to restart with');
            return;
        }

        const instance = document.getElementById('harness-instance').value;

        fetch('/controls/harness/restart', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ instance, seed })
        })
        .then(r => r.json())
        .then(data => {
            if (data.success) {
                updateHarnessStatus({ running: true, seed: seed, startedAt: Date.now() });
                if (seedInput) seedInput.value = '';
            } else {
                alert('Failed to restart with seed: ' + data.error);
            }
        })
        .catch(err => {
            alert('Error restarting with seed: ' + err.message);
        });
    }

    function copySeed() {
        const seedInput = document.getElementById('current-seed');
        if (seedInput && seedInput.value && seedInput.value !== '--') {
            navigator.clipboard.writeText(seedInput.value).then(() => {
                // Brief visual feedback
                seedInput.style.backgroundColor = '#d4edda';
                setTimeout(() => { seedInput.style.backgroundColor = ''; }, 200);
            });
        }
    }

    function loadHarnessStatus() {
        fetch('/controls/harness/status')
            .then(r => r.json())
            .then(data => {
                updateHarnessStatus(data);
            })
            .catch(err => {
                console.error('Error loading harness status:', err);
            });
    }

    function updateHarnessStatus(data) {
        harnessState = { ...harnessState, ...data };

        // Update status badge
        const badge = document.getElementById('harness-status-badge');
        if (badge) {
            if (data.phase === 'STUCK') {
                badge.textContent = 'STUCK';
                badge.className = 'badge stuck';
            } else if (data.running) {
                badge.textContent = 'RUNNING';
                badge.className = 'badge running';
            } else {
                badge.textContent = 'STOPPED';
                badge.className = 'badge stopped';
            }
        }

        // Update buttons
        const startBtn = document.getElementById('btn-harness-start');
        const stopBtn = document.getElementById('btn-harness-stop');
        if (startBtn) startBtn.disabled = data.running;
        if (stopBtn) stopBtn.disabled = !data.running;

        // Update seed display
        const seedDisplay = document.getElementById('current-seed');
        if (seedDisplay && data.seed) {
            seedDisplay.value = data.seed;
        }

        // Update cycle counters
        if (data.completed !== undefined) {
            const el = document.getElementById('cycles-completed');
            if (el) el.textContent = data.completed;
        }
        if (data.passed !== undefined) {
            const el = document.getElementById('cycles-passed');
            if (el) el.textContent = data.passed;
        }
        if (data.failed !== undefined) {
            const el = document.getElementById('cycles-failed');
            if (el) el.textContent = data.failed;
        }

        // Update pass rate
        if (data.completed > 0) {
            const passRate = ((data.passed / data.completed) * 100).toFixed(1);
            const el = document.getElementById('pass-rate');
            if (el) el.textContent = passRate + '%';
            const bar = document.getElementById('pass-rate-bar');
            if (bar) bar.style.width = passRate + '%';
        }

        // Update current cycle info
        if (data.cycleNumber !== undefined) {
            const el = document.getElementById('current-cycle-number');
            if (el) el.textContent = '#' + data.cycleNumber;
        }
        if (data.direction) {
            const el = document.getElementById('current-direction');
            if (el) {
                el.textContent = data.direction.toUpperCase();
                el.className = 'badge badge-' + data.direction;
            }
        }
        if (data.phase) {
            const el = document.getElementById('current-phase');
            if (el) {
                el.textContent = data.phase;
                el.className = 'badge badge-' + data.phase.toLowerCase();
            }
        }
        if (data.timeRemaining !== undefined) {
            const el = document.getElementById('time-remaining');
            if (el) el.textContent = formatDuration(data.timeRemaining);
        }
        if (data.isFlip !== undefined) {
            const el = document.getElementById('is-flip');
            if (el) el.textContent = data.isFlip ? 'Yes' : 'No';
        }

        // Update trades per hour
        if (data.tradesPerHour !== undefined) {
            const el = document.getElementById('trades-per-hour');
            if (el) el.textContent = data.tradesPerHour.toFixed(1);
        }

        // Consecutive failures warning
        if (data.consecutiveFailures !== undefined) {
            harnessState.consecutiveFailures = data.consecutiveFailures;
            const alert = document.getElementById('consecutive-failures-alert');
            const count = document.getElementById('consecutive-failures-count');
            if (alert && count) {
                if (data.consecutiveFailures > 0) {
                    alert.classList.remove('d-none');
                    count.textContent = data.consecutiveFailures;
                } else {
                    alert.classList.add('d-none');
                }
            }
        }
    }

    function updateUptime() {
        if (!harnessState.running || !harnessState.startedAt) return;

        const elapsed = Date.now() - harnessState.startedAt;
        const el = document.getElementById('harness-uptime');
        if (el) el.textContent = formatDuration(elapsed);
    }

    function showStuckBanner(data) {
        const banner = document.getElementById('stuck-banner');
        if (banner) {
            banner.classList.add('visible');
            document.getElementById('stuck-phase').textContent = data.phase;
            document.getElementById('stuck-cycle').textContent = '#' + data.cycleNumber;
            document.getElementById('stuck-duration').textContent = formatDuration(data.duration);
        }
    }

    // ==========================================================================
    // 5.3 Cycle Table
    // ==========================================================================

    function loadCycles() {
        fetch('/control-strategy/api/cycles')
            .then(r => r.json())
            .then(data => {
                cycles = data.cycles || [];
                renderCycles();
                updateCycleStats(data.stats || {});
                updateHoldDurationHistogram(data.holdDurations || []);
            })
            .catch(err => {
                console.error('Error loading cycles:', err);
            });
    }

    function handleCycleUpdate(cycle) {
        // Find existing cycle or add new
        const idx = cycles.findIndex(c => c.cycleNumber === cycle.cycleNumber);
        if (idx >= 0) {
            cycles[idx] = cycle;
        } else {
            cycles.unshift(cycle); // Add to beginning (newest first)
        }
        renderCycles();
    }

    function renderCycles() {
        const tbody = document.getElementById('cycle-tbody');
        if (!tbody) return;

        // Apply filters
        const filtered = cycles.filter(c => {
            if (filters.outcome === 'failed' && !isFailedOutcome(c.outcome)) return false;
            if (filters.direction !== 'all' && c.direction !== filters.direction) return false;
            if (filters.instance !== 'all' && c.instanceId !== filters.instance) return false;
            return true;
        });

        // Clear table
        tbody.innerHTML = '';

        if (filtered.length === 0) {
            tbody.innerHTML = `
                <tr id="cycle-empty-row">
                    <td colspan="14" class="text-center text-muted py-4">
                        <i class="fas fa-info-circle mr-2"></i>No cycles match filters.
                    </td>
                </tr>
            `;
            return;
        }

        // Render rows
        const template = document.getElementById('cycle-row-template');
        filtered.forEach(cycle => {
            const row = template.content.cloneNode(true).querySelector('tr');
            populateCycleRow(row, cycle);
            tbody.appendChild(row);
        });
    }

    function populateCycleRow(row, cycle) {
        row.dataset.cycleNumber = cycle.cycleNumber;

        // Row coloring based on outcome
        row.classList.remove('passed', 'stopped', 'failed', 'in-progress');
        if (cycle.outcome === 'completed' && cycle.checksFailed === 0) {
            row.classList.add('passed');
        } else if (cycle.outcome === 'stopped_out' || cycle.outcome === 'session_end') {
            row.classList.add('stopped');
        } else if (isFailedOutcome(cycle.outcome)) {
            row.classList.add('failed');
        } else if (cycle.outcome === 'in_progress') {
            row.classList.add('in-progress');
        }

        // Populate cells
        row.querySelector('.cycle-number').textContent = '#' + cycle.cycleNumber;
        row.querySelector('.cycle-instance').textContent = cycle.instanceId || '--';

        // Direction badge
        const dirBadge = row.querySelector('.cycle-direction .badge');
        if (dirBadge) {
            dirBadge.textContent = (cycle.direction || '--').toUpperCase();
            dirBadge.className = 'badge badge-' + (cycle.direction || 'secondary');
        }

        // Phase badge
        const phaseBadge = row.querySelector('.cycle-phase .badge');
        if (phaseBadge && cycle.phase) {
            phaseBadge.textContent = cycle.phase;
            phaseBadge.className = 'badge badge-' + cycle.phase.toLowerCase();
        }

        // Timestamps
        row.querySelector('.cycle-opened').textContent = formatTime(cycle.openedAt);

        // Held duration
        const heldActual = row.querySelector('.cycle-held .actual');
        const heldIntended = row.querySelector('.cycle-held .intended');
        if (heldActual) heldActual.textContent = formatDuration(cycle.actualHoldMs);
        if (heldIntended) heldIntended.textContent = formatDuration(cycle.intendedHoldMs);

        // Quantity
        const qtyFilled = row.querySelector('.cycle-qty .filled');
        const qtyIntended = row.querySelector('.cycle-qty .intended');
        if (qtyFilled) {
            qtyFilled.textContent = cycle.filledQty || '--';
            // Highlight mismatch
            if (cycle.filledQty !== cycle.intendedQty && cycle.filledQty && cycle.intendedQty) {
                qtyFilled.classList.add('qty-mismatch');
            }
        }
        if (qtyIntended) qtyIntended.textContent = cycle.intendedQty || '--';

        // Entry prices
        const entryDecision = row.querySelector('.cycle-entry .decision');
        const entryFill = row.querySelector('.cycle-entry .fill');
        const entrySlippage = row.querySelector('.cycle-entry .slippage');
        if (entryDecision) entryDecision.textContent = formatPrice(cycle.entryDecisionPriceCents);
        if (entryFill) entryFill.textContent = formatPrice(cycle.entryFillPriceCents);
        if (entrySlippage && cycle.entryDecisionPriceCents && cycle.entryFillPriceCents) {
            const slip = Math.abs(cycle.entryFillPriceCents - cycle.entryDecisionPriceCents);
            const bps = (slip / cycle.entryDecisionPriceCents * 10000).toFixed(1);
            entrySlippage.textContent = slip + 'c / ' + bps + 'bps';
        }

        // Exit prices
        const exitDecision = row.querySelector('.cycle-exit .decision');
        const exitFill = row.querySelector('.cycle-exit .fill');
        const exitSlippage = row.querySelector('.cycle-exit .slippage');
        if (exitDecision) exitDecision.textContent = formatPrice(cycle.exitDecisionPriceCents);
        if (exitFill) exitFill.textContent = formatPrice(cycle.exitFillPriceCents);
        if (exitSlippage && cycle.exitDecisionPriceCents && cycle.exitFillPriceCents) {
            const slip = Math.abs(cycle.exitFillPriceCents - cycle.exitDecisionPriceCents);
            const bps = (slip / cycle.exitDecisionPriceCents * 10000).toFixed(1);
            exitSlippage.textContent = slip + 'c / ' + bps + 'bps';
        }

        // Tripwires
        const tripsArmed = row.querySelector('.cycle-trips .armed');
        const tripsDisarmed = row.querySelector('.cycle-trips .disarmed');
        if (tripsArmed) {
            tripsArmed.textContent = cycle.tripwiresArmed || '--';
            // Highlight if not 2
            if (cycle.tripwiresArmed !== 2 && cycle.tripwiresArmed !== null) {
                tripsArmed.classList.add('trips-mismatch');
            }
        }
        if (tripsDisarmed) {
            tripsDisarmed.textContent = cycle.tripwiresDisarmed || '--';
            if (cycle.tripwiresDisarmed !== 2 && cycle.tripwiresDisarmed !== null) {
                tripsDisarmed.classList.add('trips-mismatch');
            }
        }

        // Reconciliation indicators
        const reconOpen = row.querySelector('.recon-open');
        const reconFlat = row.querySelector('.recon-flat');
        if (reconOpen) {
            reconOpen.className = 'recon-open ' + getReconClass(cycle.reconOpenResult);
            reconOpen.title = 'While open: ' + (cycle.reconOpenResult || 'pending');
        }
        if (reconFlat) {
            reconFlat.className = 'recon-flat ' + getReconClass(cycle.reconFlatResult);
            reconFlat.title = 'When flat: ' + (cycle.reconFlatResult || 'pending');
        }

        // Checks
        const checksBadge = row.querySelector('.cycle-checks .badge');
        if (checksBadge) {
            const passed = cycle.checksPassed || 0;
            const failed = cycle.checksFailed || 0;
            const total = passed + failed;
            checksBadge.textContent = passed + '/' + (total || 10);
            checksBadge.className = 'badge ' + (failed > 0 ? 'badge-danger' : 'badge-success');
        }

        // P&L
        const pnl = row.querySelector('.cycle-pnl');
        if (pnl && cycle.recordedPnlCents !== null) {
            const dollars = (cycle.recordedPnlCents / 100).toFixed(2);
            pnl.textContent = '$' + dollars;
            pnl.className = 'cycle-pnl mono small ' +
                (cycle.recordedPnlCents >= 0 ? 'pnl-positive' : 'pnl-negative');
        }

        // Outcome
        const outcomeBadge = row.querySelector('.cycle-outcome .badge');
        const failureStage = row.querySelector('.cycle-outcome .failure-stage');
        if (outcomeBadge) {
            outcomeBadge.textContent = cycle.outcome || '--';
            outcomeBadge.className = 'badge badge-' + (cycle.outcome || 'secondary');
        }
        if (failureStage && cycle.failureStage) {
            failureStage.textContent = '@ ' + cycle.failureStage;
            failureStage.classList.remove('d-none');
        }
    }

    function updateCycleStats(stats) {
        const total = document.getElementById('total-cycles');
        const completed = document.getElementById('completed-cycles');
        const stoppedOut = document.getElementById('stopped-out-cycles');
        const failed = document.getElementById('failed-cycles');
        const timeout = document.getElementById('timeout-cycles');
        const sessionEnd = document.getElementById('session-end-cycles');

        if (total) total.textContent = stats.total || 0;
        if (completed) completed.textContent = stats.completed || 0;
        if (stoppedOut) stoppedOut.textContent = stats.stopped_out || 0;
        if (failed) failed.textContent = stats.failed || 0;
        if (timeout) timeout.textContent = stats.timeout || 0;
        if (sessionEnd) sessionEnd.textContent = stats.session_end || 0;
    }

    function updateHoldDurationHistogram(holdDurations) {
        const container = document.getElementById('hold-duration-histogram');
        if (!container || !holdDurations.length) return;

        // Create histogram buckets (30s to 60s in 3s increments = 10 buckets)
        const buckets = new Array(10).fill(0);
        holdDurations.forEach(d => {
            const bucket = Math.min(9, Math.floor((d - 30000) / 3000));
            if (bucket >= 0) buckets[bucket]++;
        });

        const maxCount = Math.max(...buckets, 1);

        // Render bars
        container.innerHTML = buckets.map((count, i) => {
            const height = Math.max(2, (count / maxCount) * 40);
            return `<div class="histogram-bar" style="height: ${height}px" title="${30 + i * 3}s-${33 + i * 3}s: ${count} cycles"></div>`;
        }).join('');
    }

    function setupFilters() {
        // Outcome filter buttons
        document.querySelectorAll('[data-filter]').forEach(btn => {
            btn.addEventListener('click', function() {
                document.querySelectorAll('[data-filter]').forEach(b => b.classList.remove('active'));
                this.classList.add('active');
                filters.outcome = this.dataset.filter;
                renderCycles();
            });
        });

        // Direction filter buttons
        document.querySelectorAll('[data-filter-dir]').forEach(btn => {
            btn.addEventListener('click', function() {
                document.querySelectorAll('[data-filter-dir]').forEach(b => b.classList.remove('active'));
                this.classList.add('active');
                filters.direction = this.dataset.filterDir;
                renderCycles();
            });
        });

        // Instance filter dropdown
        const instanceFilter = document.getElementById('filter-instance');
        if (instanceFilter) {
            instanceFilter.addEventListener('change', function() {
                filters.instance = this.value;
                renderCycles();
            });
        }
    }

    function setupCycleRowHandlers() {
        document.getElementById('cycle-tbody').addEventListener('click', function(e) {
            const row = e.target.closest('.cycle-row');
            if (row && row.dataset.cycleNumber) {
                openCycleDrilldown(parseInt(row.dataset.cycleNumber, 10));
            }
        });
    }

    function openCycleDrilldown(cycleNumber) {
        // Trigger the drill-down modal (handled by control-strategy-panels.js)
        if (window.ControlStrategyPanels && window.ControlStrategyPanels.openCycleDrilldown) {
            window.ControlStrategyPanels.openCycleDrilldown(cycleNumber);
        }
    }

    function isFailedOutcome(outcome) {
        return ['failed', 'entry_failed', 'timeout', 'interrupted'].includes(outcome);
    }

    // ==========================================================================
    // 5.4 Pipeline Funnel
    // ==========================================================================

    function loadFunnel() {
        fetch('/control-strategy/api/funnel')
            .then(r => r.json())
            .then(data => {
                updateFunnel(data);
            })
            .catch(err => {
                console.error('Error loading funnel:', err);
            });
    }

    function updateFunnel(data) {
        funnelData = data;

        const maxCount = data.evaluations || 1;

        PIPELINE_STAGES.forEach(stage => {
            const count = data[stage] || 0;
            const prevStage = PIPELINE_STAGES[PIPELINE_STAGES.indexOf(stage) - 1];
            const prevCount = prevStage ? (data[prevStage] || 0) : maxCount;
            const dropout = prevCount - count;

            // Update count
            const countEl = document.getElementById('stage-' + stage);
            if (countEl) countEl.textContent = count;

            // Update bar width
            const stageEl = document.querySelector(`[data-stage="${stage}"] .funnel-stage-fill`);
            if (stageEl) {
                const width = (count / maxCount) * 100;
                stageEl.style.width = width + '%';
                if (dropout > 0) {
                    stageEl.classList.add('has-dropout');
                }
            }

            // Update dropout text
            const dropoutEl = document.getElementById('dropout-' + stage);
            if (dropoutEl && dropout > 0) {
                if (stage === 'signal_produced') {
                    dropoutEl.textContent = '(' + dropout + ' no-change)';
                } else {
                    dropoutEl.textContent = '(-' + dropout + ')';
                }
                dropoutEl.classList.add('has-dropout');
            } else if (dropoutEl) {
                dropoutEl.textContent = '';
                dropoutEl.classList.remove('has-dropout');
            }
        });

        // Update total evaluations badge
        const totalEvalsEl = document.getElementById('funnel-total-evals');
        if (totalEvalsEl) {
            totalEvalsEl.textContent = (data.evaluations || 0) + ' evaluations';
        }

        // Update eval-to-signal ratio
        const signals = data.signal_produced || 0;
        const evals = data.evaluations || 0;
        const ratio = signals > 0 ? (evals / signals).toFixed(1) : '--';

        const ratioEl = document.getElementById('funnel-eval-ratio');
        if (ratioEl) {
            ratioEl.textContent = ratio + ' evals/signal';
        }

        const ratioDisplay = document.getElementById('eval-ratio-display');
        if (ratioDisplay) {
            ratioDisplay.textContent = ratio;
        }

        // Update ratio bar (expected ~9)
        const ratioBar = document.getElementById('eval-ratio-bar');
        const ratioExcess = document.getElementById('eval-ratio-excess');
        if (ratioBar && ratioExcess && signals > 0) {
            const ratioNum = evals / signals;
            const normalWidth = Math.min(100, (Math.min(ratioNum, 9) / 12) * 100);
            const excessWidth = ratioNum > 9 ? Math.min(25, ((ratioNum - 9) / 12) * 100) : 0;
            ratioBar.style.width = normalWidth + '%';
            ratioExcess.style.width = excessWidth + '%';
        }

        // Show alert if ratio is too high
        const ratioAlert = document.getElementById('eval-ratio-alert');
        if (ratioAlert && signals > 0) {
            const ratioNum = evals / signals;
            if (ratioNum > 12) {
                ratioAlert.classList.remove('d-none');
                document.getElementById('eval-ratio-actual').textContent = ratio;
            } else {
                ratioAlert.classList.add('d-none');
            }
        }
    }

    function setupFunnelHandlers() {
        document.querySelectorAll('.funnel-stage-dropout').forEach(el => {
            el.addEventListener('click', function(e) {
                e.stopPropagation();
                if (this.classList.contains('has-dropout')) {
                    const stageEl = this.closest('.funnel-stage');
                    const stage = stageEl ? stageEl.dataset.stage : null;
                    if (stage) {
                        openDropoutDetail(stage);
                    }
                }
            });
        });
    }

    function openDropoutDetail(stage) {
        const modal = $('#dropoutDetailModal');
        const stageName = document.getElementById('dropout-stage-name');
        const tbody = document.getElementById('dropout-detail-tbody');

        if (stageName) stageName.textContent = stage.replace(/_/g, ' ');

        // Load dropout details
        fetch('/control-strategy/api/funnel/dropouts?stage=' + encodeURIComponent(stage))
            .then(r => r.json())
            .then(data => {
                if (!data.dropouts || data.dropouts.length === 0) {
                    tbody.innerHTML = `
                        <tr>
                            <td colspan="4" class="text-center text-muted py-3">
                                No dropout details available
                            </td>
                        </tr>
                    `;
                } else {
                    tbody.innerHTML = data.dropouts.map(d => `
                        <tr>
                            <td class="mono">#${d.cycleNumber}</td>
                            <td class="mono small">${formatTime(d.timestamp)}</td>
                            <td>${d.reason || '--'}</td>
                            <td class="small">${d.detail || '--'}</td>
                        </tr>
                    `).join('');
                }
            })
            .catch(err => {
                tbody.innerHTML = `
                    <tr>
                        <td colspan="4" class="text-center text-danger py-3">
                            Error loading details: ${err.message}
                        </td>
                    </tr>
                `;
            });

        modal.modal('show');
    }

    // ==========================================================================
    // Utility Functions
    // ==========================================================================

    function formatTime(timestamp) {
        if (!timestamp) return '--';
        const d = new Date(timestamp);
        return d.toLocaleTimeString('en-US', { hour12: false });
    }

    function formatDuration(ms) {
        if (ms === null || ms === undefined) return '--';
        if (ms < 1000) return ms + 'ms';
        if (ms < 60000) return (ms / 1000).toFixed(1) + 's';

        const hours = Math.floor(ms / 3600000);
        const minutes = Math.floor((ms % 3600000) / 60000);
        const seconds = Math.floor((ms % 60000) / 1000);

        if (hours > 0) {
            return String(hours).padStart(2, '0') + ':' +
                   String(minutes).padStart(2, '0') + ':' +
                   String(seconds).padStart(2, '0');
        }
        return String(minutes).padStart(2, '0') + ':' +
               String(seconds).padStart(2, '0');
    }

    function formatPrice(cents) {
        if (cents === null || cents === undefined) return '--';
        return '$' + (cents / 100).toFixed(2);
    }

    function getReconClass(result) {
        if (!result) return 'recon-pending';
        if (result === 'clean' || result === 'match') return 'recon-clean';
        return 'recon-dirty';
    }

    // ==========================================================================
    // Public API
    // ==========================================================================

    return {
        init: init,
        startHarness: startHarness,
        stopHarness: stopHarness,
        restartWithSeed: restartWithSeed,
        copySeed: copySeed,
        loadCycles: loadCycles,
        loadFunnel: loadFunnel
    };
})();
