#!/usr/bin/env node
/**
 * Security Review Script
 * Phase 3 Area 4: Periodic Audits
 * 
 * Quarterly security review process
 * - Review access controls
 * - Review authentication mechanisms
 * - Review worker endpoint security
 * - Review data encryption practices
 * - Check Redis ACLs in redisConfig.js
 * 
 * Usage:
 *   node scripts/audits/security-review.js
 */

const fs = require('fs');
const path = require('path');
const redis = require('../../config/redisConfig');
const { logger } = require('../../utils/logger');

async function reviewSecurity() {
  const report = {
    timestamp: new Date().toISOString(),
    auditType: 'security-review',
    status: 'healthy',
    checks: {},
    warnings: [],
    errors: [],
    recommendations: []
  };

  try {
    console.log('🔒 Security Review');
    console.log('='.repeat(60));
    console.log(`Timestamp: ${report.timestamp}\n`);

    // Check authentication mechanisms
    console.log('🔐 Checking Authentication Mechanisms:');
    try {
      const authConfigPath = path.join(__dirname, '../../config/authConfig.js');
      if (fs.existsSync(authConfigPath)) {
        report.checks.authentication = { authConfigExists: true };
        console.log('✅ Authentication configuration file exists');
        
        // Phase 3.6.1: Check for password hashing - improved detection
        const authConfigCode = fs.readFileSync(authConfigPath, 'utf-8');
        // Check for actual password hashing function calls and bcrypt usage
        if (authConfigCode.includes('bcrypt.hash') || 
            authConfigCode.includes('hashPassword') ||
            authConfigCode.includes('bcrypt.compare') ||
            authConfigCode.includes('verifyPassword') ||
            (authConfigCode.includes('bcrypt') && authConfigCode.includes('hash'))) {
          report.checks.authentication.passwordHashing = true;
          console.log('✅ Password hashing detected');
        } else {
          report.warnings.push('Password hashing not clearly detected in auth config');
          console.log('⚠️  Password hashing not clearly detected');
        }
      } else {
        report.warnings.push('Authentication configuration file not found');
        console.log('⚠️  Authentication configuration file not found');
      }
    } catch (error) {
      report.warnings.push(`Could not check authentication: ${error.message}`);
      console.log('⚠️  Could not check authentication:', error.message);
    }
    console.log('');

    // Check worker endpoint security
    console.log('🌐 Checking Worker Endpoint Security:');
    try {
      const workerStartPath = path.join(__dirname, '../../jobs/start-workers.js');
      if (fs.existsSync(workerStartPath)) {
        const workerCode = fs.readFileSync(workerStartPath, 'utf-8');
        
        report.checks.workerEndpoints = {};
        
        // Check if health endpoint is exposed
        if (workerCode.includes('/health')) {
          report.checks.workerEndpoints.healthEndpoint = true;
          console.log('✅ Worker health endpoint exists');
          
          // Check if it's properly secured (should be internal or authenticated)
          if (workerCode.includes('localhost') || workerCode.includes('127.0.0.1')) {
            report.checks.workerEndpoints.healthEndpointInternal = true;
            console.log('✅ Health endpoint bound to localhost (internal only)');
          } else {
            report.warnings.push('Worker health endpoint may be exposed externally');
            console.log('⚠️  Warning: Health endpoint may be exposed externally');
          }
        }
      }
    } catch (error) {
      report.warnings.push(`Could not check worker endpoints: ${error.message}`);
      console.log('⚠️  Could not check worker endpoints:', error.message);
    }
    console.log('');

    // Check Redis security (ACLs, passwords)
    console.log('🔑 Checking Redis Security:');
    try {
      const redisConfigPath = path.join(__dirname, '../../config/redisConfig.js');
      if (fs.existsSync(redisConfigPath)) {
        const redisConfigCode = fs.readFileSync(redisConfigPath, 'utf-8');
        
        report.checks.redisSecurity = {};
        
        // Check for password usage
        if (redisConfigCode.includes('password') || redisConfigCode.includes('REDIS_PASSWORD')) {
          report.checks.redisSecurity.passwordConfigured = true;
          console.log('✅ Redis password configuration detected');
        } else {
          report.warnings.push('Redis password not clearly configured');
          console.log('⚠️  Warning: Redis password not clearly configured');
          report.recommendations.push('Ensure Redis password is set in production');
        }

        // Check for ACL usage
        if (redisConfigCode.includes('username') || redisConfigCode.includes('REDIS_USERNAME') || redisConfigCode.includes('ACL')) {
          report.checks.redisSecurity.aclConfigured = true;
          console.log('✅ Redis ACL/username configuration detected');
        } else {
          report.warnings.push('Redis ACL not clearly configured');
          console.log('⚠️  Warning: Redis ACL not clearly configured');
          report.recommendations.push('Consider using Redis ACLs for fine-grained access control');
        }

        // Check for TLS
        if (redisConfigCode.includes('tls') || redisConfigCode.includes('TLS')) {
          report.checks.redisSecurity.tlsConfigured = true;
          console.log('✅ Redis TLS configuration detected');
        } else {
          report.warnings.push('Redis TLS not clearly configured');
          console.log('⚠️  Warning: Redis TLS not clearly configured for production');
          report.recommendations.push('Enable Redis TLS in production for encrypted connections');
        }

        // Test Redis connection (verify password is working)
        try {
          await redis.ping();
          report.checks.redisSecurity.connectionWorking = true;
          console.log('✅ Redis connection test successful');
        } catch (error) {
          if (error.message.includes('NOAUTH') || error.message.includes('password')) {
            report.checks.redisSecurity.authenticationRequired = true;
            console.log('✅ Redis authentication is required');
          } else {
            report.warnings.push(`Redis connection test failed: ${error.message}`);
            console.log('⚠️  Redis connection test failed:', error.message);
          }
        }
      }
    } catch (error) {
      report.warnings.push(`Could not check Redis security: ${error.message}`);
      console.log('⚠️  Could not check Redis security:', error.message);
    }
    console.log('');

    // Check environment variable security
    console.log('🔐 Checking Environment Variable Security:');
    try {
      const envExamplePath = path.join(__dirname, '../../.env.example');
      const envPath = path.join(__dirname, '../../.env');
      
      report.checks.environmentVariables = {};
      
      // Check if .env.example exists (for documentation)
      if (fs.existsSync(envExamplePath)) {
        report.checks.environmentVariables.exampleExists = true;
        console.log('✅ .env.example file exists');
      } else {
        report.warnings.push('.env.example file not found - consider creating for documentation');
        console.log('⚠️  .env.example file not found');
      }

      // Check if .env is in .gitignore (should not be committed)
      const gitignorePath = path.join(__dirname, '../../.gitignore');
      if (fs.existsSync(gitignorePath)) {
        const gitignoreContent = fs.readFileSync(gitignorePath, 'utf-8');
        if (gitignoreContent.includes('.env')) {
          report.checks.environmentVariables.envInGitignore = true;
          console.log('✅ .env is in .gitignore');
        } else {
          report.errors.push('.env file is not in .gitignore - security risk');
          report.status = 'error';
          console.log('❌ .env file is not in .gitignore');
          report.recommendations.push('Add .env to .gitignore to prevent committing secrets');
        }
      }
    } catch (error) {
      report.warnings.push(`Could not check environment variables: ${error.message}`);
      console.log('⚠️  Could not check environment variables:', error.message);
    }
    console.log('');

    // Check data encryption practices
    console.log('🔒 Checking Data Encryption Practices:');
    try {
      // Check for HTTPS/TLS usage
      const appPath = path.join(__dirname, '../../app.js');
      if (fs.existsSync(appPath)) {
        const appCode = fs.readFileSync(appPath, 'utf-8');
        
        report.checks.encryption = {};
        
        if (appCode.includes('helmet') || appCode.includes('Helmet')) {
          report.checks.encryption.helmetEnabled = true;
          console.log('✅ Helmet security headers enabled');
        } else {
          report.warnings.push('Helmet security headers not detected');
          console.log('⚠️  Warning: Helmet security headers not detected');
          report.recommendations.push('Consider using Helmet.js for security headers');
        }
      }
    } catch (error) {
      report.warnings.push(`Could not check encryption practices: ${error.message}`);
      console.log('⚠️  Could not check encryption practices:', error.message);
    }
    console.log('');

    // Summary
    console.log('='.repeat(60));
    console.log('📊 Security Review Summary:');
    console.log(`Status: ${report.status.toUpperCase()}`);
    console.log(`Security Checks: ${Object.keys(report.checks).length}`);
    console.log(`Errors: ${report.errors.length}`);
    console.log(`Warnings: ${report.warnings.length}`);
    console.log(`Recommendations: ${report.recommendations.length}`);
    
    if (report.errors.length > 0) {
      console.log('\n❌ Errors:');
      report.errors.forEach(error => console.log(`   - ${error}`));
    }
    
    if (report.warnings.length > 0) {
      console.log('\n⚠️  Warnings:');
      report.warnings.forEach(warning => console.log(`   - ${warning}`));
    }
    
    if (report.recommendations.length > 0) {
      console.log('\n💡 Recommendations:');
      report.recommendations.forEach(rec => console.log(`   - ${rec}`));
    }

    return report;

  } catch (error) {
    report.status = 'error';
    report.errors.push(`Unexpected error: ${error.message}`);
    logger.error('Security review failed', { error: error.message, stack: error.stack });
    return report;
  }
}

// Run review if executed directly
if (require.main === module) {
  reviewSecurity()
    .then(report => {
      // Output JSON for master audit script
      if (process.argv.includes('--json')) {
        console.log(JSON.stringify(report, null, 2));
      }
      process.exit(report.status === 'error' ? 1 : 0);
    })
    .catch(error => {
      console.error('Failed to run security review:', error);
      process.exit(1);
    });
}

module.exports = { reviewSecurity };

