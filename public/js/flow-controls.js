/**
 * Flow Control Actions and Modals
 * Handles flow management actions like pause, resume, cancel, retry
 */

class FlowControls {
  constructor() {
    this.activeModals = new Set();
    this.confirmationCallbacks = new Map();
    this.initializeEventListeners();
  }

  /**
   * Initialize event listeners
   */
  initializeEventListeners() {
    // Flow action handlers
    document.addEventListener('click', (e) => {
      if (e.target.matches('[data-flow-action]') || e.target.closest('[data-flow-action]')) {
        const button = e.target.matches('[data-flow-action]') ? e.target : e.target.closest('[data-flow-action]');
        const action = button.getAttribute('data-flow-action');
        const flowId = button.getAttribute('data-flow-id');
        
        if (action && flowId) {
          this.handleFlowAction(action, flowId);
        }
      }
    });

    // Modal confirmations
    document.addEventListener('click', (e) => {
      if (e.target.matches('.modal-confirm-btn')) {
        const modal = e.target.closest('.modal');
        const callback = this.confirmationCallbacks.get(modal);
        if (callback) {
          callback();
          this.closeModal(modal);
        }
      }
    });

    // Modal cancellations
    document.addEventListener('click', (e) => {
      if (e.target.matches('.modal-cancel-btn') || e.target.matches('[data-bs-dismiss="modal"]')) {
        const modal = e.target.closest('.modal');
        if (modal) {
          this.closeModal(modal);
        }
      }
    });
  }

  /**
   * Handle flow action
   */
  async handleFlowAction(action, flowId) {
    console.log(`Flow action: ${action} for flow ${flowId}`);

    switch (action) {
      case 'pause':
        this.showPauseConfirmation(flowId);
        break;
      case 'resume':
        this.showResumeConfirmation(flowId);
        break;
      case 'cancel':
        this.showCancelConfirmation(flowId);
        break;
      case 'retry':
        this.showRetryConfirmation(flowId);
        break;
      case 'clone':
        this.showCloneModal(flowId);
        break;
      case 'view':
        this.showFlowDetailsModal(flowId);
        break;
      case 'edit':
        this.showEditFlowModal(flowId);
        break;
      default:
        console.warn(`Unknown flow action: ${action}`);
    }
  }

  /**
   * Show pause confirmation modal
   */
  showPauseConfirmation(flowId) {
    const modalHtml = `
      <div class="modal-dialog">
        <div class="modal-content">
          <div class="modal-header">
            <h5 class="modal-title">
              <i class="fas fa-pause-circle me-2 text-warning"></i>
              Pause Flow
            </h5>
            <button type="button" class="btn-close" data-bs-dismiss="modal"></button>
          </div>
          <div class="modal-body">
            <div class="alert alert-warning">
              <i class="fas fa-exclamation-triangle me-2"></i>
              <strong>Warning:</strong> Pausing this flow will stop all active jobs but preserve their current state.
            </div>
            <p>Are you sure you want to pause flow <strong>${flowId}</strong>?</p>
            <div class="form-check">
              <input class="form-check-input" type="checkbox" id="pauseImmediately">
              <label class="form-check-label" for="pauseImmediately">
                Pause immediately (may interrupt running jobs)
              </label>
            </div>
          </div>
          <div class="modal-footer">
            <button type="button" class="btn btn-secondary modal-cancel-btn">Cancel</button>
            <button type="button" class="btn btn-warning modal-confirm-btn">
              <i class="fas fa-pause me-1"></i> Pause Flow
            </button>
          </div>
        </div>
      </div>
    `;

    const modal = this.createModal(modalHtml);
    this.confirmationCallbacks.set(modal, () => {
      this.pauseFlow(flowId, document.getElementById('pauseImmediately').checked);
    });
  }

