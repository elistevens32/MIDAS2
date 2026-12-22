/**
 * Control Center JavaScript - Phase 12
 *
 * Handles:
 * - SSE for real-time updates
 * - Confirmation modals with typed confirmation
 * - Emergency controls
 * - Account/instance management
 * - Audit trail
 */

'use strict';

// ============================================================================
// State
// ============================================================================

let sseConnection = null;
let currentState = {};
let pendingAction = null;

// ============================================================================
// SSE Connection
// ============================================================================

function connectSSE() {
  if (sseConnection) {
    sseConnection.close();
  }

  sseConnection = new EventSource('/control/sse');

  sseConnection.onopen = function() {
    updateSSEStatus('connected');
  };

  sseConnection.onerror = function() {
    updateSSEStatus('error');
    // Reconnect after 5 seconds
    setTimeout(connectSSE, 5000);
  };

  sseConnection.onmessage = function(event) {
    try {
      const data = JSON.parse(event.data);
      handleSSEEvent(data);
    } catch (err) {
      console.error('SSE parse error:', err);
    }
  };

  // Specific event listeners
  sseConnection.addEventListener('stateChange', function(event) {
    const data = JSON.parse(event.data);
    handleStateChange(data);
  });

  sseConnection.addEventListener('killSwitch', function(event) {
    const data = JSON.parse(event.data);
    showAlert('danger', 'Kill switch activated by ' + data.user);
    refreshAll();
  });

  sseConnection.addEventListener('modeChange', function(event) {
    const data = JSON.parse(event.data);
    showAlert('info', 'Mode changed to ' + data.newMode + ' by ' + data.user);
    refreshAll();
  });

  sseConnection.addEventListener('instanceStateChange', function(event) {
    const data = JSON.parse(event.data);
    refreshInstances();
  });

  sseConnection.addEventListener('controlAction', function(event) {
    const data = JSON.parse(event.data);
    refreshAuditTrail();
  });
}

function updateSSEStatus(status) {
  const badge = document.getElementById('sse-status');
  if (status === 'connected') {
    badge.className = 'badge badge-success mr-2';
    badge.innerHTML = '<i class="fas fa-circle mr-1"></i>Live';
  } else if (status === 'error') {
    badge.className = 'badge badge-danger mr-2';
    badge.innerHTML = '<i class="fas fa-exclamation-circle mr-1"></i>Disconnected';
  } else {
    badge.className = 'badge badge-secondary mr-2';
    badge.innerHTML = '<i class="fas fa-circle mr-1"></i>Connecting...';
  }
}

function handleSSEEvent(data) {
  if (data.type === 'stateChange') {
    handleStateChange(data.payload);
  }
}

function handleStateChange(data) {
  currentState = data;
  updateLiveReadiness();
  updateGlobalSwitches();
  updateTrackedStates();
}

// ============================================================================
// Confirmation Modal
// ============================================================================

function showConfirmModal(options) {
  const modal = $('#confirmModal');
  const title = document.getElementById('confirmModalTitle');
  const message = document.getElementById('confirmModalMessage');
  const consequences = document.getElementById('confirmModalConsequences');
  const consequencesText = document.getElementById('confirmModalConsequencesText');
  const submitBtn = document.getElementById('confirmModalSubmit');

  // Reset
  consequences.classList.add('d-none');

  // Set content
  title.textContent = options.title || 'Confirm Action';
  message.innerHTML = options.message || 'Are you sure?';

  // Show safety decrease warning if provided
  if (options.consequences) {
    consequencesText.textContent = options.consequences;
    consequences.classList.remove('d-none');
  }

  // Set button style - always "I understand" for safety-decreasing actions
  submitBtn.className = 'btn ' + (options.buttonClass || 'btn-primary');
  submitBtn.textContent = 'I understand';

  // Store pending action
  pendingAction = options;

  modal.modal('show');
}

function handleConfirmSubmit() {
  if (!pendingAction) return;

  // Execute action directly - user clicked "I understand"
  const actionData = { ...pendingAction.data };

  executeAction(pendingAction.action, actionData)
    .then(result => {
      $('#confirmModal').modal('hide');
      if (result.success !== false) {
        showAlert('success', pendingAction.successMessage || 'Action completed');
        refreshAll();
      } else {
        showAlert('danger', result.error || 'Action failed');
      }
    })
    .catch(err => {
      showAlert('danger', err.message || 'Action failed');
    });

  pendingAction = null;
}

// ============================================================================
// API Calls
// ============================================================================

