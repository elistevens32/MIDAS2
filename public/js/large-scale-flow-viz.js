/**
 * Large-Scale Flow Visualization
 * Handles visualization of flows with thousands of child jobs
 */

class LargeScaleFlowVisualization {
  constructor() {
    this.chunkSize = 500; // Default chunk size
    this.maxDisplayChunks = 20; // Maximum chunks to display in detail
    this.compactMode = true; // Start in compact mode for large flows
    this.animationSpeed = 300; // Animation speed in ms
  }

  /**
   * Render large-scale flow visualization
   */
  renderLargeScaleFlow(flowId, flowData, containerId = 'large-scale-flow-container') {
    const container = document.getElementById(containerId);
    if (!container) {
      console.error('Large-scale flow container not found:', containerId);
      return;
    }

    const totalJobs = flowData.totalJobs || flowData.dependencies?.totalChildren || 0;
    
    if (totalJobs < 1000) {
      // Use regular flow visualization for smaller flows
      if (typeof window.flowVisualization !== 'undefined') {
        window.flowVisualization.renderFlowTree(flowId, flowData, containerId);
      }
      return;
    }

    // Determine if we need chunking
    const needsChunking = totalJobs > this.chunkSize;
    
    const flowHtml = `
      <div class="bulk-flow-container" data-flow-id="${flowId}">
        ${this.generateBulkFlowHeader(flowId, flowData)}
        ${this.generateBulkFlowProgress(flowData)}
        ${needsChunking ? this.generateChunkedFlowView(flowData) : this.generateSimpleFlowView(flowData)}
        ${this.generateBulkFlowControls(flowId, needsChunking)}
      </div>
    `;

    container.innerHTML = flowHtml;
    
    // Initialize animations and interactions
    this.initializeBulkFlowInteractions(flowId);
    
    console.log(`🌊 Large-scale flow rendered: ${flowId} (${totalJobs} jobs)`);
  }

  /**
   * Generate bulk flow header
   */
  generateBulkFlowHeader(flowId, flowData) {
    const totalJobs = flowData.totalJobs || flowData.dependencies?.totalChildren || 0;
    const completedJobs = flowData.completedJobs || flowData.dependencies?.completedChildren || 0;
    const failedJobs = flowData.failedJobs || flowData.dependencies?.failedChildren || 0;
    const pendingJobs = flowData.pendingJobs || flowData.dependencies?.pendingChildren || 0;

    return `
      <div class="bulk-flow-header">
        <div>
          <h5 class="bulk-flow-title">
            <i class="fas fa-layer-group me-2"></i>
            ${flowData.name || flowId}
          </h5>
          <div class="bulk-flow-stats">
            <span><i class="fas fa-tasks me-1"></i> ${totalJobs.toLocaleString()} total jobs</span>
            <span><i class="fas fa-check me-1"></i> ${completedJobs.toLocaleString()} completed</span>
            <span><i class="fas fa-times me-1"></i> ${failedJobs.toLocaleString()} failed</span>
            <span><i class="fas fa-clock me-1"></i> ${pendingJobs.toLocaleString()} pending</span>
          </div>
        </div>
        <div class="bulk-flow-status">
          <span class="badge ${this.getStatusClass(flowData.status)} fs-6">${flowData.status || 'unknown'}</span>
          <div class="text-muted small mt-1">
            ${this.formatDate(flowData.createdAt || flowData.startTime)}
          </div>
        </div>
      </div>
    `;
  }

