const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

/**
 * Job Security Utilities for MIDAS
 * Provides encryption, decryption, and sanitization for job data
 */

class JobSecurity {
  constructor() {
    this.algorithm = 'aes-256-gcm';
    this.keyLength = 32; // 256 bits
    this.ivLength = 16; // 128 bits
    this.tagLength = 16; // 128 bits
    this.encoding = 'hex';
    
    // Load encryption key from environment or generate one
    this.encryptionKey = this.getEncryptionKey();
  }

  /**
   * Get encryption key from environment or generate a secure one
   */
  getEncryptionKey() {
    const key = process.env.JOB_ENCRYPTION_KEY;
    
    if (!key) {
      console.warn('⚠️  JOB_ENCRYPTION_KEY not found in environment. Using generated key (not recommended for production)');
      return crypto.randomBytes(this.keyLength);
    }
    
    // Convert hex string to buffer if needed
    if (typeof key === 'string' && key.length === 64) {
      return Buffer.from(key, 'hex');
    }
    
    // Use key directly if it's already a buffer
    return Buffer.from(key, 'utf8').slice(0, this.keyLength);
  }

  /**
   * Encrypt job data
   * @param {Object} data - Job data to encrypt
   * @returns {Object} - Encrypted data with IV and tag
   */
  encryptJobData(data) {
    try {
      const iv = crypto.randomBytes(this.ivLength);
      const cipher = crypto.createCipher(this.algorithm, this.encryptionKey);
      cipher.setAAD(Buffer.from('midas-job-data', 'utf8'));
      
      let encrypted = cipher.update(JSON.stringify(data), 'utf8', this.encoding);
      encrypted += cipher.final(this.encoding);
      
      const tag = cipher.getAuthTag();
      
      return {
        encrypted,
        iv: iv.toString(this.encoding),
        tag: tag.toString(this.encoding),
        algorithm: this.algorithm
      };
    } catch (error) {
      console.error('❌ Job data encryption failed:', error.message);
      throw new Error('Job data encryption failed');
    }
  }

  /**
   * Decrypt job data
   * @param {Object} encryptedData - Encrypted data with IV and tag
   * @returns {Object} - Decrypted job data
   */
  decryptJobData(encryptedData) {
    try {
      const { encrypted, iv, tag, algorithm } = encryptedData;
      
      if (algorithm !== this.algorithm) {
        throw new Error('Invalid encryption algorithm');
      }
      
      const decipher = crypto.createDecipher(algorithm, this.encryptionKey);
      decipher.setAAD(Buffer.from('midas-job-data', 'utf8'));
      decipher.setAuthTag(Buffer.from(tag, this.encoding));
      
      let decrypted = decipher.update(encrypted, this.encoding, 'utf8');
      decrypted += decipher.final('utf8');
      
      return JSON.parse(decrypted);
    } catch (error) {
      console.error('❌ Job data decryption failed:', error.message);
      throw new Error('Job data decryption failed');
    }
  }

  /**
   * Sanitize job data by removing sensitive fields
   * @param {Object} data - Job data to sanitize
   * @returns {Object} - Sanitized job data
   */
  sanitizeJobData(data) {
    const sensitiveFields = [
      'password', 'token', 'secret', 'key', 'apiKey', 'authToken',
      'privateKey', 'secretKey', 'accessToken', 'refreshToken',
      'creditCard', 'ssn', 'socialSecurityNumber', 'bankAccount'
    ];
    
    const sanitized = { ...data };
    
    // Remove sensitive fields
    sensitiveFields.forEach(field => {
      if (sanitized[field]) {
        delete sanitized[field];
        console.log(`🔒 Sanitized sensitive field: ${field}`);
      }
    });
    
    // Recursively sanitize nested objects
    Object.keys(sanitized).forEach(key => {
      if (typeof sanitized[key] === 'object' && sanitized[key] !== null) {
        sanitized[key] = this.sanitizeJobData(sanitized[key]);
      }
    });
    
    return sanitized;
  }