  /**
   * Show resume confirmation modal
   */
  showResumeConfirmation(flowId) {
    const modalHtml = `
      <div class="modal-dialog">
        <div class="modal-content">
          <div class="modal-header">
            <h5 class="modal-title">
              <i class="fas fa-play-circle me-2 text-success"></i>
              Resume Flow
            </h5>
            <button type="button" class="btn-close" data-bs-dismiss="modal"></button>
          </div>
          <div class="modal-body">
            <div class="alert alert-info">
              <i class="fas fa-info-circle me-2"></i>
              Resuming this flow will restart all paused jobs from their current state.
            </div>
            <p>Are you sure you want to resume flow <strong>${flowId}</strong>?</p>
          </div>
          <div class="modal-footer">
            <button type="button" class="btn btn-secondary modal-cancel-btn">Cancel</button>
            <button type="button" class="btn btn-success modal-confirm-btn">
              <i class="fas fa-play me-1"></i> Resume Flow
            </button>
          </div>
        </div>
      </div>
    `;

    const modal = this.createModal(modalHtml);
    this.confirmationCallbacks.set(modal, () => {
      this.resumeFlow(flowId);
    });
  }

  /**
   * Show cancel confirmation modal
   */
  showCancelConfirmation(flowId) {
    const modalHtml = `
      <div class="modal-dialog">
        <div class="modal-content">
          <div class="modal-header">
            <h5 class="modal-title">
              <i class="fas fa-times-circle me-2 text-danger"></i>
              Cancel Flow
            </h5>
            <button type="button" class="btn-close" data-bs-dismiss="modal"></button>
          </div>
          <div class="modal-body">
            <div class="alert alert-danger">
              <i class="fas fa-exclamation-triangle me-2"></i>
              <strong>Warning:</strong> Cancelling this flow will permanently stop all jobs and cannot be undone.
            </div>
            <p>Are you sure you want to cancel flow <strong>${flowId}</strong>?</p>
            <div class="form-check">
              <input class="form-check-input" type="checkbox" id="cleanupResources">
              <label class="form-check-label" for="cleanupResources">
                Clean up all resources and temporary data
              </label>
            </div>
          </div>
          <div class="modal-footer">
            <button type="button" class="btn btn-secondary modal-cancel-btn">Cancel</button>
            <button type="button" class="btn btn-danger modal-confirm-btn">
              <i class="fas fa-times me-1"></i> Cancel Flow
            </button>
          </div>
        </div>
      </div>
    `;

    const modal = this.createModal(modalHtml);
    this.confirmationCallbacks.set(modal, () => {
      this.cancelFlow(flowId, document.getElementById('cleanupResources').checked);
    });
  }

  /**
   * Show retry confirmation modal
   */
  showRetryConfirmation(flowId) {
    const modalHtml = `
      <div class="modal-dialog">
        <div class="modal-content">
          <div class="modal-header">
            <h5 class="modal-title">
              <i class="fas fa-redo me-2 text-info"></i>
              Retry Flow
            </h5>
            <button type="button" class="btn-close" data-bs-dismiss="modal"></button>
          </div>
          <div class="modal-body">
            <div class="alert alert-info">
              <i class="fas fa-info-circle me-2"></i>
              Retrying this flow will restart all failed jobs from the beginning.
            </div>
            <p>Are you sure you want to retry flow <strong>${flowId}</strong>?</p>
            <div class="mb-3">
              <label for="retryAttempts" class="form-label">Maximum retry attempts</label>
              <select class="form-select" id="retryAttempts">
                <option value="1">1 attempt</option>
                <option value="3" selected>3 attempts</option>
                <option value="5">5 attempts</option>
                <option value="10">10 attempts</option>
              </select>
            </div>
            <div class="form-check">
              <input class="form-check-input" type="checkbox" id="retryOnlyFailed">
              <label class="form-check-label" for="retryOnlyFailed">
                Retry only failed jobs (keep successful ones)
              </label>
            </div>
          </div>
          <div class="modal-footer">
            <button type="button" class="btn btn-secondary modal-cancel-btn">Cancel</button>
            <button type="button" class="btn btn-info modal-confirm-btn">
              <i class="fas fa-redo me-1"></i> Retry Flow
            </button>
          </div>
        </div>
      </div>
    `;

    const modal = this.createModal(modalHtml);
    this.confirmationCallbacks.set(modal, () => {
      const attempts = parseInt(document.getElementById('retryAttempts').value);
      const onlyFailed = document.getElementById('retryOnlyFailed').checked;
      this.retryFlow(flowId, attempts, onlyFailed);
    });
  }

