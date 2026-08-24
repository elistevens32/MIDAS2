/**
 * Flow Management UI Controller
 * 
 * This module handles the complete flow management interface including:
 * - Flow creation wizard
 * - Active flow monitoring
 * - Template management
 * - Real-time updates via WebSocket
 * - Accessibility features
 */

class FlowManagementUI {
  constructor() {
    this.activeFlows = [];
    this.templates = [];
    this.websocket = null;
    this.currentUser = null;
    this.paginationConfig = { page: 1, limit: 50 };
    this.virtualScrollConfig = { itemHeight: 60, visibleItems: 20 };
    this.currentWizardStep = 1;
    this.selectedTemplate = null;
    this.wizardData = {};
    this.isSeeding = false; // Flag to prevent multiple simultaneous seed operations
    
    // Phase 2.5 Step 2.4: Sort and filter configuration
    this.sortConfig = {
      field: 'priority', // Default sort by priority
      order: 'ASC' // ASC = lower priority numbers first (Critical before Normal)
    };
    this.filterConfig = {
      priority: null, // null = show all priorities
      status: null
    };
    
    // Initialize the UI
    this.init();
  }

  async init() {
    try {
      console.log('🚀 Initializing Flow Management UI...');
      
      // Setup accessibility features
      this.setupAccessibility();
      
      // Phase 2.3 (Security Updates): Wait for session validation before loading data
      await this.waitForSessionValidation();
      
      // Load initial data
      await this.loadTemplates();
      await this.loadActiveFlows();
      
    // Setup event listeners
    this.setupEventListeners();
    
    // Setup Phase 3 event listeners
    this.setupPhase3EventListeners();
      
      // Initialize WebSocket connection
      this.initializeWebSocket();
      
      // Setup offline handling
      this.setupOfflineHandling();
      
      console.log('✅ Flow Management UI initialized successfully');
      
    } catch (error) {
      console.error('❌ Failed to initialize Flow Management UI:', error);
      this.handleInitializationError(error);
    }
  }

  /**
   * Setup accessibility features including ARIA live regions
   */
  setupAccessibility() {
    // Create ARIA live region for dynamic updates
    const liveRegion = document.createElement('div');
    liveRegion.setAttribute('aria-live', 'polite');
    liveRegion.setAttribute('aria-atomic', 'true');
    liveRegion.id = 'flow-updates-announcer';
    liveRegion.className = 'sr-only';
    document.body.appendChild(liveRegion);

    // Setup keyboard navigation
    this.setupKeyboardNavigation();
    
    console.log('✅ Accessibility features configured');
  }

  /**
   * Setup keyboard navigation for better accessibility
   */
  setupKeyboardNavigation() {
    document.addEventListener('keydown', (event) => {
      // Handle Escape key to close modals
      if (event.key === 'Escape') {
        const openModal = document.querySelector('.modal.show');
        if (openModal) {
          const closeBtn = openModal.querySelector('[data-dismiss="modal"]');
          if (closeBtn) closeBtn.click();
        }
      }

    });
  }

  /**
   * Focus wizard navigation buttons
   */

  /**
   * Load available templates from the server
   */

  /**
   * Phase 2.3 (Security Updates): Wait for session validation before loading data
   * Phase 3.2 (Security Updates): Show loading state during validation
   * Helper method to wait for session validation with timeout
   */
  async waitForSessionValidation(maxWaitMs = 2000) {
    if (!window.sessionManager) {
      console.warn('⚠️ [FLOW-MGMT] Session Manager not available, proceeding without validation');
      return;
    }
    
    // Phase 3.2: Show loading state if session is validating
    if (window.sessionManager.isValidating) {
      this.showLoadingState();
    }
    
    const startTime = Date.now();
    
    // Wait for session validation to complete
    while (window.sessionManager.isValidating && (Date.now() - startTime) < maxWaitMs) {
      await new Promise(resolve => setTimeout(resolve, 100)); // Check every 100ms
    }
    
    // Phase 3.2: Hide loading state after validation completes
    this.hideLoadingState();
    
    // If still validating after timeout, proceed anyway (don't block indefinitely)
    if (window.sessionManager.isValidating) {
      console.warn('⚠️ [FLOW-MGMT] Session validation timeout, proceeding with API call');
    } else {
      console.log('✅ [FLOW-MGMT] Session validation complete');
    }
  }

