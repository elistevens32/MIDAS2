/**
 * Flow Timecode Buckets - Phase 1
 * 
 * This module handles the timecode bucket UI for the Flow Management section.
 * It groups flows by their scheduled execution time into 24 hourly buckets.
 */

// Global state for timecode buckets
let timecodeBucketsState = {
  buckets: [],
  expandedFlows: new Set(),
  lastUpdate: null
};

/**
 * Initialize timecode buckets on page load
 */
function initializeTimecodeBuckets() {
  console.log('🕐 Initializing Flow Timecode Buckets...');
  
  // Load timecode buckets from API
  loadTimecodeBuckets();
  
  console.log('✅ Flow Timecode Buckets initialized');
}

/**
 * Phase 2.3 (Security Updates): Wait for session validation before loading data
 * Phase 3.2 (Security Updates): Show loading state during validation
 * Helper function to wait for session validation with timeout
 */
async function waitForSessionValidation(maxWaitMs = 2000) {
  if (!window.sessionManager) {
    console.warn('⚠️ [TIMECODE] Session Manager not available, proceeding without validation');
    return;
  }
  
  // Phase 3.2: Show loading state if session is validating
  if (window.sessionManager.isValidating) {
    showSessionValidationLoading();
  }
  
  const startTime = Date.now();
  
  // Wait for session validation to complete
  while (window.sessionManager.isValidating && (Date.now() - startTime) < maxWaitMs) {
    await new Promise(resolve => setTimeout(resolve, 100)); // Check every 100ms
  }
  
  // Phase 3.2: Hide loading state after validation completes
  hideSessionValidationLoading();
  
  // If still validating after timeout, proceed anyway (don't block indefinitely)
  if (window.sessionManager.isValidating) {
    console.warn('⚠️ [TIMECODE] Session validation timeout, proceeding with API call');
  } else {
    console.log('✅ [TIMECODE] Session validation complete');
  }
}

/**
 * Phase 3.2 (Security Updates): Show loading state during session validation
 */
function showSessionValidationLoading() {
  const container = document.getElementById('timecode-buckets-container');
  if (container) {
    // Check if loading indicator already exists
    let loadingDiv = container.querySelector('.session-validation-loading');
    if (!loadingDiv) {
      loadingDiv = document.createElement('div');
      loadingDiv.className = 'alert alert-info session-validation-loading';
      loadingDiv.setAttribute('role', 'alert');
      loadingDiv.innerHTML = `
        <i class="fas fa-spinner fa-spin"></i> Validating session...
      `;
      container.insertBefore(loadingDiv, container.firstChild);
    }
    loadingDiv.style.display = 'block';
  }
}

/**
 * Phase 3.2 (Security Updates): Hide loading state after session validation
 */
function hideSessionValidationLoading() {
  const loadingDivs = document.querySelectorAll('.session-validation-loading');
  loadingDivs.forEach(div => {
    div.style.display = 'none';
  });
}

/**
 * Phase 3.1 (Security Updates): Retry wrapper for fetch calls
 * Retries once on 401/403 errors after 500ms delay to handle transient auth errors
 */
async function fetchWithRetry(url, options = {}, retryCount = 0) {
  const maxRetries = 1; // Retry once
  const retryDelay = 500; // 500ms delay
  
  try {
    const response = await fetch(url, options);
    
    // Phase 3.1: Check for transient auth errors and retry once
    if (!response.ok && (response.status === 401 || response.status === 403) && retryCount < maxRetries) {
      console.warn(`⚠️ [TIMECODE] Transient auth error (${response.status}), retrying in ${retryDelay}ms...`);
      
      // Wait before retry
      await new Promise(resolve => setTimeout(resolve, retryDelay));
      
      // Retry the request
      return fetchWithRetry(url, options, retryCount + 1);
    }
    
    return response;
  } catch (error) {
    // If retry failed, throw error
    if (retryCount >= maxRetries) {
      console.error(`❌ Fetch failed after ${retryCount + 1} attempt(s):`, error);
    }
    throw error;
  }
}

/**
 * Load timecode buckets from API
 * Phase 2.3 (Security Updates): Wait for session validation before making API call
 * Phase 3.1 (Security Updates): Uses retry wrapper for transient auth errors
 */
async function loadTimecodeBuckets() {
  try {
    console.log('🔄 Loading timecode buckets...');
    
    // Phase 2.3: Wait for session validation before making API call
    await waitForSessionValidation();
    
    // Show loading state
    showTimecodeLoading();
    
    // Phase 3.1 (Security Updates): Fetch with retry logic for transient auth errors
    console.log('🔄 Making API request to /api/dashboard/flows/timecode-buckets...');
    const response = await fetchWithRetry('/api/dashboard/flows/timecode-buckets');
    console.log('📡 Response status:', response.status, response.statusText);
    
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        throw new Error(`Authentication required (${response.status})`);
      }
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }
    
    const data = await response.json();
    console.log('📊 API response data:', data);
    
    if (data.success) {
      console.log(`✅ Loaded ${data.data.buckets.length} timecode buckets`);
      console.log(`   Flows with schedule: ${data.data.flowsWithSchedule}`);
      console.log(`   Flows without schedule: ${data.data.flowsWithoutSchedule}`);
      
      // Update state
      timecodeBucketsState.buckets = data.data.buckets;
      timecodeBucketsState.lastUpdate = new Date();
      
      // Render timecode buckets
      renderTimecodeBuckets(data.data.buckets);
      
      // Hide loading state
      hideTimecodeLoading();
      
      // Update last refresh timestamp (Phase 1.2)
      if (typeof updateLastRefreshTime === 'function') {
        updateLastRefreshTime(timecodeBucketsState.lastUpdate);
      }
      
      // Check if there are any flows
      if (data.data.totalFlows === 0) {
        showTimecodeEmptyState();
      }
      
      // Phase 4: Setup real-time status updates
      setupRealTimeStatusUpdates();
      
    } else {
      console.error('❌ Failed to load timecode buckets:', data.error);
      const errorMessage = data.error || 'Unknown API error';
      showTimecodeError('Failed to load timecode buckets: ' + errorMessage);
    }
    
  } catch (error) {
    console.error('❌ Error loading timecode buckets:', error);
    const errorMessage = error.message || error.toString() || 'Unknown error occurred';
    showTimecodeError('Error loading timecode buckets: ' + errorMessage);
  }
}

/**
 * Phase 4: Setup real-time status updates
 */
function setupRealTimeStatusUpdates() {
  // Phase 4: Update flow statuses every 30 seconds
  if (timecodeBucketsState.statusUpdateInterval) {
    clearInterval(timecodeBucketsState.statusUpdateInterval);
  }
  
  timecodeBucketsState.statusUpdateInterval = setInterval(() => {
    updateFlowStatuses();
  }, 30000); // Update every 30 seconds
  
  // Phase 0: Register status update polling with SessionManager
  if (window.sessionManager && timecodeBucketsState.statusUpdateInterval) {
    window.sessionManager.registerPollingInterval(timecodeBucketsState.statusUpdateInterval);
  }
  
  // Phase 0: Listen for session-invalid event to stop polling
  window.addEventListener('session-invalid', function() {
    console.log('🛑 [TIMECODE-BUCKETS] Session invalid event received, stopping polling...');
    if (timecodeBucketsState.statusUpdateInterval) {
      clearInterval(timecodeBucketsState.statusUpdateInterval);
      timecodeBucketsState.statusUpdateInterval = null;
    }
  });
  
  console.log('🔄 Real-time status updates enabled (30s interval)');
}

/**
 * Phase 4: Update flow statuses in real-time
 */
async function updateFlowStatuses() {
  try {
    console.log('🔄 Updating flow statuses...');
    
    // Get updated flow data
    const response = await fetch('/api/dashboard/flows/timecode-buckets');
    if (!response.ok) return;
    
    const data = await response.json();
    if (!data.success) return;
    
    // Update status icons and badges for existing flows
    data.data.buckets.forEach(bucket => {
      bucket.flows.forEach(flow => {
        updateFlowStatusIcon(flow.flowId, flow);
        updateJobCountBadge(flow.flowId, flow);
      });
    });
    
    console.log('✅ Flow statuses updated');
    
  } catch (error) {
    console.error('❌ Error updating flow statuses:', error);
  }
}

/**
 * Phase 4: Update individual flow status icon
 */
function updateFlowStatusIcon(flowId, flow) {
  const statusIcon = document.querySelector(`#flow-${flowId} .flow-panel-header i:not(.flow-chevron):not(.edit-schedule-btn i)`);
  if (statusIcon) {
    const newIconClass = getFlowStatusIcon(flow);
    const newTooltip = getFlowStatusTooltip(flow);
    
    if (statusIcon.className !== newIconClass) {
      statusIcon.className = newIconClass;
      statusIcon.title = newTooltip;
      console.log(`🔄 Updated status icon for flow ${flowId}: ${newIconClass}`);
    }
  }
}