  /**
   * Show clone modal
   */
  showCloneModal(flowId) {
    const modalHtml = `
      <div class="modal-dialog modal-lg">
        <div class="modal-content">
          <div class="modal-header">
            <h5 class="modal-title">
              <i class="fas fa-copy me-2 text-primary"></i>
              Clone Flow
            </h5>
            <button type="button" class="btn-close" data-bs-dismiss="modal"></button>
          </div>
          <div class="modal-body">
            <div class="alert alert-info">
              <i class="fas fa-info-circle me-2"></i>
              Clone this flow to create a new flow with the same configuration.
            </div>
            
            <div class="mb-3">
              <label for="cloneFlowName" class="form-label">New Flow Name</label>
              <input type="text" class="form-control" id="cloneFlowName" 
                     placeholder="Enter name for the cloned flow" required>
            </div>
            
            <div class="mb-3">
              <label for="cloneDescription" class="form-label">Description</label>
              <textarea class="form-control" id="cloneDescription" rows="3" 
                        placeholder="Enter description for the cloned flow"></textarea>
            </div>
            
            <div class="mb-3">
              <div class="form-check">
                <input class="form-check-input" type="checkbox" id="cloneImmediately">
                <label class="form-check-label" for="cloneImmediately">
                  Start the cloned flow immediately
                </label>
              </div>
            </div>
            
            <div class="mb-3">
              <label class="form-label">Clone Options</label>
              <div class="form-check">
                <input class="form-check-input" type="checkbox" id="cloneParameters" checked>
                <label class="form-check-label" for="cloneParameters">
                  Copy flow parameters
                </label>
              </div>
              <div class="form-check">
                <input class="form-check-input" type="checkbox" id="cloneSchedule" checked>
                <label class="form-check-label" for="cloneSchedule">
                  Copy schedule settings
                </label>
              </div>
            </div>
          </div>
          <div class="modal-footer">
            <button type="button" class="btn btn-secondary modal-cancel-btn">Cancel</button>
            <button type="button" class="btn btn-primary modal-confirm-btn">
              <i class="fas fa-copy me-1"></i> Clone Flow
            </button>
          </div>
        </div>
      </div>
    `;

    const modal = this.createModal(modalHtml);
    this.confirmationCallbacks.set(modal, () => {
      const name = document.getElementById('cloneFlowName').value;
      const description = document.getElementById('cloneDescription').value;
      const startImmediately = document.getElementById('cloneImmediately').checked;
      const copyParameters = document.getElementById('cloneParameters').checked;
      const copySchedule = document.getElementById('cloneSchedule').checked;
      
      if (!name.trim()) {
        alert('Please enter a flow name');
        return;
      }
      
      this.cloneFlow(flowId, {
        name: name.trim(),
        description: description.trim(),
        startImmediately,
        copyParameters,
        copySchedule
      });
    });
  }