  /**
   * Phase 3.2 (Security Updates): Show loading state during session validation
   */
  showLoadingState() {
    // Try to find loading indicator container
    const container = document.querySelector('.flow-management-container') || 
                     document.querySelector('#flowManagementTab') ||
                     document.getElementById('flow-management-error');
    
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
  hideLoadingState() {
    const loadingDivs = document.querySelectorAll('.session-validation-loading');
    loadingDivs.forEach(div => {
      div.style.display = 'none';
    });
  }

  /**
   * Load available templates from the server
   * Phase 2.3 (Security Updates): Session validation is handled in init()
   */
  async loadTemplates() {
    try {
      console.log('📋 Loading flow templates...');
      
      const response = await this.apiCall('GET', '/api/dashboard/flows/templates');
      this.templates = response.data || [];
      
      this.announceUpdate(`${this.templates.length} templates loaded`);
      this.renderTemplates();
      
      console.log(`✅ Loaded ${this.templates.length} templates`);
      
    } catch (error) {
      console.error('❌ Failed to load templates:', error);
      this.showError('Failed to load flow templates: ' + error.message);
    }
  }

  /**
   * Load active flows with pagination
   */
  async loadActiveFlows() {
    try {
      console.log('🔄 Loading active flows...');
      
      const response = await this.apiCall('GET', 
        `/api/dashboard/flows/active?page=${this.paginationConfig.page}&limit=${this.paginationConfig.limit}`);
      
      this.activeFlows = response.data || [];
      this.renderFlows();
      
      console.log(`✅ Loaded ${this.activeFlows.length} active flows`);
      
    } catch (error) {
      console.error('❌ Failed to load active flows:', error);
      this.showError('Failed to load active flows: ' + error.message);
    }
  }

  /**
   * Setup event listeners for UI interactions
   */
  setupEventListeners() {
    // Tab navigation
    document.addEventListener('click', (event) => {
      if (event.target.matches('.nav-link[role="tab"]')) {
        event.preventDefault();
        this.switchTab(event.target);
      }
    });

    // Flow view toggles
    document.addEventListener('change', (event) => {
      if (event.target.matches('input[name="flowView"]')) {
        this.switchFlowView(event.target.id);
      }
    });

    // Schedule type change
    document.getElementById('scheduleType')?.addEventListener('change', (event) => {
      this.handleScheduleTypeChange(event.target.value);
    });

    // Phase 2.5 Step 2.4: Priority filter and sort
    document.addEventListener('change', (event) => {
      if (event.target.matches('#priority-filter')) {
        this.setFilter('priority', event.target.value);
      }
      if (event.target.matches('#status-filter')) {
        this.setFilter('status', event.target.value);
      }
    });

    // Phase 2.5 Step 2.4: Sort column headers
    document.addEventListener('click', (event) => {
      if (event.target.matches('[data-sort-field]')) {
        const field = event.target.getAttribute('data-sort-field');
        this.setSort(field);
      }
    });

    console.log('✅ Event listeners configured');
  }

  /**
   * Initialize WebSocket connection for real-time updates
   */
  initializeWebSocket() {
    try {
      console.log('🔌 Initializing WebSocket connection...');
      
      // Check if socket.io is available
      if (typeof io === 'undefined') {
        console.warn('⚠️ Socket.IO not available, skipping WebSocket initialization');
        return;
      }

      this.websocket = io('/flow-management', {
        auth: { token: this.getAuthToken() },
        reconnection: true,
        reconnectionDelay: 1000,
        reconnectionAttempts: 5
      });

      this.websocket.on('connect', () => {
        console.log('✅ WebSocket connected');
        this.announceUpdate('Real-time updates connected');
      });

      this.websocket.on('disconnect', () => {
        console.log('⚠️ WebSocket disconnected');
        this.announceUpdate('Real-time updates disconnected');
      });

      this.websocket.on('flow-update', (data) => {
        this.handleFlowUpdate(data);
      });

      this.websocket.on('template-update', (data) => {
        this.handleTemplateUpdate(data);
      });

      console.log('✅ WebSocket connection initialized');
      
    } catch (error) {
      console.error('❌ Failed to initialize WebSocket:', error);
      this.showError('Real-time updates unavailable: ' + error.message);
    }
  }

  /**
   * Setup offline handling
   */
  setupOfflineHandling() {
    window.addEventListener('online', () => {
      this.announceUpdate('Connection restored');
      this.refreshData();
    });

    window.addEventListener('offline', () => {
      this.announceUpdate('Connection lost - some features may be limited');
    });
  }

  /**
   * Handle flow updates from WebSocket
   */
  handleFlowUpdate(data) {
    try {
      console.log('📡 Received flow update:', data);
      
      const existingFlowIndex = this.activeFlows.findIndex(flow => flow.flowId === data.flowId);
      
      if (existingFlowIndex >= 0) {
        // Update existing flow
        this.activeFlows[existingFlowIndex] = { ...this.activeFlows[existingFlowIndex], ...data };
      } else {
        // Add new flow
        this.activeFlows.unshift(data);
      }
      
      this.renderFlows();
      this.announceUpdate(`Flow ${data.flowId} updated: ${data.status}`);
      
    } catch (error) {
      console.error('❌ Error handling flow update:', error);
    }
  }

  /**
   * Handle template updates from WebSocket
   */
  handleTemplateUpdate(data) {
    try {
      console.log('📋 Received template update:', data);
      
      if (data.action === 'add') {
        this.templates.push(data.template);
      } else if (data.action === 'remove') {
        this.templates = this.templates.filter(t => t.id !== data.templateId);
      } else if (data.action === 'update') {
        const index = this.templates.findIndex(t => t.id === data.template.id);
        if (index >= 0) {
          this.templates[index] = data.template;
        }
      }
      
      this.renderTemplates();
      this.announceUpdate(`Templates updated: ${data.action}`);
      
    } catch (error) {
      console.error('❌ Error handling template update:', error);
    }
  }

  /**
   * Handle template updates from WebSocket
   */

  /**
   * Handle template updates from WebSocket
   */

  /**
   * Enhanced template selection with preview functionality
   */
  selectTemplate(templateCard) {
    // Remove previous selection
    document.querySelectorAll('.template-card').forEach(card => {
      card.classList.remove('selected');
    });

    // Add selection to clicked card
    templateCard.classList.add('selected');
    
    // Store selected template
    const templateId = templateCard.dataset.templateId;
    this.selectedTemplate = this.templates.find(t => t.id === templateId);
    
    console.log('📋 Template selected:', this.selectedTemplate);
    
    // Show template preview
    this.showTemplatePreview(this.selectedTemplate);
    
    // Enable next button
    document.getElementById('nextStepBtn').disabled = false;
    
    this.announceUpdate(`Template selected: ${this.selectedTemplate.name}`);
  }

  /**
   * Show template preview with enhanced information
   */
  showTemplatePreview(template) {
    // Remove existing preview
    const existingPreview = document.querySelector('.template-preview');
    if (existingPreview) {
      existingPreview.remove();
    }

    const templateContainer = document.querySelector(`[data-template-id="${template.id}"]`);
    if (!templateContainer) return;

    // Create preview element
    const preview = document.createElement('div');
    preview.className = 'template-preview';
    preview.innerHTML = `
      <div class="template-preview-header">
        <h6 class="template-preview-title">
          <i class="fas fa-eye me-2"></i>Template Preview
        </h6>
        <button type="button" class="template-preview-close" title="Close preview">
          <i class="fas fa-times"></i>
        </button>
      </div>
      
      <div class="template-info">
        <div class="row">
          <div class="col-md-6">
            <h6 class="mb-2">Template Details</h6>
            <div class="template-detail">
              <strong>Name:</strong> ${template.name}
            </div>
            <div class="template-detail">
              <strong>Description:</strong> ${template.description || 'No description available'}
            </div>
            <div class="template-detail">
              <strong>Queue:</strong> ${template.queueName}
            </div>
            <div class="template-detail">
              <strong>Estimated Time:</strong> ${this.formatEstimatedTime(template.estimatedExecutionTime)}
            </div>
          </div>
          
          <div class="col-md-6">
            <h6 class="mb-2">Configuration</h6>
            <div class="template-detail">
              <strong>Provider Path:</strong> 
              <code class="small">${template.providerPath}</code>
            </div>
            ${template.cronPattern ? `
              <div class="template-detail">
                <strong>Default Schedule:</strong> 
                <code class="small">${template.cronPattern}</code>
              </div>
            ` : ''}
            <div class="template-detail">
              <strong>Parameters:</strong> 
              ${template.parameters ? template.parameters.length : 0} required
            </div>
            ${template.dependencies && template.dependencies.length > 0 ? `
              <div class="template-detail">
                <strong>Dependencies:</strong> 
                ${template.dependencies.length} configured
              </div>
            ` : ''}
          </div>
        </div>
      </div>
      
      ${template.parameters && template.parameters.length > 0 ? `
        <div class="template-parameters-preview">
          <h6 class="mb-2">Required Parameters</h6>
          ${template.parameters.map(param => `
            <div class="parameter-preview-item">
              <span class="parameter-preview-label">
                ${param.label || param.name}
                ${param.required ? '<span class="text-danger ms-1">*</span>' : ''}
              </span>
              <span class="parameter-preview-type">
                ${param.type || 'text'}
                ${param.defaultValue ? ` (default: ${param.defaultValue})` : ''}
              </span>
            </div>
          `).join('')}
        </div>
      ` : ''}
      
      <div class="template-actions mt-3">
        <button type="button" class="btn btn-sm btn-outline-primary" onclick="flowManagementUI.viewTemplateDetails('${template.id}')">
          <i class="fas fa-info-circle me-1"></i>View Full Details
        </button>
        <button type="button" class="btn btn-sm btn-outline-secondary" onclick="flowManagementUI.hideTemplatePreview()">
          <i class="fas fa-eye-slash me-1"></i>Hide Preview
        </button>
      </div>
    `;

    // Insert preview after template container
    templateContainer.parentNode.insertBefore(preview, templateContainer.nextSibling);

    // Setup preview event listeners
    preview.querySelector('.template-preview-close').addEventListener('click', () => {
      this.hideTemplatePreview();
    });
  }

  /**
   * Hide template preview
   */
  hideTemplatePreview() {
    const preview = document.querySelector('.template-preview');
    if (preview) {
      preview.remove();
    }
  }

  /**
   * View full template details in modal
   */
  viewTemplateDetails(templateId) {
    const template = this.templates.find(t => t.id === templateId);
    if (!template) return;

    // Create detailed modal
    const modalHtml = `
      <div class="modal fade" id="templateDetailsModal" tabindex="-1" aria-hidden="true">
        <div class="modal-dialog modal-lg">
          <div class="modal-content">
            <div class="modal-header">
              <h5 class="modal-title">
                <i class="fas fa-info-circle me-2"></i>Template Details: ${template.name}
              </h5>
              <button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="Close"></button>
            </div>
            <div class="modal-body">
              <div class="row">
                <div class="col-md-6">
                  <h6>Basic Information</h6>
                  <table class="table table-sm">
                    <tr><td><strong>Template ID:</strong></td><td><code>${template.id}</code></td></tr>
                    <tr><td><strong>Name:</strong></td><td>${template.name}</td></tr>
                    <tr><td><strong>Description:</strong></td><td>${template.description || 'No description'}</td></tr>
                    <tr><td><strong>Provider Path:</strong></td><td><code>${template.providerPath}</code></td></tr>
                    <tr><td><strong>Queue Name:</strong></td><td><code>${template.queueName}</code></td></tr>
                    <tr><td><strong>Estimated Time:</strong></td><td>${this.formatEstimatedTime(template.estimatedExecutionTime)}</td></tr>
                  </table>
                </div>
                <div class="col-md-6">
                  <h6>Configuration</h6>
                  <table class="table table-sm">
                    ${template.cronPattern ? `<tr><td><strong>Default Cron:</strong></td><td><code>${template.cronPattern}</code></td></tr>` : ''}
                    <tr><td><strong>Parameters:</strong></td><td>${template.parameters ? template.parameters.length : 0}</td></tr>
                    <tr><td><strong>Dependencies:</strong></td><td>${template.dependencies ? template.dependencies.length : 0}</td></tr>
                  </table>
                </div>
              </div>
              
              ${template.parameters && template.parameters.length > 0 ? `
                <div class="mt-4">
                  <h6>Parameters</h6>
                  <div class="table-responsive">
                    <table class="table table-striped table-sm">
                      <thead>
                        <tr>
                          <th>Name</th>
                          <th>Type</th>
                          <th>Required</th>
                          <th>Default</th>
                          <th>Description</th>
                        </tr>
                      </thead>
                      <tbody>
                        ${template.parameters.map(param => `
                          <tr>
                            <td><code>${param.name}</code></td>
                            <td><span class="badge bg-secondary">${param.type || 'text'}</span></td>
                            <td>${param.required ? '<i class="fas fa-check text-success"></i>' : '<i class="fas fa-times text-muted"></i>'}</td>
                            <td>${param.defaultValue || '<em>None</em>'}</td>
                            <td>${param.description || '<em>No description</em>'}</td>
                          </tr>
                        `).join('')}
                      </tbody>
                    </table>
                  </div>
                </div>
              ` : ''}
            </div>
            <div class="modal-footer">
              <button type="button" class="btn btn-secondary" data-bs-dismiss="modal">Close</button>
              <button type="button" class="btn btn-primary" onclick="flowManagementUI.selectTemplate(document.querySelector('[data-template-id=\\'${template.id}\\']'))">
                <i class="fas fa-check me-1"></i>Select This Template
              </button>
            </div>
          </div>
        </div>
      </div>
    `;

    // Remove existing modal if any
    const existingModal = document.getElementById('templateDetailsModal');
    if (existingModal) {
      existingModal.remove();
    }

    // Add modal to body
    document.body.insertAdjacentHTML('beforeend', modalHtml);

    // Show modal
    const modal = new bootstrap.Modal(document.getElementById('templateDetailsModal'));
    modal.show();

    // Clean up modal when hidden
    document.getElementById('templateDetailsModal').addEventListener('hidden.bs.modal', () => {
      document.getElementById('templateDetailsModal').remove();
    });
  }

  /**
   * Format estimated execution time
   */
  formatEstimatedTime(seconds) {
    if (!seconds) return 'Unknown';
    
    if (seconds < 60) {
      return `${seconds} seconds`;
    } else if (seconds < 3600) {
      const minutes = Math.floor(seconds / 60);
      const remainingSeconds = seconds % 60;
      return `${minutes}m ${remainingSeconds}s`;
    } else {
      const hours = Math.floor(seconds / 3600);
      const minutes = Math.floor((seconds % 3600) / 60);
      return `${hours}h ${minutes}m`;
    }
  }

  /**
   * Move to previous wizard step
   */

  /**
   * Update wizard progress indicator
   */

  /**
   * Update wizard content based on current step
   */

  /**
   * Load templates from server
   */

  /**
   * Enhanced parameter fields rendering with validation and type support
   */
  renderParameterFields() {
    const container = document.getElementById('parameterFields');
    if (!container || !this.selectedTemplate) return;

    if (this.selectedTemplate.parameters && this.selectedTemplate.parameters.length > 0) {
      container.innerHTML = `
        <div class="parameter-section">
          <h6 class="mb-3">
            <i class="fas fa-cogs me-2"></i>Template Parameters
          </h6>
          <div class="parameter-fields">
            ${this.selectedTemplate.parameters.map(param => this.createAdvancedParameterField(param)).join('')}
          </div>
          <div class="parameter-validation mt-3" id="parameterValidation">
            <!-- Validation messages will appear here -->
          </div>
        </div>
      `;

      // Setup parameter validation
      this.setupParameterValidation();
    } else {
      container.innerHTML = `
        <div class="text-center text-muted py-4">
          <i class="fas fa-info-circle fa-2x mb-2"></i>
          <div>No parameters required</div>
          <small>This template doesn't require any additional configuration</small>
        </div>
      `;
    }
  }

  /**
   * Create advanced parameter field with type support and validation
   */
  createAdvancedParameterField(param) {
    const fieldId = `param_${param.name}`;
    const required = param.required ? 'required' : '';
    const validation = param.validation ? `data-validation='${JSON.stringify(param.validation)}'` : '';

    switch (param.type) {
      case 'select':
        return this.createSelectField(param, fieldId, required, validation);
      
      case 'textarea':
        return this.createTextareaField(param, fieldId, required, validation);
      
      case 'number':
        return this.createNumberField(param, fieldId, required, validation);
      
      case 'boolean':
        return this.createBooleanField(param, fieldId, required, validation);
      
      case 'date':
        return this.createDateField(param, fieldId, required, validation);
      
      case 'email':
        return this.createEmailField(param, fieldId, required, validation);
      
      case 'url':
        return this.createUrlField(param, fieldId, required, validation);
      
      case 'json':
        return this.createJsonField(param, fieldId, required, validation);
      
      default:
        return this.createTextField(param, fieldId, required, validation);
    }
  }

  /**
   * Create text input field
   */
  createTextField(param, fieldId, required, validation) {
    return `
      <div class="form-group parameter-field" data-param="${param.name}">
        <label for="${fieldId}" class="form-label">
          ${param.label || param.name}
          ${param.required ? '<span class="text-danger">*</span>' : ''}
        </label>
        <input type="text" 
               class="form-control" 
               id="${fieldId}" 
               name="${param.name}"
               placeholder="${param.placeholder || ''}"
               value="${param.defaultValue || ''}"
               ${required}
               ${validation}
               data-param-type="${param.type}">
        ${param.description ? `<small class="form-text text-muted">${param.description}</small>` : ''}
        <div class="invalid-feedback" id="${fieldId}_error"></div>
      </div>
    `;
  }

  /**
   * Create select dropdown field
   */
  createSelectField(param, fieldId, required, validation) {
    const options = param.options ? param.options.map(opt => 
      `<option value="${opt.value}" ${opt.value === param.defaultValue ? 'selected' : ''}>${opt.label}</option>`
    ).join('') : '';

    return `
      <div class="form-group parameter-field" data-param="${param.name}">
        <label for="${fieldId}" class="form-label">
          ${param.label || param.name}
          ${param.required ? '<span class="text-danger">*</span>' : ''}
        </label>
        <select class="form-select" 
                id="${fieldId}" 
                name="${param.name}"
                ${required}
                ${validation}
                data-param-type="${param.type}">
          <option value="">Select ${param.label || param.name}...</option>
          ${options}
        </select>
        ${param.description ? `<small class="form-text text-muted">${param.description}</small>` : ''}
        <div class="invalid-feedback" id="${fieldId}_error"></div>
      </div>
    `;
  }

  /**
   * Create textarea field
   */
  createTextareaField(param, fieldId, required, validation) {
    return `
      <div class="form-group parameter-field" data-param="${param.name}">
        <label for="${fieldId}" class="form-label">
          ${param.label || param.name}
          ${param.required ? '<span class="text-danger">*</span>' : ''}
        </label>
        <textarea class="form-control" 
                  id="${fieldId}" 
                  name="${param.name}"
                  placeholder="${param.placeholder || ''}"
                  rows="${param.rows || 3}"
                  ${required}
                  ${validation}
                  data-param-type="${param.type}">${param.defaultValue || ''}</textarea>
        ${param.description ? `<small class="form-text text-muted">${param.description}</small>` : ''}
        <div class="invalid-feedback" id="${fieldId}_error"></div>
      </div>
    `;
  }

  /**
   * Create number input field
   */
  createNumberField(param, fieldId, required, validation) {
    return `
      <div class="form-group parameter-field" data-param="${param.name}">
        <label for="${fieldId}" class="form-label">
          ${param.label || param.name}
          ${param.required ? '<span class="text-danger">*</span>' : ''}
        </label>
        <input type="number" 
               class="form-control" 
               id="${fieldId}" 
               name="${param.name}"
               placeholder="${param.placeholder || ''}"
               value="${param.defaultValue || ''}"
               min="${param.min || ''}"
               max="${param.max || ''}"
               step="${param.step || '1'}"
               ${required}
               ${validation}
               data-param-type="${param.type}">
        ${param.description ? `<small class="form-text text-muted">${param.description}</small>` : ''}
        <div class="invalid-feedback" id="${fieldId}_error"></div>
      </div>
    `;
  }

  /**
   * Create boolean checkbox field
   */
  createBooleanField(param, fieldId, required, validation) {
    return `
      <div class="form-group parameter-field" data-param="${param.name}">
        <div class="form-check">
          <input type="checkbox" 
                 class="form-check-input" 
                 id="${fieldId}" 
                 name="${param.name}"
                 ${param.defaultValue ? 'checked' : ''}
                 ${validation}
                 data-param-type="${param.type}">
          <label for="${fieldId}" class="form-check-label">
            ${param.label || param.name}
            ${param.required ? '<span class="text-danger">*</span>' : ''}
          </label>
        </div>
        ${param.description ? `<small class="form-text text-muted">${param.description}</small>` : ''}
        <div class="invalid-feedback" id="${fieldId}_error"></div>
      </div>
    `;
  }

  /**
   * Create date input field
   */
  createDateField(param, fieldId, required, validation) {
    return `
      <div class="form-group parameter-field" data-param="${param.name}">
        <label for="${fieldId}" class="form-label">
          ${param.label || param.name}
          ${param.required ? '<span class="text-danger">*</span>' : ''}
        </label>
        <input type="date" 
               class="form-control" 
               id="${fieldId}" 
               name="${param.name}"
               value="${param.defaultValue || ''}"
               ${required}
               ${validation}
               data-param-type="${param.type}">
        ${param.description ? `<small class="form-text text-muted">${param.description}</small>` : ''}
        <div class="invalid-feedback" id="${fieldId}_error"></div>
      </div>
    `;
  }

  /**
   * Create email input field
   */
  createEmailField(param, fieldId, required, validation) {
    return `
      <div class="form-group parameter-field" data-param="${param.name}">
        <label for="${fieldId}" class="form-label">
          ${param.label || param.name}
          ${param.required ? '<span class="text-danger">*</span>' : ''}
        </label>
        <input type="email" 
               class="form-control" 
               id="${fieldId}" 
               name="${param.name}"
               placeholder="${param.placeholder || 'example@domain.com'}"
               value="${param.defaultValue || ''}"
               ${required}
               ${validation}
               data-param-type="${param.type}">
        ${param.description ? `<small class="form-text text-muted">${param.description}</small>` : ''}
        <div class="invalid-feedback" id="${fieldId}_error"></div>
      </div>
    `;
  }

  /**
   * Create URL input field
   */
  createUrlField(param, fieldId, required, validation) {
    return `
      <div class="form-group parameter-field" data-param="${param.name}">
        <label for="${fieldId}" class="form-label">
          ${param.label || param.name}
          ${param.required ? '<span class="text-danger">*</span>' : ''}
        </label>
        <input type="url" 
               class="form-control" 
               id="${fieldId}" 
               name="${param.name}"
               placeholder="${param.placeholder || 'https://example.com'}"
               value="${param.defaultValue || ''}"
               ${required}
               ${validation}
               data-param-type="${param.type}">
        ${param.description ? `<small class="form-text text-muted">${param.description}</small>` : ''}
        <div class="invalid-feedback" id="${fieldId}_error"></div>
      </div>
    `;
  }

  /**
   * Create JSON textarea field with syntax highlighting
   */
  createJsonField(param, fieldId, required, validation) {
    return `
      <div class="form-group parameter-field" data-param="${param.name}">
        <label for="${fieldId}" class="form-label">
          ${param.label || param.name}
          ${param.required ? '<span class="text-danger">*</span>' : ''}
        </label>
        <div class="json-editor-container">
          <textarea class="form-control json-editor" 
                    id="${fieldId}" 
                    name="${param.name}"
                    placeholder="${param.placeholder || '{\n  "key": "value"\n}'}"
                    rows="6"
                    ${required}
                    ${validation}
                    data-param-type="${param.type}">${param.defaultValue || ''}</textarea>
          <div class="json-validation mt-1">
            <small class="text-muted">JSON format required</small>
          </div>
        </div>
        ${param.description ? `<small class="form-text text-muted">${param.description}</small>` : ''}
        <div class="invalid-feedback" id="${fieldId}_error"></div>
      </div>
    `;
  }

  /**
   * Setup parameter validation with real-time feedback
   */
  setupParameterValidation() {
    const parameterFields = document.querySelectorAll('.parameter-field');
    
    parameterFields.forEach(field => {
      const input = field.querySelector('input, select, textarea');
      if (!input) return;

      // Real-time validation
      input.addEventListener('blur', () => this.validateParameterField(input));
      input.addEventListener('input', () => this.clearFieldError(input));
      
      // JSON field special handling
      if (input.dataset.paramType === 'json') {
        input.addEventListener('input', () => this.validateJsonField(input));
      }
    });
  }

  /**
   * Validate individual parameter field
   */
  validateParameterField(input) {
    const value = input.value.trim();
    const type = input.dataset.paramType;
    const validation = input.dataset.validation ? JSON.parse(input.dataset.validation) : {};
    const required = input.hasAttribute('required');

    // Clear previous errors
    this.clearFieldError(input);

    // Required field validation
    if (required && !value) {
      this.setFieldError(input, 'This field is required');
      return false;
    }

    // Type-specific validation
    if (value) {
      switch (type) {
        case 'email':
          if (!this.isValidEmail(value)) {
            this.setFieldError(input, 'Please enter a valid email address');
            return false;
          }
          break;
        
        case 'url':
          if (!this.isValidUrl(value)) {
            this.setFieldError(input, 'Please enter a valid URL');
            return false;
          }
          break;
        
        case 'number':
          if (!this.isValidNumber(value, validation)) {
            this.setFieldError(input, this.getNumberValidationMessage(validation));
            return false;
          }
          break;
        
        case 'json':
          if (!this.isValidJson(value)) {
            this.setFieldError(input, 'Please enter valid JSON format');
            return false;
          }
          break;
      }

      // Custom validation rules
      if (validation.pattern && !new RegExp(validation.pattern).test(value)) {
        this.setFieldError(input, validation.message || 'Invalid format');
        return false;
      }

      if (validation.minLength && value.length < validation.minLength) {
        this.setFieldError(input, `Minimum length is ${validation.minLength} characters`);
        return false;
      }

      if (validation.maxLength && value.length > validation.maxLength) {
        this.setFieldError(input, `Maximum length is ${validation.maxLength} characters`);
        return false;
      }
    }

    return true;
  }

  /**
   * Validate JSON field with syntax checking
   */
  validateJsonField(input) {
    const value = input.value.trim();
    const jsonValidation = input.parentElement.querySelector('.json-validation');
    
    if (!value) {
      jsonValidation.innerHTML = '<small class="text-muted">JSON format required</small>';
      return true;
    }

    try {
      JSON.parse(value);
      jsonValidation.innerHTML = '<small class="text-success"><i class="fas fa-check"></i> Valid JSON</small>';
      return true;
    } catch (error) {
      jsonValidation.innerHTML = '<small class="text-danger"><i class="fas fa-times"></i> Invalid JSON format</small>';
      return false;
    }
  }

  /**
   * Set field error message
   */
  setFieldError(input, message) {
    input.classList.add('is-invalid');
    const errorDiv = document.getElementById(`${input.id}_error`);
    if (errorDiv) {
      errorDiv.textContent = message;
    }
  }

  /**
   * Clear field error
   */
  clearFieldError(input) {
    input.classList.remove('is-invalid');
    const errorDiv = document.getElementById(`${input.id}_error`);
    if (errorDiv) {
      errorDiv.textContent = '';
    }
  }

  /**
   * Validation helper methods
   */
  isValidEmail(email) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  }