/**
 * Phase 3 & 4: Update job count badge with actual count and discrepancy detection
 */
function updateJobCountBadge(flowId, flow) {
  const jobCountBadge = document.querySelector(`#flow-${flowId} .job-count-badge`);
  if (!jobCountBadge) return;
  
  // Phase 3: Use actual count if available, fallback to totalJobs
  const actualCount = flow.actualJobCount !== undefined ? flow.actualJobCount : (flow.totalJobs || 0);
  const expectedCount = flow.expectedJobCount !== undefined ? flow.expectedJobCount : (flow.totalJobs || 0);
  const discrepancy = flow.jobCountDiscrepancy || 0;
  
  const currentText = `${actualCount} job${actualCount !== 1 ? 's' : ''}`;
  let newTitle = `Actual jobs found: ${actualCount}`;
  let newClass = 'badge badge-info ml-2 job-count-badge';
  
  // Phase 3: Add discrepancy detection
  if (discrepancy !== 0) {
    newTitle += `\nExpected: ${expectedCount} jobs`;
    newTitle += `\nDiscrepancy: ${Math.abs(discrepancy)} job${Math.abs(discrepancy) !== 1 ? 's' : ''} ${discrepancy > 0 ? 'missing' : 'extra'}`;
    newClass = 'badge badge-warning ml-2 job-count-badge'; // Yellow for discrepancy
    
    console.log(`⚠️ Job count discrepancy for flow ${flowId}: Expected ${expectedCount}, Found ${actualCount}`);
  }
  
  // Update completion status
  if (flow.completedJobs !== undefined && actualCount > 0) {
    const completionRate = Math.round((flow.completedJobs / actualCount) * 100);
    newTitle += `\n${flow.completedJobs}/${actualCount} completed (${completionRate}%)`;
    
    // Color code based on completion (but preserve warning for discrepancies)
    if (discrepancy === 0) {
      if (flow.completedJobs === actualCount) {
        newClass = 'badge badge-success ml-2 job-count-badge'; // Green for all complete
      } else if (flow.completedJobs > 0) {
        newClass = 'badge badge-info ml-2 job-count-badge'; // Blue for partial
      }
    }
  }
  
  // Update badge
  jobCountBadge.textContent = currentText;
  jobCountBadge.className = newClass;
  jobCountBadge.title = newTitle;
}

/**
 * Render timecode buckets UI
 */
function renderTimecodeBuckets(buckets) {
  const container = document.getElementById('timecode-buckets-list');
  if (!container) {
    console.error('❌ Timecode buckets list container not found');
    return;
  }
  
  // Clear existing content
  container.innerHTML = '';
  
  // Render each timecode bucket
  buckets.forEach(bucket => {
    const bucketElement = createTimecodeBucketElement(bucket);
    container.appendChild(bucketElement);
  });
  
  // Show the container
  container.style.display = 'block';
  
  // Log how many buckets are expanded by default
  const expandedBuckets = buckets.filter(b => b.flows.length > 0).length;
  console.log(`✅ Rendered ${buckets.length} timecode buckets (${expandedBuckets} with flows expanded by default)`);
}

/**
 * Create a timecode bucket element
 */
function createTimecodeBucketElement(bucket) {
  const bucketDiv = document.createElement('div');
  bucketDiv.className = 'timecode-bucket';
  bucketDiv.id = `bucket-${bucket.bucketKey}`;
  
  const flowCount = bucket.flows.length;
  const hasFlows = flowCount > 0;
  
  // Create bucket header
  const headerDiv = document.createElement('div');
  headerDiv.className = `timecode-bucket-header ${hasFlows ? 'has-flows' : ''}`;
  headerDiv.onclick = () => toggleTimecodeBucket(bucket.bucketKey);
  
  // Chevron icon - expand by default if bucket has flows
  const chevronIcon = document.createElement('i');
  chevronIcon.className = hasFlows ? 'fas fa-chevron-down timecode-chevron' : 'fas fa-chevron-right timecode-chevron';
  chevronIcon.id = `timecode-chevron-${bucket.bucketKey}`;
  
  // Bucket label
  const labelSpan = document.createElement('span');
  labelSpan.className = 'timecode-bucket-label';
  labelSpan.textContent = bucket.label;
  
  // Flow count badge
  const badgeSpan = document.createElement('span');
  badgeSpan.className = `timecode-bucket-badge ${hasFlows ? 'badge-primary' : 'badge-secondary'}`;
  badgeSpan.textContent = flowCount;
  
  headerDiv.appendChild(chevronIcon);
  headerDiv.appendChild(labelSpan);
  headerDiv.appendChild(badgeSpan);
  
  // Create bucket content (flows) - expand by default if bucket has flows
  const contentDiv = document.createElement('div');
  contentDiv.className = 'timecode-bucket-content';
  contentDiv.id = `bucket-content-${bucket.bucketKey}`;
  contentDiv.style.display = hasFlows ? 'block' : 'none';
  
  // Add expanded class if bucket has flows
  if (hasFlows) {
    bucketDiv.classList.add('expanded');
  }
  
  if (hasFlows) {
    bucket.flows.forEach(flow => {
      const flowElement = createFlowElement(flow);
      contentDiv.appendChild(flowElement);
    });
  }
  
  bucketDiv.appendChild(headerDiv);
  bucketDiv.appendChild(contentDiv);
  
  return bucketDiv;
}

/**
 * Create a flow element
 */