function executeAction(action, data) {
  const endpoints = {
    'kill-switch': { method: 'POST', url: '/control/kill-switch' },
    'force-paper': { method: 'POST', url: '/control/force-paper' },
    'wind-down': { method: 'POST', url: '/control/wind-down' },
    'mode-change': { method: 'POST', url: '/control/mode' },
    'clear-cause': { method: 'POST', url: '/control/clear-cause' },
    'promote': { method: 'POST', url: '/control/promote' },
    'demote': { method: 'POST', url: '/control/demote' },
    'instance-enable': { method: 'POST', url: '/control/instance/' + data.instanceId + '/enable' },
    'instance-disable': { method: 'POST', url: '/control/instance/' + data.instanceId + '/disable' },
    'instance-rearm': { method: 'POST', url: '/control/instance/' + data.instanceId + '/rearm' },
    'rule-toggle': { method: 'POST', url: '/control/rule/' + data.ruleId + '/toggle' },
    'flag-toggle': { method: 'POST', url: '/control/flag/' + data.flagId + '/toggle' },
    'reload-config': { method: 'POST', url: '/control/reload-config' },
    'reconcile': { method: 'POST', url: '/control/reconcile' },
    'backup': { method: 'POST', url: '/control/backup' },
    'test-notification': { method: 'POST', url: '/control/test-notification' }
  };

  const endpoint = endpoints[action];
  if (!endpoint) {
    return Promise.reject(new Error('Unknown action: ' + action));
  }

  return fetch(endpoint.url, {
    method: endpoint.method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...data, confirmed: true })
  }).then(r => r.json());
}

function fetchState() {
  return fetch('/control/status').then(r => r.json());
}

function fetchAccounts() {
  return fetch('/control/accounts').then(r => r.json());
}

function fetchInstances() {
  return fetch('/control/instances').then(r => r.json());
}

function fetchRules() {
  return fetch('/control/rules').then(r => r.json());
}

function fetchFlags() {
  return fetch('/control/flags').then(r => r.json());
}

function fetchAuditTrail(filter) {
  const params = new URLSearchParams();
  if (filter) params.set('action', filter);
  return fetch('/control/history?' + params).then(r => r.json());
}

// ============================================================================
// UI Updates
// ============================================================================

function updateLiveReadiness() {
  fetchState().then(data => {
    currentState = data;

    // Update Paper readiness badge
    const paperBadge = document.getElementById('paper-ready-badge');
    if (paperBadge) {
      if (data.paperReady) {
        paperBadge.className = 'badge badge-success px-4 py-2';
        paperBadge.innerHTML = '<i class="fas fa-file-alt mr-2"></i>Paper: READY';
      } else {
        paperBadge.className = 'badge badge-danger px-4 py-2';
        paperBadge.innerHTML = '<i class="fas fa-file-alt mr-2"></i>Paper: NOT READY';
      }
      paperBadge.style.fontSize = '1.1rem';
    }

    // Update Live readiness badge
    const liveBadge = document.getElementById('live-ready-badge');
    if (liveBadge) {
      if (data.liveReady) {
        liveBadge.className = 'badge badge-success px-4 py-2';
        liveBadge.innerHTML = '<i class="fas fa-broadcast-tower mr-2"></i>Live: READY';
      } else {
        liveBadge.className = 'badge badge-danger px-4 py-2';
        liveBadge.innerHTML = '<i class="fas fa-broadcast-tower mr-2"></i>Live: NOT READY';
      }
      liveBadge.style.fontSize = '1.1rem';
    }

    // Legacy badge (keep for backwards compatibility)
    const legacyBadge = document.getElementById('live-readiness-badge');
    if (legacyBadge) {
      if (data.paperReady || data.liveReady) {
        legacyBadge.className = 'badge badge-success';
        legacyBadge.textContent = data.liveReady ? 'LIVE READY' : 'PAPER READY';
      } else {
        legacyBadge.className = 'badge badge-danger';
        legacyBadge.textContent = 'NOT READY';
      }
    }

    // Update individual items
    updateReadinessRow('no-trade', !data.noTradeActive);
    updateReadinessRow('live-enabled', data.liveEnabled);
    updateReadinessRow('paper-connected', data.paperConnected);
    updateReadinessRow('live-connected', data.liveConnected);
    updateReadinessRow('isolation-tests', data.isolationPassed);
    updateReadinessRow('no-active-causes', data.activeCauses === 0);
    updateReadinessRow('enabled-instances', data.enabledInstances > 0);
    updateReadinessRow('promoted-instances', data.promotedInstances > 0);
  });
}

function updateReadinessRow(requirement, isReady) {
  const row = document.querySelector('[data-requirement="' + requirement + '"]');
  if (!row) return;

  const indicator = row.querySelector('.status-indicator');
  const badge = row.querySelector('.badge');

  if (isReady) {
    indicator.className = 'status-indicator status-green';
    badge.className = 'badge badge-success';
    badge.textContent = 'OK';
  } else {
    indicator.className = 'status-indicator status-red';
    badge.className = 'badge badge-danger';
    badge.textContent = 'BLOCKING';
  }
}

function updateGlobalSwitches() {
  const data = currentState;

  updateSwitchBadge('switch-no-trade', data.noTradeActive, 'true', 'false', 'danger', 'success');
  updateSwitchBadge('switch-live-enabled', data.liveEnabled, 'true', 'false', 'success', 'secondary');
  updateSwitchBadge('switch-force-paper', data.forcePaper, 'true', 'false', 'warning', 'secondary');
}

function updateSwitchBadge(id, value, trueText, falseText, trueClass, falseClass) {
  const el = document.getElementById(id);
  if (!el) return;
  el.innerHTML = '<span class="badge badge-' + (value ? trueClass : falseClass) + '">' +
    (value ? trueText : falseText) + '</span>';
}