  isValidUrl(url) {
    try {
      new URL(url);
      return true;
    } catch {
      return false;
    }
  }

  isValidNumber(value, validation) {
    const num = parseFloat(value);
    if (isNaN(num)) return false;
    
    if (validation.min !== undefined && num < validation.min) return false;
    if (validation.max !== undefined && num > validation.max) return false;
    
    return true;
  }

  getNumberValidationMessage(validation) {
    if (validation.min !== undefined && validation.max !== undefined) {
      return `Value must be between ${validation.min} and ${validation.max}`;
    } else if (validation.min !== undefined) {
      return `Value must be at least ${validation.min}`;
    } else if (validation.max !== undefined) {
      return `Value must be at most ${validation.max}`;
    }
    return 'Please enter a valid number';
  }

  isValidJson(json) {
    try {
      JSON.parse(json);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Validate all parameters before proceeding
   */
  validateAllParameters() {
    const parameterFields = document.querySelectorAll('.parameter-field');
    let isValid = true;

    parameterFields.forEach(field => {
      const input = field.querySelector('input, select, textarea');
      if (input && !this.validateParameterField(input)) {
        isValid = false;
      }
    });

    return isValid;
  }

  /**
   * Enhanced dependencies step with visual dependency builder
   */
  renderDependencies() {
    const container = document.getElementById('dependencyVisualization');
    if (!container) return;

    container.innerHTML = `
      <div class="dependency-builder-container">
        <div class="dependency-header mb-3">
          <h6 class="mb-2">
            <i class="fas fa-sitemap me-2"></i>Flow Dependencies
          </h6>
          <p class="text-muted small mb-0">
            Define relationships between flows. Child flows will wait for parent flows to complete.
          </p>
        </div>
        
        <div class="dependency-visualization" id="dependencyTree">
          <div class="current-flow-node">
            <div class="flow-node selected" data-flow-type="current">
              <div class="node-content">
                <i class="fas fa-play-circle"></i>
                <span class="node-label">Current Flow</span>
                <span class="node-type">${this.selectedTemplate?.name || 'Selected Template'}</span>
              </div>
            </div>
          </div>
          
          <div class="dependency-list" id="dependencyList">
            <!-- Dependencies will be added here -->
          </div>
        </div>
        
        <div class="dependency-controls mt-3">
          <div class="row">
            <div class="col-md-8">
              <div class="input-group">
                <select class="form-select" id="dependencyTemplateSelect">
                  <option value="">Select template to add as dependency...</option>
                </select>
                <button class="btn btn-outline-secondary" type="button" id="addDependencyBtn">
                  <i class="fas fa-plus"></i> Add Dependency
                </button>
              </div>
            </div>
            <div class="col-md-4">
              <button class="btn btn-outline-danger" type="button" id="clearDependenciesBtn">
                <i class="fas fa-trash"></i> Clear All
              </button>
            </div>
          </div>
        </div>
        
        <div class="dependency-summary mt-3" id="dependencySummary">
          <!-- Dependency summary will appear here -->
        </div>
      </div>
    `;

    // Setup dependency builder functionality
    this.setupDependencyBuilder();
  }

  /**
   * Setup dependency builder functionality
   */
  setupDependencyBuilder() {
    // Populate template dropdown with available templates
    this.populateDependencyTemplates();
    
    // Setup event listeners
    document.getElementById('addDependencyBtn')?.addEventListener('click', () => {
      this.addDependency();
    });
    
    document.getElementById('clearDependenciesBtn')?.addEventListener('click', () => {
      this.clearAllDependencies();
    });
    
    document.getElementById('dependencyTemplateSelect')?.addEventListener('change', (event) => {
      if (event.target.value) {
        this.previewDependency(event.target.value);
      }
    });
  }

  /**
   * Populate dependency templates dropdown
   */
  populateDependencyTemplates() {
    const select = document.getElementById('dependencyTemplateSelect');
    if (!select || !this.templates) return;

    // Filter out the current template and add other available templates
    const availableTemplates = this.templates.filter(template => 
      template.templateId !== this.selectedTemplate?.templateId
    );

    select.innerHTML = '<option value="">Select template to add as dependency...</option>' +
      availableTemplates.map(template => `
        <option value="${template.templateId}" data-template='${JSON.stringify(template)}'>
          ${template.name} - ${template.description || 'No description'}
        </option>
      `).join('');
  }

  /**
   * Add a new dependency
   */
  addDependency() {
    const select = document.getElementById('dependencyTemplateSelect');
    const selectedOption = select.options[select.selectedIndex];
    
    if (!selectedOption.value) {
      this.showError('Please select a template to add as dependency');
      return;
    }

    const template = JSON.parse(selectedOption.dataset.template);
    const dependencyId = `dep_${Date.now()}`;
    
    // Create dependency node
    const dependencyNode = this.createDependencyNode(template, dependencyId);
    
    // Add to dependency list
    const dependencyList = document.getElementById('dependencyList');
    dependencyList.appendChild(dependencyNode);
    
    // Update summary
    this.updateDependencySummary();
    
    // Clear selection
    select.value = '';
    
    this.announceUpdate(`Added dependency: ${template.name}`);
  }

  /**
   * Create dependency node element
   */
  createDependencyNode(template, dependencyId) {
    const node = document.createElement('div');
    node.className = 'dependency-node';
    node.dataset.dependencyId = dependencyId;
    node.dataset.templateId = template.templateId;
    
    node.innerHTML = `
      <div class="dependency-node-content">
        <div class="node-header">
          <div class="node-info">
            <i class="fas fa-link"></i>
            <span class="node-label">${template.name}</span>
            <span class="node-type">${template.queueName}</span>
          </div>
          <div class="node-actions">
            <button type="button" class="btn btn-sm btn-outline-danger remove-dependency" 
                    title="Remove dependency" data-dependency-id="${dependencyId}">
              <i class="fas fa-times"></i>
            </button>
          </div>
        </div>
        <div class="node-details">
          <small class="text-muted">${template.description || 'No description available'}</small>
        </div>
        <div class="dependency-relationship">
          <div class="relationship-indicator">
            <i class="fas fa-arrow-right"></i>
            <span>Waits for completion</span>
          </div>
        </div>
      </div>
    `;
    
    // Add remove event listener
    node.querySelector('.remove-dependency').addEventListener('click', () => {
      this.removeDependency(dependencyId);
    });
    
    return node;
  }

  /**
   * Remove a dependency
   */
  removeDependency(dependencyId) {
    const dependencyNode = document.querySelector(`[data-dependency-id="${dependencyId}"]`);
    if (dependencyNode) {
      dependencyNode.remove();
      this.updateDependencySummary();
      this.announceUpdate('Dependency removed');
    }
  }

  /**
   * Clear all dependencies
   */
  clearAllDependencies() {
    if (confirm('Are you sure you want to remove all dependencies?')) {
      const dependencyList = document.getElementById('dependencyList');
      dependencyList.innerHTML = '';
      this.updateDependencySummary();
      this.announceUpdate('All dependencies cleared');
    }
  }

  /**
   * Preview dependency before adding
   */
  previewDependency(templateId) {
    const template = this.templates.find(t => t.templateId === templateId);
    if (!template) return;
    
    // Show preview tooltip or modal
    console.log('Previewing dependency:', template);
  }

  /**
   * Update dependency summary
   */
  updateDependencySummary() {
    const summaryContainer = document.getElementById('dependencySummary');
    const dependencies = document.querySelectorAll('.dependency-node');
    
    if (dependencies.length === 0) {
      summaryContainer.innerHTML = `
        <div class="alert alert-info">
          <i class="fas fa-info-circle me-2"></i>
          No dependencies configured. This flow will run independently.
        </div>
      `;
    } else {
      const dependencyList = Array.from(dependencies).map(dep => {
        const templateId = dep.dataset.templateId;
        const template = this.templates.find(t => t.templateId === templateId);
        return template?.name || templateId;
      }).join(', ');
      
      summaryContainer.innerHTML = `
        <div class="alert alert-success">
          <i class="fas fa-check-circle me-2"></i>
          <strong>${dependencies.length} dependencies configured:</strong><br>
          <small>${dependencyList}</small>
        </div>
      `;
    }
  }

  /**
   * Get dependency data for submission
   */
  getDependencyData() {
    const dependencies = document.querySelectorAll('.dependency-node');
    return Array.from(dependencies).map(dep => ({
      templateId: dep.dataset.templateId,
      relationshipType: 'sequential',
      status: 'pending'
    }));
  }

  /**
   * Enhanced schedule options with advanced cron support
   */
  renderScheduleOptions() {
    const container = document.getElementById('scheduleConfiguration');
    if (!container) return;

    const scheduleType = document.getElementById('scheduleType').value;
    
    if (scheduleType === 'scheduled') {
      container.innerHTML = `
        <div class="schedule-config-section">
          <h6 class="mb-3">
            <i class="fas fa-calendar-alt me-2"></i>Schedule Configuration
          </h6>
          
          <div class="form-group mb-3">
            <label for="scheduleDateTime" class="form-label">Schedule Date & Time</label>
            <input type="datetime-local" class="form-control" id="scheduleDateTime" required>
            <small class="form-text text-muted">Select when this flow should start executing</small>
          </div>
          
          <div class="form-group">
            <label for="timezone" class="form-label">Timezone</label>
            <select class="form-select" id="timezone">
              <option value="America/New_York" selected>Eastern Time (ET)</option>
              <option value="America/Chicago">Central Time (CT)</option>
              <option value="America/Denver">Mountain Time (MT)</option>
              <option value="America/Los_Angeles">Pacific Time (PT)</option>
              <option value="UTC">UTC</option>
            </select>
            <small class="form-text text-muted">Timezone for scheduled execution</small>
          </div>
        </div>
      `;
    } else if (scheduleType === 'recurring') {
      container.innerHTML = `
        <div class="schedule-config-section">
          <h6 class="mb-3">
            <i class="fas fa-repeat me-2"></i>Recurring Schedule Configuration
          </h6>
          
          <div class="row">
            <div class="col-md-6">
              <div class="form-group mb-3">
                <label class="form-label">Quick Schedule</label>
                <div class="btn-group-vertical w-100" role="group">
                  <button type="button" class="btn btn-outline-secondary preset-btn" data-preset="0 */1 * * *">
                    <i class="fas fa-clock"></i> Every Hour
                  </button>
                  <button type="button" class="btn btn-outline-secondary preset-btn" data-preset="0 0 * * *">
                    <i class="fas fa-sun"></i> Daily at Midnight
                  </button>
                  <button type="button" class="btn btn-outline-secondary preset-btn" data-preset="0 9 * * 1">
                    <i class="fas fa-calendar-week"></i> Weekly (Monday 9 AM)
                  </button>
                  <button type="button" class="btn btn-outline-secondary preset-btn" data-preset="0 9 1 * *">
                    <i class="fas fa-calendar"></i> Monthly (1st at 9 AM)
                  </button>
                </div>
              </div>
            </div>
            
            <div class="col-md-6">
              <div class="form-group mb-3">
                <label for="cronExpression" class="form-label">Custom Cron Expression</label>
                <input type="text" class="form-control" id="cronExpression" 
                       placeholder="0 0 * * *" 
                       title="Cron expression for recurring execution">
                <small class="form-text text-muted">Format: minute hour day month dayofweek</small>
                <div class="cron-validation mt-1" id="cronValidation">
                  <!-- Cron validation feedback will appear here -->
                </div>
              </div>
            </div>
          </div>
          
          <div class="cron-preview" id="cronPreview">
            <!-- Cron preview will appear here -->
          </div>
          
          <div class="form-group">
            <label for="timezone" class="form-label">Timezone</label>
            <select class="form-select" id="timezone">
              <option value="America/New_York" selected>Eastern Time (ET)</option>
              <option value="America/Chicago">Central Time (CT)</option>
              <option value="America/Denver">Mountain Time (MT)</option>
              <option value="America/Los_Angeles">Pacific Time (PT)</option>
              <option value="UTC">UTC</option>
            </select>
            <small class="form-text text-muted">Timezone for recurring execution</small>
          </div>
        </div>
      `;

      // Setup cron functionality
      this.setupCronConfiguration();
    } else {
      container.innerHTML = '';
    }
    
    container.style.display = scheduleType === 'immediate' ? 'none' : 'block';
  }

  /**
   * Setup cron configuration functionality
   */
  setupCronConfiguration() {
    // Setup preset buttons
    document.querySelectorAll('.preset-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const preset = btn.dataset.preset;
        document.getElementById('cronExpression').value = preset;
        this.validateCronExpression(preset);
        this.updateCronPreview(preset);
        
        // Update button states
        document.querySelectorAll('.preset-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
      });
    });

    // Setup cron expression validation
    const cronInput = document.getElementById('cronExpression');
    if (cronInput) {
      cronInput.addEventListener('input', () => {
        const expression = cronInput.value;
        this.validateCronExpression(expression);
        this.updateCronPreview(expression);
        
        // Clear preset selection
        document.querySelectorAll('.preset-btn').forEach(b => b.classList.remove('active'));
      });
    }
  }