  /**
   * Show flow details modal
   */
  async showFlowDetailsModal(flowId) {
    try {
      // Fetch flow details
      const response = await fetch(`/api/dashboard/flows/${flowId}`);
      const result = await response.json();
      
      if (!result.success) {
        throw new Error(result.error);
      }
      
      const flow = result.data;
      
      const modalHtml = `
        <div class="modal-dialog modal-lg">
          <div class="modal-content">
            <div class="modal-header">
              <h5 class="modal-title">
                <i class="fas fa-info-circle me-2 text-primary"></i>
                Flow Details: ${flowId}
              </h5>
              <button type="button" class="btn-close" data-bs-dismiss="modal"></button>
            </div>
            <div class="modal-body">
              <div class="row">
                <div class="col-md-6">
                  <h6>Basic Information</h6>
                  <table class="table table-sm">
                    <tr><td><strong>Flow ID:</strong></td><td>${flow.flowId || flow.id}</td></tr>
                    <tr><td><strong>Name:</strong></td><td>${flow.name || 'N/A'}</td></tr>
                    <tr><td><strong>Status:</strong></td><td><span class="badge ${this.getStatusClass(flow.status)}">${flow.status}</span></td></tr>
                    <tr><td><strong>Created:</strong></td><td>${this.formatDate(flow.createdAt || flow.startTime)}</td></tr>
                    <tr><td><strong>Total Jobs:</strong></td><td>${flow.totalJobs || 0}</td></tr>
                  </table>
                </div>
                <div class="col-md-6">
                  <h6>Progress</h6>
                  <div class="progress mb-2" style="height: 20px;">
                    <div class="progress-bar" style="width: ${this.calculateProgress(flow)}%">
                      ${this.calculateProgress(flow)}%
                    </div>
                  </div>
                  <table class="table table-sm">
                    <tr><td><strong>Completed:</strong></td><td>${flow.completedJobs || 0}</td></tr>
                    <tr><td><strong>Failed:</strong></td><td>${flow.failedJobs || 0}</td></tr>
                    <tr><td><strong>Pending:</strong></td><td>${flow.pendingJobs || 0}</td></tr>
                  </table>
                </div>
              </div>
              
              ${flow.dependencies ? `
                <div class="mt-3">
                  <h6>Dependencies</h6>
                  <table class="table table-sm">
                    <tr><td><strong>Total Children:</strong></td><td>${flow.dependencies.totalChildren || 0}</td></tr>
                    <tr><td><strong>Completed Children:</strong></td><td>${flow.dependencies.completedChildren || 0}</td></tr>
                    <tr><td><strong>Failed Children:</strong></td><td>${flow.dependencies.failedChildren || 0}</td></tr>
                    <tr><td><strong>Pending Children:</strong></td><td>${flow.dependencies.pendingChildren || 0}</td></tr>
                  </table>
                </div>
              ` : ''}
              
              ${flow.data ? `
                <div class="mt-3">
                  <h6>Flow Data</h6>
                  <pre class="bg-light p-3 rounded"><code>${JSON.stringify(flow.data, null, 2)}</code></pre>
                </div>
              ` : ''}
            </div>
            <div class="modal-footer">
              <button type="button" class="btn btn-secondary" data-bs-dismiss="modal">Close</button>
              <button type="button" class="btn btn-primary" data-flow-action="edit" data-flow-id="${flowId}">
                <i class="fas fa-edit me-1"></i> Edit Flow
              </button>
            </div>
          </div>
        </div>
      `;

      this.createModal(modalHtml);
      
    } catch (error) {
      console.error('Error fetching flow details:', error);
      this.showNotification('Failed to load flow details: ' + error.message, 'error');
    }
  }