function updateTrackedStates() {
  const daysEl = document.getElementById('no-trade-days');
  if (daysEl && currentState.noTradeDays !== undefined) {
    daysEl.textContent = currentState.noTradeDays;
    daysEl.className = 'text-center font-weight-bold';
    if (currentState.noTradeDays > 30) {
      daysEl.classList.add('days-red');
    } else if (currentState.noTradeDays > 14) {
      daysEl.classList.add('days-amber');
    }
  }
}

function refreshAccounts() {
  fetchAccounts().then(data => {
    const tabs = document.getElementById('accountTabs');
    const content = document.getElementById('accountTabContent');
    const loading = document.getElementById('accounts-loading');
    const noAccounts = document.getElementById('no-accounts');

    loading.classList.add('d-none');

    if (!data.accounts || data.accounts.length === 0) {
      noAccounts.classList.remove('d-none');
      return;
    }

    tabs.innerHTML = '';
    content.innerHTML = '';

    data.accounts.forEach((account, index) => {
      // Create tab
      const tabTemplate = document.getElementById('account-tab-template');
      const tab = tabTemplate.content.cloneNode(true);
      const tabLink = tab.querySelector('a');
      tabLink.href = '#account-' + account.id;
      tabLink.setAttribute('aria-controls', 'account-' + account.id);
      tabLink.querySelector('.account-name').textContent = account.displayName;
      tabLink.querySelector('.account-type').textContent = account.type;
      tabLink.querySelector('.account-type').className = 'badge ml-2 badge-' +
        (account.type === 'live' ? 'danger' : 'success');
      if (index === 0) tabLink.classList.add('active');
      tabs.appendChild(tab);

      // Create pane
      const paneTemplate = document.getElementById('account-pane-template');
      const pane = paneTemplate.content.cloneNode(true);
      const paneDiv = pane.querySelector('.tab-pane');
      paneDiv.id = 'account-' + account.id;
      paneDiv.setAttribute('aria-labelledby', 'account-' + account.id + '-tab');
      if (index === 0) {
        paneDiv.classList.add('show', 'active');
      }

      // Set up mode buttons
      pane.querySelectorAll('.mode-btn').forEach(btn => {
        btn.dataset.accountId = account.id;
        if (btn.dataset.mode === account.mode) {
          btn.classList.remove('btn-outline-success', 'btn-outline-warning', 'btn-outline-danger');
          btn.classList.add('active', btn.dataset.mode === 'normal' ? 'btn-success' :
            btn.dataset.mode === 'close_only' ? 'btn-warning' : 'btn-danger');
        }
      });

      content.appendChild(pane);

      // Load causes for this account
      loadAccountCauses(account.id);
    });
  });
}

function loadAccountCauses(accountId) {
  fetch('/control/accounts/' + accountId + '/causes')
    .then(r => r.json())
    .then(data => {
      const pane = document.getElementById('account-' + accountId);
      const tbody = pane.querySelector('.causes-table tbody');
      const noCauses = pane.querySelector('.no-causes');
      const countBadge = pane.querySelector('.cause-count');

      tbody.innerHTML = '';

      if (!data.causes || data.causes.length === 0) {
        noCauses.classList.remove('d-none');
        countBadge.textContent = '0';
        return;
      }

      noCauses.classList.add('d-none');
      countBadge.textContent = data.causes.length;

      data.causes.forEach(cause => {
        const row = document.createElement('tr');
        row.innerHTML = `
          <td><code>${cause.causeKey}</code></td>
          <td><span class="badge badge-${cause.mode === 'halt' ? 'danger' : 'warning'}">${cause.mode}</span></td>
          <td class="small">${cause.sourceModule}</td>
          <td class="small">${formatTimestamp(cause.raisedAt)}</td>
          <td>
            <button class="btn btn-sm btn-outline-warning btn-clear-cause"
                    data-account-id="${accountId}"
                    data-cause-key="${cause.causeKey}">
              Clear
            </button>
          </td>
        `;
        tbody.appendChild(row);
      });
    });
}