  /**
   * Validate cron expression
   */
  validateCronExpression(expression) {
    const validationContainer = document.getElementById('cronValidation');
    if (!validationContainer) return;

    if (!expression.trim()) {
      validationContainer.innerHTML = '<small class="text-muted">Enter a cron expression</small>';
      return false;
    }

    const isValid = this.isValidCronExpression(expression);
    
    if (isValid) {
      validationContainer.innerHTML = '<small class="text-success"><i class="fas fa-check"></i> Valid cron expression</small>';
    } else {
      validationContainer.innerHTML = '<small class="text-danger"><i class="fas fa-times"></i> Invalid cron expression format</small>';
    }
    
    return isValid;
  }

  /**
   * Check if cron expression is valid
   */
  isValidCronExpression(expression) {
    const parts = expression.trim().split(/\s+/);
    
    if (parts.length !== 5) return false;
    
    const [minute, hour, day, month, dayOfWeek] = parts;
    
    return this.isValidCronField(minute, 0, 59) &&
           this.isValidCronField(hour, 0, 23) &&
           this.isValidCronField(day, 1, 31) &&
           this.isValidCronField(month, 1, 12) &&
           this.isValidCronField(dayOfWeek, 0, 6);
  }

  /**
   * Validate individual cron field
   */
  isValidCronField(field, min, max) {
    // Handle wildcard
    if (field === '*') return true;
    
    // Handle ranges (e.g., 1-5)
    if (field.includes('-')) {
      const [start, end] = field.split('-').map(Number);
      return !isNaN(start) && !isNaN(end) && start >= min && end <= max && start <= end;
    }
    
    // Handle lists (e.g., 1,3,5)
    if (field.includes(',')) {
      return field.split(',').every(num => {
        const n = Number(num);
        return !isNaN(n) && n >= min && n <= max;
      });
    }
    
    // Handle step values (e.g., */5)
    if (field.includes('/')) {
      const [base, step] = field.split('/');
      const stepNum = Number(step);
      return !isNaN(stepNum) && stepNum > 0 && (base === '*' || this.isValidCronField(base, min, max));
    }
    
    // Handle single numbers
    const num = Number(field);
    return !isNaN(num) && num >= min && num <= max;
  }

  /**
   * Update cron preview
   */
  updateCronPreview(expression) {
    const previewContainer = document.getElementById('cronPreview');
    if (!previewContainer) return;

    if (!expression.trim()) {
      previewContainer.innerHTML = '';
      return;
    }

    if (!this.isValidCronExpression(expression)) {
      previewContainer.innerHTML = `
        <div class="alert alert-warning">
          <i class="fas fa-exclamation-triangle me-2"></i>
          Invalid cron expression - preview unavailable
        </div>
      `;
      return;
    }

    const preview = this.generateCronPreview(expression);
    previewContainer.innerHTML = `
      <div class="alert alert-info">
        <i class="fas fa-info-circle me-2"></i>
        <strong>Schedule Preview:</strong><br>
        <small>${preview}</small>
      </div>
    `;
  }

  /**
   * Generate human-readable cron preview
   */
  generateCronPreview(expression) {
    const parts = expression.trim().split(/\s+/);
    const [minute, hour, day, month, dayOfWeek] = parts;
    
    const previews = [];
    
    // Minute
    if (minute === '*') {
      previews.push('every minute');
    } else if (minute === '0') {
      previews.push('at the top of the hour');
    } else {
      previews.push(`at minute ${minute}`);
    }
    
    // Hour
    if (hour === '*') {
      previews.push('every hour');
    } else if (hour === '0') {
      previews.push('at midnight');
    } else {
      const hourNum = parseInt(hour);
      const timeStr = hourNum === 0 ? 'midnight' : 
                     hourNum < 12 ? `${hourNum}:00 AM` :
                     hourNum === 12 ? '12:00 PM' : `${hourNum - 12}:00 PM`;
      previews.push(`at ${timeStr}`);
    }
    
    // Day
    if (day !== '*') {
      if (day.includes('/')) {
        previews.push(`every ${day.split('/')[1]} days`);
      } else {
        previews.push(`on day ${day}`);
      }
    }
    
    // Month
    if (month !== '*') {
      const monthNames = ['', 'January', 'February', 'March', 'April', 'May', 'June',
                         'July', 'August', 'September', 'October', 'November', 'December'];
      if (month.includes('/')) {
        previews.push(`every ${month.split('/')[1]} months`);
      } else {
        const monthNum = parseInt(month);
        if (monthNum >= 1 && monthNum <= 12) {
          previews.push(`in ${monthNames[monthNum]}`);
        }
      }
    }
    
    // Day of week
    if (dayOfWeek !== '*') {
      const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
      if (dayOfWeek.includes(',')) {
        const days = dayOfWeek.split(',').map(d => dayNames[parseInt(d)]).join(', ');
        previews.push(`on ${days}`);
      } else {
        const dayNum = parseInt(dayOfWeek);
        if (dayNum >= 0 && dayNum <= 6) {
          previews.push(`on ${dayNames[dayNum]}`);
        }
      }
    }
    
    return previews.join(', ');
  }

  /**
   * Create flow from wizard data
   */

  /**
   * Enhanced data collection from wizard form
   */

  /**
   * Enhanced wizard data validation
   */

  /**
   * Enhanced wizard data validation
   */
  validateWizardData(data) {
    const errors = [];

    // Template validation
    if (!data.templateId) {
      errors.push('Please select a template');
    }

    // Parameter validation
    if (!this.validateAllParameters()) {
      errors.push('Please fix parameter validation errors');
    }

    // Schedule validation
    if (data.scheduleType === 'scheduled') {
      if (!data.schedule?.datetime) {
        errors.push('Please select a schedule date and time');
      }
    } else if (data.scheduleType === 'recurring') {
      if (!data.schedule?.cron) {
        errors.push('Please enter a cron expression');
      } else if (!this.isValidCronExpression(data.schedule.cron)) {
        errors.push('Please enter a valid cron expression');
      }
    }

    // Dependency validation (optional - dependencies are not required)
    // Could add circular dependency checks here in the future

    // Show errors if any
    if (errors.length > 0) {
      this.showError(errors.join('\n'));
      return false;
    }

    return true;
  }

  /**
   * Enhanced flow creation with dependency handling
   */
  async createFlow() {
    try {
      console.log('🚀 Creating flow from enhanced wizard...');
      
      // Collect and validate form data
      const formData = this.collectWizardData();
      
      if (!this.validateWizardData(formData)) {
        return;
      }

      // Show loading state
      const createBtn = document.getElementById('createFlowBtn');
      const originalText = createBtn.innerHTML;
      createBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Creating...';
      createBtn.disabled = true;

      // Make API call with enhanced data
      const response = await this.apiCall('POST', '/api/dashboard/flows/create', formData);
      
      // Success
      $('#createFlowWizard').modal('hide');
      this.showSuccess(`Flow created successfully! Flow ID: ${response.data.flowId}`);
      this.announceUpdate(`Flow ${response.data.flowId} created successfully`);
      
      // Refresh flows to show the new flow
      await this.loadActiveFlows();
      
      // Log creation details
      console.log('✅ Flow created successfully:', {
        flowId: response.data.flowId,
        template: formData.templateId,
        parameters: Object.keys(formData.parameters).length,
        dependencies: formData.dependencies.length,
        schedule: formData.scheduleType
      });
      
    } catch (error) {
      console.error('❌ Failed to create flow:', error);
      this.showError('Failed to create flow: ' + error.message);
    } finally {
      // Reset button state
      const createBtn = document.getElementById('createFlowBtn');
      createBtn.innerHTML = originalText;
      createBtn.disabled = false;
    }
  }

  /**
   * Switch between tabs
   */
  switchTab(tabElement) {
    // Remove active class from all tabs and panels
    document.querySelectorAll('.nav-link').forEach(tab => tab.classList.remove('active'));
    document.querySelectorAll('.nav-link').forEach(tab => tab.setAttribute('aria-selected', 'false'));
    document.querySelectorAll('[role="tabpanel"]').forEach(panel => {
      panel.setAttribute('hidden', 'true');
      panel.style.display = 'none';
    });

    // Add active class to clicked tab
    tabElement.classList.add('active');
    tabElement.setAttribute('aria-selected', 'true');

    // Show corresponding panel
    const targetPanel = document.querySelector(tabElement.getAttribute('href'));
    if (targetPanel) {
      targetPanel.removeAttribute('hidden');
      targetPanel.style.display = 'block';
    }
  }

  /**
   * Switch between flow views
   */
  switchFlowView(viewId) {
    console.log(`🔄 Switching to view: ${viewId}`);
    
    // Hide all views
    document.querySelectorAll('.flow-view').forEach(view => {
      view.style.display = 'none';
    });

    // Show selected view
    const targetView = document.getElementById(viewId.replace('View', '-view'));
    if (targetView) {
      targetView.style.display = 'block';
      console.log(`✅ Showing view: ${targetView.id}`);
    }

    // Re-render flows in the new view
    this.renderFlows();
  }

  /**
   * Render flows in the current view
   */
  renderFlows() {
    const currentView = document.querySelector('.flow-view[style*="block"], .flow-view:not([style*="none"])');
    if (!currentView) {
      console.error('❌ No active view found');
      return;
    }

    const viewId = currentView.id;
    console.log(`🎨 Rendering flows in view: ${viewId}`);
    
    switch (viewId) {
      case 'grid-view':
        console.log('📊 Rendering grid view');
        this.renderGridView();
        break;
      case 'tree-view':
        console.log('🌳 Rendering tree view');
        this.renderTreeView();
        break;
      case 'table-view':
        console.log('📋 Rendering table view');
        this.renderTableView();
        break;
      default:
        console.warn(`⚠️ Unknown view: ${viewId}`);
    }
  }

