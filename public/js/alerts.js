/**
 * Alert System JavaScript
 * Phase 2.5: Frontend alert management
 */

class AlertManagerUI {
  constructor() {
    this.pollInterval = 30000; // 30 seconds
    this.pollTimer = null;
    this.isLoading = false;
    this.loadingAlerts = false; // Flag to prevent multiple simultaneous loads
  }

  /**
   * Initialize alert system
   */
  init() {
    const badgeElement = document.getElementById('alertsBadgeCount');
    if (!badgeElement) {
      console.debug('ℹ️ Alerts UI elements not found, skipping initialization');
      return;
    }
    this.updateBadgeCount();
    
    // Phase 0: Set up polling for badge count and register with SessionManager
    this.pollTimer = setInterval(() => {
      this.updateBadgeCount();
    }, this.pollInterval);
    
    // Phase 0: Register alert polling with SessionManager
    if (window.sessionManager && this.pollTimer) {
      window.sessionManager.registerPollingInterval(this.pollTimer);
    }
    
    // Phase 0: Listen for session-invalid event to stop polling
    const self = this;
    window.addEventListener('session-invalid', function() {
      console.log('🛑 [ALERTS] Session invalid event received, stopping polling...');
      if (self.pollTimer) {
        clearInterval(self.pollTimer);
        self.pollTimer = null;
      }
    });

    // Load alerts when dropdown is shown
    // Use event delegation to handle clicks on the alerts dropdown
    document.addEventListener('click', (e) => {
      const alertsDropdown = document.getElementById('alertsDropdown');
      const dropdownMenu = document.getElementById('alertsDropdownMenu');
      
      // Check if the alerts dropdown was clicked or is now shown
      if (alertsDropdown && dropdownMenu && 
          (e.target.closest('#alertsDropdown') || 
           dropdownMenu.classList.contains('show') || 
           dropdownMenu.style.display === 'block')) {
        
        // Only load if dropdown is actually visible
        if (dropdownMenu.classList.contains('show') || dropdownMenu.style.display === 'block') {
          // Load alerts when dropdown becomes visible
          if (!this.loadingAlerts) {
            this.loadingAlerts = true;
            setTimeout(() => {
              this.loadAlerts().finally(() => {
                this.loadingAlerts = false;
              });
            }, 50);
          }
        }
      }
    });
    
    // Also listen for Bootstrap dropdown events if jQuery is available
    if (typeof jQuery !== 'undefined') {
      $(document).ready(() => {
        $('#alertsDropdown').on('show.bs.dropdown', () => {
          if (!this.loadingAlerts) {
            this.loadingAlerts = true;
            this.loadAlerts().finally(() => {
              this.loadingAlerts = false;
            });
          }
        });
      });
    }

    // Phase 2.6: Clear visible alerts button
    const clearVisibleBtn = document.getElementById('clearVisibleAlertsBtn');
    if (clearVisibleBtn) {
      clearVisibleBtn.addEventListener('click', async (e) => {
        e.preventDefault();
        e.stopPropagation();
        await this.clearVisibleAlerts();
      });
    }
  }

  /**
   * Update badge count
   */
  async updateBadgeCount() {
    try {
      const response = await fetch('/api/alerts/unread-count', {
        credentials: 'include'
      });
      const result = await response.json();
      
      if (result.success) {
        const badgeElement = document.getElementById('alertsBadgeCount');
        if (badgeElement) {
          if (result.count > 0) {
            badgeElement.textContent = result.count > 99 ? '99+' : result.count.toString();
            badgeElement.style.display = 'block';
          } else {
            badgeElement.style.display = 'none';
          }
        }
      }
    } catch (error) {
      console.error('Error updating alert badge count:', error);
    }
  }