function refreshInstances() {
  fetchInstances().then(data => {
    const tbody = document.querySelector('#instances-table tbody');
    const loading = document.getElementById('instances-loading');
    const noInstances = document.getElementById('no-instances');
    const enabledCount = document.getElementById('instances-enabled-count');
    const promotedCount = document.getElementById('instances-promoted-count');

    loading.classList.add('d-none');

    if (!data.instances || data.instances.length === 0) {
      noInstances.classList.remove('d-none');
      enabledCount.textContent = '0 enabled';
      promotedCount.textContent = '0 promoted';
      return;
    }

    noInstances.classList.add('d-none');
    tbody.innerHTML = '';

    let enabled = 0;
    let promoted = 0;

    data.instances.forEach(instance => {
      if (instance.enabled) enabled++;
      if (instance.promotedAt) promoted++;

      const template = document.getElementById('instance-row-template');
      const row = template.content.cloneNode(true);
      const tr = row.querySelector('tr');

      tr.dataset.instanceId = instance.id;
      row.querySelector('.instance-id').textContent = instance.id;
      row.querySelector('.strategy-name').textContent = instance.strategyName;

      const accountBadge = row.querySelector('.account-badge');
      accountBadge.textContent = instance.accountId;
      accountBadge.className = 'badge badge-' + (instance.accountType === 'live' ? 'danger' : 'success');

      const statusBadge = row.querySelector('.instance-status .badge');
      if (instance.promotedAt) {
        statusBadge.className = 'badge badge-primary';
        statusBadge.textContent = 'PROMOTED';
        if (instance.rampSessionsRemaining > 0) {
          row.querySelector('.ramping-badge').classList.remove('d-none');
          row.querySelector('.ramping-badge').textContent = 'RAMPING (' + instance.rampSessionsRemaining + ')';
        }
      } else if (instance.enabled) {
        statusBadge.className = 'badge badge-success';
        statusBadge.textContent = 'ENABLED';
      } else {
        statusBadge.className = 'badge badge-secondary';
        statusBadge.textContent = 'DISABLED';
      }

      const circuitBadge = row.querySelector('.circuit-state .badge');
      circuitBadge.textContent = instance.circuitState || 'closed';
      circuitBadge.className = 'badge badge-' +
        (instance.circuitState === 'open' ? 'danger' :
         instance.circuitState === 'half_open' ? 'warning' : 'success');

      // Set up action buttons
      const pauseBtn = row.querySelector('.btn-pause');
      pauseBtn.dataset.instanceId = instance.id;
      pauseBtn.innerHTML = instance.enabled ?
        '<i class="fas fa-pause"></i>' : '<i class="fas fa-play"></i>';
      pauseBtn.title = instance.enabled ? 'Pause' : 'Resume';

      const promoteBtn = row.querySelector('.btn-promote');
      promoteBtn.dataset.instanceId = instance.id;
      promoteBtn.disabled = instance.promotedAt || !instance.promotable;

      const demoteBtn = row.querySelector('.btn-demote');
      demoteBtn.dataset.instanceId = instance.id;
      demoteBtn.disabled = !instance.promotedAt;

      const rearmBtn = row.querySelector('.btn-rearm');
      rearmBtn.dataset.instanceId = instance.id;
      rearmBtn.disabled = instance.circuitState === 'closed';

      tbody.appendChild(row);
    });

    enabledCount.textContent = enabled + ' enabled';
    promotedCount.textContent = promoted + ' promoted';

    // Update filter dropdowns
    updateInstanceFilters(data);
  });
}

function updateInstanceFilters(data) {
  const accountFilter = document.getElementById('instance-filter-account');
  const accounts = [...new Set(data.instances.map(i => i.accountId))];

  // Keep current selection
  const currentValue = accountFilter.value;

  // Clear and repopulate
  accountFilter.innerHTML = '<option value="">All Accounts</option>';
  accounts.forEach(accountId => {
    const option = document.createElement('option');
    option.value = accountId;
    option.textContent = accountId;
    accountFilter.appendChild(option);
  });

  accountFilter.value = currentValue;
}

function refreshRules() {
  fetchRules().then(data => {
    const tbody = document.querySelector('#rules-table tbody');
    const loading = document.getElementById('rules-loading');
    const noRules = document.getElementById('no-rules');

    loading.classList.add('d-none');

    if (!data.rules || data.rules.length === 0) {
      noRules.classList.remove('d-none');
      return;
    }

    noRules.classList.add('d-none');
    tbody.innerHTML = '';

    data.rules.forEach(rule => {
      const template = document.getElementById('rule-row-template');
      const row = template.content.cloneNode(true);
      const tr = row.querySelector('tr');

      tr.dataset.ruleId = rule.id;
      row.querySelector('.rule-name').textContent = rule.name;
      row.querySelector('.rule-description').textContent = rule.description;
      row.querySelector('.rule-vetoes .badge').textContent = rule.vetoesToday || 0;

      const toggleBtn = row.querySelector('.rule-toggle-btn');
      toggleBtn.dataset.ruleId = rule.id;
      toggleBtn.className = 'btn btn-sm ' + (rule.enabled ? 'btn-success' : 'btn-outline-danger');
      toggleBtn.textContent = rule.enabled ? 'Enabled' : 'Disabled';

      tbody.appendChild(row);
    });
  });
}

function refreshFlags() {
  fetchFlags().then(data => {
    const tbody = document.querySelector('#flags-table tbody');
    const loading = document.getElementById('flags-loading');
    const noFlags = document.getElementById('no-flags');

    loading.classList.add('d-none');

    if (!data.flags || data.flags.length === 0) {
      noFlags.classList.remove('d-none');
      return;
    }

    noFlags.classList.add('d-none');
    tbody.innerHTML = '';

    data.flags.forEach((flag, index) => {
      const template = document.getElementById('flag-row-template');
      const row = template.content.cloneNode(true);
      const tr = row.querySelector('tr');

      tr.dataset.flagId = flag.id;
      row.querySelector('.flag-name').textContent = flag.name;
      row.querySelector('.flag-description').textContent = flag.description;
      row.querySelector('.flag-effect').textContent = flag.effect;

      const toggle = row.querySelector('.flag-toggle');
      toggle.id = 'flag-toggle-' + index;
      toggle.checked = flag.enabled;
      toggle.dataset.flagId = flag.id;

      const label = row.querySelector('.flag-toggle-label');
      label.setAttribute('for', 'flag-toggle-' + index);

      tbody.appendChild(row);
    });
  });
}