function createFlowElement(flow) {
  const flowDiv = document.createElement('div');
  flowDiv.className = 'flow-panel';
  flowDiv.id = `flow-${flow.flowId}`;
  // Phase 4: Store flow type as data attribute
  flowDiv.dataset.flowType = flow.flowType || 'job-based';
  
  // Create flow header (collapsed state)
  const flowHeader = document.createElement('div');
  flowHeader.className = 'flow-panel-header';
  flowHeader.onclick = () => toggleFlow(flow.flowId);
  
  // Chevron icon (right-pointing when collapsed)
  const chevronIcon = document.createElement('i');
  chevronIcon.className = 'fas fa-chevron-right flow-chevron';
  chevronIcon.id = `chevron-${flow.flowId}`;
  
  // Status icon (Phase 4: Enhanced status logic)
  const statusIcon = document.createElement('i');
  statusIcon.className = getFlowStatusIcon(flow);
  statusIcon.title = getFlowStatusTooltip(flow);
  
  // Flow name
  const flowName = document.createElement('span');
  flowName.className = 'flow-name';
  flowName.textContent = flow.flowName || flow.flowId;
  
  // Phase 2.2: Frequency badge (recurring frequency display)
  let frequencyBadge = null;
  if (flow.executionInterval && flow.frequencyDisplay) {
    frequencyBadge = document.createElement('span');
    frequencyBadge.className = 'badge badge-info ml-2 frequency-badge';
    frequencyBadge.textContent = flow.frequencyDisplay;
    frequencyBadge.title = `Recurring frequency: ${flow.executionInterval}`;
    frequencyBadge.style.cursor = 'help';
  }
  
  // Phase 4: Provider or Job count badge (supports both architectures)
  const countBadge = document.createElement('span');
  
  if (flow.flowType === 'provider-based') {
    // Phase 4: Display provider count for provider-based flows
    const providerCount = flow.totalProviders || 0;
    const completedProviders = flow.completedProviders || 0;
    const failedProviders = flow.failedProviders || 0;
    
    countBadge.className = 'badge badge-primary ml-2 provider-count-badge';
    countBadge.textContent = `${providerCount} provider${providerCount !== 1 ? 's' : ''}`;
    countBadge.title = `Total: ${providerCount} providers`;
    
    if (completedProviders > 0 || failedProviders > 0) {
      countBadge.title += `\nCompleted: ${completedProviders}\nFailed: ${failedProviders}`;
      
      // Color code based on completion
      if (completedProviders === providerCount && failedProviders === 0) {
        countBadge.className = 'badge badge-success ml-2 provider-count-badge';
      } else if (failedProviders > 0) {
        countBadge.className = 'badge badge-danger ml-2 provider-count-badge';
      } else if (completedProviders > 0) {
        countBadge.className = 'badge badge-info ml-2 provider-count-badge';
      }
    }
  } else {
    // Legacy: Display job count for job-based flows
    const actualCount = flow.actualJobCount !== undefined ? flow.actualJobCount : (flow.totalJobs || 0);
    const expectedCount = flow.expectedJobCount !== undefined ? flow.expectedJobCount : (flow.totalJobs || 0);
    const discrepancy = flow.jobCountDiscrepancy || 0;
    
    countBadge.className = 'badge badge-info ml-2 job-count-badge';
    countBadge.textContent = `${actualCount} job${actualCount !== 1 ? 's' : ''}`;
    countBadge.title = `Actual jobs found: ${actualCount}`;
    
    // Visual indicator for discrepancies
    if (discrepancy !== 0) {
      countBadge.className = 'badge badge-warning ml-2 job-count-badge';
      countBadge.title = `Expected: ${expectedCount} jobs\nFound: ${actualCount} jobs\nDiscrepancy: ${Math.abs(discrepancy)} job${Math.abs(discrepancy) !== 1 ? 's' : ''} ${discrepancy > 0 ? 'missing' : 'extra'}`;
    }
    
    // Add completion status if available
    if (flow.completedJobs !== undefined && actualCount > 0) {
      const completionRate = Math.round((flow.completedJobs / actualCount) * 100);
      countBadge.title += `\n${flow.completedJobs}/${actualCount} completed (${completionRate}%)`;
      
      if (discrepancy === 0) {
        if (flow.completedJobs === actualCount) {
          countBadge.className = 'badge badge-success ml-2 job-count-badge';
        } else if (flow.completedJobs > 0) {
          countBadge.className = 'badge badge-info ml-2 job-count-badge';
        }
      }
    }
  }
  
  // Next run time (Phase 2: Light blue badge format)
  const nextRunTime = document.createElement('span');
  nextRunTime.className = 'flow-next-run-time';
  
  // Use nextRunTime if available, otherwise calculate from scheduleTime
  let displayTime;
  if (flow.nextRunTime) {
    displayTime = formatNextRunTime(flow.nextRunTime);
  } else if (flow.scheduleTime) {
    // Calculate next run time from schedule time
    const today = new Date();
    const [hours, minutes] = flow.scheduleTime.split(':').map(Number);
    const nextRun = new Date(today.getFullYear(), today.getMonth(), today.getDate(), hours, minutes, 0);
    
    // If time has passed today, set for tomorrow
    if (nextRun < today) {
      nextRun.setDate(nextRun.getDate() + 1);
    }
    
    displayTime = formatNextRunTime(nextRun.toISOString());
  } else {
    displayTime = 'Not scheduled';
  }
  
  nextRunTime.textContent = displayTime;
  
  // Add tooltip with cron pattern if available
  if (flow.cronPattern) {
    nextRunTime.title = `Cron: ${flow.cronPattern}`;
    nextRunTime.style.cursor = 'help';
  }
  
  // Phase 3: Edit Schedule Button
  const editButton = document.createElement('button');
  editButton.className = 'btn btn-sm btn-outline-secondary ml-2 edit-schedule-btn';
  editButton.innerHTML = '<i class="fas fa-edit"></i>';
  editButton.title = 'Edit Schedule Time';
  editButton.setAttribute('data-flow-id', flow.flowId);
  editButton.setAttribute('data-flow-name', flow.flowName || flow.flowId);
  editButton.setAttribute('data-schedule-time', flow.scheduleTime || '');
  editButton.setAttribute('data-cron-pattern', flow.cronPattern || '');
  editButton.onclick = () => openEditFlowScheduleModal(flow);
  
  flowHeader.appendChild(chevronIcon);
  flowHeader.appendChild(statusIcon);
  flowHeader.appendChild(flowName);
  // Phase 2.2: Add frequency badge after flow name, before count badge
  if (frequencyBadge) {
    flowHeader.appendChild(frequencyBadge);
  }
  flowHeader.appendChild(countBadge); // Changed from jobCountBadge (Phase 4)
  flowHeader.appendChild(nextRunTime);
  flowHeader.appendChild(editButton);
  
  // Create flow content (expanded state) - will be populated on expansion
  const flowContent = document.createElement('div');
  flowContent.className = 'flow-panel-content';
  flowContent.id = `flow-content-${flow.flowId}`;
  flowContent.style.display = 'none';
  
  flowDiv.appendChild(flowHeader);
  flowDiv.appendChild(flowContent);
  
  return flowDiv;
}

/**
 * Toggle timecode bucket expansion
 */
function toggleTimecodeBucket(bucketKey) {
  const contentDiv = document.getElementById(`bucket-content-${bucketKey}`);
  const bucketDiv = document.getElementById(`bucket-${bucketKey}`);
  
  if (!contentDiv || !bucketDiv) return;
  
  // Toggle visibility
  if (contentDiv.style.display === 'none') {
    contentDiv.style.display = 'block';
    bucketDiv.classList.add('expanded');
  } else {
    contentDiv.style.display = 'none';
    bucketDiv.classList.remove('expanded');
  }
}

/**
 * Toggle flow expansion
 */
function toggleFlow(flowId) {
  const contentDiv = document.getElementById(`flow-content-${flowId}`);
  const chevronIcon = document.getElementById(`chevron-${flowId}`);
  const flowDiv = document.getElementById(`flow-${flowId}`);
  
  if (!contentDiv || !chevronIcon || !flowDiv) return;
  
  // Phase 4: Enhanced accordion toggle with better visual feedback
  if (contentDiv.style.display === 'none') {
    // Expand flow
    chevronIcon.className = 'fas fa-chevron-down flow-chevron';
    contentDiv.style.display = 'block';
    flowDiv.classList.add('expanded');
    timecodeBucketsState.expandedFlows.add(flowId);
    
    // Phase 4: Enhanced visual feedback
    console.log(`📂 Expanding flow: ${flowId}`);
    
    // Load flow details (for Phase 5)
    loadFlowDetails(flowId);
    
    // Phase 4: Add animation class for smooth expansion
    setTimeout(() => {
      contentDiv.classList.add('flow-content-expanded');
    }, 10);
    
  } else {
    // Collapse flow
    chevronIcon.className = 'fas fa-chevron-right flow-chevron';
    contentDiv.style.display = 'none';
    flowDiv.classList.remove('expanded');
    timecodeBucketsState.expandedFlows.delete(flowId);
    
    // Phase 4: Enhanced visual feedback
    console.log(`📁 Collapsing flow: ${flowId}`);
    
    // Phase 4: Remove animation class
    contentDiv.classList.remove('flow-content-expanded');
  }
}

/**
 * Phase 4: Load flow details (supports both provider-based and job-based flows)
 */
async function loadFlowDetails(flowId) {
  const contentDiv = document.getElementById(`flow-content-${flowId}`);
  if (!contentDiv) return;
  
  try {
    // Phase 4: Check if this is a provider-based flow
    const flowElement = document.getElementById(`flow-${flowId}`);
    const isProviderBased = flowElement && flowElement.dataset.flowType === 'provider-based';
    
    if (isProviderBased) {
      console.log(`🔍 Loading providers for flow: ${flowId}`);
      await loadFlowProviders(flowId, contentDiv);
    } else {
      console.log(`🔍 Loading individual jobs for flow: ${flowId}`);
      await loadFlowJobs(flowId, contentDiv);
    }
    
  } catch (error) {
    console.error(`❌ Error loading flow details for ${flowId}:`, error);
    contentDiv.innerHTML = `
      <div class="flow-details-error">
        <div class="alert alert-danger mb-0">
          <i class="fas fa-exclamation-triangle"></i>
          <strong>Error loading details:</strong> ${error.message}
        </div>
      </div>
    `;
  }
}

/**
 * Phase 4: Load providers for provider-based flow
 */
