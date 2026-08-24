/**
 * Provider Registry
 * 
 * Discovers and registers all Provider scripts in the /jobs/providers directory.
 * Provides methods to list, validate, and execute Providers.
 * 
 * Architecture:
 * - Auto-discovery: Recursively scans /jobs/providers/ for .js files
 * - Validation: Ensures each provider has proper structure
 * - Singleton: Single registry instance shared across the application
 * - Execution: Provides methods to execute providers and track results
 */

const fs = require('fs');
const path = require('path');

class ProviderRegistry {
  constructor() {
    this.providers = new Map();
    this.providerPath = path.join(__dirname, 'providers');
    this.initialized = false;
  }

  /**
   * Initialize the registry by discovering all Providers
   */
  async initialize() {
    if (this.initialized) {
      console.log('Provider Registry already initialized');
      return;
    }

    console.log('🔍 Initializing Provider Registry...');
    console.log(`   Provider path: ${this.providerPath}`);

    try {
      // Check if providers directory exists
      if (!fs.existsSync(this.providerPath)) {
        console.warn(`⚠️  Providers directory not found: ${this.providerPath}`);
        console.log('   Creating providers directory...');
        fs.mkdirSync(this.providerPath, { recursive: true });
      }

      await this.discoverProviders(this.providerPath);
      this.initialized = true;
      console.log(`✅ Provider Registry initialized: ${this.providers.size} providers found`);
      
      // Log provider summary
      if (this.providers.size > 0) {
        this.logProviderSummary();
      }
    } catch (error) {
      console.error('❌ Failed to initialize Provider Registry:', error);
      throw error;
    }
  }

  /**
   * Recursively discover Provider scripts in directories
   */
  async discoverProviders(directory, relativePath = '') {
    let entries;
    
    try {
      entries = fs.readdirSync(directory, { withFileTypes: true });
    } catch (error) {
      console.warn(`⚠️  Unable to read directory: ${directory}`, error.message);
      return;
    }

    for (const entry of entries) {
      const fullPath = path.join(directory, entry.name);
      const relPath = relativePath ? path.join(relativePath, entry.name) : entry.name;

      if (entry.isDirectory()) {
        // Skip node_modules and hidden directories
        if (entry.name === 'node_modules' || entry.name.startsWith('.')) {
          continue;
        }
        // Recursively scan subdirectories
        await this.discoverProviders(fullPath, relPath);
      } else if (entry.isFile() && entry.name.endsWith('.js')) {
        // Skip base-scheduler.js, support modules, test files, and non-provider files
        const skipFiles = [
          'base-scheduler.js',
          'dailySummaryData.js',
          'dailySummaryMetrics.js',
          'EmailProcessorBase.js',
          'daily-summary-processor.js',
          'audit-message-builders.js',
          'audit-provider-factory.js'
        ];

        // Skip files in skipFiles list, test files, or files in processors/ subdirectories
        if (skipFiles.includes(entry.name) || 
            entry.name.includes('.test.js') ||
            relPath.includes('/processors/') ||
            relPath.includes('processors/')) {
          continue;
        }

        try {
          await this.registerProvider(fullPath, relPath);
        } catch (error) {
          console.warn(`⚠️  Failed to register provider ${relPath}:`, error.message);
        }
      }
    }
  }

  /**
   * Register a single Provider
   */
  async registerProvider(fullPath, relativePath) {
    try {
      // Load the Provider module
      const providerModule = require(fullPath);

      // Validate Provider structure
      if (!this.isValidProvider(providerModule)) {
        console.warn(`⚠️  Invalid provider structure: ${relativePath}`);
        console.warn(`   Expected: jobConfig object and createJobs/processJob function`);
        return;
      }

      // Extract Provider metadata
      const providerName = path.basename(relativePath, '.js');
      const providerConfig = providerModule.jobConfig;

      const providerInfo = {
        name: providerName,
        displayName: providerConfig.description || providerName,
        path: fullPath,
        relativePath: relativePath,
        queue: providerConfig.queue,
        cron: providerConfig.cron || null,
        module: providerModule,
        config: providerConfig,
        hasCreateJobs: typeof providerModule.createJobs === 'function',
        hasProcessJob: typeof providerModule.processJob === 'function',
        registeredAt: new Date().toISOString()
      };

      this.providers.set(providerName, providerInfo);
      console.log(`   ✅ Registered: ${providerName} (${providerConfig.queue})`);

    } catch (error) {
      console.error(`   ❌ Error registering ${relativePath}:`, error.message);
      throw error;
    }
  }