function refreshAuditTrail() {
  const filter = document.getElementById('audit-filter-action').value;

  fetchAuditTrail(filter).then(data => {
    const tbody = document.querySelector('#audit-table tbody');
    const loading = document.getElementById('audit-loading');
    const noAudit = document.getElementById('no-audit');

    loading.classList.add('d-none');

    if (!data.history || data.history.length === 0) {
      noAudit.classList.remove('d-none');
      return;
    }

    noAudit.classList.add('d-none');
    tbody.innerHTML = '';

    data.history.forEach(entry => {
      const template = document.getElementById('audit-row-template');
      const row = template.content.cloneNode(true);

      row.querySelector('.audit-timestamp').textContent = formatTimestamp(entry.timestamp);
      row.querySelector('.audit-actor').textContent = entry.actor;

      const actionBadge = row.querySelector('.audit-action .badge');
      actionBadge.textContent = entry.action;
      actionBadge.className = 'badge badge-' + getActionBadgeClass(entry.action);

      row.querySelector('.audit-target').textContent = entry.target || '-';
      row.querySelector('.audit-reason').textContent = entry.reason || '-';

      const resultBadge = row.querySelector('.audit-result .badge');
      resultBadge.textContent = entry.result;
      resultBadge.className = 'badge badge-' + (entry.result === 'success' ? 'success' : 'danger');

      tbody.appendChild(row);
    });
  });
}

function getActionBadgeClass(action) {
  const classes = {
    'kill-switch': 'danger',
    'force-paper': 'warning',
    'wind-down': 'secondary',
    'mode-change': 'info',
    'clear-cause': 'warning',
    'promote': 'primary',
    'demote': 'warning',
    'instance-toggle': 'info',
    'rule-toggle': 'info',
    'reload-config': 'secondary',
    'reconcile': 'secondary',
    'backup': 'secondary',
    'test-notification': 'secondary'
  };
  return classes[action] || 'secondary';
}

function refreshAll() {
  updateLiveReadiness();
  refreshAccounts();
  refreshInstances();
  refreshRules();
  refreshFlags();
  refreshAuditTrail();
}

// ============================================================================
// Event Handlers
// ============================================================================

