'use strict';

const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');
const Ajv2020 = require('ajv/dist/2020');
const clock = require('./clock');

let configInstance = null;

function interpolateEnvVars(str) {
  if (typeof str !== 'string') return str;

  return str.replace(/\$\{([^}]+)\}/g, (match, expr) => {
    const [varName, defaultValue] = expr.split(':-');
    const value = process.env[varName.trim()];

    if (value !== undefined) return value;
    if (defaultValue !== undefined) return defaultValue;

    throw new Error(
      `[CONFIG ERROR] Environment variable '${varName.trim()}' is not defined and has no default`
    );
  });
}

function interpolateObject(obj) {
  if (obj === null || obj === undefined) return obj;
  if (typeof obj === 'string') return interpolateEnvVars(obj);
  if (Array.isArray(obj)) return obj.map(item => interpolateObject(item));
  if (typeof obj === 'object') {
    const result = {};
    for (const [key, value] of Object.entries(obj)) {
      result[key] = interpolateObject(value);
    }
    return result;
  }
  return obj;
}

function deepFreeze(obj) {
  if (obj === null || typeof obj !== 'object') return obj;
  Object.keys(obj).forEach(key => {
    const value = obj[key];
    if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
      deepFreeze(value);
    }
  });
  return Object.freeze(obj);
}

function formatValidationErrors(errors, configFile) {
  const messages = errors.map(err => {
    const path = err.instancePath || '(root)';
    switch (err.keyword) {
      case 'required':
        return `${path === '' ? '' : path + '.'}${err.params.missingProperty} is required`;
      case 'type':
        return `${path} must be ${err.params.type}`;
      case 'enum':
        return `${path} must be one of: ${err.params.allowedValues.join(', ')}`;
      default:
        return `${path} ${err.message}`;
    }
  });
  return `[CONFIG ERROR] ${configFile}: ${messages.join('; ')}`;
}

function loadConfigFile(configPath, schemaPath) {
  const configName = path.basename(configPath);

  if (!fs.existsSync(configPath)) {
    throw new Error(`[CONFIG ERROR] ${configName}: file not found at ${configPath}`);
  }
  if (!fs.existsSync(schemaPath)) {
    throw new Error(`[CONFIG ERROR] ${configName}: schema not found at ${schemaPath}`);
  }

  let rawConfig;
  try {
    const fileContent = fs.readFileSync(configPath, 'utf8');
    rawConfig = yaml.load(fileContent);
  } catch (err) {
    throw new Error(`[CONFIG ERROR] ${configName}: invalid YAML - ${err.message}`);
  }

  if (rawConfig === null || rawConfig === undefined) rawConfig = {};

  let config;
  try {
    config = interpolateObject(rawConfig);
  } catch (err) {
    throw new Error(`[CONFIG ERROR] ${configName}: ${err.message.replace('[CONFIG ERROR] ', '')}`);
  }

  let schema;
  try {
    const schemaContent = fs.readFileSync(schemaPath, 'utf8');
    schema = JSON.parse(schemaContent);
  } catch (err) {
    throw new Error(`[CONFIG ERROR] ${configName}: invalid schema JSON - ${err.message}`);
  }

  const ajv = new Ajv2020({ allErrors: true, useDefaults: true });
  const validate = ajv.compile(schema);
  const valid = validate(config);

  if (!valid) {
    throw new Error(formatValidationErrors(validate.errors, configName));
  }

  return config;
}

function loadConfig(options = {}) {
  const { configDir = path.join(process.cwd(), 'config'), reload = false } = options;

  if (configInstance !== null && !reload) return configInstance;

  const schemasDir = path.join(configDir, 'schemas');
  const systemConfig = loadConfigFile(
    path.join(configDir, 'system.yaml'),
    path.join(schemasDir, 'system.schema.json')
  );

  const config = {
    system: systemConfig,
    _meta: { loadedAt: clock.now(), configDir }
  };

  configInstance = deepFreeze(config);
  return configInstance;
}

function getConfig() {
  return configInstance;
}

/**
 * Get a value from config using dot notation.
 *
 * @param {string} path - Dot-separated path (e.g., 'system.database.path')
 * @param {*} defaultValue - Default value if path not found
 * @returns {*} The value or defaultValue
 */
function get(path, defaultValue = undefined) {
  if (!configInstance) return defaultValue;

  const parts = path.split('.');
  let current = configInstance;

  for (const part of parts) {
    if (current === null || current === undefined || typeof current !== 'object') {
      return defaultValue;
    }
    current = current[part];
  }

  return current !== undefined ? current : defaultValue;
}

function clearConfig() {
  configInstance = null;
}

function validateConfigFile(configPath, schemaPath) {
  try {
    const config = loadConfigFile(configPath, schemaPath);
    return { valid: true, config };
  } catch (err) {
    return { valid: false, error: err.message };
  }
}

module.exports = {
  loadConfig,
  getConfig,
  get,
  clearConfig,
  validateConfigFile,
  interpolateEnvVars,
  interpolateObject,
  deepFreeze
};