  /**
   * Validate that a module is a proper Provider
   * 
   * A valid provider must have:
   * 1. A jobConfig object with at least a queue property
   * 2. Either a createJobs function (for job creation) or processJob function (for job processing)
   */
  isValidProvider(module) {
    return (
      module &&
      module.jobConfig &&
      typeof module.jobConfig === 'object' &&
      module.jobConfig.queue &&
      (typeof module.createJobs === 'function' || typeof module.processJob === 'function')
    );
  }

  /**
   * Get a Provider by name
   * 
   * @param {string} providerName - Provider name (without .js extension)
   * @returns {Object|undefined} Provider information or undefined if not found
   */
  getProvider(providerName) {
    return this.providers.get(providerName);
  }

  /**
   * Get all registered Providers
   * 
   * @returns {Array} Array of provider information objects
   */
  getAllProviders() {
    return Array.from(this.providers.values());
  }

  /**
   * Get Providers by queue
   * 
   * @param {string} queueName - Queue name to filter by
   * @returns {Array} Array of providers that use the specified queue
   */
  getProvidersByQueue(queueName) {
    return Array.from(this.providers.values())
      .filter(p => p.queue === queueName);
  }

  /**
   * Get Provider count
   * 
   * @returns {number} Total number of registered providers
   */
  getProviderCount() {
    return this.providers.size;
  }

  /**
   * Execute a Provider's createJobs or processJob function
   * 
   * Handles both types of providers:
   * - createJobs: Creates jobs to be processed by workers (returns job creation result)
   * - processJob: Executes the provider directly (returns execution result)
   * 
   * @param {string} providerName - Provider name to execute
   * @param {string} flowId - Flow ID that triggered this provider
   * @param {Object} parameters - Parameters to pass to the provider
   * @returns {Promise<Object>} Execution result
   */
  async executeProvider(providerName, flowId, parameters = {}) {
    const provider = this.getProvider(providerName);

    if (!provider) {
      throw new Error(`Provider not found: ${providerName}`);
    }

    if (!provider.hasCreateJobs && !provider.hasProcessJob) {
      throw new Error(`Provider ${providerName} does not have a createJobs or processJob function`);
    }

    console.log(`🚀 Executing Provider: ${providerName}`);
    console.log(`   Flow ID: ${flowId}`);
    console.log(`   Queue: ${provider.queue}`);
    console.log(`   Type: ${provider.hasCreateJobs ? 'createJobs' : 'processJob'}`);

    const startTime = Date.now();

    try {
      let result;
      
      if (provider.hasCreateJobs) {
        // Provider creates jobs to be processed by workers
        result = await provider.module.createJobs(parameters, flowId);
        const duration = Date.now() - startTime;

        console.log(`✅ Provider executed successfully: ${providerName}`);
        console.log(`   Duration: ${duration}ms`);
        console.log(`   Jobs created: ${result.totalJobsCreated || result.successCount || 0}`);

        return {
          success: true,
          providerName,
          flowId,
          jobsCreated: result.totalJobsCreated || result.successCount || 0,
          jobsCompleted: 0, // Phase 2: For createJobs providers, jobs are created but not yet completed
          jobsFailed: result.failedJobs || result.failureCount || 0,
          executionTime: duration,
          metadata: result,
          providerType: 'createJobs' // Phase 2: Flag to indicate this is a createJobs provider
        };
      } else {
        // Provider executes directly (processJob)
        // Create a mock job object for processJob providers
        const mockJob = {
          id: `flow-${flowId}-${providerName}-${Date.now()}`,
          data: {
            ...provider.config.data,
            ...parameters,
            flowId,
            providerName
          },
          queue: {
            name: provider.queue
          }
        };

        result = await provider.module.processJob(mockJob);
        const duration = Date.now() - startTime;

        console.log(`✅ Provider executed successfully: ${providerName}`);
        console.log(`   Duration: ${duration}ms`);
        console.log(`   Direct execution (no jobs created)`);

        // For processJob providers, we consider it as 1 job created and completed
        // since it executes directly without creating queue jobs
        return {
          success: true,
          providerName,
          flowId,
          jobsCreated: 1, // Count as 1 job for tracking purposes
          jobsCompleted: 1, // Phase 2: For processJob providers, execution is immediate, so completed = created
          jobsFailed: result && result.success === false ? 1 : 0,
          executionTime: duration,
          metadata: result,
          directExecution: true, // Flag to indicate this was direct execution
          providerType: 'processJob' // Phase 2: Flag to indicate this is a processJob provider
        };
      }

    } catch (error) {
      const duration = Date.now() - startTime;
      console.error(`❌ Provider execution failed: ${providerName}`, error);

      return {
        success: false,
        providerName,
        flowId,
        error: error.message,
        stack: error.stack,
        jobsCreated: 0,
        jobsFailed: 1,
        executionTime: duration
      };
    }
  }

