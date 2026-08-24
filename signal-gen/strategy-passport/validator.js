/**
 * Strategy Passport Validator
 * 
 * Validates Strategy Passport JSON against JSON Schema v7 using Ajv.
 * Provides clear, field-level error messages for validation failures.
 * 
 * Usage:
 *   const validator = require('./validator');
 *   const result = validator.validateStrategyPassport(passportJson);
 *   if (!result.valid) {
 *     console.error('Validation errors:', result.errors);
 *   }
 */

const Ajv = require('ajv');
const path = require('path');
const fs = require('fs');

// Load JSON Schema
const schemaPath = path.join(__dirname, 'schema.json');
const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'));

// Initialize Ajv with strict mode for better error messages
const ajv = new Ajv({
  allErrors: true,        // Collect all errors, not just first
  verbose: true,          // Include schema path in errors
  strict: false,          // Allow additional properties in objects (for parameters)
  validateSchema: true,    // Validate the schema itself
  removeAdditional: false // Don't remove additional properties
});

// Compile schema once at module load
const validate = ajv.compile(schema);

/**
 * Validates a Strategy Passport JSON object against the schema.
 * 
 * @param {Object} passportJson - The Strategy Passport JSON object to validate
 * @returns {Object} Validation result with format:
 *   {
 *     valid: boolean,
 *     errors: Array<Object> - Array of error objects with field-level details
 *   }
 * 
 * @example
 *   const result = validateStrategyPassport({
 *     json_schema_version: "1.0",
 *     strategy_id: "test-123",
 *     // ... other fields
 *   });
 *   
 *   if (!result.valid) {
 *     result.errors.forEach(err => {
 *       console.error(`${err.field}: ${err.message}`);
 *     });
 *   }
 */
function validateStrategyPassport(passportJson) {
  // Input validation
  if (!passportJson || typeof passportJson !== 'object') {
    return {
      valid: false,
      errors: [{
        field: 'root',
        message: 'Passport must be a valid JSON object',
        path: ''
      }]
    };
  }

  // Validate against schema
  const isValid = validate(passportJson);

  if (isValid) {
    return {
      valid: true,
      errors: []
    };
  }

  // Format errors for better readability
  const formattedErrors = validate.errors.map(err => {
    // Extract field name from path (e.g., "key_metrics.sharpe" -> "key_metrics.sharpe")
    const field = err.instancePath || err.schemaPath || 'unknown';
    const fieldName = field.replace(/^\//, '').replace(/\//g, '.') || 'root';
    
    // Create user-friendly error message
    let message = err.message || 'Validation error';
    
    // Add context for specific error types
    if (err.keyword === 'required') {
      message = `Missing required field: ${err.params.missingProperty}`;
    } else if (err.keyword === 'type') {
      message = `Expected ${err.params.type}, got ${typeof err.data}`;
    } else if (err.keyword === 'pattern') {
      message = `Value does not match required pattern: ${err.params.pattern}`;
    } else if (err.keyword === 'minimum' || err.keyword === 'maximum') {
      const limit = err.params.limit;
      const comparison = err.keyword === 'minimum' ? 'at least' : 'at most';
      message = `Value must be ${comparison} ${limit}`;
    } else if (err.keyword === 'minLength') {
      message = `String must be at least ${err.params.limit} characters`;
    }
    
    return {
      field: fieldName,
      message: message,
      path: err.instancePath || '',
      keyword: err.keyword,
      data: err.data
    };
  });

  return {
    valid: false,
    errors: formattedErrors
  };
}

module.exports = {
  validateStrategyPassport
};
