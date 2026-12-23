'use strict';

/**
 * Health Dashboard - Phase 15
 *
 * Client-side logic for live health updates.
 * Uses SSE with fallback to polling.
 */

(function() {
  // State
  let eventSource = null;
  let pollingInterval = null;
  let latencyChart = null;
  let isSSE = false;
  const POLL_INTERVAL_MS = 5000;
  const STALE_THRESHOLD_SECONDS = 30;

  /**
   * Initialize the dashboard.
   */
  function init() {
    initChart();
    // Fetch immediately to populate dashboard
    fetchHealth();
    // Then try SSE for live updates
    connectSSE();
    fetchLatencyHistory();
  }

  /**
   * Initialize Chart.js latency chart.
   */
  function initChart() {
    const ctx = document.getElementById('latencyChart');
    if (!ctx) return;

    latencyChart = new Chart(ctx.getContext('2d'), {
      type: 'line',
      data: {
        labels: [],
        datasets: [{
          label: 'Latency (ms)',
          data: [],
          borderColor: 'rgb(78, 115, 223)',
          backgroundColor: 'rgba(78, 115, 223, 0.05)',
          fill: true,
          tension: 0.3,
          pointRadius: 0,
          pointHoverRadius: 3
        }]
      },
      options: {
        maintainAspectRatio: false,
        responsive: true,
        scales: {
          xAxes: [{
            type: 'time',
            time: {
              unit: 'minute',
              displayFormats: {
                minute: 'HH:mm'
              }
            },
            gridLines: {
              display: false
            },
            ticks: {
              maxTicksLimit: 10
            }
          }],
          yAxes: [{
            ticks: {
              beginAtZero: true,
              maxTicksLimit: 5,
              callback: function(value) {
                return value + 'ms';
              }
            },
            gridLines: {
              color: 'rgba(0, 0, 0, 0.05)'
            }
          }]
        },
        legend: {
          display: false
        },
        tooltips: {
          callbacks: {
            label: function(tooltipItem) {
              return 'Latency: ' + tooltipItem.yLabel + 'ms';
            }
          }
        }
      }
    });
  }

  /**
   * Connect to SSE endpoint.
   */
  function connectSSE() {
    if (eventSource) {
      eventSource.close();
    }

    try {
      eventSource = new EventSource('/health/sse');

      eventSource.addEventListener('health', function(event) {
        try {
          const data = JSON.parse(event.data);
          updateDashboard(data);
          setConnectionStatus('sse');
          // Stop polling if SSE is working
          stopPolling();
        } catch (err) {
          console.error('SSE parse error:', err);
        }
      });

      eventSource.addEventListener('latency', function(event) {
        try {
          const data = JSON.parse(event.data);
          updateLatencyChart(data);
        } catch (err) {
          console.error('SSE latency parse error:', err);
        }
      });

      eventSource.onerror = function() {
        console.warn('SSE connection error, falling back to polling');
        eventSource.close();
        eventSource = null;
        startPolling();
      };

      eventSource.onopen = function() {
        isSSE = true;
        setConnectionStatus('sse');
      };

      // Start polling as a fallback - SSE will stop it when first message arrives
      setTimeout(function() {
        if (!isSSE) {
          console.warn('SSE not responding, starting polling fallback');
          startPolling();
        }
      }, 3000);
    } catch (err) {
      console.warn('SSE not supported, using polling');
      startPolling();
    }
  }

  /**
   * Start polling fallback.
   */
  function startPolling() {
    if (pollingInterval) return;

    isSSE = false;
    setConnectionStatus('polling');

    fetchHealth();
    pollingInterval = setInterval(fetchHealth, POLL_INTERVAL_MS);
  }

  /**
   * Stop polling.
   */
  function stopPolling() {
    if (pollingInterval) {
      clearInterval(pollingInterval);
      pollingInterval = null;
    }
  }

  /**
   * Fetch health data via HTTP.
   */
  function fetchHealth() {
    fetch('/health')
      .then(function(r) { return r.json(); })
      .then(function(data) {
        updateDashboard(data);
        setConnectionStatus('polling');
      })
      .catch(function(err) {
        console.error('Health fetch error:', err);
        setConnectionStatus('error');
      });
  }

  /**
   * Fetch latency history for chart.
   */
  function fetchLatencyHistory() {
    fetch('/health/latency?limit=100')
      .then(function(r) { return r.json(); })
      .then(function(data) {
        updateLatencyChart(data);
      })
      .catch(function(err) {
        console.error('Latency fetch error:', err);
      });
  }

  /**
   * Update latency chart with new data.
   */
  function updateLatencyChart(history) {
    if (!latencyChart || !Array.isArray(history)) return;

    latencyChart.data.labels = history.map(function(p) {
      return new Date(p.timestamp);
    });
    latencyChart.data.datasets[0].data = history.map(function(p) {
      return p.latencyMs;
    });
    latencyChart.update();

    var el = document.getElementById('latency-updated');
    if (el) {
      el.textContent = 'Updated ' + formatTime(Date.now());
    }
  }

  /**
   * Set connection status indicator.
   */
  function setConnectionStatus(status) {
    var el = document.getElementById('sse-status');
    var modeEl = document.getElementById('update-mode');
    if (!el) return;

    if (status === 'sse') {
      el.innerHTML = '<span class="badge badge-success">SSE Live</span>';
      if (modeEl) modeEl.innerHTML = '<i class="fas fa-sync-alt mr-1"></i>Live';
    } else if (status === 'polling') {
      el.innerHTML = '<span class="badge badge-warning">Polling</span>';
      if (modeEl) modeEl.innerHTML = '<i class="fas fa-clock mr-1"></i>Polling';
    } else {
      el.innerHTML = '<span class="badge badge-danger">Disconnected</span>';
      if (modeEl) modeEl.innerHTML = '<i class="fas fa-exclamation-triangle mr-1"></i>Disconnected';
    }
  }

  /**
   * Update all dashboard elements with health data.
   */
  function updateDashboard(data) {
    if (!data) return;

    // Overall vitals
    setText('overall-status', statusBadge(data.overall));
    setText('trading-mode', data.mode ? data.mode.toUpperCase() : '--');
    setText('accepting-work', data.acceptingWork ? 'Yes' : 'No');
    setText('commit-id', data.commitId ? data.commitId.substring(0, 7) : '--');
    setText('node-version', data.nodeVersion || '--');
    setUpdated('vitals-updated', data.timestamp);

    // Active issues alert
    updateActiveIssues(data.activeIssues);

    // Organ updates
    if (data.organs) {
      updateIbkr(data.organs.ibkr);
      updateScheduler(data.organs.scheduler);
      updatePipeline(data.organs.pipeline);
      updateDatabase(data.organs.database);
      updateTelegram(data.organs.telegram);
      updateHealthchecks(data.organs.healthchecks);
      updateAutonomy(data.organs.autonomy);
      updateEventloop(data.organs.eventloop);
      updateDisk(data.organs.disk);
    }
  }

  /**
   * Update active issues alert.
   */
  function updateActiveIssues(issues) {
    var alertEl = document.getElementById('active-issues-alert');
    var listEl = document.getElementById('active-issues-list');
    if (!alertEl || !listEl) return;

    if (!issues || issues.length === 0) {
      alertEl.classList.add('d-none');
      return;
    }

    alertEl.classList.remove('d-none');
    listEl.textContent = issues.map(function(i) {
      return i.organ + ' (' + i.status + ')';
    }).join(', ');
  }

  /**
   * Update IBKR panel.
   */
  function updateIbkr(data) {
    if (!data) return;
    setText('ibkr-status-badge', statusBadge(data.status));
    setText('ibkr-connected', data.display || (data.connected ? 'Connected' : 'Disconnected'));
    setTextWithStatus('ibkr-latency', data.latencyMs + 'ms', data.latencyStatus);
    setText('ibkr-account', data.account || '--');
    setText('ibkr-market-data', data.marketDataType || '--');
    setText('ibkr-clock-drift', data.clockDrift !== null && data.clockDrift !== undefined ? data.clockDrift + 'ms' : '--');
    setTextWithStatus('ibkr-disconnects', data.disconnectsToday, data.disconnectStatus);
    setUpdated('ibkr-updated', data.updatedAt);
  }

  /**
   * Update Scheduler panel.
   */
  function updateScheduler(data) {
    if (!data) return;
    setText('scheduler-status-badge', statusBadge(data.status));
    setText('scheduler-running', data.running ? 'Yes' : 'No');
    setText('scheduler-phase', data.marketPhase || '--');
    setTextWithStatus('scheduler-drift', data.driftMs + 'ms', data.driftStatus);
    setTextWithStatus('scheduler-skipped', data.skippedTicks, data.skippedStatus);
    setText('scheduler-last-tick', formatTime(data.lastTickAt));
    setText('scheduler-next-tick', formatTime(data.nextTickAt));
    setUpdated('scheduler-updated', data.updatedAt);
  }

  /**
   * Update Pipeline panel.
   */
  function updatePipeline(data) {
    if (!data) return;
    setText('pipeline-status-badge', statusBadge(data.status));
    setTextWithStatus('pipeline-duration', data.avgDurationMs + 'ms', data.durationStatus);
    setTextWithStatus('pipeline-errors', data.errorsLast5Min, data.errorStatus);
    setText('pipeline-evaluations', data.evaluationsLast5Min);
    setText('pipeline-signals', data.signalsLast5Min);
    setUpdated('pipeline-updated', data.updatedAt);

    // Control Strategy compact row (Phase 3.2)
    updateControlStrategy(data.controlStrategy);
  }

  /**
   * Update Control Strategy compact row in Pipeline panel.
   * Phase 3.2 - Shows cycles completed/passed/failed, last outcome, current phase.
   */
  function updateControlStrategy(data) {
    var row = document.getElementById('control-strategy-row');
    if (!row) return;

    if (!data) {
      row.classList.add('d-none');
      return;
    }

    row.classList.remove('d-none');

    setText('control-completed', data.cyclesCompleted);
    setText('control-passed', data.cyclesPassed);
    setText('control-failed', data.cyclesFailed);
    setText('control-last-cycle', data.lastCycleNumber ? '#' + data.lastCycleNumber : '--');

    // Last outcome with color coding
    var outcomeEl = document.getElementById('control-last-outcome');
    if (outcomeEl && data.lastOutcome) {
      outcomeEl.textContent = data.lastOutcome;
      outcomeEl.className = 'small font-weight-bold';
      if (data.lastOutcome === 'completed') {
        outcomeEl.classList.add('text-success');
      } else if (data.lastOutcome === 'stopped_out' || data.lastOutcome === 'session_end') {
        outcomeEl.classList.add('text-warning');
      } else if (['failed', 'entry_failed', 'timeout', 'interrupted'].indexOf(data.lastOutcome) >= 0) {
        outcomeEl.classList.add('text-danger');
      }
    } else if (outcomeEl) {
      outcomeEl.textContent = '--';
      outcomeEl.className = 'small font-weight-bold';
    }

    // Current phase badge
    var phaseEl = document.getElementById('control-phase');
    if (phaseEl) {
      phaseEl.textContent = data.currentPhase || 'IDLE';
      phaseEl.className = 'badge';
      var phase = (data.currentPhase || 'IDLE').toUpperCase();
      if (phase === 'IDLE') {
        phaseEl.classList.add('badge-secondary');
      } else if (phase === 'HOLDING') {
        phaseEl.classList.add('badge-primary');
      } else if (phase === 'CLOSING') {
        phaseEl.classList.add('badge-warning');
      } else if (phase === 'STUCK') {
        phaseEl.classList.add('badge-danger');
      } else {
        phaseEl.classList.add('badge-info');
      }
    }
  }

  /**
   * Update Database panel.
   */
  function updateDatabase(data) {
    if (!data) return;
    setText('database-status-badge', statusBadge(data.status));
    setTextWithStatus('database-query', data.avgQueryMs + 'ms', data.queryStatus);
    setTextWithStatus('database-disk', data.diskUsageMb + 'MB', data.diskStatus);
    setText('database-wal', data.walMode ? 'Enabled' : 'Disabled');
    setUpdated('database-updated', data.updatedAt);
  }

  /**
   * Update Telegram panel.
   */
  function updateTelegram(data) {
    if (!data) return;
    setText('telegram-status-badge', statusBadge(data.status));
    setText('telegram-connected', data.connected ? 'Yes' : 'No');
    setTextWithStatus('telegram-failures', data.failuresLast5Min, data.failureStatus);
    setTextWithStatus('telegram-queue', data.queueSize, data.queueStatus);
    setText('telegram-messages', data.messagesSentToday);
    setUpdated('telegram-updated', data.updatedAt);
  }

  /**
   * Update Healthchecks panel.
   */
  function updateHealthchecks(data) {
    if (!data) return;
    setText('healthchecks-status-badge', statusBadge(data.status));
    setText('healthchecks-configured', data.configured ? 'Yes' : 'No');
    setText('healthchecks-missed', data.missedChecks);
    setText('healthchecks-last-ping', formatTime(data.lastPingAt));
    setUpdated('healthchecks-updated', data.updatedAt);
  }

  /**
   * Update Autonomy panel.
   */
  function updateAutonomy(data) {
    if (!data) return;
    setText('autonomy-status-badge', statusBadge(data.status));
    setText('autonomy-days', data.daysSinceIntervention);
    setText('autonomy-trades', data.tradeCount);
    setText('autonomy-errors', data.errorCount);
    setText('autonomy-uptime', formatUptime(data.uptimeSeconds));
    setUpdated('autonomy-updated', data.updatedAt);
  }

  /**
   * Update Event Loop panel.
   */
  function updateEventloop(data) {
    if (!data) return;
    setText('eventloop-status-badge', statusBadge(data.status));
    setText('eventloop-lag', data.lagMs + 'ms');
    setUpdated('eventloop-updated', data.updatedAt);
  }

  /**
   * Update Disk panel (Hookup H1.8).
   */
  function updateDisk(data) {
    if (!data) return;
    setText('disk-status-badge', statusBadge(data.status));
    var worst = (data.paths || []).reduce(function (min, p) {
      return (min === null || p.percentFree < min.percentFree) ? p : min;
    }, null);
    setText('disk-free', worst ? worst.percentFree + '% free' : '--');
    setText('disk-path', worst ? worst.path : '');
    setUpdated('disk-updated', data.updatedAt);
  }

  /**
   * Set element text content (handles HTML).
   */
  function setText(id, content) {
    var el = document.getElementById(id);
    if (el) {
      if (typeof content === 'string' && content.indexOf('<') === 0) {
        el.innerHTML = content;
      } else {
        el.textContent = content !== null && content !== undefined ? content : '--';
      }
    }
  }

  /**
   * Set text with status-based styling.
   */
  function setTextWithStatus(id, value, status) {
    var el = document.getElementById(id);
    if (!el) return;

    el.textContent = value !== null && value !== undefined ? value : '--';
    el.className = 'font-weight-bold';

    if (status === 'red') {
      el.classList.add('text-danger');
    } else if (status === 'amber') {
      el.classList.add('text-warning');
    } else if (status === 'green') {
      el.classList.add('text-success');
    }
  }

  /**
   * Set updated timestamp with stale indicator.
   */
  function setUpdated(id, timestamp) {
    var el = document.getElementById(id);
    if (!el) return;

    if (!timestamp) {
      el.textContent = 'Never updated';
      el.className = 'text-danger';
      return;
    }

    var now = Date.now();
    var age = (now - timestamp) / 1000;
    var timeStr = formatTime(timestamp);

    if (age > STALE_THRESHOLD_SECONDS) {
      el.textContent = 'Stale: ' + timeStr + ' (' + Math.round(age) + 's ago)';
      el.className = 'text-muted';
    } else {
      el.textContent = 'Updated ' + timeStr;
      el.className = 'text-muted';
    }
  }

  /**
   * Generate status badge HTML.
   */
  function statusBadge(status) {
    var badgeClass = 'badge-secondary';
    var label = status || 'unknown';

    if (status === 'green') {
      badgeClass = 'badge-success';
      label = 'OK';
    } else if (status === 'amber') {
      badgeClass = 'badge-warning';
      label = 'Warning';
    } else if (status === 'red') {
      badgeClass = 'badge-danger';
      label = 'Critical';
    }

    return '<span class="badge ' + badgeClass + '">' + label + '</span>';
  }

  /**
   * Format timestamp as time string.
   */
  function formatTime(timestamp) {
    if (!timestamp) return 'Never';
    var d = new Date(timestamp);
    return d.toLocaleTimeString();
  }

  /**
   * Format uptime seconds as readable string.
   */
  function formatUptime(seconds) {
    if (seconds === null || seconds === undefined || seconds < 0) return 'N/A';
    if (seconds === 0) return '0m';

    var days = Math.floor(seconds / 86400);
    var hours = Math.floor((seconds % 86400) / 3600);
    var mins = Math.floor((seconds % 3600) / 60);

    if (days > 0) {
      return days + 'd ' + hours + 'h';
    } else if (hours > 0) {
      return hours + 'h ' + mins + 'm';
    } else {
      return mins + 'm';
    }
  }

  // Initialize on DOM ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