  /**
   * Show edit flow modal
   */
  showEditFlowModal(flowId) {
    const modalHtml = `
      <div class="modal-dialog modal-lg">
        <div class="modal-content">
          <div class="modal-header">
            <h5 class="modal-title">
              <i class="fas fa-edit me-2 text-primary"></i>
              Edit Flow: ${flowId}
            </h5>
            <button type="button" class="btn-close" data-bs-dismiss="modal"></button>
          </div>
          <div class="modal-body">
            <div class="alert alert-warning">
              <i class="fas fa-exclamation-triangle me-2"></i>
              <strong>Note:</strong> Some changes may require restarting the flow.
            </div>
            
            <div class="mb-3">
              <label for="editFlowName" class="form-label">Flow Name</label>
              <input type="text" class="form-control" id="editFlowName" 
                     placeholder="Enter flow name">
            </div>
            
            <div class="mb-3">
              <label for="editDescription" class="form-label">Description</label>
              <textarea class="form-control" id="editDescription" rows="3" 
                        placeholder="Enter flow description"></textarea>
            </div>
            
            <div class="mb-3">
              <label for="editPriority" class="form-label">Priority</label>
              <select class="form-select" id="editPriority">
                <option value="1">Low (1)</option>
                <option value="5" selected>Normal (5)</option>
                <option value="10">High (10)</option>
                <option value="20">Critical (20)</option>
              </select>
            </div>
            
            <div class="mb-3">
              <label for="editMaxAttempts" class="form-label">Max Retry Attempts</label>
              <select class="form-select" id="editMaxAttempts">
                <option value="1">1 attempt</option>
                <option value="3" selected>3 attempts</option>
                <option value="5">5 attempts</option>
                <option value="10">10 attempts</option>
              </select>
            </div>
          </div>
          <div class="modal-footer">
            <button type="button" class="btn btn-secondary modal-cancel-btn">Cancel</button>
            <button type="button" class="btn btn-primary modal-confirm-btn">
              <i class="fas fa-save me-1"></i> Save Changes
            </button>
          </div>
        </div>
      </div>
    `;

    const modal = this.createModal(modalHtml);
    this.confirmationCallbacks.set(modal, () => {
      const name = document.getElementById('editFlowName').value;
      const description = document.getElementById('editDescription').value;
      const priority = parseInt(document.getElementById('editPriority').value);
      const maxAttempts = parseInt(document.getElementById('editMaxAttempts').value);
      
      this.updateFlow(flowId, {
        name: name.trim(),
        description: description.trim(),
        priority,
        maxAttempts
      });
    });
  }

  /**
   * Create modal element
   */
  createModal(html) {
    const modal = document.createElement('div');
    modal.className = 'modal fade';
    modal.innerHTML = html;
    
    document.body.appendChild(modal);
    this.activeModals.add(modal);
    
    // Initialize Bootstrap modal
    const bootstrapModal = new bootstrap.Modal(modal);
    bootstrapModal.show();
    
    // Handle modal events
    modal.addEventListener('hidden.bs.modal', () => {
      this.closeModal(modal);
    });
    
    return modal;
  }

  /**
   * Close modal
   */
  closeModal(modal) {
    if (!modal) return;
    
    const bootstrapModal = bootstrap.Modal.getInstance(modal);
    if (bootstrapModal) {
      bootstrapModal.hide();
    }
    
    modal.remove();
    this.activeModals.delete(modal);
    this.confirmationCallbacks.delete(modal);
  }

  /**
   * Flow action implementations
   */
  async pauseFlow(flowId, immediately = false) {
    try {
      const response = await fetch(`/api/dashboard/flows/${flowId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ 
          action: 'pause',
          immediately 
        })
      });
      
      const result = await response.json();
      
      if (result.success) {
        this.showNotification(`Flow ${flowId} paused successfully`, 'success');
        this.refreshFlows();
      } else {
        throw new Error(result.error);
      }
    } catch (error) {
      console.error('Error pausing flow:', error);
      this.showNotification(`Failed to pause flow: ${error.message}`, 'error');
    }
  }

  async resumeFlow(flowId) {
    try {
      const response = await fetch(`/api/dashboard/flows/${flowId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'resume' })
      });
      
      const result = await response.json();
      