  /**
   * Render flows in grid view
   */
  renderGridView() {
    const container = document.getElementById('flow-grid');
    if (!container) return;

    if (this.activeFlows.length === 0) {
      container.innerHTML = document.getElementById('grid-empty-state').outerHTML;
      return;
    }

    // Phase 2.5 Step 2.4: Filter and sort flows
    let displayFlows = this.filterFlows(this.activeFlows);
    displayFlows = this.sortFlows(displayFlows);

    container.innerHTML = displayFlows.map(flow => `
      <div class="flow-card" data-flow-id="${flow.flowId}" data-priority="${flow.priority || 5}">
        <div class="flow-card-header">
          <h6 class="flow-card-title">${flow.flowId}</h6>
          <span class="flow-status ${flow.status}">${flow.status}</span>
        </div>
        <div class="flow-priority mb-2">
          ${this.getPriorityBadge(flow.priority || 5)}
        </div>
        <div class="flow-progress">
          <div class="flow-progress-bar">
            <div class="flow-progress-fill" style="width: ${flow.progress || 0}%"></div>
          </div>
        </div>
        <div class="flow-meta">
          <span>Created: ${new Date(flow.startTime).toLocaleDateString()}</span>
          <span>Jobs: ${flow.totalJobs || 1}</span>
        </div>
        <div class="flow-priority-selector mb-2">
          ${this.getPrioritySelector(flow.flowId, flow.priority || 5)}
        </div>
        <div class="flow-actions">
          <div class="btn-group" role="group">
            <button class="btn btn-sm btn-outline-primary" onclick="viewFlowDetails('${flow.flowId}')" title="View Details">
              <i class="fas fa-eye"></i>
            </button>
            <button class="btn btn-sm btn-outline-success" onclick="editFlow('${flow.flowId}')" title="Edit Flow">
              <i class="fas fa-edit"></i>
            </button>
            <button class="btn btn-sm btn-outline-warning" onclick="flowUI.pauseFlow('${flow.flowId}')" title="Pause Flow">
              <i class="fas fa-pause"></i>
            </button>
            <button class="btn btn-sm btn-outline-danger" onclick="flowUI.cancelFlow('${flow.flowId}')" title="Cancel Flow">
              <i class="fas fa-times"></i>
            </button>
          </div>
        </div>
      </div>
    `).join('');
  }

  /**
   * Render flows in tree view with enhanced visualization
   */
  async renderTreeView() {
    const container = document.getElementById('flow-tree-container');
    if (!container) {
      console.error('❌ Tree view container not found');
      return;
    }

    if (this.activeFlows.length === 0) {
      container.innerHTML = document.getElementById('tree-empty-state').outerHTML;
      return;
    }

    try {
      console.log(`🌳 Rendering tree view for ${this.activeFlows.length} flows`);
      
      // Use simple HTML generation for now (more reliable)
      const treeElements = this.activeFlows.map(flow => {
        console.log(`📋 Processing flow: ${flow.flowId}`, flow);
        return this.generateSimpleFlowTreeHTML(flow);
      });

      if (treeElements.length > 0) {
        container.innerHTML = `<div class="flow-tree">${treeElements.join('')}</div>`;
        
        // Initialize tree interactions after DOM is updated
        setTimeout(() => {
          this.initializeTreeInteractions();
        }, 100);
        
        console.log(`✅ Rendered ${treeElements.length} flow trees`);
      } else {
        container.innerHTML = '<div class="text-center text-muted py-4"><i class="fas fa-exclamation-triangle"></i> No flows to display</div>';
      }
      
    } catch (error) {
      console.error('❌ Error rendering tree view:', error);
      container.innerHTML = '<div class="text-center text-danger py-4"><i class="fas fa-exclamation-triangle"></i> Error loading flow trees</div>';
    }
  }

  /**
   * Fetch detailed flow tree data from API
   */
  async fetchFlowTreeData(flowId) {
    try {
      const response = await this.apiCall('GET', `/api/dashboard/flows/${flowId}/tree`);
      if (response.success) {
        return response.data;
      }
      return null;
    } catch (error) {
      console.error(`Failed to fetch tree data for flow ${flowId}:`, error);
      return null;
    }
  }

  /**
   * Generate enhanced flow tree HTML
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
    if (flowData.dependsOn || flowData.triggerType) {
      html += `${indent}    <div class="metadata-item dependency-info">
        <i class="fas fa-link text-warning"></i>
        <span class="metadata-label">Trigger:</span>
        <strong class="metadata-value text-warning">${flowData.triggerType || 'dependency-based'}</strong>
        ${flowData.dependsOn ? `<span class="metadata-details">Depends on: ${flowData.dependsOn}</span>` : ''}
      </div>`;
    }
    
    // Script information
    if (flowData.script) {
      html += `${indent}    <div class="metadata-item script-info">
        <i class="fas fa-code text-info"></i>
        <span class="metadata-label">Script:</span>
        <strong class="metadata-value text-info">${flowData.script}</strong>
      </div>`;
    }
    
    html += `${indent}  </div>`;

    // Progress indicator
    if (flowData.progress !== undefined) {
      html += `${indent}  <div class="progress-indicator">
        <div class="progress-bar" style="width: ${flowData.progress}%"></div>
      </div>`;
    }

    // Children (if any)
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
   * Generate simple flow tree HTML as fallback
   */
  generateSimpleFlowTreeHTML(flow) {
    const flowData = flow.data || {};
    const children = flowData.children || [];
    const parameters = flowData.parameters || {};
    
    return `
      <div class="flow-tree-node flow-node-flow-parent collapsed" data-flow-id="${flow.flowId}">
        <div class="node-header">
          <div class="node-expand-toggle">
            <i class="fas fa-chevron-right"></i>
          </div>
          <div class="flow-name">
            <i class="fas fa-project-diagram"></i>
            <span class="node-label">${flowData.flowName || flow.flowId}</span>
            <span class="badge bg-secondary ms-2">${flowData.totalJobs || flow.totalJobs || 1} jobs</span>
          </div>
          <span class="flow-status badge ${this.getStatusClass(flow.status)}">${flow.status}</span>
        </div>
        <div class="node-metadata">
          <div class="metadata-item">
            <i class="fas fa-info-circle text-info"></i>
            <span class="metadata-label">Status:</span>
            <strong class="metadata-value">${flow.status}</strong>
          </div>
          <div class="metadata-item">
            <i class="fas fa-calendar text-secondary"></i>
            <span class="metadata-label">Created:</span>
            <strong class="metadata-value">${flow.startTime ? new Date(flow.startTime).toLocaleString() : 'Unknown'}</strong>
          </div>
          ${parameters.scheduleTime ? `
          <div class="metadata-item schedule-info">
            <i class="fas fa-clock text-success"></i>
            <span class="metadata-label">Schedule:</span>
            <strong class="metadata-value text-success">${parameters.scheduleTime}</strong>
            ${parameters.timezone ? `<span class="metadata-timezone">(${parameters.timezone})</span>` : ''}
          </div>
          ` : ''}
          ${parameters.polygonSchedule ? `
          <div class="metadata-item schedule-info">
            <i class="fas fa-calendar-alt text-success"></i>
            <span class="metadata-label">Cron:</span>
            <strong class="metadata-value text-success">${parameters.polygonSchedule}</strong>
          </div>
          ` : ''}
        </div>
        ${children.length > 0 ? `
        <div class="node-children">
          ${children.map((child, index) => this.generateChildJobHTML(child, index, parameters)).join('')}
        </div>
        ` : ''}
      </div>
    `;
  }

  /**
   * Generate child job HTML
   */
  generateChildJobHTML(child, index, flowParameters) {
    const isFirstJob = index === 0;
    const isSecondJob = index === 1;
    
    // Determine job type and scheduling
    let jobType = 'default-job';
    let scheduleInfo = '';
    let dependencyInfo = '';
    let icon = 'cog';
    
    if (child.name === 'polygon-fetch-daily-data') {
      jobType = 'scheduled-job';
      icon = 'download';
      scheduleInfo = `
        <div class="metadata-item schedule-info">
          <i class="fas fa-clock text-success"></i>
          <span class="metadata-label">Schedule:</span>
          <strong class="metadata-value text-success">${flowParameters.scheduleTime || '19:00'}</strong>
          ${flowParameters.timezone ? `<span class="metadata-timezone">(${flowParameters.timezone})</span>` : ''}
        </div>
        <div class="metadata-item schedule-info">
          <i class="fas fa-calendar-alt text-success"></i>
          <span class="metadata-label">Cron Pattern:</span>
          <strong class="metadata-value text-success">${flowParameters.polygonSchedule || '0 19 * * 1-5'}</strong>
        </div>
      `;
    } else if (child.name === 'calculate-quality-scores') {
      jobType = 'dependency-job';
      icon = 'calculator';
      dependencyInfo = `
        <div class="metadata-item dependency-info">
          <i class="fas fa-link text-warning"></i>
          <span class="metadata-label">Trigger:</span>
          <strong class="metadata-value text-warning">Dependency-based</strong>
        </div>
        <div class="metadata-item dependency-info">
          <i class="fas fa-arrow-down text-warning"></i>
          <span class="metadata-label">Depends on:</span>
          <strong class="metadata-value text-warning">polygon-fetch-daily-data</strong>
        </div>
      `;
    }
    
    return `
      <div class="flow-tree-node flow-node-${jobType} collapsed" data-flow-id="${child.name}-${index}">
        <div class="node-header">
          <div class="node-expand-toggle">
            <i class="fas fa-chevron-right"></i>
          </div>
          <div class="flow-name">
            <i class="fas fa-${icon}"></i>
            <span class="node-label">${child.name}</span>
            <span class="badge bg-info ms-1">Step ${index + 1}</span>
            ${isFirstJob ? '<span class="badge bg-success ms-1">Scheduled</span>' : ''}
            ${isSecondJob ? '<span class="badge bg-warning ms-1">Dependency</span>' : ''}
          </div>
          <span class="flow-status badge bg-secondary">waiting</span>
        </div>
        <div class="node-metadata">
          <div class="metadata-item">
            <i class="fas fa-info-circle text-info"></i>
            <span class="metadata-label">Queue:</span>
            <strong class="metadata-value">${child.queueName}</strong>
          </div>
          ${scheduleInfo}
          ${dependencyInfo}
          <div class="metadata-item">
            <i class="fas fa-play text-primary"></i>
            <span class="metadata-label">Execution:</span>
            <strong class="metadata-value">${isFirstJob ? 'Scheduled at 19:00 EST, Mon-Fri' : 'Triggers after polygon-fetch-daily-data completes'}</strong>
          </div>
        </div>
      </div>
    `;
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
    return 'default-job';
  }

  /**
   * Get flow icon based on type
   */
  getFlowIcon(type) {
    const iconMap = {
      'flow-parent': 'project-diagram',
      'scheduled-job': 'clock',
      'dependency-job': 'link',
      'data-ingestion-job': 'download',
      'calculation-job': 'calculator',
      'default-job': 'cog'
    };
    return iconMap[type] || 'cog';
  }

  /**
   * Generate node metadata badges
   */
  generateNodeMetadataBadges(flowData) {
    let badges = '';
    
    if (flowData.scheduled) {
      badges += '<span class="badge bg-success ms-1">Scheduled</span>';
    }
    if (flowData.dependsOn) {
      badges += '<span class="badge bg-warning ms-1">Dependency</span>';
    }
    if (flowData.priority) {
      badges += `<span class="badge bg-info ms-1">Priority ${flowData.priority}</span>`;
    }
    
    return badges;
  }

  /**
   * Get status class for styling
   */
  getStatusClass(status) {
    const statusMap = {
      'active': 'bg-success',
      'completed': 'bg-success',
      'failed': 'bg-danger',
      'paused': 'bg-warning',
      'created': 'bg-info',
      'running': 'bg-primary',
      'queued': 'bg-warning',
      'waiting': 'bg-secondary',
      'processing': 'bg-primary'
    };
    return statusMap[status] || 'bg-secondary';
  }

  /**
   * Generate job group summary for large job sets
   */
  generateJobGroupSummary(jobs, depth = 0) {
    const indent = '  '.repeat(depth);
    const completed = jobs.filter(job => job.status === 'completed').length;
    const running = jobs.filter(job => job.status === 'running').length;
    const failed = jobs.filter(job => job.status === 'failed').length;
    const waiting = jobs.filter(job => job.status === 'waiting').length;
    
    return `${indent}<div class="job-group-summary">
      <div class="job-group-header">
        <i class="fas fa-layer-group"></i>
        <span>Job Group Summary (${jobs.length} jobs)</span>
      </div>
      <div class="job-group-stats">
        <div class="stat-item">
          <span class="stat-value text-success">${completed}</span>
          <span class="stat-label">Completed</span>
        </div>
        <div class="stat-item">
          <span class="stat-value text-primary">${running}</span>
          <span class="stat-label">Running</span>
        </div>
        <div class="stat-item">
          <span class="stat-value text-danger">${failed}</span>
          <span class="stat-label">Failed</span>
        </div>
        <div class="stat-item">
          <span class="stat-value text-warning">${waiting}</span>
          <span class="stat-label">Waiting</span>
        </div>
      </div>
      <div class="progress-indicator">
        <div class="progress-bar" style="width: ${(completed / jobs.length) * 100}%"></div>
      </div>
      <button class="btn btn-sm btn-outline-primary mt-2" onclick="expandJobGroup('${jobs[0]?.flowId || 'unknown'}')">
        <i class="fas fa-expand-arrows-alt"></i> View All Jobs
      </button>
    </div>`;
  }