  /**
   * Load alerts into dropdown
   */
  async loadAlerts() {
    if (this.isLoading) {
      console.log('⚠️ Alerts already loading, skipping...');
      return;
    }
    this.isLoading = true;

    const alertsList = document.getElementById('alertsList');
    if (!alertsList) {
      console.error('❌ alertsList element not found');
      this.isLoading = false;
      return;
    }

    console.log('📡 Loading alerts from API...');

    try {
      alertsList.innerHTML = '<div class="dropdown-item-text text-center text-muted py-3"><i class="fas fa-spinner fa-spin"></i> Loading alerts...</div>';

      const response = await fetch('/api/alerts/recent?limit=20', {
        credentials: 'include',
        headers: {
          'Accept': 'application/json',
          'Content-Type': 'application/json'
        }
      });

      console.log('📡 API Response status:', response.status);

      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }

      const result = await response.json();
      console.log('📡 API Response:', result);

      if (result.success) {
        if (result.alerts && result.alerts.length > 0) {
          console.log(`✅ Loaded ${result.alerts.length} alerts`);
          alertsList.innerHTML = '';
          
          result.alerts.forEach(alert => {
            const alertElement = this.createAlertElement(alert);
            alertsList.appendChild(alertElement);
          });

          const showAllLink = document.getElementById('showAllAlertsLink');
          if (showAllLink) {
            showAllLink.style.display = 'block';
          }
        } else {
          console.log('ℹ️ No alerts found');
          alertsList.innerHTML = '<div class="dropdown-item-text text-center text-muted py-3">No alerts</div>';
          const showAllLink = document.getElementById('showAllAlertsLink');
          if (showAllLink) {
            showAllLink.style.display = 'none';
          }
        }
      } else {
        throw new Error(result.error || 'Failed to load alerts');
      }
    } catch (error) {
      console.error('❌ Error loading alerts:', error);
      console.error('❌ Error details:', {
        message: error.message,
        stack: error.stack
      });
      const alertsList = document.getElementById('alertsList');
      if (alertsList) {
        alertsList.innerHTML = `<div class="dropdown-item-text text-center text-danger py-3">
          <i class="fas fa-exclamation-circle"></i> Error loading alerts: ${this.escapeHtml(error.message)}
        </div>`;
      }
    } finally {
      this.isLoading = false;
      console.log('✅ Alerts loading complete');
    }
  }

  /**
   * Create alert element for dropdown
   */
  createAlertElement(alert) {
    const alertItem = document.createElement('a');
    alertItem.className = 'dropdown-item d-flex align-items-center';
    alertItem.href = '#';
    alertItem.dataset.alertId = alert.id;

    // Determine icon and color based on severity
    let iconClass = 'fas fa-info-circle';
    let iconBgClass = 'bg-primary';
    if (alert.severity === 'warning') {
      iconClass = 'fas fa-exclamation-triangle';
      iconBgClass = 'bg-warning';
    } else if (alert.severity === 'critical') {
      iconClass = 'fas fa-exclamation-circle';
      iconBgClass = 'bg-danger';
    }

    // Format date
    const date = new Date(alert.created_at);
    const dateString = date.toLocaleDateString('en-US', { 
      month: 'short', 
      day: 'numeric', 
      year: 'numeric' 
    });

    alertItem.innerHTML = `
      <div class="mr-3">
        <div class="icon-circle ${iconBgClass}">
          <i class="${iconClass} text-white"></i>
        </div>
      </div>
      <div class="flex-grow-1">
        <div class="small text-gray-500">${dateString}</div>
        <span class="font-weight-bold">${this.escapeHtml(alert.title)}</span>
        ${!alert.acknowledged ? '<span class="badge badge-danger badge-sm ml-2">New</span>' : ''}
      </div>
      ${!alert.acknowledged ? `
        <button class="btn btn-sm btn-link text-gray-400 ml-2 acknowledge-alert-btn" 
                data-alert-id="${alert.id}" 
                title="Mark as read">
          <i class="fas fa-check"></i>
        </button>
      ` : ''}
    `;

    // Add click handler for acknowledgment
    if (!alert.acknowledged) {
      const ackBtn = alertItem.querySelector('.acknowledge-alert-btn');
      if (ackBtn) {
        ackBtn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          this.acknowledgeAlert(alert.id);
        });
      }
    }

    // Add click handler for alert item
    alertItem.addEventListener('click', (e) => {
      e.preventDefault();
      // Future: Could navigate to alert details or related page
    });

    return alertItem;
  }

  /**
   * Acknowledge an alert
   */
  async acknowledgeAlert(alertId) {
    try {
      const response = await fetch(`/api/alerts/${alertId}/acknowledge`, {
        method: 'POST',
        credentials: 'include'
      });
      
      const result = await response.json();
      
      if (result.success) {
        // Reload alerts and update badge
        await this.loadAlerts();
        await this.updateBadgeCount();
      }
    } catch (error) {
      console.error('Error acknowledging alert:', error);
      alert('Failed to acknowledge alert. Please try again.');
    }
  }

  /**
   * Escape HTML to prevent XSS
   */
  escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }

  /**
   * Phase 2.6: Clear all visible alerts (mark as acknowledged)
   */
  async clearVisibleAlerts() {
    try {
      const alertsList = document.getElementById('alertsList');
      const alertItems = alertsList.querySelectorAll('[data-alert-id]');
      const alertIds = Array.from(alertItems)
        .map(item => parseInt(item.dataset.alertId, 10))
        .filter(id => !isNaN(id));

      if (alertIds.length === 0) {
        return;
      }

      const response = await fetch('/api/alerts/bulk-acknowledge', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        credentials: 'include',
        body: JSON.stringify({ alertIds })
      });

      const result = await response.json();

      if (result.success) {
        // Reload alerts and update badge
        await this.loadAlerts();
        await this.updateBadgeCount();
        
        // Show success notification
        this.showNotification(`Cleared ${result.count} alert(s)`, 'success');
      }
    } catch (error) {
      console.error('Error clearing visible alerts:', error);
      this.showNotification('Failed to clear alerts', 'error');
    }
  }

  /**
   * Phase 2.6: Show notification (simple toast-style)
   */
  showNotification(message, type = 'info') {
    // Simple notification - could be enhanced with a toast library
    const notification = document.createElement('div');
    notification.className = `alert alert-${type === 'error' ? 'danger' : 'success'} alert-dismissible fade show position-fixed`;
    notification.style.cssText = 'top: 20px; right: 20px; z-index: 9999; min-width: 300px;';
    notification.innerHTML = `
      ${message}
      <button type="button" class="close" data-dismiss="alert">
        <span>&times;</span>
      </button>
    `;
    document.body.appendChild(notification);
    
    // Auto-remove after 3 seconds
    setTimeout(() => {
      if (notification.parentNode) {
        notification.remove();
      }
    }, 3000);
  }

  /**
   * Cleanup (stop polling)
   */
  destroy() {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }
}

// Initialize on page load
document.addEventListener('DOMContentLoaded', () => {
  window.alertManagerUI = new AlertManagerUI();
  window.alertManagerUI.init();
});

