/**
 * Flow Visualization JavaScript
 * Handles flow tree rendering, progress tracking, and interactive features
 */

class FlowVisualization {
  constructor() {
    this.flowTrees = new Map();
    this.activeModals = new Set();
    this.chartInstances = new Map();
    this.animationFrames = new Map();
    
    this.initializeEventListeners();
    this.initializeCharts();
  }

  /**
   * Initialize event listeners
   */
  initializeEventListeners() {
    // Flow tree expansion/collapse
    document.addEventListener('click', (e) => {
      if (e.target.closest('.node-header')) {
        const node = e.target.closest('.flow-tree-node');
        this.toggleFlowNode(node);
      }
    });

    // Flow actions
    document.addEventListener('click', (e) => {
      if (e.target.matches('[data-flow-action]')) {
        const action = e.target.getAttribute('data-flow-action');
        const flowId = e.target.getAttribute('data-flow-id');
        this.handleFlowAction(action, flowId);
      }
    });

    // Modal close handlers
    document.addEventListener('click', (e) => {
      if (e.target.matches('.modal-close') || e.target.matches('.btn-close')) {
        this.closeModal(e.target.closest('.modal'));
      }
    });

    // Keyboard shortcuts
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        this.closeAllModals();
      }
    });
  }

  /**
   * Initialize chart instances
   */
  initializeCharts() {
    // Initialize Chart.js if available
    if (typeof Chart !== 'undefined') {
      this.setupAnalyticsCharts();
    }
  }

  /**
   * Render flow tree
   */
  renderFlowTree(flowId, flowData, containerId = 'flow-tree-container') {
    const container = document.getElementById(containerId);
    if (!container) {
      console.error('Flow tree container not found:', containerId);
      return;
    }

    const treeHtml = this.generateFlowTreeHTML(flowId, flowData);
    container.innerHTML = treeHtml;

    // Store tree reference
    this.flowTrees.set(flowId, {
      container: container,
      data: flowData,
      expanded: false
    });

    // Initialize progress animations
    this.initializeProgressAnimations(container);

    console.log(`🌳 Flow tree rendered for ${flowId}`);
  }

  /**
   * Generate flow tree HTML with enhanced dependency visualization
   */
  generateFlowTreeHTML(flowId, flowData, depth = 0) {
    const indent = '  '.repeat(depth);
    const isRoot = depth === 0;
    const nodeType = this.determineNodeType(flowData);
    
    let html = `${indent}<div class="flow-tree-node flow-node-${nodeType} ${isRoot ? 'expanded' : 'collapsed'}" data-flow-id="${flowId}" data-node-type="${nodeType}">`;
    
    // Node header with enhanced information
    html += `${indent}  <div class="node-header">
      <div class="node-expand-toggle">
        <i class="fas fa-chevron-right"></i>
      </div>
      <div class="flow-name">
        <i class="fas fa-${this.getFlowIcon(flowData.type || nodeType)}"></i>
        <span class="node-label">${flowData.name || flowId}</span>
        ${flowData.totalJobs ? `<span class="badge bg-secondary ms-2">${flowData.totalJobs} jobs</span>` : ''}
        ${this.generateNodeMetadataBadges(flowData)}
      </div>
      <span class="flow-status badge ${this.getStatusClass(flowData.status)}">${flowData.status || 'unknown'}</span>
    </div>`;

    // Node metadata (schedule, dependencies, etc.)
    html += `${indent}  <div class="node-metadata">`;
    
    // Schedule information
    if (flowData.scheduleTime || flowData.cronPattern) {
      html += `${indent}    <div class="metadata-item schedule-info">
        <i class="fas fa-clock text-success"></i>
        <span class="metadata-label">Schedule:</span>
        <strong class="metadata-value text-success">${flowData.scheduleTime || 'Cron: ' + flowData.cronPattern}</strong>
        ${flowData.timezone ? `<span class="metadata-timezone">(${flowData.timezone})</span>` : ''}
      </div>`;
    }
    
    // Dependency information
    if (flowData.dependsOn || flowData.triggerType === 'dependency-based') {
      html += `${indent}    <div class="metadata-item dependency-info">
        <i class="fas fa-link text-warning"></i>
        <span class="metadata-label">Trigger:</span>
        <strong class="metadata-value text-warning">${flowData.triggerType || 'Dependency-based'}</strong>
        ${flowData.dependsOn ? `<span class="metadata-depends">Waits for: <code>${flowData.dependsOn}</code></span>` : ''}
      </div>`;
    }
    
    // Script information
    if (flowData.script) {
      html += `${indent}    <div class="metadata-item script-info">
        <i class="fas fa-file-code text-info"></i>
        <span class="metadata-label">Script:</span>
        <code class="metadata-value">${flowData.script}</code>
      </div>`;
    }
    
    html += `${indent}  </div>`;

    // Progress indicator
    if (flowData.progress !== undefined || flowData.totalJobs) {
      html += `${indent}  <div class="progress-indicator">
        ${this.generateProgressIndicator(flowData)}
      </div>`;
    }

    // Node children
    if (flowData.children && flowData.children.length > 0) {
      html += `${indent}  <div class="node-children">`;
      
      // If large number of children, show summary instead of individual nodes
      if (flowData.children.length > 100) {
        html += this.generateJobGroupSummary(flowData.children, depth + 1);
      } else {
        flowData.children.forEach((child, index) => {
          html += this.generateFlowTreeHTML(`${flowId}-child-${index}`, child, depth + 1);
        });
      }
      
      html += `${indent}  </div>`;
    }

    html += `${indent}</div>`;
    
    return html;
  }

  /**
   * Determine node type for styling
   */
  determineNodeType(flowData) {
    if (flowData.type && flowData.type.includes('flow')) {
      return 'flow-parent';
    }
    if (flowData.scheduled || flowData.scheduleTime) {
      return 'scheduled-job';
    }
    if (flowData.dependsOn || flowData.triggerType === 'dependency-based') {
      return 'dependency-job';
    }
    if (flowData.type && flowData.type.includes('ingestion')) {
      return 'data-ingestion-job';
    }
    if (flowData.type && flowData.type.includes('calculation')) {
      return 'calculation-job';
    }
    return 'standard-job';
  }

  /**
   * Generate metadata badges for node
   */
  generateNodeMetadataBadges(flowData) {
    let badges = '';
    
    if (flowData.scheduled) {
      badges += '<span class="badge bg-success ms-1" title="Scheduled execution"><i class="fas fa-calendar"></i></span>';
    }
    
    if (flowData.dependsOn) {
      badges += '<span class="badge bg-warning ms-1" title="Has dependencies"><i class="fas fa-link"></i></span>';
    }
    
    if (flowData.step) {
      badges += `<span class="badge bg-info ms-1">Step ${flowData.step}</span>`;
    }
    
    return badges;
  }

  /**
   * Generate job group summary for large collections
   */
  generateJobGroupSummary(jobs, depth = 0) {
    const indent = '  '.repeat(depth);
    const completed = jobs.filter(job => job.status === 'completed').length;
    const running = jobs.filter(job => job.status === 'running' || job.status === 'active').length;
    const failed = jobs.filter(job => job.status === 'failed').length;
    const waiting = jobs.length - completed - running - failed;
    const progressPercent = jobs.length > 0 ? Math.round((completed / jobs.length) * 100) : 0;
    
    return `
${indent}<div class="job-group-summary">
${indent}  <div class="summary-header">
${indent}    <i class="fas fa-layer-group me-2"></i>
${indent}    <strong>Job Group Summary</strong>
${indent}    <span class="badge bg-secondary ms-2">${jobs.length} total jobs</span>
${indent}  </div>
${indent}  
${indent}  <div class="summary-stats">
${indent}    <div class="stat-item stat-completed">
${indent}      <i class="fas fa-check-circle"></i>
${indent}      <span class="stat-value">${completed}</span>
${indent}      <span class="stat-label">Completed</span>
${indent}    </div>
${indent}    <div class="stat-item stat-running">
${indent}      <i class="fas fa-spinner"></i>
${indent}      <span class="stat-value">${running}</span>
${indent}      <span class="stat-label">Running</span>
${indent}    </div>
${indent}    <div class="stat-item stat-failed">
${indent}      <i class="fas fa-times-circle"></i>
${indent}      <span class="stat-value">${failed}</span>
${indent}      <span class="stat-label">Failed</span>
${indent}    </div>
${indent}    <div class="stat-item stat-waiting">
${indent}      <i class="fas fa-clock"></i>
${indent}      <span class="stat-value">${waiting}</span>
${indent}      <span class="stat-label">Waiting</span>
${indent}    </div>
${indent}  </div>
${indent}  
${indent}  <div class="summary-progress">
${indent}    <div class="progress" style="height: 24px;">
${indent}      <div class="progress-bar bg-success" role="progressbar" 
${indent}           style="width: ${progressPercent}%" 
${indent}           aria-valuenow="${progressPercent}" 
${indent}           aria-valuemin="0" 
${indent}           aria-valuemax="100">
${indent}        ${progressPercent}%
${indent}      </div>
${indent}    </div>
${indent}  </div>
${indent}  
${indent}  <div class="summary-actions mt-2">
${indent}    <button class="btn btn-sm btn-outline-primary" onclick="flowVisualization.expandJobGroup('${jobs[0]?.parentFlowId || 'unknown'}')">
${indent}      <i class="fas fa-expand-alt"></i> View All Jobs
${indent}    </button>
${indent}  </div>
${indent}</div>
    `.trim();
  }

  /**
   * Generate progress indicator
   */
  generateProgressIndicator(flowData) {
    const percentage = this.calculateProgressPercentage(flowData);
    
    return `
      <div class="circular-progress" style="--progress: ${percentage}deg">
        <span class="progress-percentage">${percentage}%</span>
      </div>
      <div class="linear-progress">
        <div class="linear-progress-bar" style="width: ${percentage}%"></div>
      </div>
      <div class="progress-details">
        <small class="text-muted">
          ${this.getProgressDetails(flowData)}
        </small>
      </div>
    `;
  }

  /**
   * Calculate progress percentage
   */
  calculateProgressPercentage(flowData) {
    if (flowData.progress !== undefined) {
      return Math.round(flowData.progress);
    }
    
    if (flowData.totalJobs && flowData.completedJobs !== undefined) {
      return Math.round((flowData.completedJobs / flowData.totalJobs) * 100);
    }
    
    if (flowData.dependencies) {
      const { totalChildren, completedChildren } = flowData.dependencies;
      if (totalChildren > 0) {
        return Math.round((completedChildren / totalChildren) * 100);
      }
    }
    
    return 0;
  }

  /**
   * Get progress details
   */
  getProgressDetails(flowData) {
    if (flowData.totalJobs && flowData.completedJobs !== undefined) {
      return `${flowData.completedJobs} / ${flowData.totalJobs} jobs completed`;
    }
    
    if (flowData.dependencies) {
      const { totalChildren, completedChildren, failedChildren } = flowData.dependencies;
      return `${completedChildren} / ${totalChildren} completed, ${failedChildren} failed`;
    }
    
    return 'Progress tracking unavailable';
  }

  /**
   * Get flow icon based on type
   */
  getFlowIcon(flowType) {
    const iconMap = {
      'data-processing': 'cogs',
      'market-analysis': 'chart-line',
      'system-health': 'heartbeat',
      'bulk-processing': 'layer-group',
      'flow-parent': 'project-diagram',
      'scheduled-job': 'calendar-alt',
      'dependency-job': 'link',
      'data-ingestion-job': 'database',
      'calculation-job': 'calculator',
      'massive-daily-data': 'chart-line',
      'quality-score-calculations': 'star',
      'default': 'project-diagram'
    };
    
    return iconMap[flowType] || iconMap.default;
  }

  /**
   * Expand job group to show all individual jobs
   */
  async expandJobGroup(flowId) {
    try {
      console.log('📊 Expanding job group for flow:', flowId);
      
      // Fetch detailed job list from API
      const response = await fetch(`/api/dashboard/flows/tree/${flowId}?depth=5&maxChildren=5000`);
      const result = await response.json();
      
      if (result.success && result.data) {
        // Re-render tree with full job list
        this.renderFlowTree(flowId, result.data.tree);
        this.showNotification('Job group expanded', 'success');
      } else {
        this.showNotification('Failed to expand job group', 'error');
      }
    } catch (error) {
      console.error('Error expanding job group:', error);
      this.showNotification('Error expanding job group: ' + error.message, 'error');
    }
  }

  /**
   * Get status CSS class
   */
  getStatusClass(status) {
    const statusMap = {
      'created': 'badge-secondary',
      'active': 'badge-primary',
      'waiting-children': 'badge-warning',
      'completed': 'badge-success',
      'failed': 'badge-danger',
      'paused': 'badge-warning',
      'cancelled': 'badge-secondary'
    };
    
    return statusMap[status] || 'badge-secondary';
  }

  /**
   * Toggle flow node expansion
   */
  toggleFlowNode(node) {
    const isExpanded = node.classList.contains('expanded');
    
    if (isExpanded) {
      node.classList.remove('expanded');
      node.classList.add('collapsed');
    } else {
      node.classList.remove('collapsed');
      node.classList.add('expanded');
    }
    
    // Update stored state
    const flowId = node.getAttribute('data-flow-id');
    if (this.flowTrees.has(flowId)) {
      this.flowTrees.get(flowId).expanded = !isExpanded;
    }
  }

  /**
   * Initialize progress animations
   */
  initializeProgressAnimations(container) {
    const progressBars = container.querySelectorAll('.linear-progress-bar');
    
    progressBars.forEach(bar => {
      const percentage = bar.style.width;
      bar.style.width = '0%';
      
      // Animate to target percentage
      setTimeout(() => {
        bar.style.width = percentage;
      }, 100);
    });
  }

  /**
   * Generate flow creation modal HTML
   */

  /**
   * Handle flow action
   */

  /**
   * Handle flow action
   */
  async handleFlowAction(action, flowId) {
    if (!flowId) {
      this.showNotification('Flow ID not provided', 'error');
      return;
    }
    
    try {
      let response;
      
      switch (action) {
        case 'pause':
          response = await fetch(`/api/dashboard/flows/${flowId}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'pause' })
          });
          break;
          
        case 'resume':
          response = await fetch(`/api/dashboard/flows/${flowId}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'resume' })
          });
          break;
          
        case 'cancel':
          if (!confirm(`Are you sure you want to cancel flow ${flowId}?`)) {
            return;
          }
          response = await fetch(`/api/dashboard/flows/${flowId}`, {
            method: 'DELETE'
          });
          break;
          
        case 'retry':
          response = await fetch(`/api/dashboard/flows/${flowId}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'retry' })
          });
          break;
          
        default:
          this.showNotification('Unknown action: ' + action, 'error');
          return;
      }
      
      const result = await response.json();
      
      if (result.success) {
        this.showNotification(`Flow ${action} successful`, 'success');
        
        // Refresh flows if on jobs monitor page
        if (typeof refreshFlows === 'function') {
          refreshFlows();
        }
      } else {
        this.showNotification(`Failed to ${action} flow: ` + result.error, 'error');
      }
    } catch (error) {
      console.error(`Error ${action}ing flow:`, error);
      this.showNotification(`Error ${action}ing flow: ` + error.message, 'error');
    }
  }

  /**
   * Render flow grid
   */
  renderFlowGrid(flows, containerId = 'flow-grid') {
    const container = document.getElementById(containerId);
    if (!container) {
      console.error('Flow grid container not found:', containerId);
      return;
    }
    
    if (!flows || flows.length === 0) {
      container.innerHTML = '<div class="text-center text-muted">No flows found</div>';
      return;
    }
    
    const gridHtml = flows.map(flow => this.generateFlowCardHTML(flow)).join('');
    container.innerHTML = gridHtml;
  }

  /**
   * Generate flow card HTML
   */
  generateFlowCardHTML(flow) {
    const flowId = flow.flowId || flow.id;
    const status = flow.status || 'unknown';
    const progress = this.calculateProgressPercentage(flow);
    
    return `
      <div class="flow-card" data-flow-id="${flowId}">
        <div class="flow-card-header">
          <h6 class="flow-card-title">${flow.name || flowId}</h6>
          <div class="flow-card-actions">
            <button class="btn btn-sm btn-outline-primary" data-flow-action="view" data-flow-id="${flowId}" title="View Details">
              <i class="fas fa-eye"></i>
            </button>
            ${status === 'active' ? `
              <button class="btn btn-sm btn-outline-warning" data-flow-action="pause" data-flow-id="${flowId}" title="Pause">
                <i class="fas fa-pause"></i>
              </button>
            ` : ''}
            ${status === 'paused' ? `
              <button class="btn btn-sm btn-outline-success" data-flow-action="resume" data-flow-id="${flowId}" title="Resume">
                <i class="fas fa-play"></i>
              </button>
            ` : ''}
            ${status === 'failed' ? `
              <button class="btn btn-sm btn-outline-info" data-flow-action="retry" data-flow-id="${flowId}" title="Retry">
                <i class="fas fa-redo"></i>
              </button>
            ` : ''}
            <button class="btn btn-sm btn-outline-danger" data-flow-action="cancel" data-flow-id="${flowId}" title="Cancel">
              <i class="fas fa-times"></i>
            </button>
          </div>
        </div>
        
        <div class="flow-card-body">
          <div class="progress-indicator">
            ${this.generateProgressIndicator(flow)}
          </div>
          
          <div class="flow-card-meta">
            <small class="text-muted">
              <i class="fas fa-clock me-1"></i>
              ${this.formatDate(flow.createdAt || flow.startTime)}
            </small>
            <small class="text-muted ms-3">
              <i class="fas fa-tasks me-1"></i>
              ${flow.totalJobs || 0} jobs
            </small>
          </div>
        </div>
      </div>
    `;
  }

  /**
   * Setup analytics charts
   */
  setupAnalyticsCharts() {
    // Performance trends chart
    const performanceCtx = document.getElementById('performance-chart');
    if (performanceCtx) {
      this.chartInstances.set('performance', new Chart(performanceCtx, {
        type: 'line',
        data: {
          labels: [],
          datasets: [{
            label: 'Execution Time (seconds)',
            data: [],
            borderColor: '#007bff',
            backgroundColor: 'rgba(0, 123, 255, 0.1)',
            tension: 0.4
          }]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          scales: {
            y: {
              beginAtZero: true
            }
          }
        }
      });
    }
    
    // Success rate chart
    const successCtx = document.getElementById('success-rate-chart');
    if (successCtx) {
      this.chartInstances.set('success-rate', new Chart(successCtx, {
        type: 'doughnut',
        data: {
          labels: ['Successful', 'Failed'],
          datasets: [{
            data: [0, 0],
            backgroundColor: ['#28a745', '#dc3545']
          }]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false
        }
      });
    }
  }

  /**
   * Update analytics charts
   */
  updateAnalyticsCharts(analyticsData) {
    // Update performance chart
    const performanceChart = this.chartInstances.get('performance');
    if (performanceChart && analyticsData.trendData) {
      const labels = analyticsData.trendData.map(point => 
        new Date(point.hour).toLocaleTimeString()
      );
      const data = analyticsData.trendData.map(point => 
        point.avg_execution_time_seconds || 0
      );
      
      performanceChart.data.labels = labels;
      performanceChart.data.datasets[0].data = data;
      performanceChart.update();
    }
    
    // Update success rate chart
    const successChart = this.chartInstances.get('success-rate');
    if (successChart && analyticsData.basicMetrics) {
      const { completed_flows, failed_flows } = analyticsData.basicMetrics;
      successChart.data.datasets[0].data = [completed_flows || 0, failed_flows || 0];
      successChart.update();
    }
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
  }

  /**
   * Close all modals
   */
  closeAllModals() {
    this.activeModals.forEach(modal => {
      this.closeModal(modal);
    });
  }

  /**
   * Show notification
   */
  showNotification(message, type = 'info') {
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
    
    // Auto-remove after 5 seconds
    setTimeout(() => {
      if (notification.parentNode) {
        notification.remove();
      }
    }, 5000);
  }

  /**
   * Format date
   */
  formatDate(dateString) {
    if (!dateString) return 'Unknown';
    
    try {
      const date = new Date(dateString);
      return date.toLocaleString();
    } catch (error) {
      return dateString;
    }
  }

  /**
   * Update flow visualization
   */
  updateFlowVisualization(flowId, updateData) {
    // Update flow tree if exists
    if (this.flowTrees.has(flowId)) {
      const treeData = this.flowTrees.get(flowId);
      Object.assign(treeData.data, updateData);
      this.renderFlowTree(flowId, treeData.data);
    }
    
    // Update flow card if exists
    const flowCard = document.querySelector(`[data-flow-id="${flowId}"]`);
    if (flowCard) {
      this.updateFlowCard(flowCard, updateData);
    }
  }

  /**
   * Update flow card
   */
  updateFlowCard(card, updateData) {
    // Add update animation
    card.classList.add('flow-updated');
    setTimeout(() => {
      card.classList.remove('flow-updated');
    }, 2000);
    
    // Update status
    const statusBadge = card.querySelector('.flow-status');
    if (statusBadge) {
      statusBadge.className = `flow-status badge ${this.getStatusClass(updateData.status)}`;
      statusBadge.textContent = updateData.status || 'unknown';
    }
    
    // Update progress
    const progressIndicator = card.querySelector('.progress-indicator');
    if (progressIndicator) {
      progressIndicator.innerHTML = this.generateProgressIndicator(updateData);
      this.initializeProgressAnimations(card);
    }
  }
}

// Create global instance
window.flowVisualization = new FlowVisualization();