async function loadFlowProviders(flowId, contentDiv) {
  // Show loading state
  contentDiv.innerHTML = `
    <div class="flow-details-loading">
      <div class="text-center py-3">
        <div class="spinner-border spinner-border-sm text-primary" role="status">
          <span class="sr-only">Loading providers...</span>
        </div>
        <span class="ml-2 text-muted">Loading provider details...</span>
      </div>
    </div>
  `;
  
  // Fetch providers from API
  const response = await fetch(`/api/dashboard/flows/${flowId}/providers`);
  
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}: ${response.statusText}`);
  }
  
  const data = await response.json();
  
  if (!data.success) {
    throw new Error(data.error || 'Failed to load providers');
  }
  
  const providers = data.data.providers || [];
  
  console.log(`✅ Loaded ${providers.length} providers for flow ${flowId}`);
  
  // Render providers
  renderFlowProviders(contentDiv, providers, flowId);
}

/**
 * Phase 4: Load jobs for job-based flow (legacy)
 */
async function loadFlowJobs(flowId, contentDiv) {
  // Show loading state
  contentDiv.innerHTML = `
    <div class="flow-details-loading">
      <div class="text-center py-3">
        <div class="spinner-border spinner-border-sm text-primary" role="status">
          <span class="sr-only">Loading jobs...</span>
        </div>
        <span class="ml-2 text-muted">Loading job details...</span>
      </div>
    </div>
  `;
  
  // Fetch individual jobs from API
  const response = await fetch(`/api/dashboard/flows/${flowId}/jobs`);
  
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}: ${response.statusText}`);
  }
  
  const data = await response.json();
  
  if (!data.success) {
    throw new Error(data.error || 'Failed to load jobs');
  }
  
  const jobInfo = data.data;
  const jobs = jobInfo.jobs || [];
  
  console.log(`✅ Loaded ${jobInfo.actualJobCount || jobs.length} jobs for flow ${flowId}`);
  
  // Log discrepancy if present
  if (jobInfo.jobCountDiscrepancy && jobInfo.jobCountDiscrepancy !== 0) {
    console.log(`⚠️ Job count discrepancy: Expected ${jobInfo.expectedJobCount}, Found ${jobInfo.actualJobCount}`);
    if (jobInfo.missingJobs && jobInfo.missingJobs.length > 0) {
      console.log(`   Missing jobs:`, jobInfo.missingJobs.map(j => j.id).join(', '));
    }
  }
  
  // Update job count badge with actual count
  const flowData = {
    actualJobCount: jobInfo.actualJobCount,
    expectedJobCount: jobInfo.expectedJobCount,
    jobCountDiscrepancy: jobInfo.jobCountDiscrepancy,
    totalJobs: jobInfo.actualJobCount,
    completedJobs: jobInfo.completedJobs,
    failedJobs: jobInfo.failedJobs
  };
  updateJobCountBadge(flowId, flowData);
  
  // Render individual jobs
  renderFlowJobs(contentDiv, jobs, flowId, jobInfo);
}

/**
 * Phase 4: Render providers within a provider-based flow
 */
function renderFlowProviders(container, providers, flowId) {
  if (!providers || providers.length === 0) {
    container.innerHTML = `
      <div class="flow-details-empty">
        <div class="text-center text-muted py-3">
          <i class="fas fa-info-circle"></i>
          <span>No providers configured for this flow</span>
        </div>
      </div>
    `;
    return;
  }
  
  let providersHtml = '<div class="flow-providers-container">';
  
  // Header
  providersHtml += `
    <div class="providers-header">
      <span class="text-muted small">Providers (${providers.length})</span>
    </div>
  `;
  
  // Render each provider
  providers.forEach((provider, index) => {
    const statusClass = getProviderStatusClass(provider.executionStatus);
    const statusIcon = getProviderStatusIcon(provider.executionStatus);
    
    providersHtml += `
      <div class="provider-item ${statusClass}" data-provider-id="${provider.id}">
        <div class="provider-order">${provider.executionOrder}</div>
        <div class="provider-icon">
          <i class="${statusIcon}"></i>
        </div>
        <div class="provider-details">
          <div class="provider-name">${provider.providerName}</div>
          <div class="provider-meta">
            <span class="provider-queue">
              <i class="fas fa-layer-group"></i> ${provider.providerQueue}
            </span>
            ${provider.executionStatus !== 'pending' ? `
              <span class="provider-status">
                <i class="fas fa-circle-notch"></i> ${provider.executionStatus}
              </span>
            ` : ''}
          </div>
        </div>
        <div class="provider-metrics">
          ${provider.jobsCreated > 0 ? `
            <div class="metric-item">
              <i class="fas fa-plus-circle"></i>
              <span class="metric-value">${provider.jobsCreated}</span>
              <span class="metric-label">created</span>
            </div>
          ` : ''}
          ${provider.jobsCompleted > 0 ? `
            <div class="metric-item">
              <i class="fas fa-check-circle text-success"></i>
              <span class="metric-value">${provider.jobsCompleted}</span>
              <span class="metric-label">completed</span>
            </div>
          ` : ''}
          ${provider.jobsFailed > 0 ? `
            <div class="metric-item">
              <i class="fas fa-times-circle text-danger"></i>
              <span class="metric-value">${provider.jobsFailed}</span>
              <span class="metric-label">failed</span>
            </div>
          ` : ''}
        </div>
        ${provider.errorMessage ? `
          <div class="provider-error">
            <i class="fas fa-exclamation-triangle"></i>
            <span>${provider.errorMessage}</span>
          </div>
        ` : ''}
      </div>
    `;
  });
  
  providersHtml += '</div>';
  
  container.innerHTML = providersHtml;
}

/**
 * Phase 4: Get provider status class
 */
function getProviderStatusClass(status) {
  const statusMap = {
    'pending': 'provider-status-pending',
    'executing': 'provider-status-executing',
    'completed': 'provider-status-completed',
    'failed': 'provider-status-failed'
  };
  return statusMap[status] || 'provider-status-unknown';
}

/**
 * Phase 4: Get provider status icon
 */
function getProviderStatusIcon(status) {
  const iconMap = {
    'pending': 'fas fa-clock text-muted',
    'executing': 'fas fa-spinner fa-spin text-primary',
    'completed': 'fas fa-check-circle text-success',
    'failed': 'fas fa-times-circle text-danger'
  };
  return iconMap[status] || 'fas fa-question-circle text-muted';
}

/**
 * Phase 5: Render individual jobs within a flow
 * Phase 3 Enhancement: Show discrepancy warnings
 */
function renderFlowJobs(container, jobs, flowId, jobInfo = {}) {
  if (!jobs || jobs.length === 0) {
    container.innerHTML = `
      <div class="flow-details-empty">
        <div class="text-center text-muted py-3">
          <i class="fas fa-info-circle"></i>
          <span>No jobs found for this flow</span>
        </div>
      </div>
    `;
    return;
  }
  
  let jobsHtml = '<div class="flow-jobs-container">';
  
  // Phase 3: Add discrepancy warning if present
  if (jobInfo.jobCountDiscrepancy && jobInfo.jobCountDiscrepancy !== 0) {
    const missingCount = jobInfo.missingJobs?.length || Math.abs(jobInfo.jobCountDiscrepancy);
    jobsHtml += `
      <div class="alert alert-warning mb-2" style="padding: 0.5rem;">
        <i class="fas fa-exclamation-triangle"></i>
        <strong>Job Count Discrepancy:</strong> 
        Expected ${jobInfo.expectedJobCount} job${jobInfo.expectedJobCount !== 1 ? 's' : ''}, 
        found ${jobInfo.actualJobCount} job${jobInfo.actualJobCount !== 1 ? 's' : ''}.
        ${missingCount > 0 ? `${missingCount} job${missingCount !== 1 ? 's' : ''} ${jobInfo.jobCountDiscrepancy > 0 ? 'not yet created or not found in queue' : 'extra'}.` : ''}
      </div>
    `;
  }
  
  // Sort jobs: parent first, then children in order
  const sortedJobs = jobs.sort((a, b) => {
    if (a.isParent && !b.isParent) return -1;
    if (!a.isParent && b.isParent) return 1;
    return 0;
  });
  
  sortedJobs.forEach((job, index) => {
    // Add dependency arrow between jobs (except before first job)
    if (index > 0) {
      jobsHtml += createJobDependencyArrow();
    }
    
    // Add job detail
    jobsHtml += createJobDetail(job, flowId);
  });
  
  jobsHtml += '</div>';
  
  container.innerHTML = jobsHtml;
}

/**
 * Phase 5: Create job dependency arrow component
 */
function createJobDependencyArrow() {
  return `
    <div class="job-dependency-arrow">
      <div class="arrow-line"></div>
      <div class="arrow-head">
        <i class="fas fa-chevron-down"></i>
      </div>
    </div>
  `;
}

/**
 * Phase 5: Create individual job detail component
 */