function setupEventHandlers() {
  // Confirm modal submit
  document.getElementById('confirmModalSubmit').addEventListener('click', handleConfirmSubmit);

  // Emergency controls
  document.querySelectorAll('[data-action]').forEach(btn => {
    btn.addEventListener('click', function() {
      const action = this.dataset.action;
      const consequences = this.dataset.consequences;

      if (this.dataset.confirm === 'true') {
        showConfirmModal({
          title: 'Confirm ' + action.replace('-', ' ').toUpperCase(),
          message: 'Are you sure you want to execute this action?',
          consequences: consequences,
          action: action,
          data: {},
          buttonClass: action === 'kill-switch' ? 'btn-danger' : 'btn-warning',
          buttonText: 'Execute',
          successMessage: 'Action executed successfully'
        });
      } else {
        executeAction(action, {})
          .then(result => {
            if (result.success !== false) {
              showAlert('success', 'Action completed');
              refreshAll();
            } else {
              showAlert('danger', result.error || 'Action failed');
            }
          });
      }
    });
  });

  // Manual actions
  document.querySelectorAll('#btn-reload-config, #btn-reconcile, #btn-backup, #btn-test-notification').forEach(btn => {
    btn.addEventListener('click', function() {
      const action = this.dataset.action;
      const resultDiv = document.getElementById('manual-action-result');
      const resultText = document.getElementById('manual-action-result-text');

      this.disabled = true;
      this.innerHTML = '<i class="fas fa-spinner fa-spin mr-2"></i>Processing...';

      executeAction(action, {})
        .then(result => {
          if (result.success !== false) {
            resultDiv.className = 'alert alert-success mt-3';
            resultText.textContent = result.message || 'Action completed successfully';
          } else {
            resultDiv.className = 'alert alert-danger mt-3';
            resultText.textContent = result.error || 'Action failed';
          }
          resultDiv.classList.remove('d-none');
        })
        .catch(err => {
          resultDiv.className = 'alert alert-danger mt-3';
          resultText.textContent = err.message || 'Action failed';
          resultDiv.classList.remove('d-none');
        })
        .finally(() => {
          this.disabled = false;
          this.innerHTML = this.innerHTML.replace('<i class="fas fa-spinner fa-spin mr-2"></i>Processing...',
            this.querySelector('i').outerHTML + ' ' + this.textContent.trim());
          refreshAuditTrail();
        });
    });
  });

  // Audit filter
  document.getElementById('audit-filter-action').addEventListener('change', refreshAuditTrail);
  document.getElementById('btn-refresh-audit').addEventListener('click', refreshAuditTrail);

  // Instance filters
  document.getElementById('instance-filter-account').addEventListener('change', filterInstances);
  document.getElementById('instance-filter-status').addEventListener('change', filterInstances);
  document.getElementById('instance-search').addEventListener('input', filterInstances);

  // Delegated event handlers for dynamic content
  document.addEventListener('click', function(e) {
    // Clear cause button
    if (e.target.classList.contains('btn-clear-cause')) {
      const accountId = e.target.dataset.accountId;
      const causeKey = e.target.dataset.causeKey;
      showConfirmModal({
        title: 'Clear Mode Cause',
        message: 'Clear cause: <code>' + causeKey + '</code>',
        consequences: 'Clearing this cause may allow trading to resume.',
        action: 'clear-cause',
        data: { accountId, causeKey },
        buttonClass: 'btn-warning',
        successMessage: 'Cause cleared'
      });
    }

    // Instance action buttons
    if (e.target.closest('.btn-pause')) {
      const btn = e.target.closest('.btn-pause');
      const instanceId = btn.dataset.instanceId;
      const row = btn.closest('tr');
      const isEnabled = row.querySelector('.instance-status .badge').textContent === 'ENABLED' ||
                        row.querySelector('.instance-status .badge').textContent === 'PROMOTED';
      executeAction(isEnabled ? 'instance-disable' : 'instance-enable', { instanceId })
        .then(() => refreshInstances());
    }

    if (e.target.closest('.btn-promote')) {
      const btn = e.target.closest('.btn-promote');
      const instanceId = btn.dataset.instanceId;
      showConfirmModal({
        title: 'Promote Instance',
        message: 'Promote instance <code>' + instanceId + '</code> to live trading.<br>This requires meeting all criteria.',
        consequences: 'This instance will begin live trading with real money.',
        action: 'promote',
        data: { instanceId },
        buttonClass: 'btn-primary',
        successMessage: 'Instance promoted'
      });
    }

    if (e.target.closest('.btn-demote')) {
      const btn = e.target.closest('.btn-demote');
      const instanceId = btn.dataset.instanceId;
      showConfirmModal({
        title: 'Demote Instance',
        message: 'Demote instance <code>' + instanceId + '</code> back to paper trading.',
        action: 'demote',
        data: { instanceId },
        buttonClass: 'btn-warning',
        successMessage: 'Instance demoted'
      });
    }

    if (e.target.closest('.btn-rearm')) {
      const btn = e.target.closest('.btn-rearm');
      const instanceId = btn.dataset.instanceId;
      executeAction('instance-rearm', { instanceId })
        .then(() => refreshInstances());
    }

    // Rule toggle
    if (e.target.classList.contains('rule-toggle-btn')) {
      const ruleId = e.target.dataset.ruleId;
      const isEnabled = e.target.textContent === 'Enabled';

      if (isEnabled) {
        // Disabling requires confirmation
        showConfirmModal({
          title: 'Disable Rule',
          message: 'Disable rule: <code>' + ruleId + '</code>',
          consequences: 'Disabling this rule may affect trading safety.',
          action: 'rule-toggle',
          data: { ruleId, enabled: false },
          buttonClass: 'btn-danger',
          successMessage: 'Rule disabled'
        });
      } else {
        executeAction('rule-toggle', { ruleId, enabled: true })
          .then(() => refreshRules());
      }
    }

    // Account mode buttons
    if (e.target.classList.contains('mode-btn')) {
      const accountId = e.target.dataset.accountId;
      const mode = e.target.dataset.mode;
      const currentMode = e.target.closest('.btn-group').querySelector('.active')?.dataset.mode;

      if (mode === currentMode) return;

      // Safety-increasing (normal -> close_only or halt) is one click
      // Safety-decreasing (halt/close_only -> normal) requires confirmation
      if (mode === 'normal' && (currentMode === 'halt' || currentMode === 'close_only')) {
        showConfirmModal({
          title: 'Resume Normal Trading',
          message: 'Resume normal trading for account <code>' + accountId + '</code>.',
          consequences: 'This will allow new positions to be opened.',
          action: 'mode-change',
          data: { accountId, mode },
          buttonClass: 'btn-success',
          successMessage: 'Mode changed to normal'
        });
      } else {
        executeAction('mode-change', { accountId, mode })
          .then(() => refreshAccounts());
      }
    }
  });

  // Flag toggles
  document.addEventListener('change', function(e) {
    if (e.target.classList.contains('flag-toggle')) {
      const flagId = e.target.dataset.flagId;
      const enabled = e.target.checked;

      if (!enabled) {
        // Disabling may require confirmation for safety flags
        e.target.checked = true; // Revert until confirmed
        showConfirmModal({
          title: 'Disable Feature Flag',
          message: 'Disable feature flag: <code>' + flagId + '</code>',
          consequences: 'Disabling this feature may change system behavior.',
          action: 'flag-toggle',
          data: { flagId, enabled: false },
          buttonClass: 'btn-warning',
          successMessage: 'Flag disabled'
        });
      } else {
        executeAction('flag-toggle', { flagId, enabled: true })
          .then(() => refreshFlags());
      }
    }
  });
}