      if (result.success) {
        this.showNotification(`Flow ${flowId} resumed successfully`, 'success');
        this.refreshFlows();
      } else {
        throw new Error(result.error);
      }
    } catch (error) {
      console.error('Error resuming flow:', error);
      this.showNotification(`Failed to resume flow: ${error.message}`, 'error');
    }
  }

  async cancelFlow(flowId, cleanup = false) {
    try {
      const response = await fetch(`/api/dashboard/flows/${flowId}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cleanup })
      });
      
      const result = await response.json();
      
      if (result.success) {
        this.showNotification(`Flow ${flowId} cancelled successfully`, 'success');
        this.refreshFlows();
      } else {
        throw new Error(result.error);
      }
    } catch (error) {
      console.error('Error cancelling flow:', error);
      this.showNotification(`Failed to cancel flow: ${error.message}`, 'error');
    }
  }

  async retryFlow(flowId, maxAttempts = 3, onlyFailed = true) {
    try {
      const response = await fetch(`/api/dashboard/flows/${flowId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ 
          action: 'retry',
          maxAttempts,
          onlyFailed
        })
      });
      
      const result = await response.json();
      
      if (result.success) {
        this.showNotification(`Flow ${flowId} retry initiated successfully`, 'success');
        this.refreshFlows();
      } else {
        throw new Error(result.error);
      }
    } catch (error) {
      console.error('Error retrying flow:', error);
      this.showNotification(`Failed to retry flow: ${error.message}`, 'error');
    }
  }

  async cloneFlow(flowId, options) {
    try {
      const response = await fetch(`/api/dashboard/flows/${flowId}/clone`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(options)
      });
      
      const result = await response.json();
      
      if (result.success) {
        this.showNotification(`Flow cloned successfully: ${result.data.flowId}`, 'success');
        this.refreshFlows();
      } else {
        throw new Error(result.error);
      }
    } catch (error) {
      console.error('Error cloning flow:', error);
      this.showNotification(`Failed to clone flow: ${error.message}`, 'error');
    }
  }

  async updateFlow(flowId, updates) {
    try {
      const response = await fetch(`/api/dashboard/flows/${flowId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updates)
      });
      
      const result = await response.json();
      
      if (result.success) {
        this.showNotification(`Flow ${flowId} updated successfully`, 'success');
        this.refreshFlows();
      } else {
        throw new Error(result.error);
      }
    } catch (error) {
      console.error('Error updating flow:', error);
      this.showNotification(`Failed to update flow: ${error.message}`, 'error');
    }
  }

  /**
   * Refresh flows
   */
  refreshFlows() {
    if (typeof refreshFlows === 'function') {
      refreshFlows();
    }
  }

  /**
   * Helper methods
   */
  getStatusClass(status) {
    const statusMap = {
      'active': 'bg-primary',
      'completed': 'bg-success',
      'failed': 'bg-danger',
      'paused': 'bg-warning',
      'cancelled': 'bg-secondary',
      'waiting-children': 'bg-info'
    };
    return statusMap[status] || 'bg-secondary';
  }

  calculateProgress(flow) {
    if (flow.progress !== undefined) {
      return Math.round(flow.progress);
    }
    
    if (flow.totalJobs && flow.completedJobs !== undefined) {
      return Math.round((flow.completedJobs / flow.totalJobs) * 100);
    }
    
    if (flow.dependencies) {
      const { totalChildren, completedChildren } = flow.dependencies;
      if (totalChildren > 0) {
        return Math.round((completedChildren / totalChildren) * 100);
      }
    }
    
    return 0;
  }

  formatDate(dateString) {
    if (!dateString) return 'Unknown';
    
    try {
      const date = new Date(dateString);
      return date.toLocaleString();
    } catch (error) {
      return dateString;
    }
  }

  showNotification(message, type = 'info') {
    if (typeof showFlowNotification === 'function') {
      showFlowNotification('flow-control', type, message);
    } else {
      // Fallback notification
      const alertClass = {
        'success': 'alert-success',
        'error': 'alert-danger',
        'warning': 'alert-warning',
        'info': 'alert-info'
      }[type] || 'alert-info';
      
      const notification = document.createElement('div');
      notification.className = `alert ${alertClass} alert-dismissible fade show position-fixed`;
      notification.style.cssText = 'top: 20px; right: 20px; z-index: 9999; min-width: 300px;';
      
      notification.innerHTML = `
        ${message}
        <button type="button" class="btn-close" data-bs-dismiss="alert"></button>
      `;
      
      document.body.appendChild(notification);
      
      setTimeout(() => {
        if (notification.parentNode) {
          notification.remove();
        }
      }, 5000);
    }
  }
}

// Create global instance
window.flowControls = new FlowControls();