function createJobDetail(job, flowId) {
  const statusBadge = getJobStatusBadge(job.status);
  const queueBadge = getQueueCategoryBadge(job.queueName);
  const timingInfo = getJobTimingInfo(job);
  const durationInfo = getJobDurationInfo(job);
  
  return `
    <div class="job-detail" data-job-id="${job.id}" data-flow-id="${flowId}">
      <div class="job-detail-header">
        <div class="job-info">
          <div class="job-name">
            <i class="fas ${job.isParent ? 'fa-project-diagram' : 'fa-cog'}"></i>
            <span class="job-title">${formatJobName(job.name)}</span>
            ${job.isParent ? '<span class="badge badge-secondary ml-2">Parent</span>' : ''}
          </div>
          <div class="job-badges">
            ${queueBadge}
            ${statusBadge}
          </div>
        </div>
      </div>
      
      <div class="job-detail-content">
        <div class="job-timing">
          <div class="timing-row">
            <span class="timing-label">Started at:</span>
            <span class="timing-value">${timingInfo.startedAt}</span>
          </div>
          <div class="timing-row">
            <span class="timing-label">Completed at:</span>
            <span class="timing-value">${timingInfo.completedAt}</span>
          </div>
          <div class="timing-row">
            <span class="timing-label">Duration:</span>
            <span class="timing-value">${durationInfo}</span>
          </div>
        </div>
        
        ${job.failedReason ? `
          <div class="job-error">
            <div class="alert alert-danger mb-0">
              <i class="fas fa-exclamation-triangle"></i>
              <strong>Error:</strong> ${job.failedReason}
            </div>
          </div>
        ` : ''}
        
        ${job.data && Object.keys(job.data).length > 0 ? `
          <div class="job-metadata">
            <div class="metadata-toggle">
              <button class="btn btn-sm btn-outline-secondary" onclick="toggleJobMetadata('${job.id}')">
                <i class="fas fa-info-circle"></i> Show Details
              </button>
            </div>
            <div class="metadata-content" id="metadata-${job.id}" style="display: none;">
              <pre class="metadata-json">${JSON.stringify(job.data, null, 2)}</pre>
            </div>
          </div>
        ` : ''}
      </div>
    </div>
  `;
}

/**
 * Phase 5: Helper functions for job display
 */

/**
 * Get job status badge HTML
 */
function getJobStatusBadge(status) {
  const statusMap = {
    'completed': '<span class="badge badge-success">Completed</span>',
    'failed': '<span class="badge badge-danger">Failed</span>',
    'active': '<span class="badge badge-primary">Running</span>',
    'waiting': '<span class="badge badge-warning">Pending</span>',
    'delayed': '<span class="badge badge-info">Delayed</span>',
    'paused': '<span class="badge badge-secondary">Paused</span>'
  };
  
  return statusMap[status] || `<span class="badge badge-secondary">${status || 'Unknown'}</span>`;
}

/**
 * Get queue category badge HTML
 */
function getQueueCategoryBadge(queueName) {
  const queueMap = {
    'basic-queue': '<span class="badge badge-primary">Basic</span>',
    'data-ingestion-queue': '<span class="badge badge-info">Data Ingestion</span>',
    'calculation-queue': '<span class="badge badge-success">Calculations</span>',
    'email-queue': '<span class="badge badge-warning">Email</span>',
    'health-check-queue': '<span class="badge badge-secondary">Health Check</span>'
  };
  
  return queueMap[queueName] || `<span class="badge badge-light">${queueName || 'Unknown'}</span>`;
}

/**
 * Get job timing information
 */
function getJobTimingInfo(job) {
  return {
    startedAt: job.startedAt ? formatJobTimestamp(job.startedAt) : 'n/a',
    completedAt: job.completedAt ? formatJobTimestamp(job.completedAt) : 'n/a'
  };
}

/**
 * Get job duration information
 */
function getJobDurationInfo(job) {
  if (!job.startedAt) {
    return 'n/a';
  }
  
  const endTime = job.completedAt || new Date();
  const duration = endTime - new Date(job.startedAt);
  
  if (duration < 1000) {
    return '< 1 sec';
  } else if (duration < 60000) {
    return `${Math.round(duration / 1000)} secs`;
  } else {
    const minutes = Math.floor(duration / 60000);
    const seconds = Math.round((duration % 60000) / 1000);
    return `${minutes}m ${seconds}s`;
  }
}

/**
 * Format job timestamp for display
 */
function formatJobTimestamp(timestamp) {
  const date = new Date(timestamp);
  return date.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  });
}

/**
 * Format job name for display
 */