function filterInstances() {
  const accountFilter = document.getElementById('instance-filter-account').value;
  const statusFilter = document.getElementById('instance-filter-status').value;
  const searchFilter = document.getElementById('instance-search').value.toLowerCase();

  document.querySelectorAll('#instances-table tbody tr').forEach(row => {
    const instanceId = row.dataset.instanceId;
    const accountId = row.querySelector('.account-badge').textContent;
    const status = row.querySelector('.instance-status .badge').textContent.toLowerCase();

    let visible = true;

    if (accountFilter && accountId !== accountFilter) visible = false;
    if (statusFilter && !status.includes(statusFilter)) visible = false;
    if (searchFilter && !instanceId.toLowerCase().includes(searchFilter)) visible = false;

    row.style.display = visible ? '' : 'none';
  });
}

// ============================================================================
// Utility Functions
// ============================================================================

function formatTimestamp(ts) {
  if (!ts) return '-';
  const date = new Date(ts);
  return date.toLocaleString();
}

function showAlert(type, message) {
  // Create alert element
  const alert = document.createElement('div');
  alert.className = 'alert alert-' + type + ' alert-dismissible fade show';
  alert.setAttribute('role', 'alert');
  alert.innerHTML = message +
    '<button type="button" class="close" data-dismiss="alert"><span>&times;</span></button>';

  // Insert at top of container
  const container = document.querySelector('.container-fluid');
  container.insertBefore(alert, container.firstChild);

  // Auto-dismiss after 5 seconds
  setTimeout(() => {
    $(alert).alert('close');
  }, 5000);
}

// ============================================================================
// Control Harness - Phase 4.1
// ============================================================================

let harnessRefreshInterval = null;

function fetchHarnessMetrics() {
  return fetch('/control/harness/metrics').then(r => r.json());
}

function startHarness() {
  const seedInput = document.getElementById('harness-seed-input');
  const seed = seedInput.value.trim() || undefined;

  return fetch('/control/harness/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ seed })
  }).then(r => r.json());
}

function stopHarness() {
  return fetch('/control/harness/stop', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reason: 'Manual stop via Control Center' })
  }).then(r => r.json());
}

function refreshHarness() {
  fetchHarnessMetrics().then(data => {
    updateHarnessUI(data);
  }).catch(err => {
    console.error('Failed to fetch harness metrics:', err);
  });
}

function updateHarnessUI(data) {
  if (!data || data.error || !data.metrics) {
    if (data && data.error) console.error('Harness metrics error:', data.error);
    return;
  }
  const statusBadge = document.getElementById('harness-status-badge');
  const startBtn = document.getElementById('btn-harness-start');
  const stopBtn = document.getElementById('btn-harness-stop');
  const seedInput = document.getElementById('harness-seed-input');

  // Update status badge
  if (data.running) {
    statusBadge.className = 'badge badge-success';
    statusBadge.textContent = 'Running';
    startBtn.disabled = true;
    stopBtn.disabled = false;
    seedInput.disabled = true;
  } else {
    statusBadge.className = 'badge badge-secondary';
    statusBadge.textContent = 'Stopped';
    startBtn.disabled = false;
    stopBtn.disabled = true;
    seedInput.disabled = false;
  }

  // Update metrics
  const metrics = data.metrics;
  document.getElementById('harness-cycles-total').textContent = metrics.totalCycles || '0';
  document.getElementById('harness-cycles-passed').textContent = metrics.passed || '0';
  document.getElementById('harness-cycles-failed').textContent = metrics.failed || '0';
  document.getElementById('harness-trades-per-hour').textContent =
    metrics.tradesPerHour ? metrics.tradesPerHour.toFixed(1) : '-';
  document.getElementById('harness-avg-latency').textContent =
    metrics.avgFillLatencyMs ? metrics.avgFillLatencyMs + 'ms' : '-';

  // Update current cycle
  const currentCycleCard = document.getElementById('harness-current-cycle');
  if (data.currentCycle && data.running) {
    currentCycleCard.classList.remove('d-none');
    document.getElementById('current-cycle-number').textContent = data.currentCycle.cycleNumber || '-';

    const dirBadge = document.getElementById('current-cycle-direction');
    dirBadge.textContent = data.currentCycle.direction || '-';
    dirBadge.className = 'badge badge-' +
      (data.currentCycle.direction === 'long' ? 'success' :
       data.currentCycle.direction === 'short' ? 'danger' : 'secondary');

    const flipBadge = document.getElementById('current-cycle-flip');
    if (data.currentCycle.isFlip) {
      flipBadge.classList.remove('d-none');
    } else {
      flipBadge.classList.add('d-none');
    }

    document.getElementById('current-cycle-phase').textContent = data.currentCycle.phase || '-';

    // Time in phase
    if (data.currentCycle.phaseEnteredAt) {
      const elapsed = Math.floor((Date.now() - data.currentCycle.phaseEnteredAt) / 1000);
      document.getElementById('current-cycle-time').textContent = formatDuration(elapsed);
    } else {
      document.getElementById('current-cycle-time').textContent = '-';
    }

    // Entry status
    const entryBadge = document.getElementById('current-cycle-entry');
    if (data.currentCycle.entryFilled) {
      entryBadge.className = 'badge badge-success';
      entryBadge.textContent = 'Filled';
    } else if (data.currentCycle.phase === 'HOLDING' || data.currentCycle.phase === 'CLOSING') {
      entryBadge.className = 'badge badge-warning';
      entryBadge.textContent = 'Pending';
    } else {
      entryBadge.className = 'badge badge-secondary';
      entryBadge.textContent = '-';
    }

    // Update seed display
    if (data.currentCycle.seed) {
      seedInput.value = data.currentCycle.seed;
    }
  } else {
    currentCycleCard.classList.add('d-none');
  }

  // Update recent cycles table
  const tbody = document.getElementById('harness-recent-tbody');
  if (!data.recentCycles || data.recentCycles.length === 0) {
    tbody.innerHTML = '<tr><td colspan="6" class="text-center text-muted">No cycles yet</td></tr>';
  } else {
    tbody.innerHTML = data.recentCycles.map(cycle => {
      const outcomeClass = cycle.outcome === 'completed' ? 'success' :
                           cycle.outcome === 'stopped_out' ? 'warning' :
                           cycle.outcome === 'in_progress' ? 'info' : 'danger';
      const dirClass = cycle.direction === 'long' ? 'success' : 'danger';
      const checksHtml = cycle.passed ?
        '<span class="text-success"><i class="fas fa-check"></i> All</span>' :
        '<span class="text-danger" title="' + (cycle.checksFailed || []).join(', ') + '">' +
        '<i class="fas fa-times"></i> ' + (cycle.checksFailed || []).length + ' failed</span>';

      return `
        <tr>
          <td><strong>${cycle.cycleNumber}</strong></td>
          <td><span class="badge badge-${dirClass}">${cycle.direction}</span></td>
          <td><span class="badge badge-${outcomeClass}">${cycle.outcome}</span></td>
          <td>${checksHtml}</td>
          <td>${cycle.holdDurationMs ? formatDuration(Math.round(cycle.holdDurationMs / 1000)) : '-'}</td>
          <td>${cycle.entryLatencyMs ? cycle.entryLatencyMs + 'ms' : '-'}</td>
        </tr>
      `;
    }).join('');
  }
}

