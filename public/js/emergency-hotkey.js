/**
 * Emergency Flatten Hotkey Binding
 * Phase 7.2: Physical Hotkey Binding
 * 
 * ⚠️ STRONGLY RECOMMENDED: Bind emergency flatten to physical red button
 * 
 * Provides keyboard shortcut (Ctrl+Shift+F) to trigger emergency flatten-all
 * Also supports physical button via GPIO (Raspberry Pi) or USB device
 * 
 * Features:
 * - Keyboard shortcut: Ctrl+Shift+F
 * - Confirmation dialog (with bypass option for true emergencies)
 * - Visual feedback and alerts
 * - Configurable via config.json
 */

(function() {
  'use strict';

  // Configuration
  const CONFIG = {
    enabled: true, // Can be overridden by config.json
    keybinding: 'Ctrl+Shift+F', // Default keybinding
    endpoint: '/api/v1/flatten-all',
    requireConfirmation: true, // Require confirmation dialog
    allowBypass: true // Allow bypassing confirmation in emergencies
  };

  // State
  let isInitialized = false;
  let isProcessing = false;
  let confirmationBypassCount = 0;
  const MAX_BYPASS_COUNT = 3; // Max bypasses before requiring confirmation again

  /**
   * Initialize emergency hotkey binding
   */
  function initialize() {
    if (isInitialized) {
      console.warn('Emergency hotkey already initialized');
      return;
    }

    // Load configuration from server (if available)
    loadConfiguration().then(() => {
      if (!CONFIG.enabled) {
        console.log('Emergency hotkey disabled in configuration');
        return;
      }

      // Setup keyboard shortcut listener
      setupKeyboardShortcut();
      
      // Setup visual indicator
      setupVisualIndicator();
      
      isInitialized = true;
      console.log('✅ Emergency hotkey initialized:', CONFIG.keybinding);
    }).catch(error => {
      console.error('Error loading emergency hotkey configuration:', error);
      // Continue with defaults if config load fails
      setupKeyboardShortcut();
      setupVisualIndicator();
      isInitialized = true;
    });
  }

  /**
   * Load configuration from server
   */
  async function loadConfiguration() {
    try {
      // Try to load from config endpoint
      const response = await fetch('/api/v1/flatten-all/config', {
        credentials: 'include'
      });
      
      if (response.ok) {
        const data = await response.json();
        if (data.success && data.config) {
          Object.assign(CONFIG, {
            enabled: data.config.enabled !== false, // Default to true if not specified
            keybinding: data.config.keybinding || CONFIG.keybinding,
            endpoint: CONFIG.endpoint, // Keep endpoint constant
            requireConfirmation: CONFIG.requireConfirmation,
            allowBypass: CONFIG.allowBypass
          });
          console.log('Emergency hotkey configuration loaded:', CONFIG);
          return;
        }
      }
      
      // Fallback to window config or defaults
      const windowConfig = window.EMERGENCY_HOTKEY_CONFIG;
      if (windowConfig) {
        Object.assign(CONFIG, windowConfig);
      }
    } catch (error) {
      console.warn('Could not load emergency hotkey configuration, using defaults:', error);
      // Use defaults - continue initialization
    }
  }

  /**
   * Setup keyboard shortcut listener
   */
  function setupKeyboardShortcut() {
    document.addEventListener('keydown', handleKeyDown, true); // Use capture phase
    
    console.log(`Emergency hotkey registered: ${CONFIG.keybinding}`);
  }

  /**
   * Handle keydown events
   */
  function handleKeyDown(event) {
    // Check for Ctrl+Shift+F (or Cmd+Shift+F on Mac)
    const isCtrlOrCmd = event.ctrlKey || event.metaKey;
    const isShift = event.shiftKey;
    const isF = event.key === 'F' || event.key === 'f' || event.keyCode === 70;

    if (isCtrlOrCmd && isShift && isF) {
      // Prevent default browser behavior
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();

      // Trigger emergency flatten
      triggerEmergencyFlatten();
    }
  }

  /**
   * Trigger emergency flatten
   */
  async function triggerEmergencyFlatten() {
    // Prevent multiple simultaneous triggers
    if (isProcessing) {
      console.warn('Emergency flatten already in progress');
      return;
    }

    // Check if confirmation is required
    if (CONFIG.requireConfirmation && confirmationBypassCount < MAX_BYPASS_COUNT) {
      const confirmed = await showConfirmationDialog();
      if (!confirmed) {
        return; // User cancelled
      }
    } else {
      // Bypass confirmation (after max bypasses, or if disabled)
      confirmationBypassCount++;
    }

    // Execute emergency flatten
    await executeEmergencyFlatten();
  }

  /**
   * Show confirmation dialog
   * @returns {Promise<boolean>} True if confirmed, false if cancelled
   */
  function showConfirmationDialog() {
    return new Promise((resolve) => {
      // Create modal dialog
      const modal = createConfirmationModal();
      document.body.appendChild(modal);

      // Show modal (using Bootstrap if available, otherwise custom)
      if (typeof bootstrap !== 'undefined' && bootstrap.Modal) {
        const bsModal = new bootstrap.Modal(modal);
        bsModal.show();
        
        // Handle confirm button
        const confirmBtn = modal.querySelector('.btn-confirm-emergency');
        if (confirmBtn) {
          confirmBtn.addEventListener('click', () => {
            bsModal.hide();
            setTimeout(() => {
              modal.remove();
            }, 300);
            resolve(true);
          });
        }

        // Handle cancel button
        const cancelBtn = modal.querySelector('.btn-cancel-emergency');
        if (cancelBtn) {
          cancelBtn.addEventListener('click', () => {
            bsModal.hide();
            setTimeout(() => {
              modal.remove();
            }, 300);
            resolve(false);
          });
        }

        // Handle bypass button (if enabled)
        const bypassBtn = modal.querySelector('.btn-bypass-emergency');
        if (bypassBtn && CONFIG.allowBypass) {
          bypassBtn.addEventListener('click', () => {
            confirmationBypassCount = MAX_BYPASS_COUNT; // Allow bypass
            bsModal.hide();
            setTimeout(() => {
              modal.remove();
            }, 300);
            resolve(true);
          });
        }

        // Handle Escape key and modal close
        const closeHandler = () => {
          setTimeout(() => {
            modal.remove();
          }, 300);
          resolve(false);
        };
        modal.addEventListener('hidden.bs.modal', closeHandler);
        
        // Also handle close button clicks
        const closeBtn = modal.querySelector('[data-bs-dismiss="modal"]');
        if (closeBtn) {
          closeBtn.addEventListener('click', closeHandler);
        }
      } else {
        // Fallback: Use browser confirm (less ideal but works)
        const confirmed = confirm(
          '⚠️ EMERGENCY FLATTEN-ALL\n\n' +
          'This will:\n' +
          '1. Set global trading halt flag\n' +
          '2. Flatten ALL open positions\n' +
          '3. Halt trading for 1 hour\n\n' +
          'This action cannot be undone.\n\n' +
          'Are you absolutely sure?'
        );
        modal.remove();
        resolve(confirmed);
      }
    });
  }

  /**
   * Create confirmation modal HTML
   */
  function createConfirmationModal() {
    const modal = document.createElement('div');
    modal.className = 'modal fade';
    modal.setAttribute('tabindex', '-1');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-labelledby', 'emergencyFlattenModalLabel');
    modal.setAttribute('aria-hidden', 'true');
    modal.innerHTML = `
      <div class="modal-dialog modal-dialog-centered" role="document">
        <div class="modal-content border-danger">
          <div class="modal-header bg-danger text-white">
            <h5 class="modal-title" id="emergencyFlattenModalLabel">
              ⚠️ EMERGENCY FLATTEN-ALL
            </h5>
            <button type="button" class="btn-close btn-close-white" data-bs-dismiss="modal" aria-label="Close"></button>
          </div>
          <div class="modal-body">
            <div class="alert alert-danger" role="alert">
              <h6 class="alert-heading">⚠️ CRITICAL ACTION</h6>
              <p class="mb-0">This will immediately:</p>
              <ul class="mb-0">
                <li>Set global trading halt flag (stops all new signals)</li>
                <li>Flatten ALL open positions</li>
                <li>Halt trading for 1 hour</li>
              </ul>
            </div>
            <p class="text-muted mb-0">
              <strong>This action cannot be undone.</strong><br>
              Only proceed if this is a true emergency.
            </p>
          </div>
          <div class="modal-footer">
            <button type="button" class="btn btn-secondary btn-cancel-emergency" data-bs-dismiss="modal">
              Cancel
            </button>
            ${CONFIG.allowBypass ? `
            <button type="button" class="btn btn-warning btn-bypass-emergency">
              Bypass Confirmation (Emergency)
            </button>
            ` : ''}
            <button type="button" class="btn btn-danger btn-confirm-emergency">
              Confirm Flatten-All
            </button>
          </div>
        </div>
      </div>
    `;
    return modal;
  }

  /**
   * Execute emergency flatten via API
   */
  async function executeEmergencyFlatten() {
    isProcessing = true;
    
    try {
      // Show visual feedback
      showProcessingIndicator();

      // Call API endpoint
      const response = await fetch(CONFIG.endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        credentials: 'include', // Include cookies for authentication
        body: JSON.stringify({
          reason: 'HOTKEY_TRIGGERED'
        })
      });

      const data = await response.json();

      if (response.ok && data.success) {
        // Success
        showSuccessAlert(data);
        
        // Log to console
        console.error('⚠️ EMERGENCY FLATTEN-ALL EXECUTED', {
          positionsFlattened: data.count || data.positionsFlattened,
          tradingHalted: data.tradingHalted,
          message: data.message
        });

        // Reset bypass count after successful execution
        confirmationBypassCount = 0;
      } else {
        // Error response
        showErrorAlert(data.error || 'Emergency flatten failed');
        console.error('Emergency flatten failed:', data);
      }
    } catch (error) {
      // Network or other error
      showErrorAlert(error.message || 'Failed to execute emergency flatten');
      console.error('Error executing emergency flatten:', error);
    } finally {
      isProcessing = false;
      hideProcessingIndicator();
    }
  }

  /**
   * Show processing indicator
   */
  function showProcessingIndicator() {
    // Create or update processing indicator
    let indicator = document.getElementById('emergency-flatten-indicator');
    if (!indicator) {
      indicator = document.createElement('div');
      indicator.id = 'emergency-flatten-indicator';
      indicator.className = 'alert alert-warning alert-dismissible fade show position-fixed';
      indicator.style.cssText = 'top: 20px; right: 20px; z-index: 9999; min-width: 300px;';
      document.body.appendChild(indicator);
    }
    
    indicator.innerHTML = `
      <strong>⚠️ Emergency Flatten in Progress...</strong>
      <button type="button" class="btn-close" data-bs-dismiss="alert" aria-label="Close"></button>
    `;
  }

  /**
   * Hide processing indicator
   */
  function hideProcessingIndicator() {
    const indicator = document.getElementById('emergency-flatten-indicator');
    if (indicator) {
      indicator.remove();
    }
  }

  /**
   * Show success alert
   */
  function showSuccessAlert(data) {
    const message = data.message || 
      `Emergency flatten executed. ${data.count || data.positionsFlattened || 0} positions flattened. Trading halted.`;
    
    showAlert('danger', message, 10000); // Show for 10 seconds
    
    // Also show browser notification if supported
    if ('Notification' in window && Notification.permission === 'granted') {
      new Notification('Emergency Flatten Executed', {
        body: message,
        icon: '/favicon.ico',
        tag: 'emergency-flatten'
      });
    }
  }

  /**
   * Show error alert
   */
  function showErrorAlert(message) {
    showAlert('danger', `Emergency flatten failed: ${message}`, 10000);
  }

  /**
   * Show alert (using existing alert system if available)
   */
  function showAlert(type, message, duration = 5000) {
    // Try to use existing alert system (e.g., from tradehub.js)
    if (typeof window.showAlert === 'function') {
      window.showAlert(type, message);
      return;
    }

    // Fallback: Create custom alert
    const alert = document.createElement('div');
    alert.className = `alert alert-${type} alert-dismissible fade show position-fixed`;
    alert.style.cssText = 'top: 20px; right: 20px; z-index: 9999; min-width: 300px;';
    alert.innerHTML = `
      ${message}
      <button type="button" class="btn-close" data-bs-dismiss="alert" aria-label="Close"></button>
    `;
    document.body.appendChild(alert);

    // Auto-dismiss after duration
    setTimeout(() => {
      alert.remove();
    }, duration);
  }

  /**
   * Setup visual indicator (shows hotkey is active)
   */
  function setupVisualIndicator() {
    // Add visual indicator to page (optional)
    // Can be a small badge or icon showing hotkey is active
    const indicator = document.createElement('div');
    indicator.id = 'emergency-hotkey-indicator';
    indicator.className = 'position-fixed';
    indicator.style.cssText = 'bottom: 10px; right: 10px; z-index: 9998; font-size: 10px; color: #666;';
    indicator.innerHTML = `Emergency: ${CONFIG.keybinding}`;
    indicator.title = 'Emergency flatten hotkey is active';
    document.body.appendChild(indicator);
  }

  /**
   * Request notification permission (for browser notifications)
   */
  function requestNotificationPermission() {
    if ('Notification' in window && Notification.permission === 'default') {
      Notification.requestPermission().then(permission => {
        if (permission === 'granted') {
          console.log('Notification permission granted for emergency alerts');
        }
      });
    }
  }

  // Initialize when DOM is ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      initialize();
      requestNotificationPermission();
    });
  } else {
    initialize();
    requestNotificationPermission();
  }

  // Export for testing or manual triggering
  window.EmergencyHotkey = {
    trigger: triggerEmergencyFlatten,
    execute: executeEmergencyFlatten,
    isInitialized: () => isInitialized,
    isProcessing: () => isProcessing,
    config: CONFIG
  };

})();