function formatJobName(name) {
  if (!name) return 'Unknown Job';
  
  // Convert kebab-case to Title Case
  return name
    .split('-')
    .map(word => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

/**
 * Toggle job metadata display
 */
function toggleJobMetadata(jobId) {
  const metadataContent = document.getElementById(`metadata-${jobId}`);
  const toggleButton = document.querySelector(`button[onclick="toggleJobMetadata('${jobId}')"]`);
  
  if (metadataContent && toggleButton) {
    const isVisible = metadataContent.style.display !== 'none';
    
    if (isVisible) {
      metadataContent.style.display = 'none';
      toggleButton.innerHTML = '<i class="fas fa-info-circle"></i> Show Details';
    } else {
      metadataContent.style.display = 'block';
      toggleButton.innerHTML = '<i class="fas fa-eye-slash"></i> Hide Details';
    }
  }
}

/**
 * Phase 4: Enhanced flow status icon based on completion and schedule status
 */
function getFlowStatusIcon(flow) {
  // Phase 4: Determine if flow is completed or scheduled
  const isCompleted = isFlowCompleted(flow);
  const isScheduled = isFlowScheduled(flow);
  
  if (isCompleted) {
    // Completed flows: Green circle checkmark (✓)
    return 'fas fa-check-circle text-success';
  } else if (isScheduled) {
    // Scheduled flows: Calendar/schedule icon (📅)
    return 'fas fa-calendar text-info';
  } else {
    // Default status-based icons for other states
    const statusMap = {
      'failed': 'fas fa-times-circle text-danger',
      'running': 'fas fa-spinner fa-spin text-primary',
      'waiting': 'fas fa-clock text-warning',
      'active': 'fas fa-play-circle text-primary',
      'paused': 'fas fa-pause-circle text-warning',
      'cancelled': 'fas fa-ban text-secondary',
      'pending': 'fas fa-clock text-warning',
      'created': 'fas fa-calendar text-secondary',
      'queued': 'fas fa-calendar text-info'
    };
    
    return statusMap[flow.status] || 'fas fa-calendar text-secondary';
  }
}

/**
 * Phase 4: Get flow status tooltip text
 */
function getFlowStatusTooltip(flow) {
  const isCompleted = isFlowCompleted(flow);
  const isScheduled = isFlowScheduled(flow);
  
  if (isCompleted) {
    return 'Flow completed successfully';
  } else if (isScheduled) {
    return `Flow scheduled for execution`;
  } else {
    return flow.status ? `Status: ${flow.status}` : 'Unknown status';
  }
}

/**
 * Phase 4: Determine if a flow has completed execution
 */
function isFlowCompleted(flow) {
  // Check if flow has completed status
  if (flow.status === 'completed') {
    return true;
  }
  
  // Check if all jobs are completed (if we have job completion data)
  if (flow.completedJobs && flow.totalJobs && flow.completedJobs >= flow.totalJobs) {
    return true;
  }
  
  // Check if next run time is in the past (indicating it has run)
  if (flow.nextRunTime) {
    const nextRun = new Date(flow.nextRunTime);
    const now = new Date();
    
    // If next run time was more than 1 hour ago and flow has jobs, consider it completed
    if (nextRun < now && flow.totalJobs > 0) {
      const timeDiff = now - nextRun;
      const hoursDiff = timeDiff / (1000 * 60 * 60);
      
      // If it's been more than 1 hour since scheduled time, consider it completed
      if (hoursDiff > 1) {
        return true;
      }
    }
  }
  
  return false;
}

/**
 * Phase 4: Determine if a flow is scheduled (waiting for execution)
 */
function isFlowScheduled(flow) {
  // Check if flow has scheduled status
  if (flow.status === 'scheduled' || flow.status === 'waiting') {
    return true;
  }
  
  // Check if flow has a future next run time
  if (flow.nextRunTime) {
    const nextRun = new Date(flow.nextRunTime);
    const now = new Date();
    return nextRun > now;
  }
  
  // Check if flow has schedule time but hasn't run yet
  if (flow.scheduleTime && !isFlowCompleted(flow)) {
    return true;
  }
  
  return false;
}

/**
 * Format timestamp to Next Run Time format (Phase 2)
 * Format: "Oct 15, 2025 10:15 EST"
 */
function formatNextRunTime(timestamp) {
  if (!timestamp) return 'Not scheduled';
  
  const date = new Date(timestamp);
  
  // Validate the date
  if (isNaN(date.getTime())) {
    return 'Invalid date';
  }
  
  const options = {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false, // 24-hour format
    timeZone: 'America/New_York'
  };
  
  const formattedDate = date.toLocaleString('en-US', options);
  return formattedDate + ' EST';
}

/**
 * Format timestamp to readable format (legacy)
 */
function formatTimestamp(timestamp) {
  return formatNextRunTime(timestamp);
}

/**
 * Show loading state
 */
function showTimecodeLoading() {
  const loadingDiv = document.getElementById('timecode-loading');
  const listDiv = document.getElementById('timecode-buckets-list');
  const emptyDiv = document.getElementById('timecode-empty-state');
  
  if (loadingDiv) loadingDiv.style.display = 'block';
  if (listDiv) listDiv.style.display = 'none';
  if (emptyDiv) emptyDiv.style.display = 'none';
}

/**
 * Hide loading state
 */
function hideTimecodeLoading() {
  const loadingDiv = document.getElementById('timecode-loading');
  if (loadingDiv) loadingDiv.style.display = 'none';
}

/**
 * Show empty state
 */
function showTimecodeEmptyState() {
  const emptyDiv = document.getElementById('timecode-empty-state');
  const listDiv = document.getElementById('timecode-buckets-list');
  
  if (emptyDiv) emptyDiv.style.display = 'block';
  if (listDiv) listDiv.style.display = 'none';
}

/**
 * Show error message
 * Phase 1.1 (Security Updates): Skip error display for authentication errors - let Session Manager handle redirect
 */
function showTimecodeError(message) {
  // Check if it's an authentication error
  const isAuthError = message.toLowerCase().includes('authentication') || 
                      message.toLowerCase().includes('session') ||
                      message.toLowerCase().includes('401') ||
                      message.toLowerCase().includes('403') ||
                      message.toLowerCase().includes('unauthorized') ||
                      message.toLowerCase().includes('forbidden');
  
  if (isAuthError) {
    // Silent handling - let session manager redirect
    console.error('❌ Authentication error:', message);
    console.log('🔄 Session Manager will handle redirect to login...');
    return; // Don't show error, session manager will handle redirect
  }
  
  // Other errors - show inline Bootstrap alert
  const container = document.getElementById('timecode-buckets-container');
  if (!container) return;
  
  container.innerHTML = `
    <div class="alert alert-danger m-4" role="alert">
      <i class="fas fa-exclamation-triangle"></i>
      <strong>Error:</strong> ${message}
    </div>
  `;
}

/**
 * Show notification toast
 * @param {string} type - Notification type: 'success', 'error', 'warning', 'info'
 * @param {string} message - Notification message
 * @param {number} duration - Duration in milliseconds (default: 5000)
 */
function showNotification(type, message, duration = 5000) {
  const alertClass = {
    'success': 'alert-success',
    'error': 'alert-danger',
    'warning': 'alert-warning',
    'info': 'alert-info'
  }[type] || 'alert-info';
  
  const iconClass = {
    'success': 'fa-check-circle',
    'error': 'fa-exclamation-circle',
    'warning': 'fa-exclamation-triangle',
    'info': 'fa-info-circle'
  }[type] || 'fa-info-circle';
  
  const notification = document.createElement('div');
  notification.className = `alert ${alertClass} alert-dismissible fade show position-fixed`;
  notification.style.cssText = 'top: 20px; right: 20px; z-index: 9999; min-width: 300px; max-width: 500px; box-shadow: 0 4px 6px rgba(0,0,0,0.1);';
  
  notification.innerHTML = `
    <div class="d-flex align-items-center">
      <i class="fas ${iconClass} mr-2"></i>
      <div class="flex-grow-1">${message}</div>
      <button type="button" class="close ml-2" data-dismiss="alert" aria-label="Close">
        <span aria-hidden="true">&times;</span>
      </button>
    </div>
  `;
  
  document.body.appendChild(notification);
  
  // Auto-remove after specified duration
  setTimeout(() => {
    if (notification.parentNode) {
      notification.classList.remove('show');
      setTimeout(() => notification.remove(), 150);
    }
  }, duration);
}

/**
 * Update last refresh time display
 * @param {Date} time - The time to display (defaults to now)
 */
function updateLastRefreshTime(time = new Date()) {
  const timeElement = document.getElementById('lastRefreshTimeText');
  if (!timeElement) return;
  
  // Format time as HH:MM:SS AM/PM
  const options = {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true
  };
  
  const timeString = time.toLocaleTimeString('en-US', options);
  timeElement.textContent = timeString;
  
  // Add a subtle fade-in animation
  const container = document.getElementById('lastRefreshTime');
  if (container) {
    container.style.opacity = '0.6';
    setTimeout(() => {
      container.style.opacity = '1';
    }, 100);
  }
}

/**
 * Refresh timecode flows - Enhanced with loading states, error handling, and timestamp
 * Phase 1.2 Enhancement
 */
async function refreshTimecodeFlows() {
  const refreshBtn = document.getElementById('refreshFlowsBtn');
  if (!refreshBtn) {
    console.error('❌ Refresh button not found');
    // Still try to refresh even if button not found
    try {
      await loadTimecodeBuckets();
    } catch (error) {
      console.error('❌ Error refreshing flows:', error);
    }
    return;
  }
  
  // Store original button content
  const originalContent = refreshBtn.innerHTML;
  const originalDisabled = refreshBtn.disabled;
  
  try {
    // Set loading state
    refreshBtn.disabled = true;
    refreshBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Refreshing...';
    
    console.log('🔄 Refreshing timecode flows...');
    
    // Perform refresh by loading timecode buckets
    await loadTimecodeBuckets();
    
    // Update last refresh time
    updateLastRefreshTime();
    
    console.log('✅ Timecode flows refreshed successfully');
    
    // Show subtle success notification (shorter duration than seed)
    showNotification('success', 'Flows refreshed successfully', 2000);
    
  } catch (error) {
    console.error('❌ Error refreshing flows:', error);
    
    // Determine user-friendly error message
    let userMessage = 'Failed to refresh flows. ';
    
    if (error.message.includes('Authentication') || error.message.includes('401')) {
      userMessage += 'Please log in again.';
    } else if (error.message.includes('Network') || error.message.includes('Failed to fetch')) {
      userMessage += 'Network error. Please check your connection and try again.';
    } else if (error.message.includes('timeout')) {
      userMessage += 'Request timed out. Please try again.';
    } else {
      userMessage += error.message;
    }
    
    showNotification('error', userMessage, 5000);
    
  } finally {
    // Restore button state
    refreshBtn.disabled = originalDisabled;
    refreshBtn.innerHTML = originalContent;
  }
}

/**
 * Seed flows - Enhanced with loading states, error handling, and success feedback
 * Phase 1.1 Enhancement
 */
async function seedFlows() {
  const seedBtn = document.getElementById('seedFlowsBtn');
  if (!seedBtn) {
    console.error('❌ Seed button not found');
    return;
  }
  
  // Store original button content
  const originalContent = seedBtn.innerHTML;
  const originalDisabled = seedBtn.disabled;
  
  try {
    // Set loading state
    seedBtn.disabled = true;
    seedBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Seeding...';
    
    console.log('🌱 Starting flow seeding process...');
    
    // Check if FlowManagementUI exists (for future integration)
    if (typeof window.flowManagementUI !== 'undefined' && window.flowManagementUI.seedFlows) {
      console.log('🔄 Using FlowManagementUI.seedFlows()...');
      await window.flowManagementUI.seedFlows();
      
      // Show success notification
      showNotification('success', 'Flows seeded successfully! Refreshing display...');
      
    } else {
      // Primary method: Call API directly
      console.log('🔄 Calling API: /api/dashboard/flows/seed');
      
      const response = await fetch('/api/dashboard/flows/seed', { 
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        }
      });
      
      // Handle HTTP errors
      if (!response.ok) {
        let errorMessage = `Failed to seed flows (HTTP ${response.status})`;
        
        try {
          const errorData = await response.json();
          
          // Handle specific error cases
          if (errorData.error === 'DUPLICATE_FLOW_PREVENTION') {
            errorMessage = `Flow already created recently. Please wait ${errorData.data.waitTime}s before creating another.`;
            showNotification('warning', errorMessage, 7000);
            return; // Exit early for duplicate prevention
          } else if (errorData.message) {
            errorMessage = errorData.message;
          }
        } catch (jsonError) {
          // Couldn't parse JSON error response
          errorMessage += `: ${response.statusText}`;
        }
        
        throw new Error(errorMessage);
      }
      
      // Parse successful response
      const data = await response.json();
      console.log('📊 API Response:', data);
      
      if (data.success) {
        const flowCount = data.data?.successCount || 0;
        const message = flowCount > 0 
          ? `Successfully seeded ${flowCount} flow${flowCount !== 1 ? 's' : ''}!`
          : 'Flow seeding completed.';
        
        console.log(`✅ ${message}`);
        showNotification('success', message);
        
        // Refresh timecode buckets to show new flows
        console.log('🔄 Refreshing timecode buckets...');
        await loadTimecodeBuckets();
        
      } else {
        // API returned success: false
        const errorMsg = data.error || data.message || 'Unknown error occurred';
        throw new Error(errorMsg);
      }
    }
    
  } catch (error) {
    console.error('❌ Error seeding flows:', error);
    
    // Determine user-friendly error message
    let userMessage = 'Failed to seed flows. ';
    
    if (error.message.includes('Authentication') || error.message.includes('401')) {
      userMessage += 'Please log in again.';
    } else if (error.message.includes('Network') || error.message.includes('Failed to fetch')) {
      userMessage += 'Network error. Please check your connection and try again.';
    } else if (error.message.includes('timeout')) {
      userMessage += 'Request timed out. Please try again.';
    } else {
      userMessage += error.message;
    }
    
    showNotification('error', userMessage, 7000);
    
  } finally {
    // Restore button state
    seedBtn.disabled = originalDisabled;
    seedBtn.innerHTML = originalContent;
  }
}

/**
 * Show confirmation dialog (Bootstrap modal)
 * @param {string} title - Dialog title
 * @param {string} message - Dialog message
 * @param {string} type - Alert type: 'warning', 'danger', 'info'
 * @param {string} confirmText - Confirm button text
 * @returns {Promise<boolean>} - True if confirmed, false if cancelled
 */
function showConfirmDialog(title, message, type = 'warning', confirmText = 'Confirm') {
  return new Promise((resolve) => {
    // Create modal HTML
    const modalId = 'confirmModal-' + Date.now();
    const modalHTML = `
      <div class="modal fade" id="${modalId}" tabindex="-1" role="dialog">
        <div class="modal-dialog modal-dialog-centered" role="document">
          <div class="modal-content">
            <div class="modal-header bg-${type === 'danger' ? 'danger' : 'warning'} text-white">
              <h5 class="modal-title">
                <i class="fas fa-exclamation-triangle mr-2"></i>${title}
              </h5>
              <button type="button" class="close text-white" data-dismiss="modal" aria-label="Close">
                <span aria-hidden="true">&times;</span>
              </button>
            </div>
            <div class="modal-body">
              <div class="alert alert-${type} mb-0">
                ${message}
              </div>
            </div>
            <div class="modal-footer">
              <button type="button" class="btn btn-secondary" data-dismiss="modal">Cancel</button>
              <button type="button" class="btn btn-${type === 'danger' ? 'danger' : 'warning'}" id="confirmBtn-${modalId}">
                ${confirmText}
              </button>
            </div>
          </div>
        </div>
      </div>
    `;
    
    // Add modal to body
    document.body.insertAdjacentHTML('beforeend', modalHTML);
    const modal = document.getElementById(modalId);
    
    // Setup event handlers
    const confirmBtn = document.getElementById(`confirmBtn-${modalId}`);
    
    confirmBtn.onclick = () => {
      $(modal).modal('hide');
      resolve(true);
    };
    
    // Handle modal close/cancel
    $(modal).on('hidden.bs.modal', function() {
      modal.remove();
    });
    
    $(modal).on('hide.bs.modal', function(e) {
      // If not confirmed, resolve false
      if (e.target === modal && !confirmBtn.dataset.confirmed) {
        resolve(false);
      }
    });
    
    confirmBtn.addEventListener('click', function() {
      this.dataset.confirmed = 'true';
    });
    
    // Show modal
    $(modal).modal('show');
  });
}

/**
 * Clear all flows - Enhanced with multi-step confirmation, loading states, and comprehensive cleanup
 * Phase 1.3 Enhancement
 */
async function clearAllFlows() {
  const clearBtn = document.getElementById('clearFlowsBtn');
  if (!clearBtn) {
    console.error('❌ Clear button not found');
    return;
  }
  
  // Store original button state
  const originalContent = clearBtn.innerHTML;
  const originalDisabled = clearBtn.disabled;
  
  try {
    console.log('🗑️ Starting clear flows process...');
    
    // Step 1: Initial confirmation
    const step1Confirmed = await showConfirmDialog(
      'Clear All Flows',
      '<p><strong>This will clear ALL active flows from the system.</strong></p>' +
      '<p>This action will:</p>' +
      '<ul>' +
      '<li>Cancel all running flows</li>' +
      '<li>Remove flows from memory and database</li>' +
      '<li>Clean up Redis cache</li>' +
      '</ul>' +
      '<p class="mb-0"><strong>This action cannot be undone.</strong></p>',
      'warning',
      'Continue'
    );
    
    if (!step1Confirmed) {
      console.log('❌ Clear flows cancelled by user (step 1)');
      return;
    }
    
    // Step 2: Get current flow count for detailed confirmation
    console.log('🔍 Fetching current flow count...');
    let flowCount = 0;
    try {
      const response = await fetch('/api/dashboard/flows/timecode-buckets');
      if (response.ok) {
        const data = await response.json();
        if (data.success && data.data) {
          flowCount = data.data.totalFlows || 0;
        }
      }
    } catch (error) {
      console.error('⚠️ Could not fetch flow count:', error);
      // Continue anyway
    }
    
    // Step 3: Final confirmation with flow count
    const step2Confirmed = await showConfirmDialog(
      'Final Confirmation',
      `<p class="text-center mb-3"><strong style="font-size: 1.2em;">You are about to delete ${flowCount > 0 ? flowCount + ' active' : 'all'} flow(s)</strong></p>` +
      '<p>This is your last chance to cancel.</p>' +
      '<p class="mb-0"><strong class="text-danger">Are you absolutely sure?</strong></p>',
      'danger',
      'Yes, Clear All Flows'
    );
    
    if (!step2Confirmed) {
      console.log('❌ Clear flows cancelled by user (step 2)');
      return;
    }
    
    // Step 4: Execute clearing
    console.log('🗑️ Executing clear flows...');
    
    // Set loading state
    clearBtn.disabled = true;
    clearBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Clearing...';
    
    // Call API
    const response = await fetch('/api/dashboard/flows/clear', { 
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json'
      }
    });
    
    // Handle HTTP errors
    if (!response.ok) {
      let errorMessage = `Failed to clear flows (HTTP ${response.status})`;
      
      try {
        const errorData = await response.json();
        
        // Handle specific error cases
        if (response.status === 403) {
          errorMessage = 'Insufficient permissions. Admin access required to clear flows.';
          showNotification('error', errorMessage, 7000);
          return; // Exit early for permission error
        } else if (errorData.message) {
          errorMessage = errorData.message;
        }
      } catch (jsonError) {
        // Couldn't parse JSON error response
        errorMessage += `: ${response.statusText}`;
      }
      
      throw new Error(errorMessage);
    }
    
    // Parse successful response
    const data = await response.json();
    console.log('📊 API Response:', data);
    
    if (data.success) {
      const clearedCount = data.data?.cancelledFlows || 0;
      const duration = data.data?.duration || 0;
      const errors = data.data?.errors?.length || 0;
      
      let message = `Successfully cleared ${clearedCount} flow(s)`;
      if (duration > 0) {
        message += ` in ${(duration / 1000).toFixed(2)}s`;
      }
      if (errors > 0) {
        message += ` (${errors} error(s))`;
      }
      
      console.log(`✅ ${message}`);
      showNotification('success', message);
      
      // Refresh timecode buckets to show empty state
      console.log('🔄 Refreshing timecode buckets...');
      await loadTimecodeBuckets();
      
    } else {
      // API returned success: false
      const errorMsg = data.error || data.message || 'Unknown error occurred';
      throw new Error(errorMsg);
    }
    
  } catch (error) {
    console.error('❌ Error clearing flows:', error);
    
    // Determine user-friendly error message
    let userMessage = 'Failed to clear flows. ';
    
    if (error.message.includes('Authentication') || error.message.includes('401')) {
      userMessage += 'Please log in again.';
    } else if (error.message.includes('permissions') || error.message.includes('403')) {
      userMessage = error.message; // Use the specific permission message
    } else if (error.message.includes('Network') || error.message.includes('Failed to fetch')) {
      userMessage += 'Network error. Please check your connection and try again.';
    } else if (error.message.includes('timeout')) {
      userMessage += 'Request timed out. Please try again.';
    } else {
      userMessage += error.message;
    }
    
    showNotification('error', userMessage, 7000);
    
  } finally {
    // Restore button state
    clearBtn.disabled = originalDisabled;
    clearBtn.innerHTML = originalContent;
  }
}