  /**
   * Get Provider summary for UI display
   * 
   * @param {string} providerName - Provider name
   * @returns {Object|null} Provider summary or null if not found
   */
  getProviderSummary(providerName) {
    const provider = this.getProvider(providerName);

    if (!provider) {
      return null;
    }

    return {
      name: provider.name,
      displayName: provider.displayName,
      queue: provider.queue,
      cron: provider.cron,
      hasCreateJobs: provider.hasCreateJobs,
      hasProcessJob: provider.hasProcessJob,
      relativePath: provider.relativePath
    };
  }

  /**
   * Get all Providers grouped by queue
   * 
   * @returns {Object} Providers grouped by queue name
   */
  getProvidersByQueueGrouped() {
    const grouped = {};

    for (const provider of this.providers.values()) {
      if (!grouped[provider.queue]) {
        grouped[provider.queue] = [];
      }
      grouped[provider.queue].push(provider);
    }

    return grouped;
  }

  /**
   * Validate that a provider exists
   * 
   * @param {string} providerName - Provider name to check
   * @returns {boolean} True if provider exists
   */
  hasProvider(providerName) {
    return this.providers.has(providerName);
  }

  /**
   * Log provider summary to console
   */
  logProviderSummary() {
    console.log('\n📋 Provider Registry Summary:');
    console.log('═'.repeat(80));
    
    const grouped = this.getProvidersByQueueGrouped();
    const queueNames = Object.keys(grouped).sort();

    for (const queueName of queueNames) {
      const providers = grouped[queueName];
      console.log(`\n🔹 ${queueName} (${providers.length} providers):`);
      
      providers.forEach(p => {
        const features = [];
        if (p.hasCreateJobs) features.push('createJobs');
        if (p.hasProcessJob) features.push('processJob');
        console.log(`   • ${p.name} [${features.join(', ')}]`);
      });
    }

    console.log('\n' + '═'.repeat(80));
    console.log(`Total: ${this.providers.size} providers across ${queueNames.length} queues`);
    console.log('═'.repeat(80) + '\n');
  }

  /**
   * Reload a specific provider (useful for development)
   * 
   * @param {string} providerName - Provider name to reload
   * @returns {boolean} True if reloaded successfully
   */
  reloadProvider(providerName) {
    const provider = this.getProvider(providerName);
    
    if (!provider) {
      console.warn(`⚠️  Cannot reload: Provider not found: ${providerName}`);
      return false;
    }

    try {
      // Clear the require cache
      delete require.cache[require.resolve(provider.path)];
      
      // Re-register the provider
      this.registerProvider(provider.path, provider.relativePath);
      
      console.log(`✅ Provider reloaded: ${providerName}`);
      return true;
    } catch (error) {
      console.error(`❌ Failed to reload provider: ${providerName}`, error);
      return false;
    }
  }

  /**
   * Clear all registered providers (useful for testing)
   */
  clear() {
    this.providers.clear();
    this.initialized = false;
    console.log('🔄 Provider Registry cleared');
  }
}

// Singleton instance
const providerRegistry = new ProviderRegistry();

module.exports = {
  providerRegistry,
  ProviderRegistry
};

