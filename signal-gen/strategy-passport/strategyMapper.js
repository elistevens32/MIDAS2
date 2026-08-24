/**
 * Strategy File Mapper
 * 
 * Maps Strategy Passport strategy_name → actual strategy file path
 * 
 * Phase 1.3: Strategy File Mapper
 * 
 * Handles naming convention conversion:
 * - Strategy Passport: snake_case (e.g., "triple_ma_rsi")
 * - MIDAS files: camelCase (e.g., "tripleMaRsi.js") or kebab-case (e.g., "triple-ma-rsi.js")
 * 
 * Usage:
 *   const mapper = require('./strategyMapper');
 *   const result = mapper.validateStrategyFileExists('triple_ma_rsi');
 *   if (result.exists) {
 *     console.log('Strategy file found:', result.filePath);
 *   }
 */

const path = require('path');
const fs = require('fs');

// Strategy files directory
const STRATEGIES_DIR = path.join(__dirname, '..', 'strategies');

/**
 * Convert snake_case to camelCase
 * 
 * @param {string} snakeCase - String in snake_case format (e.g., "triple_ma_rsi")
 * @returns {string} - String in camelCase format (e.g., "tripleMaRsi")
 * 
 * @example
 *   snakeToCamel('triple_ma_rsi') // Returns: 'tripleMaRsi'
 *   snakeToCamel('mean_reversion_volume') // Returns: 'meanReversionVolume'
 */
function snakeToCamel(snakeCase) {
  if (!snakeCase || typeof snakeCase !== 'string') {
    return '';
  }
  
  return snakeCase
    .split('_')
    .map((word, index) => {
      if (index === 0) {
        return word; // First word stays lowercase
      }
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join('');
}

/**
 * Convert snake_case to kebab-case
 * 
 * @param {string} snakeCase - String in snake_case format (e.g., "triple_ma_rsi")
 * @returns {string} - String in kebab-case format (e.g., "triple-ma-rsi")
 * 
 * @example
 *   snakeToKebab('triple_ma_rsi') // Returns: 'triple-ma-rsi'
 *   snakeToKebab('mean_reversion_volume') // Returns: 'mean-reversion-volume'
 */
function snakeToKebab(snakeCase) {
  if (!snakeCase || typeof snakeCase !== 'string') {
    return '';
  }
  
  return snakeCase.replace(/_/g, '-');
}

/**
 * Get strategy file path for a given strategy name
 * 
 * Checks multiple naming conventions:
 * 1. camelCase.js (e.g., "tripleMaRsi.js")
 * 2. kebab-case.js (e.g., "triple-ma-rsi.js")
 * 3. Original snake_case.js (e.g., "triple_ma_rsi.js") - fallback
 * 
 * @param {string} strategyName - Strategy name from passport (e.g., "triple_ma_rsi")
 * @returns {string|null} - Full path to strategy file if found, null otherwise
 * 
 * @example
 *   getStrategyFilePath('triple_ma_rsi')
 *   // Returns: '/path/to/signal-gen/strategies/tripleMaRsi.js' (if exists)
 */
function getStrategyFilePath(strategyName) {
  if (!strategyName || typeof strategyName !== 'string') {
    return null;
  }
  
  // Generate possible file names
  const camelCase = snakeToCamel(strategyName);
  const kebabCase = snakeToKebab(strategyName);
  
  // Try camelCase first (most common in MIDAS)
  const camelCasePath = path.join(STRATEGIES_DIR, `${camelCase}.js`);
  if (fs.existsSync(camelCasePath)) {
    return camelCasePath;
  }
  
  // Try kebab-case
  const kebabCasePath = path.join(STRATEGIES_DIR, `${kebabCase}.js`);
  if (fs.existsSync(kebabCasePath)) {
    return kebabCasePath;
  }
  
  // Try original snake_case (fallback)
  const snakeCasePath = path.join(STRATEGIES_DIR, `${strategyName}.js`);
  if (fs.existsSync(snakeCasePath)) {
    return snakeCasePath;
  }
  
  // Not found
  return null;
}

/**
 * Validate that strategy file exists
 * 
 * @param {string} strategyName - Strategy name from passport (e.g., "triple_ma_rsi")
 * @returns {Object} - Result object with format:
 *   {
 *     exists: boolean,
 *     filePath: string | null,
 *     attemptedPaths: string[] - List of paths that were checked
 *   }
 * 
 * @example
 *   const result = validateStrategyFileExists('triple_ma_rsi');
 *   if (result.exists) {
 *     console.log('Found at:', result.filePath);
 *   } else {
 *     console.log('Checked paths:', result.attemptedPaths);
 *   }
 */
function validateStrategyFileExists(strategyName) {
  if (!strategyName || typeof strategyName !== 'string') {
    return {
      exists: false,
      filePath: null,
      attemptedPaths: []
    };
  }
  
  // Generate possible file names
  const camelCase = snakeToCamel(strategyName);
  const kebabCase = snakeToKebab(strategyName);
  
  const attemptedPaths = [
    path.join(STRATEGIES_DIR, `${camelCase}.js`),
    path.join(STRATEGIES_DIR, `${kebabCase}.js`),
    path.join(STRATEGIES_DIR, `${strategyName}.js`)
  ];
  
  // Check each path
  for (const filePath of attemptedPaths) {
    if (fs.existsSync(filePath)) {
      return {
        exists: true,
        filePath: filePath,
        attemptedPaths: attemptedPaths
      };
    }
  }
  
  // Not found
  return {
    exists: false,
    filePath: null,
    attemptedPaths: attemptedPaths
  };
}

/**
 * Get all available strategy files in the strategies directory
 * 
 * @returns {Array<string>} - Array of strategy file names (without .js extension)
 */
function listAvailableStrategies() {
  try {
    const files = fs.readdirSync(STRATEGIES_DIR);
    return files
      .filter(file => file.endsWith('.js') && file !== 'baseStrategy.js' && file !== 'strategyFactory.js')
      .map(file => file.replace('.js', ''));
  } catch (error) {
    console.error('Error listing strategies:', error);
    return [];
  }
}

module.exports = {
  getStrategyFilePath,
  validateStrategyFileExists,
  snakeToCamel,
  snakeToKebab,
  listAvailableStrategies
};