// Phase 3: Flow Schedule Editing Functions

/**
 * Global variable to track the currently editing flow
 */
let currentEditingFlow = null;

/**
 * Open the edit flow schedule modal
 * @param {Object} flow - The flow object to edit
 */
function openEditFlowScheduleModal(flow) {
  console.log('📝 Opening edit schedule modal for flow:', flow.flowId);
  
  currentEditingFlow = flow;
  
  // Populate modal with current flow data
  document.getElementById('editFlowScheduleName').value = flow.flowName || flow.flowId;
  
  // Set current next run time
  let currentNextRun = 'Not scheduled';
  if (flow.nextRunTime) {
    currentNextRun = formatNextRunTime(flow.nextRunTime);
  } else if (flow.scheduleTime) {
    // Calculate from schedule time
    const today = new Date();
    const [hours, minutes] = flow.scheduleTime.split(':').map(Number);
    const nextRun = new Date(today.getFullYear(), today.getMonth(), today.getDate(), hours, minutes, 0);
    if (nextRun < today) {
      nextRun.setDate(nextRun.getDate() + 1);
    }
    currentNextRun = formatNextRunTime(nextRun.toISOString());
  }
  document.getElementById('editFlowCurrentNextRun').value = currentNextRun;
  
  // Set current schedule time in the form
  if (flow.scheduleTime) {
    const [hours, minutes] = flow.scheduleTime.split(':').map(Number);
    document.getElementById('editFlowNewTimeHours').value = hours;
    document.getElementById('editFlowNewTimeMinutes').value = minutes;
  } else {
    // Default to current time + 1 hour
    const now = new Date();
    const nextHour = new Date(now.getTime() + 60 * 60 * 1000);
    document.getElementById('editFlowNewTimeHours').value = nextHour.getHours();
    document.getElementById('editFlowNewTimeMinutes').value = nextHour.getMinutes();
  }
  
  // Set default schedule type to daily
  document.getElementById('editFlowScheduleType').value = 'daily';
  
  // Show the modal
  $('#editFlowScheduleModal').modal('show');
}

