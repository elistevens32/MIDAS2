const fs = require('fs');
const path = require('path');

/**
 * Category Configuration Manager
 * 
 * Manages the automated-scripts category system configuration
 */

class CategoryConfig {
  
  constructor() {
    this.configPath = path.join(__dirname, '../automated-scripts/categories.json');
    this.categories = null;
  }
  
  /**
   * Load category configuration from JSON file
   */
  loadCategories() {
    try {
      if (!fs.existsSync(this.configPath)) {
        throw new Error(`Category configuration file not found: ${this.configPath}`);
      }
      
      const configData = fs.readFileSync(this.configPath, 'utf8');
      this.categories = JSON.parse(configData);
      
      console.log(`📋 Loaded ${Object.keys(this.categories).length} categories from configuration`);
      return this.categories;
      
    } catch (error) {
      console.error('❌ Error loading category configuration:', error);
      throw error;
    }
  }
  
  /**
   * Get all categories
   */
  getCategories() {
    if (!this.categories) {
      this.loadCategories();
    }
    return this.categories;
  }
  
  /**
   * Get a specific category
   */
  getCategory(categoryName) {
    const categories = this.getCategories();
    return categories[categoryName] || null;
  }
  
  /**
   * Get categories in execution order (based on dependencies)
   */
  getCategoriesInExecutionOrder() {
    const categories = this.getCategories();
    const ordered = [];
    const processed = new Set();
    
    const addCategory = (categoryName) => {
      if (processed.has(categoryName)) return;
      
      const category = categories[categoryName];
      if (!category) return;
      
      // Add dependencies first
      if (category.depends_on && category.depends_on.length > 0) {
        category.depends_on.forEach(dep => addCategory(dep));
      }
      
      ordered.push({ name: categoryName, ...category });
      processed.add(categoryName);
    };
    
    // Add all categories
    Object.keys(categories).forEach(categoryName => {
      addCategory(categoryName);
    });
    
    return ordered;
  }
  
  /**
   * Get enabled scripts for a category
   */
  getEnabledScripts(categoryName) {
    const category = this.getCategory(categoryName);
    if (!category) return [];
    
    return Object.entries(category.scripts)
      .filter(([scriptName, config]) => config.enabled)
      .map(([scriptName, config]) => ({
        name: scriptName,
        path: `automated-scripts/${categoryName}/${scriptName}`,
        description: config.description
      }));
  }
  
  /**
   * Get category execution schedule information
   */
  getCategorySchedule(categoryName) {
    const category = this.getCategory(categoryName);
    if (!category) return null;
    
    return {
      categoryName,
      displayName: category.name,
      executionTime: category.execution_time,
      timezone: category.timezone,
      dependsOn: category.depends_on || [],
      enabled: category.enabled,
      manualOnly: category.manual_only,
      priority: category.priority
    };
  }
  
  /**
   * PHASE 6: Update script enabled/disabled state
   * @param {string} categoryName - Name of the category
   * @param {string} scriptName - Name of the script
   * @param {boolean} enabled - New enabled state
   * @returns {boolean} - Success status
   */
  updateScriptEnabledState(categoryName, scriptName, enabled) {
    try {
      console.log(`🔄 [PHASE 6] Updating script state: ${categoryName}/${scriptName} = ${enabled}`);
      
      const categories = this.getCategories();
      
      // Validate category exists
      if (!categories[categoryName]) {
        throw new Error(`Category '${categoryName}' not found`);
      }
      
      // Validate script exists
      if (!categories[categoryName].scripts || !categories[categoryName].scripts[scriptName]) {
        throw new Error(`Script '${scriptName}' not found in category '${categoryName}'`);
      }
      
      // Update the script state
      categories[categoryName].scripts[scriptName].enabled = enabled;
      
      // Save to file
      this.saveCategories(categories);
      
      console.log(`✅ [PHASE 6] Script ${scriptName} ${enabled ? 'enabled' : 'disabled'} in ${categoryName}`);
      return true;
      
    } catch (error) {
      console.error(`❌ [PHASE 6] Error updating script state:`, error);
      throw error;
    }
  }
  
  /**
   * PHASE 6: Save categories configuration to file
   * @param {object} categories - Categories data to save
   */
  saveCategories(categories) {
    try {
      const configData = JSON.stringify(categories, null, 2);
      fs.writeFileSync(this.configPath, configData, 'utf8');
      
      // Update in-memory cache
      this.categories = categories;
      
      console.log(`💾 [PHASE 6] Categories configuration saved to ${this.configPath}`);
      
    } catch (error) {
      console.error('❌ [PHASE 6] Error saving categories configuration:', error);
      throw error;
    }
  }
  
  /**
   * PHASE 6: Get script enabled state
   * @param {string} categoryName - Name of the category
   * @param {string} scriptName - Name of the script
   * @returns {boolean|null} - Enabled state or null if not found
   */
  getScriptEnabledState(categoryName, scriptName) {
    try {
      const category = this.getCategory(categoryName);
      if (!category || !category.scripts || !category.scripts[scriptName]) {
        return null;
      }
      
      return category.scripts[scriptName].enabled;
      
    } catch (error) {
      console.error(`❌ [PHASE 6] Error getting script state:`, error);
      return null;
    }
  }
  