  /**
   * Generate bulk flow progress indicator
   */
  generateBulkFlowProgress(flowData) {
    const totalJobs = flowData.totalJobs || flowData.dependencies?.totalChildren || 0;
    const completedJobs = flowData.completedJobs || flowData.dependencies?.completedChildren || 0;
    const percentage = totalJobs > 0 ? Math.round((completedJobs / totalJobs) * 100) : 0;

    return `
      <div class="bulk-flow-progress">
        <div class="d-flex justify-content-between align-items-center mb-2">
          <span class="fw-bold">Overall Progress</span>
          <span class="fw-bold text-primary">${percentage}%</span>
        </div>
        
        <!-- Main progress bar -->
        <div class="progress mb-3" style="height: 20px;">
          <div class="progress-bar progress-bar-striped progress-bar-animated" 
               role="progressbar" 
               style="width: ${percentage}%"
               aria-valuenow="${percentage}" 
               aria-valuemin="0" 
               aria-valuemax="100">
            ${completedJobs.toLocaleString()} / ${totalJobs.toLocaleString()}
          </div>
        </div>
        
        <!-- Detailed progress breakdown -->
        <div class="row text-center">
          <div class="col-3">
            <div class="progress-detail">
              <i class="fas fa-check-circle text-success"></i>
              <div class="text-success fw-bold">${completedJobs.toLocaleString()}</div>
              <small class="text-muted">Completed</small>
            </div>
          </div>
          <div class="col-3">
            <div class="progress-detail">
              <i class="fas fa-times-circle text-danger"></i>
              <div class="text-danger fw-bold">${(flowData.failedJobs || flowData.dependencies?.failedChildren || 0).toLocaleString()}</div>
              <small class="text-muted">Failed</small>
            </div>
          </div>
          <div class="col-3">
            <div class="progress-detail">
              <i class="fas fa-clock text-warning"></i>
              <div class="text-warning fw-bold">${(flowData.pendingJobs || flowData.dependencies?.pendingChildren || 0).toLocaleString()}</div>
              <small class="text-muted">Pending</small>
            </div>
          </div>
          <div class="col-3">
            <div class="progress-detail">
              <i class="fas fa-tachometer-alt text-info"></i>
              <div class="text-info fw-bold">${this.calculateJobsPerSecond(flowData)}</div>
              <small class="text-muted">Jobs/sec</small>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  /**
   * Generate chunked flow view for large flows
   */
  generateChunkedFlowView(flowData) {
    const totalJobs = flowData.totalJobs || flowData.dependencies?.totalChildren || 0;
    const chunks = Math.ceil(totalJobs / this.chunkSize);
    const displayChunks = Math.min(chunks, this.maxDisplayChunks);
    
    // Generate chunk cards
    const chunkCards = [];
    for (let i = 0; i < displayChunks; i++) {
      const startJob = i * this.chunkSize;
      const endJob = Math.min(startJob + this.chunkSize, totalJobs);
      const chunkJobs = endJob - startJob;
      
      // Estimate chunk progress (in real implementation, this would come from actual data)
      const estimatedProgress = Math.min(100, (i / chunks) * 100 + Math.random() * 20);
      const chunkStatus = this.getChunkStatus(estimatedProgress);
      
      chunkCards.push(`
        <div class="chunk-card ${chunkStatus}" data-chunk="${i}">
          <div class="chunk-header">
            <h6 class="chunk-title">Chunk ${i + 1}</h6>
            <span class="badge ${this.getChunkStatusClass(chunkStatus)}">${chunkStatus}</span>
          </div>
          
          <div class="chunk-progress">
            <div class="progress mb-2" style="height: 8px;">
              <div class="progress-bar ${this.getProgressBarClass(chunkStatus)}" 
                   style="width: ${estimatedProgress}%"></div>
            </div>
            <div class="chunk-stats">
              Jobs ${startJob.toLocaleString()} - ${(endJob - 1).toLocaleString()}
            </div>
          </div>
          
          <div class="chunk-actions">
            <button class="btn btn-sm btn-outline-primary" onclick="viewChunkDetails(${i})">
              <i class="fas fa-eye"></i>
            </button>
          </div>
        </div>
      `);
    }

    // Add overflow indicator if there are more chunks
    let overflowIndicator = '';
    if (chunks > this.maxDisplayChunks) {
      const remainingChunks = chunks - this.maxDisplayChunks;
      overflowIndicator = `
        <div class="chunk-card overflow-indicator">
          <div class="chunk-header">
            <h6 class="chunk-title">+${remainingChunks} More Chunks</h6>
            <span class="badge bg-secondary">Hidden</span>
          </div>
          <div class="chunk-progress">
            <div class="text-muted small">
              Use "Show All" to view all ${chunks.toLocaleString()} chunks
            </div>
          </div>
          <div class="chunk-actions">
            <button class="btn btn-sm btn-outline-secondary" onclick="showAllChunks()">
              <i class="fas fa-expand"></i>
            </button>
          </div>
        </div>
      `;
    }

    return `
      <div class="chunked-flow-section">
        <div class="d-flex justify-content-between align-items-center mb-3">
          <h6 class="mb-0">
            <i class="fas fa-layer-group me-2"></i>
            Flow Chunks (${chunks.toLocaleString()} total)
          </h6>
          <div class="chunk-controls">
            <button class="btn btn-sm btn-outline-primary" onclick="toggleChunkView()">
              <i class="fas fa-th-large"></i> Toggle View
            </button>
            <button class="btn btn-sm btn-outline-info" onclick="refreshChunks()">
              <i class="fas fa-sync-alt"></i> Refresh
            </button>
          </div>
        </div>
        
        <div class="bulk-flow-chunks" id="chunk-container">
          ${chunkCards.join('')}
          ${overflowIndicator}
        </div>
        
        <!-- Chunk summary -->
        <div class="chunk-summary mt-3">
          <div class="row">
            <div class="col-md-3">
              <div class="summary-item">
                <i class="fas fa-check-circle text-success"></i>
                <span>Completed Chunks: ${Math.floor(chunks * 0.7)}</span>
              </div>
            </div>
            <div class="col-md-3">
              <div class="summary-item">
                <i class="fas fa-clock text-warning"></i>
                <span>Active Chunks: ${Math.floor(chunks * 0.2)}</span>
              </div>
            </div>
            <div class="col-md-3">
              <div class="summary-item">
                <i class="fas fa-times-circle text-danger"></i>
                <span>Failed Chunks: ${Math.floor(chunks * 0.05)}</span>
              </div>
            </div>
            <div class="col-md-3">
              <div class="summary-item">
                <i class="fas fa-pause-circle text-secondary"></i>
                <span>Pending Chunks: ${Math.floor(chunks * 0.05)}</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  /**
   * Generate simple flow view for smaller flows
   */
  generateSimpleFlowView(flowData) {
    return `
      <div class="simple-flow-section">
        <div class="alert alert-info">
          <i class="fas fa-info-circle me-2"></i>
          This flow has ${(flowData.totalJobs || 0).toLocaleString()} jobs. 
          For detailed visualization, use the tree view.
        </div>
      </div>
    `;
  }

  /**
   * Generate bulk flow controls
   */
  generateBulkFlowControls(flowId, needsChunking) {
    return `
      <div class="bulk-flow-controls">
        <div class="d-flex justify-content-between align-items-center">
          <div class="flow-actions">
            <button class="btn btn-sm btn-outline-primary" onclick="viewFlowDetails('${flowId}')">
              <i class="fas fa-eye me-1"></i> View Details
            </button>
            <button class="btn btn-sm btn-outline-info" onclick="downloadFlowReport('${flowId}')">
              <i class="fas fa-download me-1"></i> Download Report
            </button>
            ${needsChunking ? `
              <button class="btn btn-sm btn-outline-secondary" onclick="exportChunkData('${flowId}')">
                <i class="fas fa-file-export me-1"></i> Export Chunks
              </button>
            ` : ''}
          </div>
          
          <div class="flow-status-actions">
            <button class="btn btn-sm btn-outline-warning" onclick="pauseFlow('${flowId}')">
              <i class="fas fa-pause me-1"></i> Pause
            </button>
            <button class="btn btn-sm btn-outline-danger" onclick="cancelFlow('${flowId}')">
              <i class="fas fa-times me-1"></i> Cancel
            </button>
          </div>
        </div>
      </div>
    `;
  }

  /**
   * Initialize bulk flow interactions
   */
  initializeBulkFlowInteractions(flowId) {
    // Add hover effects to chunk cards
    document.querySelectorAll('.chunk-card').forEach(card => {
      card.addEventListener('mouseenter', () => {
        card.style.transform = 'translateY(-2px)';
        card.style.boxShadow = '0 4px 8px rgba(0,0,0,0.15)';
      });
      
      card.addEventListener('mouseleave', () => {
        card.style.transform = 'translateY(0)';
        card.style.boxShadow = '0 2px 4px rgba(0,0,0,0.1)';
      });
    });

    // Add progress bar animations
    document.querySelectorAll('.progress-bar').forEach(bar => {
      const width = bar.style.width;
      bar.style.width = '0%';
      setTimeout(() => {
        bar.style.width = width;
      }, this.animationSpeed);
    });
  }

  /**
   * Update large-scale flow visualization
   */
  updateLargeScaleFlow(flowId, updateData) {
    const container = document.querySelector(`[data-flow-id="${flowId}"]`);
    if (!container) {
      console.warn(`Large-scale flow container not found: ${flowId}`);
      return;
    }

    // Update progress bars
    this.updateProgressBars(container, updateData);
    
    // Update chunk status
    this.updateChunkStatus(container, updateData);
    
    // Update statistics
    this.updateStatistics(container, updateData);
    
    // Add update animation
    container.classList.add('flow-updated');
    setTimeout(() => {
      container.classList.remove('flow-updated');
    }, 2000);
  }

  /**
   * Update progress bars
   */
  updateProgressBars(container, updateData) {
    const totalJobs = updateData.totalJobs || updateData.dependencies?.totalChildren || 0;
    const completedJobs = updateData.completedJobs || updateData.dependencies?.completedChildren || 0;
    
    if (totalJobs > 0) {
      const percentage = Math.round((completedJobs / totalJobs) * 100);
      
      // Update main progress bar
      const mainProgressBar = container.querySelector('.bulk-flow-progress .progress-bar');
      if (mainProgressBar) {
        mainProgressBar.style.width = `${percentage}%`;
        mainProgressBar.setAttribute('aria-valuenow', percentage);
        mainProgressBar.textContent = `${completedJobs.toLocaleString()} / ${totalJobs.toLocaleString()}`;
      }
      
      // Update percentage display
      const percentageDisplay = container.querySelector('.bulk-flow-progress .fw-bold.text-primary');
      if (percentageDisplay) {
        percentageDisplay.textContent = `${percentage}%`;
      }
    }
  }

  /**
   * Update chunk status
   */
  updateChunkStatus(container, updateData) {
    // This would update individual chunk statuses based on real data
    // For now, we'll just refresh the chunk display
    const chunkContainer = container.querySelector('#chunk-container');
    if (chunkContainer) {
      // Add a subtle animation to indicate update
      chunkContainer.style.opacity = '0.7';
      setTimeout(() => {
        chunkContainer.style.opacity = '1';
      }, 500);
    }
  }

  /**
   * Update statistics
   */
  updateStatistics(container, updateData) {
    const completedJobs = updateData.completedJobs || updateData.dependencies?.completedChildren || 0;
    const failedJobs = updateData.failedJobs || updateData.dependencies?.failedChildren || 0;
    const pendingJobs = updateData.pendingJobs || updateData.dependencies?.pendingChildren || 0;
    
    // Update statistics displays
    const stats = container.querySelectorAll('.bulk-flow-stats span');
    if (stats.length >= 3) {
      stats[1].innerHTML = `<i class="fas fa-check me-1"></i> ${completedJobs.toLocaleString()} completed`;
      stats[2].innerHTML = `<i class="fas fa-times me-1"></i> ${failedJobs.toLocaleString()} failed`;
      stats[3].innerHTML = `<i class="fas fa-clock me-1"></i> ${pendingJobs.toLocaleString()} pending`;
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
      'cancelled': 'bg-secondary'
    };
    return statusMap[status] || 'bg-secondary';
  }

  getChunkStatus(progress) {
    if (progress >= 100) return 'completed';
    if (progress >= 80) return 'near-complete';
    if (progress >= 50) return 'active';
    if (progress > 0) return 'started';
    return 'pending';
  }

  getChunkStatusClass(status) {
    const statusMap = {
      'completed': 'bg-success',
      'near-complete': 'bg-info',
      'active': 'bg-primary',
      'started': 'bg-warning',
      'pending': 'bg-secondary',
      'failed': 'bg-danger'
    };
    return statusMap[status] || 'bg-secondary';
  }

  getProgressBarClass(status) {
    const classMap = {
      'completed': 'bg-success',
      'near-complete': 'bg-info',
      'active': 'bg-primary',
      'started': 'bg-warning',
      'pending': 'bg-secondary',
      'failed': 'bg-danger'
    };
    return classMap[status] || 'bg-secondary';
  }

  calculateJobsPerSecond(flowData) {
    // Simple calculation based on elapsed time
    const startTime = new Date(flowData.createdAt || flowData.startTime);
    const elapsed = Date.now() - startTime.getTime();
    const completedJobs = flowData.completedJobs || flowData.dependencies?.completedChildren || 0;
    
    if (elapsed > 0 && completedJobs > 0) {
      return (completedJobs / (elapsed / 1000)).toFixed(2);
    }
    return '0.00';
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
}

// Global functions for chunk interactions
window.viewChunkDetails = function(chunkIndex) {
  console.log(`Viewing chunk details: ${chunkIndex}`);
  // Implementation would show detailed chunk information
  alert(`Chunk ${chunkIndex + 1} details would be displayed here.`);
};

window.showAllChunks = function() {
  console.log('Showing all chunks');
  // Implementation would expand to show all chunks
  alert('All chunks view would be displayed here.');
};

window.toggleChunkView = function() {
  console.log('Toggling chunk view');
  // Implementation would toggle between compact and detailed view
};

window.refreshChunks = function() {
  console.log('Refreshing chunks');
  // Implementation would refresh chunk data
  if (typeof refreshFlows === 'function') {
    refreshFlows();
  }
};

window.viewFlowDetails = function(flowId) {
  console.log(`Viewing flow details: ${flowId}`);
  // Implementation would show detailed flow information
};

window.downloadFlowReport = function(flowId) {
  console.log(`Downloading flow report: ${flowId}`);
  // Implementation would generate and download a flow report
};

window.exportChunkData = function(flowId) {
  console.log(`Exporting chunk data: ${flowId}`);
  // Implementation would export chunk data
};

// Create global instance
window.largeScaleFlowViz = new LargeScaleFlowVisualization();