  /**
   * Initialize tree interactions (expand/collapse, etc.)
   */
  initializeTreeInteractions() {
    console.log('🔧 Initializing tree interactions...');
    
    // Remove any existing listeners to prevent duplicates
    document.querySelectorAll('.node-header[data-listener-added]').forEach(header => {
      header.removeAttribute('data-listener-added');
    });
    
    // Add click handlers for expand/collapse
    document.querySelectorAll('.node-header').forEach(header => {
      if (!header.hasAttribute('data-listener-added')) {
        header.setAttribute('data-listener-added', 'true');
        header.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          const node = e.currentTarget.closest('.flow-tree-node');
          if (node) {
            console.log('🖱️ Node header clicked:', node.getAttribute('data-flow-id'));
            this.toggleFlowNode(node);
          }
        });
      }
    });
    
    console.log(`✅ Initialized ${document.querySelectorAll('.node-header[data-listener-added]').length} tree interactions`);
  }

  /**
   * Toggle flow node expansion
   */
  toggleFlowNode(node) {
    const isExpanded = node.classList.contains('expanded');
    const children = node.querySelector('.node-children');
    
    if (isExpanded) {
      // Collapse the node
      node.classList.remove('expanded');
      node.classList.add('collapsed');
      if (children) {
        children.style.display = 'none';
      }
      console.log(`🔽 Collapsed node: ${node.getAttribute('data-flow-id')}`);
    } else {
      // Expand the node
      node.classList.remove('collapsed');
      node.classList.add('expanded');
      if (children) {
        children.style.display = 'block';
      }
      console.log(`🔼 Expanded node: ${node.getAttribute('data-flow-id')}`);
    }
  }

  /**
   * Phase 2.5 Step 2.4: Sort flows by priority or other fields
   */
  sortFlows(flows) {
    const sorted = [...flows];
    
    sorted.sort((a, b) => {
      const field = this.sortConfig.field;
      const order = this.sortConfig.order === 'ASC' ? 1 : -1;
      
      let aValue = a[field] || (field === 'priority' ? 5 : '');
      let bValue = b[field] || (field === 'priority' ? 5 : '');
      
      // Handle priority sorting (lower number = higher priority)
      if (field === 'priority') {
        aValue = parseInt(aValue, 10) || 5;
        bValue = parseInt(bValue, 10) || 5;
        return (aValue - bValue) * order;
      }
      
      // Handle string sorting
      if (typeof aValue === 'string' && typeof bValue === 'string') {
        return aValue.localeCompare(bValue) * order;
      }
      
      // Handle date sorting
      if (field === 'startTime' || field === 'createdAt') {
        aValue = new Date(aValue).getTime();
        bValue = new Date(bValue).getTime();
        return (aValue - bValue) * order;
      }
      
      // Default numeric/string comparison
      if (aValue < bValue) return -1 * order;
      if (aValue > bValue) return 1 * order;
      return 0;
    });
    
    return sorted;
  }

  /**
   * Phase 2.5 Step 2.4: Filter flows by priority and status
   */
  filterFlows(flows) {
    return flows.filter(flow => {
      // Filter by priority
      if (this.filterConfig.priority !== null) {
        const flowPriority = parseInt(flow.priority, 10) || 5;
        if (flowPriority !== parseInt(this.filterConfig.priority, 10)) {
          return false;
        }
      }
      
      // Filter by status
      if (this.filterConfig.status !== null && this.filterConfig.status !== '') {
        if (flow.status !== this.filterConfig.status) {
          return false;
        }
      }
      
      return true;
    });
  }

  /**
   * Phase 2.5 Step 2.4: Set sort field and order
   */
  setSort(field, order = null) {
    // Toggle order if clicking same field
    if (this.sortConfig.field === field) {
      this.sortConfig.order = this.sortConfig.order === 'ASC' ? 'DESC' : 'ASC';
    } else {
      this.sortConfig.field = field;
      this.sortConfig.order = order || 'ASC';
    }
    
    this.renderFlows();
    this.updateSortIndicators();
  }

  /**
   * Phase 2.5 Step 2.4: Set filter
   */
  setFilter(filterType, value) {
    if (filterType === 'priority') {
      this.filterConfig.priority = value === 'all' ? null : value;
    } else if (filterType === 'status') {
      this.filterConfig.status = value === 'all' ? null : value;
    }
    
    this.renderFlows();
  }

  /**
   * Phase 2.5 Step 2.4: Update sort indicators in UI
   */
  updateSortIndicators() {
    // Remove all sort indicators
    document.querySelectorAll('.sort-indicator').forEach(el => el.remove());
    
    // Add indicator to current sort field
    const header = document.querySelector(`[data-sort-field="${this.sortConfig.field}"]`);
    if (header) {
      const indicator = document.createElement('i');
      indicator.className = `fas fa-sort-${this.sortConfig.order === 'ASC' ? 'up' : 'down'} sort-indicator ml-1`;
      header.appendChild(indicator);
    }
  }

  /**
   * Render flows in table view
   */
  renderTableView() {
    const tbody = document.getElementById('flows-tbody');
    if (!tbody) return;

    if (this.activeFlows.length === 0) {
      tbody.innerHTML = document.getElementById('table-empty-state').outerHTML;
      return;
    }

    // Phase 2.5 Step 2.4: Filter and sort flows
    let displayFlows = this.filterFlows(this.activeFlows);
    displayFlows = this.sortFlows(displayFlows);

    tbody.innerHTML = displayFlows.map(flow => `
      <tr data-flow-id="${flow.flowId}" data-priority="${flow.priority || 5}">
        <td>${flow.flowId}</td>
        <td><span class="badge badge-${this.getStatusBadgeClass(flow.status)}">${flow.status}</span></td>
        <td>${this.getPriorityBadge(flow.priority || 5)}</td>
        <td>${new Date(flow.startTime).toLocaleString()}</td>
        <td>
          <div class="progress" style="height: 20px;">
            <div class="progress-bar" style="width: ${flow.progress || 0}%">${flow.progress || 0}%</div>
          </div>
        </td>
        <td>
          ${this.getPrioritySelector(flow.flowId, flow.priority || 5)}
        </td>
        <td>
          <button class="btn btn-sm btn-outline-primary" onclick="flowUI.pauseFlow('${flow.flowId}')">
            <i class="fas fa-pause"></i>
          </button>
          <button class="btn btn-sm btn-outline-danger" onclick="flowUI.cancelFlow('${flow.flowId}')">
            <i class="fas fa-times"></i>
          </button>
        </td>
      </tr>
    `).join('');
  }

  /**
   * Render templates
   */
  renderTemplates() {
    const container = document.getElementById('template-grid');
    if (!container) return;

    if (this.templates.length === 0) {
      container.innerHTML = document.getElementById('templates-empty-state').outerHTML;
      return;
    }

    container.innerHTML = this.templates.map(template => `
      <div class="template-card" data-template-id="${template.id}">
        <h6>${template.name}</h6>
        <p>${template.description || 'No description available'}</p>
        <div class="template-meta">
          <span class="badge badge-secondary">${template.queueName}</span>
          <span>${template.childrenCount} steps</span>
        </div>
      </div>
    `).join('');
  }

  /**
   * Get badge class for status
   */
  getStatusBadgeClass(status) {
    const statusMap = {
      'created': 'primary',
      'running': 'warning',
      'completed': 'success',
      'failed': 'danger',
      'paused': 'secondary'
    };
    return statusMap[status] || 'secondary';
  }

  /**
   * Phase 2.5 Step 2.4: Get priority badge HTML
   */
  getPriorityBadge(priority) {
    const priorityNum = parseInt(priority, 10) || 5;
    const priorityMap = {
      1: { label: 'Critical', class: 'danger', icon: 'exclamation-circle' },
      3: { label: 'High', class: 'warning', icon: 'arrow-up' },
      5: { label: 'Normal', class: 'info', icon: 'minus' },
      7: { label: 'Low', class: 'secondary', icon: 'arrow-down' },
      9: { label: 'Background', class: 'light', icon: 'clock' }
    };
    
    const priorityInfo = priorityMap[priorityNum] || priorityMap[5];
    return `<span class="badge badge-${priorityInfo.class}" title="Priority ${priorityNum}: ${priorityInfo.label}">
      <i class="fas fa-${priorityInfo.icon}"></i> ${priorityInfo.label}
    </span>`;
  }

  /**
   * Phase 2.5 Step 2.4: Get priority selector HTML
   */
  getPrioritySelector(flowId, currentPriority = 5) {
    const priorityOptions = [
      { value: 1, label: 'Critical', description: 'Highest priority (e.g., daily-summary-email-flow)' },
      { value: 3, label: 'High', description: 'High priority (e.g., data ingestion, calculations)' },
      { value: 5, label: 'Normal', description: 'Normal priority (default)' },
      { value: 7, label: 'Low', description: 'Low priority (e.g., cleanup, maintenance)' },
      { value: 9, label: 'Background', description: 'Background priority (e.g., analytics, reporting)' }
    ];
    
    return `
      <select class="form-control form-control-sm priority-selector" 
              data-flow-id="${flowId}" 
              onchange="flowUI.updateFlowPriority('${flowId}', this.value)"
              title="Change flow priority">
        ${priorityOptions.map(opt => `
          <option value="${opt.value}" ${opt.value === parseInt(currentPriority, 10) ? 'selected' : ''} 
                  data-description="${opt.description}">
            ${opt.value} - ${opt.label}
          </option>
        `).join('')}
      </select>
    `;
  }

  /**
   * Phase 2.5 Step 2.4: Update flow priority
   */
  async updateFlowPriority(flowId, priority) {
    try {
      console.log(`📊 Updating priority for flow ${flowId} to ${priority}`);
      
      const response = await this.apiCall('PUT', `/api/dashboard/flows/${flowId}/priority`, { priority });
      
      if (response.success) {
        this.showSuccess(`Flow priority updated to ${priority}`);
        this.announceUpdate(`Flow ${flowId} priority updated`);
        
        // Update the flow in local data
        const flowIndex = this.activeFlows.findIndex(f => f.flowId === flowId);
        if (flowIndex !== -1) {
          this.activeFlows[flowIndex].priority = parseInt(priority, 10);
        }
        
        // Refresh flows display
        this.renderFlows();
      } else {
        throw new Error(response.error || 'Failed to update priority');
      }
    } catch (error) {
      console.error(`❌ Failed to update priority for flow ${flowId}:`, error);
      this.showError(`Failed to update priority: ${error.message}`);
      
      // Refresh to restore original priority
      await this.loadActiveFlows();
    }
  }

  /**
   * Pause a flow
   */
  async pauseFlow(flowId) {
    try {
      console.log(`⏸️ Pausing flow: ${flowId}`);
      
      const response = await this.apiCall('PUT', `/api/dashboard/flows/${flowId}/pause`);
      
      this.showSuccess(`Flow ${flowId} paused successfully`);
      this.announceUpdate(`Flow ${flowId} paused`);
      
      // Refresh flows
      await this.loadActiveFlows();
      
    } catch (error) {
      console.error(`❌ Failed to pause flow ${flowId}:`, error);
      this.showError(`Failed to pause flow: ${error.message}`);
    }
  }

  /**
   * Cancel a flow
   */
  async cancelFlow(flowId) {
    try {
      console.log(`❌ Canceling flow: ${flowId}`);
      
      if (!confirm(`Are you sure you want to cancel flow ${flowId}?`)) {
        return;
      }
      
      const response = await this.apiCall('DELETE', `/api/dashboard/flows/${flowId}`);
      
      this.showSuccess(`Flow ${flowId} canceled successfully`);
      this.announceUpdate(`Flow ${flowId} canceled`);
      
      // Refresh flows
      await this.loadActiveFlows();
      
    } catch (error) {
      console.error(`❌ Failed to cancel flow ${flowId}:`, error);
      this.showError(`Failed to cancel flow: ${error.message}`);
    }
  }

  /**
   * Seed flows - Execute seed-flows script with debouncing protection
   */
  async seedFlows() {
    // Prevent multiple simultaneous calls
    if (this.isSeeding) {
      console.log('⚠️ Seed flows already in progress, ignoring duplicate request');
      return;
    }
    
    this.isSeeding = true;
    
    try {
      console.log('🌱 Seeding flows...');
      
      // Show loading state
      const seedBtn = document.getElementById('seedFlowsBtn');
      if (!seedBtn) {
        console.error('❌ Seed Flows button not found');
        return;
      }
      
      const originalText = seedBtn.innerHTML;
      seedBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Creating...';
      seedBtn.disabled = true;
      
      try {
        // Call API endpoint to execute seed-flows
        const response = await this.apiCall('POST', '/api/dashboard/flows/seed');
        
        if (response.success) {
          const { successCount, failureCount, results } = response.data;
          
          console.log(`✅ Flows seeded successfully: ${successCount} created, ${failureCount} failed`);
          
          this.showSuccess(response.message || `Successfully created ${successCount} flow(s)`);
          this.announceUpdate(`${successCount} flows created successfully`);
          
          // Show details if available
          if (results && results.length > 0) {
            console.log('📋 Created flows:');
            results.filter(r => r.success).forEach(r => {
              console.log(`   ✅ ${r.name} (${r.flowId})`);
            });
            
            if (failureCount > 0) {
              console.log('⚠️  Failed flows:');
              results.filter(r => !r.success).forEach(r => {
                console.log(`   ❌ ${r.name}: ${r.error}`);
              });
            }
          }
          
          // Refresh the flows list
          await this.loadActiveFlows();
          
        } else if (response.error === 'DUPLICATE_FLOW_PREVENTION') {
          // Handle duplicate prevention response
          const { existingFlowId, createdAgo, waitTime } = response.data;
          console.log(`⚠️ Duplicate flow prevention: Flow ${existingFlowId} created ${createdAgo}s ago`);
          
          this.showWarning(`Flow already created ${createdAgo} seconds ago. Please wait ${waitTime} seconds before creating another.`);
          this.announceUpdate('Flow creation prevented - duplicate detected');
          
          // Refresh flows to show the existing flow
          await this.loadActiveFlows();
          
        } else {
          console.error('❌ Failed to seed flows:', response.error || response.message);
          this.showError(response.message || 'Failed to create flows');
        }
        
      } catch (error) {
        console.error('❌ Error seeding flows:', error);
        this.showError('Error creating flows: ' + error.message);
      } finally {
        // Reset button state
        seedBtn.innerHTML = originalText;
        seedBtn.disabled = false;
      }
      
    } catch (error) {
      console.error('❌ Failed to seed flows:', error);
      this.showError('Failed to seed flows: ' + error.message);
    } finally {
      // Always reset the seeding flag
      this.isSeeding = false;
    }
  }

  /**
   * Clear all active flows
   */
  async clearAllFlows() {
    try {
      console.log('🗑️ Clearing all active flows...');
      
      if (!confirm('Are you sure you want to clear ALL active flows? This action cannot be undone.')) {
        return;
      }
      
      // Show loading state
      const clearBtn = document.querySelector('button[onclick="clearAllFlows()"]');
      if (clearBtn) {
        const originalText = clearBtn.innerHTML;
        clearBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Clearing...';
        clearBtn.disabled = true;
        
        try {
          // Get all active flows
          const flowsToClear = [...this.activeFlows];
          
          if (flowsToClear.length === 0) {
            this.showSuccess('No active flows to clear');
            return;
          }
          
          console.log(`🗑️ Found ${flowsToClear.length} flows to clear`);
          
          // Clear each flow
          let successCount = 0;
          let failureCount = 0;
          
          for (const flow of flowsToClear) {
            try {
              const response = await this.apiCall('DELETE', `/api/dashboard/flows/${flow.flowId}`);
              if (response.success) {
                successCount++;
                console.log(`✅ Cleared flow: ${flow.flowId}`);
              } else {
                failureCount++;
                console.error(`❌ Failed to clear flow: ${flow.flowId} - ${response.error || 'Unknown error'}`);
              }
            } catch (error) {
              failureCount++;
              console.error(`❌ Error clearing flow ${flow.flowId}:`, error.message || error);
            }
          }
          
          // Show results
          if (successCount > 0) {
            this.showSuccess(`Successfully cleared ${successCount} flow(s)`);
            this.announceUpdate(`${successCount} flows cleared successfully`);
          }
          
          if (failureCount > 0) {
            this.showError(`Failed to clear ${failureCount} flow(s)`);
          }
          
          // Refresh flows to update the display
          await this.loadActiveFlows();
          
        } finally {
          // Reset button state
          clearBtn.innerHTML = originalText;
          clearBtn.disabled = false;
        }
      }
      
    } catch (error) {
      console.error('❌ Failed to clear flows:', error);
      this.showError('Failed to clear flows: ' + error.message);
    }
  }

  /**
   * Refresh all data
   */
  async refreshData() {
    try {
      await Promise.all([
        this.loadTemplates(),
        this.loadActiveFlows()
      ]);
      this.announceUpdate('Data refreshed');
    } catch (error) {
      console.error('❌ Failed to refresh data:', error);
    }
  }

  /**
   * Announce updates to screen readers
   */
  announceUpdate(message) {
    const announcer = document.getElementById('flow-updates-announcer');
    if (announcer) {
      announcer.textContent = message;
    }
  }

  /**
   * Show success message
   */
  showSuccess(message) {
    // You can implement a toast notification system here
    console.log('✅ Success:', message);
    // For now, just log to console
  }

  /**
   * Show warning message
   */
  showWarning(message) {
    // You can implement a toast notification system here
    console.log('⚠️ Warning:', message);
    // For now, just log to console
  }

  /**
   * Show error message
   * Phase 1.1 (Security Updates): Skip alert for authentication errors - let Session Manager handle redirect
   */
  showError(message) {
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
      return; // Don't show alert, session manager will handle redirect
    }
    
    // Other errors - show inline Bootstrap alert (not alert dialog)
    console.error('❌ Error:', message);
    
    // Try to find error container in Flow Management section
    const errorContainer = document.getElementById('flow-management-error') || 
                          document.querySelector('.flow-management-container') ||
                          document.querySelector('#flowManagementTab');
    
    if (errorContainer) {
      // Create or update error alert
      let alertDiv = errorContainer.querySelector('.alert-danger');
      if (!alertDiv) {
        alertDiv = document.createElement('div');
        alertDiv.className = 'alert alert-danger alert-dismissible fade show';
        alertDiv.setAttribute('role', 'alert');
        alertDiv.style.marginTop = '10px';
        errorContainer.insertBefore(alertDiv, errorContainer.firstChild);
      }
      
      alertDiv.innerHTML = `
        <i class="fas fa-exclamation-circle"></i> ${message}
        <button type="button" class="close" data-dismiss="alert" aria-label="Close">
          <span aria-hidden="true">&times;</span>
        </button>
      `;
      
      // Auto-dismiss after 5 seconds
      setTimeout(() => {
        if (alertDiv && alertDiv.parentNode) {
          alertDiv.classList.remove('show');
          setTimeout(() => alertDiv.remove(), 150);
        }
      }, 5000);
    } else {
      // Fallback: log to console if no container found
      console.warn('⚠️ Could not find error container, error logged to console:', message);
    }
  }

  /**
   * Handle initialization errors
   */
  handleInitializationError(error) {
    console.error('❌ Flow Management UI initialization failed:', error);
    this.showError('Failed to initialize Flow Management UI: ' + error.message);
  }

  /**
   * Phase 3.1 (Security Updates): Retry wrapper for API calls
   * Retries once on 401/403 errors after 500ms delay to handle transient auth errors
   */
  async apiCallWithRetry(method, endpoint, data = null, retryCount = 0) {
    const maxRetries = 1; // Retry once
    const retryDelay = 500; // 500ms delay
    
    try {
      const options = {
        method,
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${this.getAuthToken()}`
        }
      };

      if (data) {
        options.body = JSON.stringify(data);
      }

      const response = await fetch(endpoint, options);
      
      // Phase 3.1: Check for transient auth errors and retry once
      if (!response.ok && (response.status === 401 || response.status === 403) && retryCount < maxRetries) {
        console.warn(`⚠️ [FLOW-MGMT] Transient auth error (${response.status}), retrying in ${retryDelay}ms...`);
        
        // Wait before retry
        await new Promise(resolve => setTimeout(resolve, retryDelay));
        
        // Retry the request
        return this.apiCallWithRetry(method, endpoint, data, retryCount + 1);
      }
      
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }

      return await response.json();
      
    } catch (error) {
      // If retry failed, throw error
      if (retryCount >= maxRetries) {
        console.error(`❌ API call failed after ${retryCount + 1} attempt(s) (${method} ${endpoint}):`, error);
      }
      throw error;
    }
  }

  /**
   * Make API calls with error handling
   * Phase 3.1 (Security Updates): Uses retry wrapper for transient auth errors
   */
  async apiCall(method, endpoint, data = null) {
    return this.apiCallWithRetry(method, endpoint, data);
  }

  /**
   * Get authentication token
   */
  getAuthToken() {
    // This should be implemented based on your authentication system
    return localStorage.getItem('authToken') || 'demo-token';
  }

  /**
   * Setup Phase 3 event listeners
   */
  setupPhase3EventListeners() {
    console.log('Setting up Phase 3 event listeners...');
    
    // Flow editor modal event listeners
    $('#pauseFlowBtn').on('click', () => this.pauseFlow());
    $('#resumeFlowBtn').on('click', () => this.resumeFlow());
    $('#cancelFlowBtn').on('click', () => this.cancelFlow());
    $('#saveFlowBtn').on('click', () => this.saveFlowChanges());
    
    // Modal cleanup when closed
    $('#editFlowModal').on('hidden.bs.modal', () => {
      this.currentEditingFlow = null;
      this.clearFlowEditor();
    });
    
    console.log('Phase 3 event listeners setup complete');
  }
  
  /**
   * Clear flow editor state
   */
  clearFlowEditor() {
    $('#editFlowParameters').empty();
    $('#editFlowDependencies').empty();
    $('#editFlowSchedule').empty();
    $('#flowVisualization').empty();
    $('#editFlowExecutionLog').empty();
    
    // Reset form fields
    $('#editFlowNameInput').val('');
    $('#editFlowTemplate').val('');
    $('#editFlowStatus').val('');
    $('#editFlowProgressBar').css('width', '0%');
    $('#editFlowProgressText').text('0% complete');
    
    // Reset statistics
    $('#totalJobsCount, #completedJobsCount, #failedJobsCount, #runningJobsCount').text('0');
    
    // Hide all action buttons
    $('#pauseFlowBtn, #resumeFlowBtn, #cancelFlowBtn').hide();
  }

  // ======================
  // Phase 3: Flow Editing & Modification
  // ======================
  
  /**
   * Edit an existing flow
   */
  async editFlow(flowId) {
    try {
      console.log(`Opening editor for flow: ${flowId}`);
      
      // Load flow details
      const flowData = await this.loadFlowDetails(flowId);
      if (!flowData) {
        this.showError('Flow not found or access denied');
        return;
      }
      
      // Populate the edit modal
      this.populateFlowEditor(flowData);
      
      // Show the edit modal
      $('#editFlowModal').modal('show');
      
    } catch (error) {
      console.error('Error opening flow editor:', error);
      this.showError('Failed to open flow editor: ' + error.message);
    }
  }
  
  /**
   * Load detailed flow information
   */
  async loadFlowDetails(flowId) {
    try {
      const response = await this.apiCall('GET', `/api/dashboard/flows/${flowId}`);
      
      if (response.success) {
        return response.data;
      } else {
        throw new Error(response.message || 'Failed to load flow details');
      }
    } catch (error) {
      console.error('Error loading flow details:', error);
      throw error;
    }
  }
  
  /**
   * Populate the flow editor modal with flow data
   */
  populateFlowEditor(flowData) {
    console.log('Populating flow editor with data:', flowData);
    
    // Update modal title
    $('#editFlowName').text(flowData.name || flowData.flowId);
    
    // Populate basic flow information
    $('#editFlowNameInput').val(flowData.name || flowData.flowId);
    $('#editFlowTemplate').val(flowData.templateName || flowData.templateId);
    
    // Update status and progress
    this.updateFlowStatusDisplay(flowData);
    
    // Populate parameters
    this.populateFlowParameters(flowData.parameters || {});
    
    // Populate dependencies
    this.populateFlowDependencies(flowData.dependencies || []);
    
    // Populate schedule information
    this.populateFlowSchedule(flowData);
    
    // Render flow visualization
    this.renderFlowVisualization(flowData);
    
    // Update flow statistics
    this.updateFlowStatistics(flowData);
    
    // Load execution history
    this.loadFlowExecutionHistory(flowData.flowId);
    
    // Update action buttons based on flow status
    this.updateActionButtons(flowData.status);
    
    // Store current flow data for reference
    this.currentEditingFlow = flowData;
  }
  
  /**
   * Update flow status display in editor
   */
  updateFlowStatusDisplay(flowData) {
    const status = flowData.status || 'unknown';
    const progress = flowData.progress || 0;
    
    // Update status field
    $('#editFlowStatus').val(status);
    
    // Update status icon
    const statusIcon = $('#editFlowStatusIcon');
    statusIcon.removeClass().addClass('status-icon').addClass(status);
    
    // Set appropriate icon
    const iconMap = {
      'running': 'fas fa-play-circle',
      'completed': 'fas fa-check-circle',
      'failed': 'fas fa-times-circle',
      'paused': 'fas fa-pause-circle',
      'waiting': 'fas fa-clock',
      'cancelled': 'fas fa-ban'
    };
    
    statusIcon.html(`<i class="${iconMap[status] || 'fas fa-question-circle'}"></i>`);
    
    // Update progress bar
    const progressBar = $('#editFlowProgressBar');
    progressBar.css('width', `${progress}%`).attr('aria-valuenow', progress);
    
    // Update progress text
    $('#editFlowProgressText').text(`${progress}% complete`);
    
    // Set progress bar color based on status
    progressBar.removeClass('bg-success bg-danger bg-warning bg-info').addClass(
      status === 'completed' ? 'bg-success' :
      status === 'failed' ? 'bg-danger' :
      status === 'running' ? 'bg-info' :
      'bg-warning'
    );
  }
  
  /**
   * Populate flow parameters in editor
   */
  populateFlowParameters(parameters) {
    const container = $('#editFlowParameters');
    container.empty();
    
    if (!parameters || Object.keys(parameters).length === 0) {
      container.html('<div class="text-muted">No parameters configured</div>');
      return;
    }
    
    Object.entries(parameters).forEach(([key, value]) => {
      const paramField = this.createParameterEditField(key, value);
      container.append(paramField);
    });
  }
  
  /**
   * Create a parameter edit field
   */
  createParameterEditField(key, value) {
    const fieldDiv = $('<div class="form-group mb-3"></div>');
    
    // Determine if parameter should be editable
    const isEditable = this.isParameterEditable(key);
    
    // Create label
    const label = $('<label class="form-label"></label>').text(key);
    fieldDiv.append(label);
    
    // Create input field
    const input = $('<input type="text" class="form-control parameter-edit-field"></input>')
      .attr('name', key)
      .attr('data-parameter', key)
      .val(typeof value === 'object' ? JSON.stringify(value) : value);
    
    if (!isEditable) {
      input.addClass('readonly').prop('readonly', true);
      input.attr('title', 'This parameter cannot be modified');
    } else {
      input.addClass('editable');
    }
    
    fieldDiv.append(input);
    
    // Add validation feedback
    const feedback = $('<div class="invalid-feedback"></div>');
    fieldDiv.append(feedback);
    
    // Set up validation
    if (isEditable) {
      input.on('blur', () => this.validateParameterField(input));
    }
    
    return fieldDiv;
  }
  
  /**
   * Determine if a parameter is editable
   */
  isParameterEditable(parameterName) {
    // Define non-editable parameters
    const nonEditableParams = [
      'flowId', 'templateId', 'createdAt', 'updatedAt', 
      'createdBy', 'status', 'progress', 'jobCount'
    ];
    
    return !nonEditableParams.includes(parameterName);
  }
  
  /**
   * Populate flow dependencies in editor
   */
  populateFlowDependencies(dependencies) {
    const container = $('#editFlowDependencies');
    container.empty();
    
    if (!dependencies || dependencies.length === 0) {
      container.html('<div class="text-muted">No dependencies configured</div>');
      return;
    }
    
    dependencies.forEach(dep => {
      const depItem = this.createDependencyDisplayItem(dep);
      container.append(depItem);
    });
  }
  
  /**
   * Create a dependency display item
   */
  createDependencyDisplayItem(dependency) {
    const depDiv = $('<div class="dependency-item"></div>');
    
    const infoDiv = $('<div class="dependency-info"></div>');
    
    const nameDiv = $('<div class="dependency-name"></div>').text(dependency.name || dependency.templateId);
    const statusDiv = $('<div class="dependency-status"></div>').text(`Status: ${dependency.status || 'unknown'}`);
    
    infoDiv.append(nameDiv).append(statusDiv);
    depDiv.append(infoDiv);
    
    // Add status indicator
    const statusBadge = $('<span class="badge"></span>').text(dependency.status || 'unknown');
    statusBadge.addClass(this.getStatusBadgeClass(dependency.status));
    depDiv.append(statusBadge);
    
    return depDiv;
  }
  
  /**
   * Populate flow schedule information
   */
  populateFlowSchedule(flowData) {
    const container = $('#editFlowSchedule');
    container.empty();
    
    const scheduleInfo = $('<div class="schedule-info"></div>');
    
    if (flowData.scheduleType) {
      const typeDiv = $('<div class="schedule-type"></div>').text(`Schedule Type: ${flowData.scheduleType}`);
      scheduleInfo.append(typeDiv);
      
      if (flowData.schedule) {
        const detailsDiv = $('<div class="schedule-details"></div>');
        
        if (flowData.scheduleType === 'scheduled') {
          detailsDiv.text(`Scheduled for: ${new Date(flowData.schedule).toLocaleString()}`);
        } else if (flowData.scheduleType === 'recurring') {
          detailsDiv.text(`Cron Expression: ${flowData.schedule}`);
        }
        
        scheduleInfo.append(detailsDiv);
      }
    } else {
      scheduleInfo.html('<div class="text-muted">No schedule information available</div>');
    }
    
    container.append(scheduleInfo);
  }
  
  /**
   * Render flow visualization
   */
  renderFlowVisualization(flowData) {
    const container = $('#flowVisualization');
    container.empty();
    
    if (!flowData.jobs || flowData.jobs.length === 0) {
      container.html('<div class="text-center text-muted py-4">No job data available for visualization</div>');
      return;
    }
    
    const diagram = $('<div class="flow-diagram"></div>');
    
    flowData.jobs.forEach((job, index) => {
      // Create job node
      const jobNode = this.createJobNode(job, index);
      diagram.append(jobNode);
      
      // Add connector if not the last job
      if (index < flowData.jobs.length - 1) {
        const connector = $('<div class="job-connector"></div>');
        diagram.append(connector);
      }
    });
    
    container.append(diagram);
  }
  
  /**
   * Create a job node for visualization
   */
  createJobNode(job, index) {
    const node = $('<div class="job-node"></div>');
    node.addClass(`job-${job.status || 'unknown'}`);
    
    const nameDiv = $('<div class="job-name"></div>').text(job.name || `Job ${index + 1}`);
    const statusDiv = $('<div class="job-status"></div>').text(job.status || 'unknown');
    const progressDiv = $('<div class="job-progress"></div>').text(`${job.progress || 0}%`);
    
    node.append(nameDiv).append(statusDiv).append(progressDiv);
    
    return node;
  }
  
  /**
   * Update flow statistics
   */
  updateFlowStatistics(flowData) {
    const stats = {
      total: flowData.jobCount || 0,
      completed: flowData.completedJobs || 0,
      failed: flowData.failedJobs || 0,
      running: flowData.runningJobs || 0
    };
    
    $('#totalJobsCount').text(stats.total);
    $('#completedJobsCount').text(stats.completed);
    $('#failedJobsCount').text(stats.failed);
    $('#runningJobsCount').text(stats.running);
  }
  
  /**
   * Load flow execution history
   */
  async loadFlowExecutionHistory(flowId) {
    try {
      const response = await this.apiCall('GET', `/api/dashboard/flows/${flowId}/history`);
      
      if (response.success && response.data.length > 0) {
        this.renderExecutionHistory(response.data);
      } else {
        $('#editFlowExecutionLog').html('<div class="text-muted">No execution history available</div>');
      }
    } catch (error) {
      console.error('Error loading execution history:', error);
      $('#editFlowExecutionLog').html('<div class="text-danger">Failed to load execution history</div>');
    }
  }
  
  /**
   * Render execution history
   */
  renderExecutionHistory(history) {
    const container = $('#editFlowExecutionLog');
    container.empty();
    
    history.forEach(entry => {
      const logEntry = this.createLogEntry(entry);
      container.append(logEntry);
    });
  }
  
  /**
   * Create a log entry
   */
  createLogEntry(entry) {
    const logDiv = $('<div class="log-entry"></div>');
    
    const messageDiv = $('<div class="log-message"></div>').text(entry.message || 'No message');
    const timestampDiv = $('<div class="log-timestamp"></div>').text(
      new Date(entry.timestamp).toLocaleString()
    );
    
    const statusSpan = $('<span class="log-status"></span>').text(entry.status || 'info');
    statusSpan.addClass(entry.status || 'info');
    
    logDiv.append(messageDiv).append(timestampDiv).append(statusSpan);
    
    return logDiv;
  }
  
  /**
   * Update action buttons based on flow status
   */
  updateActionButtons(status) {
    // Hide all buttons first
    $('#pauseFlowBtn, #resumeFlowBtn, #cancelFlowBtn').hide();
    
    // Show appropriate buttons based on status
    switch (status) {
      case 'running':
        $('#pauseFlowBtn, #cancelFlowBtn').show();
        break;
      case 'paused':
        $('#resumeFlowBtn, #cancelFlowBtn').show();
        break;
      case 'waiting':
        $('#pauseFlowBtn, #cancelFlowBtn').show();
        break;
      default:
        // For completed, failed, cancelled - only show cancel if not already cancelled
        if (status !== 'cancelled') {
          $('#cancelFlowBtn').show();
        }
        break;
    }
  }
  
  /**
   * Flow state management methods
   */
  async pauseFlow() {
    if (!this.currentEditingFlow) return;
    
    try {
      this.setButtonLoading('#pauseFlowBtn', true);
      
      const result = await this.apiCall('PUT', `/api/dashboard/flows/${this.currentEditingFlow.flowId}/pause`);
      
      if (result.success) {
        this.showSuccess('Flow paused successfully');
        this.currentEditingFlow.status = 'paused';
        this.updateFlowStatusDisplay(this.currentEditingFlow);
        this.updateActionButtons('paused');
        this.loadActiveFlows(); // Refresh the main view
      } else {
        throw new Error(result.message || 'Failed to pause flow');
      }
    } catch (error) {
      console.error('Error pausing flow:', error);
      this.showError('Failed to pause flow: ' + error.message);
    } finally {
      this.setButtonLoading('#pauseFlowBtn', false);
    }
  }
  
  async resumeFlow() {
    if (!this.currentEditingFlow) return;
    
    try {
      this.setButtonLoading('#resumeFlowBtn', true);
      
      const result = await this.apiCall('PUT', `/api/dashboard/flows/${this.currentEditingFlow.flowId}/resume`);
      
      if (result.success) {
        this.showSuccess('Flow resumed successfully');
        this.currentEditingFlow.status = 'running';
        this.updateFlowStatusDisplay(this.currentEditingFlow);
        this.updateActionButtons('running');
        this.loadActiveFlows(); // Refresh the main view
      } else {
        throw new Error(result.message || 'Failed to resume flow');
      }
    } catch (error) {
      console.error('Error resuming flow:', error);
      this.showError('Failed to resume flow: ' + error.message);
    } finally {
      this.setButtonLoading('#resumeFlowBtn', false);
    }
  }
  
  async cancelFlow() {
    if (!this.currentEditingFlow) return;
    
    if (!confirm('Are you sure you want to cancel this flow? This action cannot be undone.')) {
      return;
    }
    
    try {
      this.setButtonLoading('#cancelFlowBtn', true);
      
      const result = await this.apiCall('DELETE', `/api/dashboard/flows/${this.currentEditingFlow.flowId}`);
      
      if (result.success) {
        this.showSuccess('Flow cancelled successfully');
        $('#editFlowModal').modal('hide');
        this.loadActiveFlows(); // Refresh the main view
      } else {
        throw new Error(result.message || 'Failed to cancel flow');
      }
    } catch (error) {
      console.error('Error cancelling flow:', error);
      this.showError('Failed to cancel flow: ' + error.message);
    } finally {
      this.setButtonLoading('#cancelFlowBtn', false);
    }
  }
  
  async saveFlowChanges() {
    if (!this.currentEditingFlow) return;
    
    try {
      this.setButtonLoading('#saveFlowBtn', true);
      
      // Collect modified parameters
      const modifiedParameters = this.collectModifiedParameters();
      
      const updateData = {
        parameters: modifiedParameters
      };
      
      const result = await this.apiCall('PUT', `/api/dashboard/flows/${this.currentEditingFlow.flowId}`, updateData);
      
      if (result.success) {
        this.showSuccess('Flow updated successfully');
        this.currentEditingFlow.parameters = { ...this.currentEditingFlow.parameters, ...modifiedParameters };
        this.loadActiveFlows(); // Refresh the main view
      } else {
        throw new Error(result.message || 'Failed to update flow');
      }
    } catch (error) {
      console.error('Error saving flow changes:', error);
      this.showError('Failed to save changes: ' + error.message);
    } finally {
      this.setButtonLoading('#saveFlowBtn', false);
    }
  }
  
  /**
   * Collect modified parameters from the form
   */
  collectModifiedParameters() {
    const parameters = {};
    
    $('#editFlowParameters .parameter-edit-field.editable').each(function() {
      const $field = $(this);
      const paramName = $field.attr('data-parameter');
      const paramValue = $field.val();
      
      if (paramName && paramValue !== '') {
        // Try to parse JSON values
        try {
          parameters[paramName] = JSON.parse(paramValue);
        } catch (e) {
          // If not JSON, store as string
          parameters[paramName] = paramValue;
        }
      }
    });
    
    return parameters;
  }
  
  /**
   * Set button loading state
   */
  setButtonLoading(selector, loading) {
    const $btn = $(selector);
    
    if (loading) {
      $btn.addClass('btn-loading').prop('disabled', true);
    } else {
      $btn.removeClass('btn-loading').prop('disabled', false);
    }
  }
  
  /**
   * Validate a parameter field
   */
  validateParameterField($field) {
    const value = $field.val();
    const paramName = $field.attr('data-parameter');
    
    // Basic validation - can be enhanced based on parameter type
    if (value.trim() === '') {
      this.setFieldError($field, 'Parameter value cannot be empty');
      return false;
    }
    
    // Clear any existing errors
    this.clearFieldError($field);
    return true;
  }
}

// Global functions for backward compatibility
function refreshActiveFlows() {
  if (window.flowUI) {
    window.flowUI.loadActiveFlows();
  }
}

function clearAllFlows() {
  if (window.flowUI) {
    window.flowUI.clearAllFlows();
  }
}

function seedFlows() {
  if (window.flowUI) {
    window.flowUI.seedFlows();
  }
}

// Phase 3: Flow Editing Functions
function editFlow(flowId) {
  if (window.flowUI) {
    window.flowUI.editFlow(flowId);
  }
}

function pauseFlow() {
  if (window.flowUI) {
    window.flowUI.pauseFlow();
  }
}

function resumeFlow() {
  if (window.flowUI) {
    window.flowUI.resumeFlow();
  }
}

function cancelFlow() {
  if (window.flowUI) {
    window.flowUI.cancelFlow();
  }
}

function saveFlowChanges() {
  if (window.flowUI) {
    window.flowUI.saveFlowChanges();
  }
}

function refreshTemplates() {
  if (window.flowUI) {
    window.flowUI.loadTemplates();
  }
}

function refreshFlowHistory() {
  if (window.flowUI) {
    // Implementation for Phase 2
    console.log('Flow history refresh - Phase 2 feature');
  }
}

function clearFlowHistory() {
  if (window.flowUI) {
    // Implementation for Phase 2
    console.log('Clear flow history - Phase 2 feature');
  }
}

function toggleFlowView() {
  // This will be handled by the FlowManagementUI class
  console.log('Toggle flow view - handled by FlowManagementUI');
}

// Initialize when DOM is ready
document.addEventListener('DOMContentLoaded', () => {
  window.flowUI = new FlowManagementUI();
});

// Export for module usage
if (typeof module !== 'undefined' && module.exports) {
  module.exports = FlowManagementUI;
}