  /**
   * PHASE 6: Get all scripts with their enabled states for a category
   * @param {string} categoryName - Name of the category
   * @returns {array} - Array of scripts with enabled states
   */
  getScriptsWithStates(categoryName) {
    try {
      const category = this.getCategory(categoryName);
      if (!category || !category.scripts) {
        return [];
      }
      
      return Object.entries(category.scripts).map(([scriptName, config]) => ({
        name: scriptName,
        enabled: config.enabled,
        description: config.description
      }));
      
    } catch (error) {
      console.error(`❌ [PHASE 6] Error getting scripts with states:`, error);
      return [];
    }
  }

  /**
   * AUTO-DISCOVERY: Scan directory for scripts
   * @param {string} categoryName - Name of the category directory
   * @returns {array} - Array of script filenames found in directory
   */
  scanDirectoryForScripts(categoryName) {
    try {
      const scriptsDir = path.join(__dirname, '../automated-scripts', categoryName);
      if (!fs.existsSync(scriptsDir)) {
        console.log(`📁 [AUTO-DISCOVERY] Directory not found: ${scriptsDir}`);
        return [];
      }
      const files = fs.readdirSync(scriptsDir);
      const jsFiles = files.filter(file => file.endsWith('.js'));
      console.log(`📁 [AUTO-DISCOVERY] Found ${jsFiles.length} scripts in ${categoryName}:`, jsFiles);
      return jsFiles;
    } catch (error) {
      console.error(`❌ [AUTO-DISCOVERY] Error scanning directory for ${categoryName}:`, error);
      return [];
    }
  }

  /**
   * AUTO-DISCOVERY: Sync scripts with directory contents
   * @param {string} categoryName - Name of the category
   * @returns {object} - Results of sync operation
   */
  syncScriptsWithDirectory(categoryName) {
    try {
      console.log(`🔄 [AUTO-DISCOVERY] Syncing ${categoryName} with directory...`);
      const categories = this.getCategories();
      const category = categories[categoryName];
      if (!category) {
        throw new Error(`Category '${categoryName}' not found`);
      }

      const directoryScripts = this.scanDirectoryForScripts(categoryName);
      const configScripts = Object.keys(category.scripts || {});
      const results = { added: [], removed: [], preserved: [] };

      // Add new scripts from directory
      directoryScripts.forEach(scriptName => {
        if (!category.scripts[scriptName]) {
          category.scripts[scriptName] = {
            enabled: false,
            description: this.generateScriptDescription(scriptName)
          };
          results.added.push(scriptName);
          console.log(`➕ [AUTO-DISCOVERY] Added new script: ${scriptName}`);
        } else {
          results.preserved.push(scriptName);
        }
      });

      // Remove orphaned scripts from config
      configScripts.forEach(scriptName => {
        if (!directoryScripts.includes(scriptName)) {
          delete category.scripts[scriptName];
          results.removed.push(scriptName);
          console.log(`➖ [AUTO-DISCOVERY] Removed orphaned script: ${scriptName}`);
        }
      });

      this.saveCategories(categories);
      console.log(`✅ [AUTO-DISCOVERY] Sync complete for ${categoryName}:`, results);
      return results;

    } catch (error) {
      console.error(`❌ [AUTO-DISCOVERY] Error syncing ${categoryName}:`, error);
      throw error;
    }
  }

  /**
   * AUTO-DISCOVERY: Generate default description for script
   * @param {string} scriptName - Name of the script file
   * @returns {string} - Generated description
   */
  generateScriptDescription(scriptName) {
    const name = scriptName.replace('.js', '');
    const readable = name.replace(/([A-Z])/g, ' $1').replace(/^./, str => str.toUpperCase()).trim();
    return `${readable} script`;
  }

  /**
   * AUTO-DISCOVERY: Get scripts with auto-discovery (syncs with directory)
   * @param {string} categoryName - Name of the category
   * @returns {array} - Array of scripts with states
   */
  getScriptsWithAutoDiscovery(categoryName) {
    try {
      this.syncScriptsWithDirectory(categoryName);
      return this.getScriptsWithStates(categoryName);
    } catch (error) {
      console.error(`❌ [AUTO-DISCOVERY] Error getting scripts for ${categoryName}:`, error);
      return this.getScriptsWithStates(categoryName);
    }
  }

  /**
   * Validate category configuration
   */
  validateConfiguration() {
    const categories = this.getCategories();
    const errors = [];
    
    Object.entries(categories).forEach(([categoryName, config]) => {
      // Check required fields
      if (!config.name) errors.push(`Category ${categoryName} missing name`);
      if (!config.description) errors.push(`Category ${categoryName} missing description`);
      if (config.execution_time && !config.timezone) {
        errors.push(`Category ${categoryName} has execution_time but no timezone`);
      }
      
      // Check dependencies exist
      if (config.depends_on) {
        config.depends_on.forEach(dep => {
          if (!categories[dep]) {
            errors.push(`Category ${categoryName} depends on non-existent category: ${dep}`);
          }
        });
      }
      
      // Check for circular dependencies
      const visited = new Set();
      const checkCircular = (catName, path = []) => {
        if (path.includes(catName)) {
          errors.push(`Circular dependency detected: ${path.join(' → ')} → ${catName}`);
          return;
        }
        if (visited.has(catName)) return;
        
        visited.add(catName);
        const cat = categories[catName];
        if (cat && cat.depends_on) {
          cat.depends_on.forEach(dep => {
            checkCircular(dep, [...path, catName]);
          });
        }
      };
      
      checkCircular(categoryName);
    });
    
    if (errors.length > 0) {
      console.error('❌ Category configuration validation errors:');
      errors.forEach(error => console.error(`   - ${error}`));
      return false;
    }
    
    console.log('✅ Category configuration validation passed');
    return true;
  }
}

module.exports = CategoryConfig;