  /**
   * Validate job data structure and content
   * @param {Object} data - Job data to validate
   * @param {Object} schema - Validation schema
   * @returns {Object} - Validation result
   */
  validateJobData(data, schema = {}) {
    const errors = [];
    
    // Check for required fields
    if (schema.required) {
      schema.required.forEach(field => {
        if (!data[field]) {
          errors.push(`Missing required field: ${field}`);
        }
      });
    }
    
    // Check for forbidden fields
    if (schema.forbidden) {
      schema.forbidden.forEach(field => {
        if (data[field]) {
          errors.push(`Forbidden field found: ${field}`);
        }
      });
    }
    
    // Check data types
    if (schema.types) {
      Object.keys(schema.types).forEach(field => {
        if (data[field] && typeof data[field] !== schema.types[field]) {
          errors.push(`Invalid type for field ${field}: expected ${schema.types[field]}, got ${typeof data[field]}`);
        }
      });
    }
    
    return {
      valid: errors.length === 0,
      errors
    };
  }

  /**
   * Generate a secure job ID
   * @param {string} prefix - Optional prefix for the job ID
   * @returns {string} - Secure job ID
   */
  generateSecureJobId(prefix = 'job') {
    const timestamp = Date.now();
    const random = crypto.randomBytes(8).toString('hex');
    return `${prefix}-${timestamp}-${random}`;
  }

  /**
   * Hash sensitive data for logging (one-way)
   * @param {string} data - Data to hash
   * @returns {string} - Hashed data
   */
  hashSensitiveData(data) {
    return crypto.createHash('sha256').update(data).digest('hex').substring(0, 16);
  }

  /**
   * Create a secure job payload with encryption and validation
   * @param {Object} data - Job data
   * @param {Object} options - Security options
   * @returns {Object} - Secure job payload
   */
  createSecureJobPayload(data, options = {}) {
    const {
      encrypt = false,
      sanitize = true,
      validate = true,
      schema = {}
    } = options;
    
    let processedData = { ...data };
    
    // Sanitize sensitive data
    if (sanitize) {
      processedData = this.sanitizeJobData(processedData);
    }
    
    // Validate data structure
    if (validate && Object.keys(schema).length > 0) {
      const validation = this.validateJobData(processedData, schema);
      if (!validation.valid) {
        throw new Error(`Job data validation failed: ${validation.errors.join(', ')}`);
      }
    }
    
    // Encrypt data if requested
    if (encrypt) {
      processedData = this.encryptJobData(processedData);
    }
    
    return {
      data: processedData,
      security: {
        encrypted: encrypt,
        sanitized: sanitize,
        validated: validate,
        timestamp: new Date().toISOString()
      }
    };
  }

  /**
   * Decode secure job payload
   * @param {Object} payload - Secure job payload
   * @returns {Object} - Decoded job data
   */
  decodeSecureJobPayload(payload) {
    if (!payload.security) {
      console.warn('⚠️  Job payload has no security metadata');
      return payload.data;
    }
    
    let data = payload.data;
    
    // Decrypt if encrypted
    if (payload.security.encrypted) {
      data = this.decryptJobData(data);
    }
    
    return data;
  }
}

// Export singleton instance
const jobSecurity = new JobSecurity();

module.exports = {
  JobSecurity,
  jobSecurity,
  // Convenience functions
  encryptJobData: (data) => jobSecurity.encryptJobData(data),
  decryptJobData: (data) => jobSecurity.decryptJobData(data),
  sanitizeJobData: (data) => jobSecurity.sanitizeJobData(data),
  validateJobData: (data, schema) => jobSecurity.validateJobData(data, schema),
  generateSecureJobId: (prefix) => jobSecurity.generateSecureJobId(prefix),
  hashSensitiveData: (data) => jobSecurity.hashSensitiveData(data),
  createSecureJobPayload: (data, options) => jobSecurity.createSecureJobPayload(data, options),
  decodeSecureJobPayload: (payload) => jobSecurity.decodeSecureJobPayload(payload)
};
