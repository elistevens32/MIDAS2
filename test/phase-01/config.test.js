'use strict';

/**
 * Config loader tests for Phase 1.
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const {
  loadConfig,
  clearConfig,
  validateConfigFile,
  interpolateEnvVars,
  interpolateObject,
  deepFreeze
} = require('../../src/core/config');

const FIXTURES_DIR = path.join(__dirname, 'fixtures');
const SCHEMAS_DIR = path.join(FIXTURES_DIR, 'schemas');

function setup() {
  if (!fs.existsSync(FIXTURES_DIR)) {
    fs.mkdirSync(FIXTURES_DIR, { recursive: true });
  }
  if (!fs.existsSync(SCHEMAS_DIR)) {
    fs.mkdirSync(SCHEMAS_DIR, { recursive: true });
  }

  const testSchema = {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    type: 'object',
    required: ['database', 'logging'],
    properties: {
      database: {
        type: 'object',
        required: ['path'],
        properties: {
          path: { type: 'string', minLength: 1 },
          walMode: { type: 'boolean', default: true }
        },
        additionalProperties: false
      },
      logging: {
        type: 'object',
        required: ['level', 'directory'],
        properties: {
          level: { type: 'string', enum: ['error', 'warn', 'info', 'debug'] },
          directory: { type: 'string', minLength: 1 }
        },
        additionalProperties: false
      }
    },
    additionalProperties: false
  };

  fs.writeFileSync(
    path.join(SCHEMAS_DIR, 'system.schema.json'),
    JSON.stringify(testSchema, null, 2)
  );

  clearConfig();
}

function teardown() {
  clearConfig();
  if (fs.existsSync(FIXTURES_DIR)) {
    fs.rmSync(FIXTURES_DIR, { recursive: true, force: true });
  }
}

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

test('interpolateEnvVars: replaces ${VAR} with env value', () => {
  process.env.TEST_VAR = 'hello';
  const result = interpolateEnvVars('${TEST_VAR}');
  assert.strictEqual(result, 'hello');
  delete process.env.TEST_VAR;
});

test('interpolateEnvVars: supports ${VAR:-default} syntax', () => {
  delete process.env.MISSING_VAR;
  const result = interpolateEnvVars('${MISSING_VAR:-defaultValue}');
  assert.strictEqual(result, 'defaultValue');
});

test('interpolateEnvVars: throws on missing env var without default', () => {
  delete process.env.MISSING_VAR;
  assert.throws(
    () => interpolateEnvVars('${MISSING_VAR}'),
    /Environment variable 'MISSING_VAR' is not defined/
  );
});

test('deepFreeze: makes object immutable', () => {
  const obj = { a: 1, b: { c: 2 } };
  const frozen = deepFreeze(obj);

  assert.throws(() => {
    frozen.a = 999;
  }, /Cannot assign to read only property/);
});

test('validateConfigFile: accepts valid config', () => {
  const configPath = path.join(FIXTURES_DIR, 'valid.yaml');
  const schemaPath = path.join(SCHEMAS_DIR, 'system.schema.json');

  fs.writeFileSync(configPath, `
database:
  path: ./test.db
  walMode: true
logging:
  level: info
  directory: ./logs
`);

  const result = validateConfigFile(configPath, schemaPath);
  assert.strictEqual(result.valid, true);
});

test('validateConfigFile: rejects missing required field', () => {
  const configPath = path.join(FIXTURES_DIR, 'missing_field.yaml');
  const schemaPath = path.join(SCHEMAS_DIR, 'system.schema.json');

  fs.writeFileSync(configPath, `
database:
  walMode: true
logging:
  level: info
  directory: ./logs
`);

  const result = validateConfigFile(configPath, schemaPath);
  assert.strictEqual(result.valid, false);
  assert.ok(result.error.includes('path is required'));
});

test('validateConfigFile: rejects wrong type', () => {
  const configPath = path.join(FIXTURES_DIR, 'wrong_type.yaml');
  const schemaPath = path.join(SCHEMAS_DIR, 'system.schema.json');

  fs.writeFileSync(configPath, `
database:
  path: ./test.db
  walMode: "yes"
logging:
  level: info
  directory: ./logs
`);

  const result = validateConfigFile(configPath, schemaPath);
  assert.strictEqual(result.valid, false);
  assert.ok(result.error.includes('must be boolean'));
});

test('validateConfigFile: rejects invalid enum value', () => {
  const configPath = path.join(FIXTURES_DIR, 'invalid_enum.yaml');
  const schemaPath = path.join(SCHEMAS_DIR, 'system.schema.json');

  fs.writeFileSync(configPath, `
database:
  path: ./test.db
logging:
  level: verbose
  directory: ./logs
`);

  const result = validateConfigFile(configPath, schemaPath);
  assert.strictEqual(result.valid, false);
  assert.ok(result.error.includes('must be one of'));
});

test('loadConfig: returns frozen config object', () => {
  const configPath = path.join(FIXTURES_DIR, 'system.yaml');
  fs.writeFileSync(configPath, `
database:
  path: ./test.db
logging:
  level: info
  directory: ./logs
`);

  clearConfig();
  const config = loadConfig({ configDir: FIXTURES_DIR });

  assert.throws(() => {
    config.system.database.path = 'modified';
  }, /Cannot assign to read only property/);
});

async function runTests() {
  console.log('\n=== Config Loader Tests ===\n');

  let passed = 0;
  let failed = 0;

  for (const { name, fn } of tests) {
    setup();
    try {
      await fn();
      console.log(`  ✓ ${name}`);
      passed++;
    } catch (err) {
      console.log(`  ✗ ${name}`);
      console.log(`    ${err.message}`);
      failed++;
    } finally {
      teardown();
    }
  }

  console.log(`\nResults: ${passed} passed, ${failed} failed\n`);

  if (failed > 0) {
    process.exit(1);
  }
}

if (require.main === module) {
  runTests();
}

module.exports = { runTests };