function formatDuration(seconds) {
  if (seconds < 60) return seconds + 's';
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return mins + 'm ' + secs + 's';
}

function setupHarnessEventHandlers() {
  const startBtn = document.getElementById('btn-harness-start');
  const stopBtn = document.getElementById('btn-harness-stop');
  const copyBtn = document.getElementById('btn-copy-seed');

  if (startBtn) {
    startBtn.addEventListener('click', function() {
      this.disabled = true;
      this.innerHTML = '<i class="fas fa-spinner fa-spin mr-1"></i>Starting...';

      startHarness()
        .then(result => {
          if (result.success) {
            showAlert('success', 'Harness ' + result.instanceId + ' started with seed: ' + result.seed);
            refreshHarness();
          } else {
            showAlert('danger', result.error || 'Failed to start harness');
          }
        })
        .catch(err => {
          showAlert('danger', err.message || 'Failed to start harness');
        })
        .finally(() => {
          this.innerHTML = '<i class="fas fa-play mr-1"></i>Start';
          refreshHarness();
        });
    });
  }

  if (stopBtn) {
    stopBtn.addEventListener('click', function() {
      this.disabled = true;
      this.innerHTML = '<i class="fas fa-spinner fa-spin mr-1"></i>Stopping...';

      stopHarness()
        .then(result => {
          if (result.success) {
            const holding = result.openPositions && result.openPositions.length;
            showAlert(holding ? 'warning' : 'info', result.message || 'Harness stopped');
            refreshHarness();
          } else {
            showAlert('danger', result.error || 'Failed to stop harness');
          }
        })
        .catch(err => {
          showAlert('danger', err.message || 'Failed to stop harness');
        })
        .finally(() => {
          this.innerHTML = '<i class="fas fa-stop mr-1"></i>Stop';
          refreshHarness();
        });
    });
  }

  if (copyBtn) {
    copyBtn.addEventListener('click', function() {
      const seedInput = document.getElementById('harness-seed-input');
      if (seedInput.value) {
        navigator.clipboard.writeText(seedInput.value).then(() => {
          $('#seedCopyModal').modal('show');
          setTimeout(() => $('#seedCopyModal').modal('hide'), 1500);
        });
      }
    });
  }

  // Auto-refresh harness every 2 seconds when running
  harnessRefreshInterval = setInterval(() => {
    const statusBadge = document.getElementById('harness-status-badge');
    if (statusBadge && statusBadge.textContent === 'Running') {
      refreshHarness();
    }
  }, 2000);
}

// ============================================================================
// Initialization
// ============================================================================

document.addEventListener('DOMContentLoaded', function() {
  connectSSE();
  setupEventHandlers();
  setupHarnessEventHandlers();
  refreshAll();
  refreshHarness();
});