/**
 * Save flow schedule changes
 */
async function saveFlowSchedule() {
  if (!currentEditingFlow) {
    showError('No flow selected for editing');
    return;
  }
  
  const hoursInput = document.getElementById('editFlowNewTimeHours').value;
  const minutesInput = document.getElementById('editFlowNewTimeMinutes').value;
  const scheduleType = document.getElementById('editFlowScheduleType').value;
  
  if (!hoursInput && hoursInput !== 0) {
    showError('Hours are required');
    return;
  }
  
  if (!minutesInput && minutesInput !== 0) {
    showError('Minutes are required');
    return;
  }
  
  const hours = parseInt(hoursInput, 10);
  const minutes = parseInt(minutesInput, 10);
  
  if (hours < 0 || hours > 23) {
    showError('Hours must be between 0 and 23');
    return;
  }
  
  if (minutes < 0 || minutes > 59) {
    showError('Minutes must be between 0 and 59');
    return;
  }
  
  try {
    // Show loading state
    const saveBtn = document.getElementById('saveFlowScheduleBtn');
    const originalText = saveBtn.innerHTML;
    saveBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Saving...';
    saveBtn.disabled = true;
    
    // Format schedule time as HH:MM
    const scheduleTime = `${hours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}`;
    
    // Generate cron pattern based on schedule type
    let cronPattern = null;
    switch (scheduleType) {
      case 'daily':
        cronPattern = `${minutes} ${hours} * * *`;
        break;
      case 'weekly':
        cronPattern = `${minutes} ${hours} * * 1`; // Monday
        break;
      case 'monthly':
        cronPattern = `${minutes} ${hours} 1 * *`; // 1st of month
        break;
      case 'once':
        cronPattern = null; // No repeat
        break;
    }
    
    console.log('📅 Updating flow schedule:', {
      flowId: currentEditingFlow.flowId,
      scheduleTime,
      cronPattern,
      scheduleType
    });
    
    // Call the API to update the flow schedule
    const response = await fetch(`/api/dashboard/flows/${currentEditingFlow.flowId}/schedule`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        scheduleTime,
        cronPattern,
        timezone: 'America/New_York'
      })
    });
    
    const data = await response.json();
    
    if (data.success) {
      console.log('✅ Flow schedule updated successfully:', data.data);
      
      // Show success message
      showSuccess(`Flow schedule updated successfully! Next run: ${formatNextRunTime(data.data.nextRunTime)}`);
      
      // Close modal
      $('#editFlowScheduleModal').modal('hide');
      
      // Refresh the timecode buckets to show updated schedule
      await loadTimecodeBuckets();
      
    } else {
      throw new Error(data.error || 'Failed to update flow schedule');
    }
    
  } catch (error) {
    console.error('❌ Error updating flow schedule:', error);
    showError('Failed to update flow schedule: ' + error.message);
  } finally {
    // Restore button state
    const saveBtn = document.getElementById('saveFlowScheduleBtn');
    saveBtn.innerHTML = '<i class="fas fa-save"></i> Save Changes';
    saveBtn.disabled = false;
  }
}

/**
 * Show success message (reuse existing function if available)
 */
function showSuccess(message) {
  // Try to use existing showSuccess function, or create a simple alert
  if (typeof window.showSuccess === 'function') {
    window.showSuccess(message);
  } else {
    // Create a simple success notification
    const notification = document.createElement('div');
    notification.className = 'alert alert-success alert-dismissible fade show position-fixed';
    notification.style.cssText = 'top: 20px; right: 20px; z-index: 9999; min-width: 300px;';
    notification.innerHTML = `
      <strong>Success!</strong> ${message}
      <button type="button" class="close" data-dismiss="alert" aria-label="Close">
        <span aria-hidden="true">&times;</span>
      </button>
    `;
    
    document.body.appendChild(notification);
    
    // Auto-remove after 5 seconds
    setTimeout(() => {
      if (notification.parentNode) {
        notification.parentNode.removeChild(notification);
      }
    }, 5000);
  }
}

/**
 * Show error message (reuse existing function if available)
 */
function showError(message) {
  // Prevent recursive calls by checking if we're already in an error state
  if (window._showingError) {
    console.error('Preventing recursive error display:', message);
    return;
  }
  
  window._showingError = true;
  
  try {
    // Create a simple error notification
    const notification = document.createElement('div');
    notification.className = 'alert alert-danger alert-dismissible fade show position-fixed';
    notification.style.cssText = 'top: 20px; right: 20px; z-index: 9999; min-width: 300px;';
    notification.innerHTML = `
      <strong>Error!</strong> ${message}
      <button type="button" class="close" data-dismiss="alert" aria-label="Close">
        <span aria-hidden="true">&times;</span>
      </button>
    `;
    
    document.body.appendChild(notification);
    
    // Auto-remove after 8 seconds
    setTimeout(() => {
      if (notification.parentNode) {
        notification.parentNode.removeChild(notification);
      }
      window._showingError = false;
    }, 8000);
    
  } catch (error) {
    console.error('Error displaying error message:', error);
    window._showingError = false;
  }
}

/**
 * Export functions for global access
 */
window.initializeTimecodeBuckets = initializeTimecodeBuckets;
window.loadTimecodeBuckets = loadTimecodeBuckets;
window.refreshTimecodeFlows = refreshTimecodeFlows;
window.toggleTimecodeBucket = toggleTimecodeBucket;
window.toggleFlow = toggleFlow;
window.seedFlows = seedFlows;
window.clearAllFlows = clearAllFlows;
window.openEditFlowScheduleModal = openEditFlowScheduleModal;
window.saveFlowSchedule = saveFlowSchedule;
window.toggleJobMetadata = toggleJobMetadata;

/**
 * Initialize button event listeners
 */
function initializeButtonListeners() {
  // Seed Flows button
  const seedBtn = document.getElementById('seedFlowsBtn');
  if (seedBtn) {
    seedBtn.addEventListener('click', function() {
      if (typeof seedFlows === 'function') {
        seedFlows();
      } else {
        console.error('seedFlows function not found');
      }
    });
  }
  
  // Refresh Flows button
  const refreshBtn = document.getElementById('refreshFlowsBtn');
  if (refreshBtn) {
    refreshBtn.addEventListener('click', function() {
      if (typeof refreshTimecodeFlows === 'function') {
        refreshTimecodeFlows();
      } else {
        console.error('refreshTimecodeFlows function not found');
      }
    });
  }
  
  // Clear Flows button
  const clearBtn = document.getElementById('clearFlowsBtn');
  if (clearBtn) {
    clearBtn.addEventListener('click', function() {
      if (typeof clearAllFlows === 'function') {
        clearAllFlows();
      } else {
        console.error('clearAllFlows function not found');
      }
    });
  }
}

// Initialize when DOM is ready with a small delay to ensure authentication is established
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => {
    // Wait a bit to ensure authentication is established
    setTimeout(initializeTimecodeBuckets, 100);
    initializeButtonListeners();
  });
} else {
  // DOM is already ready
  setTimeout(initializeTimecodeBuckets, 100);
  initializeButtonListeners();
}

