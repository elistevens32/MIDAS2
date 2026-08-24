/**
 * Phase 0.4: Verify Partitioned Table Schema and Performance
 * 
 * Verifies that data_snapshots table is properly partitioned and performs
 * as expected. Tests query performance, partition pruning, and schema compliance.
 * 
 * Usage:
 *   node scripts/verification/verify-partitioned-table.js
 *   node scripts/verification/verify-partitioned-table.js --performance-only
 *   node scripts/verification/verify-partitioned-table.js --schema-only
 */

require('dotenv').config();
const pool = require('../../config/dbConfig');
const moment = require('moment-timezone');

// Set timezone to EST for all operations
moment.tz.setDefault('America/New_York');

/**
 * Parse command-line arguments
 */
function parseArgs() {
  const args = {
    performanceOnly: false,
    schemaOnly: false,
    verbose: false
  };

  process.argv.slice(2).forEach(arg => {
    if (arg === '--performance-only') {
      args.performanceOnly = true;
    } else if (arg === '--schema-only') {
      args.schemaOnly = true;
    } else if (arg === '--verbose' || arg === '-v') {
      args.verbose = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log(`
Usage: node scripts/verification/verify-partitioned-table.js [options]

Options:
  --performance-only    Only run performance tests
  --schema-only         Only verify schema (skip performance tests)
  --verbose, -v         Show detailed output
  --help, -h            Show this help message

Examples:
  node scripts/verification/verify-partitioned-table.js
  node scripts/verification/verify-partitioned-table.js --performance-only
  node scripts/verification/verify-partitioned-table.js --schema-only --verbose
      `);
      process.exit(0);
    }
  });

  return args;
}

/**
 * Check if table exists
 */
async function tableExists(tableName) {
  const result = await pool.query(`
    SELECT EXISTS (
      SELECT FROM information_schema.tables 
      WHERE table_schema = 'public'
      AND table_name = $1
    );
  `, [tableName]);
  return result.rows[0].exists;
}

/**
 * Check if table is partitioned
 */
async function isPartitioned(tableName) {
  const result = await pool.query(`
    SELECT relkind = 'p' as is_partitioned
    FROM pg_class
    WHERE relname = $1
    AND relnamespace = (SELECT oid FROM pg_namespace WHERE nspname = 'public');
  `, [tableName]);
  return result.rows[0]?.is_partitioned || false;
}

/**
 * Get list of partitions
 */
async function getPartitions(tableName) {
  const result = await pool.query(`
    SELECT 
      schemaname,
      tablename as partition_name,
      pg_size_pretty(pg_total_relation_size(schemaname||'.'||tablename)) as size
    FROM pg_tables
    WHERE schemaname = 'public'
    AND tablename LIKE $1
    ORDER BY tablename;
  `, [`${tableName}_%`]);
  return result.rows;
}

/**
 * Get table schema
 */
async function getTableSchema(tableName) {
  const result = await pool.query(`
    SELECT 
      column_name,
      data_type,
      is_nullable,
      column_default,
      character_maximum_length
    FROM information_schema.columns
    WHERE table_schema = 'public'
    AND table_name = $1
    ORDER BY ordinal_position;
  `, [tableName]);
  return result.rows;
}

/**
 * Get indexes on table
 */
async function getIndexes(tableName) {
  const result = await pool.query(`
    SELECT
      indexname,
      indexdef
    FROM pg_indexes
    WHERE schemaname = 'public'
    AND tablename = $1
    ORDER BY indexname;
  `, [tableName]);
  return result.rows;
}

/**
 * Verify schema matches specification
 */
async function verifySchema(tableName) {
  console.log('\n📊 Step 1: Verifying table schema...');
  
  const schema = await getTableSchema(tableName);
  const requiredColumns = {
    'id': { type: 'bigint', nullable: false },
    'symbol': { type: 'character varying', nullable: false },
    'timeframe': { type: 'character varying', nullable: false },
    'timestamp': { type: 'timestamp with time zone', nullable: false },
    'open': { type: 'numeric', nullable: false },
    'high': { type: 'numeric', nullable: false },
    'low': { type: 'numeric', nullable: false },
    'close': { type: 'numeric', nullable: false },
    'volume': { type: 'bigint', nullable: false },
    'source_timeframe': { type: 'character varying', nullable: true },
    'from_date': { type: 'date', nullable: true },
    'to_date': { type: 'date', nullable: true },
    'data_hash': { type: 'character varying', nullable: true },
    'redis_key': { type: 'character varying', nullable: true },
    'parquet_file_path': { type: 'character varying', nullable: true },
    'bar_count': { type: 'integer', nullable: true },
    'is_native': { type: 'boolean', nullable: true },
    'created_at': { type: 'timestamp with time zone', nullable: true }
  };

  const schemaMap = {};
  schema.forEach(col => {
    schemaMap[col.column_name] = {
      type: col.data_type,
      nullable: col.is_nullable === 'YES',
      default: col.column_default
    };
  });

  const missing = [];
  const incorrect = [];

  for (const [colName, expected] of Object.entries(requiredColumns)) {
    if (!schemaMap[colName]) {
      missing.push(colName);
    } else {
      const actual = schemaMap[colName];
      // Check type (simplified - just check if it contains the expected type)
      const typeMatch = actual.type.includes(expected.type.split(' ')[0]) || 
                       (expected.type === 'bigint' && actual.type === 'bigint') ||
                       (expected.type === 'numeric' && actual.type === 'numeric') ||
                       (expected.type === 'boolean' && actual.type === 'boolean') ||
                       (expected.type === 'date' && actual.type === 'date');
      
      if (!typeMatch) {
        incorrect.push(`${colName}: expected ${expected.type}, got ${actual.type}`);
      }
      
      // Check nullable
      if (expected.nullable !== actual.nullable) {
        incorrect.push(`${colName}: nullable mismatch (expected ${expected.nullable}, got ${actual.nullable})`);
      }
    }
  }

  if (missing.length > 0) {
    console.error(`❌ Missing columns: ${missing.join(', ')}`);
    return false;
  }

  if (incorrect.length > 0) {
    console.error(`❌ Schema mismatches:`);
    incorrect.forEach(err => console.error(`   - ${err}`));
    return false;
  }

  console.log(`✅ Schema verification passed: All ${Object.keys(requiredColumns).length} required columns present`);
  return true;
}

/**
 * Verify partitioning structure
 */
async function verifyPartitioning(tableName) {
  console.log('\n📊 Step 2: Verifying partitioning structure...');
  
  const partitioned = await isPartitioned(tableName);
  if (!partitioned) {
    console.error(`❌ Table ${tableName} is not partitioned`);
    return false;
  }

  console.log(`✅ Table ${tableName} is partitioned`);

  const partitions = await getPartitions(tableName);
  console.log(`✅ Found ${partitions.length} partitions`);

  if (partitions.length === 0) {
    console.warn(`⚠️  No partitions found. Run: node scripts/create-monthly-partitions.js --years-past=15 --years-future=3`);
  } else {
    console.log(`   Partitions:`);
    partitions.slice(0, 10).forEach(p => {
      console.log(`   - ${p.partition_name} (${p.size})`);
    });
    if (partitions.length > 10) {
      console.log(`   ... and ${partitions.length - 10} more`);
    }
  }

  return true;
}

/**
 * Verify indexes
 */
async function verifyIndexes(tableName) {
  console.log('\n📊 Step 3: Verifying indexes...');
  
  const indexes = await getIndexes(tableName);
  const requiredIndexes = [
    'idx_data_snapshots_lookup',
    'idx_data_snapshots_unique'
  ];

  const foundIndexes = indexes.map(idx => idx.indexname);
  const missing = requiredIndexes.filter(req => !foundIndexes.includes(req));

  if (missing.length > 0) {
    console.error(`❌ Missing indexes: ${missing.join(', ')}`);
    return false;
  }

  console.log(`✅ All required indexes present:`);
  indexes.forEach(idx => {
    if (requiredIndexes.includes(idx.indexname)) {
      console.log(`   ✓ ${idx.indexname}`);
    }
  });

  return true;
}

/**
 * Test query performance
 */
async function testQueryPerformance(symbol = 'ES', timeframe = '1m', dateRange = '2024-01-01') {
  console.log(`\n📊 Step 4: Testing query performance...`);
  console.log(`   Symbol: ${symbol}, Timeframe: ${timeframe}, Date Range: >= ${dateRange}`);

  const query = `
    SELECT count(*) 
    FROM data_snapshots 
    WHERE symbol = $1 
    AND timeframe = $2 
    AND timestamp >= $3::TIMESTAMPTZ;
  `;

  try {
    const startTime = Date.now();
    // Use EXPLAIN ANALYZE with parameterized query
    const explainResult = await pool.query(`
      EXPLAIN (ANALYZE, BUFFERS, VERBOSE)
      SELECT count(*) 
      FROM data_snapshots 
      WHERE symbol = $1 
      AND timeframe = $2 
      AND timestamp >= $3::TIMESTAMPTZ;
    `, [symbol, timeframe, dateRange]);
    const endTime = Date.now();
    const duration = endTime - startTime;

    const explainText = explainResult.rows.map(r => r['QUERY PLAN'] || Object.values(r)[0]).join('\n');
    
    // Check for partition pruning
    const hasPartitionPruning = explainText.includes('Partition Prune') || 
                                explainText.includes('Partition') ||
                                explainText.match(/data_snapshots_\d{4}_\d{2}/);

    // Check for index scan
    const hasIndexScan = explainText.includes('Index Scan') || 
                        explainText.includes('Index Only Scan') ||
                        explainText.includes('Bitmap Index Scan');

    // Extract execution time
    const executionTimeMatch = explainText.match(/Execution Time: ([\d.]+) ms/);
    const executionTime = executionTimeMatch ? parseFloat(executionTimeMatch[1]) : null;

    console.log(`   Query Plan:`);
    console.log(`   ${explainText.split('\n').slice(0, 5).join('\n   ')}`);
    if (explainText.split('\n').length > 5) {
      console.log(`   ...`);
    }

    // Performance checks
    const checks = [];
    
    if (hasPartitionPruning) {
      checks.push({ name: 'Partition Pruning', status: '✅', message: 'Partition pruning detected' });
    } else {
      checks.push({ name: 'Partition Pruning', status: '⚠️', message: 'Partition pruning not detected (may scan all partitions)' });
    }

    if (hasIndexScan) {
      checks.push({ name: 'Index Usage', status: '✅', message: 'Index scan detected' });
    } else {
      checks.push({ name: 'Index Usage', status: '⚠️', message: 'No index scan detected (may use sequential scan)' });
    }

    if (executionTime !== null) {
      if (executionTime < 100) {
        checks.push({ name: 'Execution Time', status: '✅', message: `${executionTime.toFixed(2)} ms (< 100ms target)` });
      } else if (executionTime < 500) {
        checks.push({ name: 'Execution Time', status: '⚠️', message: `${executionTime.toFixed(2)} ms (acceptable but > 100ms)` });
      } else {
        checks.push({ name: 'Execution Time', status: '❌', message: `${executionTime.toFixed(2)} ms (> 500ms - performance issue)` });
      }
    } else {
      checks.push({ name: 'Execution Time', status: '⚠️', message: 'Could not extract execution time from EXPLAIN ANALYZE' });
    }

    checks.forEach(check => {
      console.log(`   ${check.status} ${check.name}: ${check.message}`);
    });

    return {
      success: executionTime !== null && executionTime < 500,
      executionTime,
      hasPartitionPruning,
      hasIndexScan,
      explainText
    };

  } catch (error) {
    console.error(`   ❌ Query performance test failed:`, error.message);
    return {
      success: false,
      error: error.message
    };
  }
}

/**
 * Test partition pruning with multiple queries
 */
async function testPartitionPruning() {
  console.log(`\n📊 Step 5: Testing partition pruning with date ranges...`);

  const testCases = [
    { start: '2024-01-01', end: '2024-01-31', description: 'Single month (January 2024)' },
    { start: '2024-01-01', end: '2024-03-31', description: 'Three months (Q1 2024)' },
    { start: '2023-01-01', end: '2023-12-31', description: 'Full year (2023)' }
  ];

  const results = [];

  for (const testCase of testCases) {
    console.log(`\n   Testing: ${testCase.description}`);
    const query = `
      EXPLAIN (ANALYZE, BUFFERS)
      SELECT count(*) 
      FROM data_snapshots 
      WHERE symbol = 'ES' 
      AND timeframe = '1m' 
      AND timestamp >= $1::TIMESTAMPTZ
      AND timestamp < $2::TIMESTAMPTZ;
    `;

    try {
      const result = await pool.query(query, [
        testCase.start,
        moment(testCase.end).add(1, 'day').format('YYYY-MM-DD')
      ]);

      const explainText = result.rows.map(r => r['QUERY PLAN'] || Object.values(r)[0]).join('\n');
      
      // Count how many partitions are mentioned
      const partitionMatches = explainText.match(/data_snapshots_\d{4}_\d{2}/g);
      const partitionCount = partitionMatches ? new Set(partitionMatches).size : 0;

      // Extract execution time
      const executionTimeMatch = explainText.match(/Execution Time: ([\d.]+) ms/);
      const executionTime = executionTimeMatch ? parseFloat(executionTimeMatch[1]) : null;

      console.log(`     Partitions scanned: ${partitionCount}`);
      if (executionTime !== null) {
        console.log(`     Execution time: ${executionTime.toFixed(2)} ms`);
      }

      results.push({
        ...testCase,
        partitionCount,
        executionTime,
        success: partitionCount > 0 && partitionCount <= 12 // Should scan at most 12 partitions for a year
      });

    } catch (error) {
      console.error(`     ❌ Test failed: ${error.message}`);
      results.push({
        ...testCase,
        success: false,
        error: error.message
      });
    }
  }

  const allPassed = results.every(r => r.success !== false);
  if (allPassed) {
    console.log(`\n   ✅ Partition pruning tests passed`);
  } else {
    console.log(`\n   ⚠️  Some partition pruning tests had issues`);
  }

  return results;
}

/**
 * Main verification function
 */
async function verifyPartitionedTable(options) {
  const { performanceOnly, schemaOnly, verbose } = options;
  const tableName = 'data_snapshots';

  console.log('🔍 Verifying Partitioned Table Schema and Performance');
  console.log('='.repeat(60));

  // Check if table exists
  console.log('\n📊 Step 0: Checking if table exists...');
  const exists = await tableExists(tableName);
  if (!exists) {
    console.error(`❌ Table ${tableName} does not exist`);
    console.error(`   Run: node scripts/migrate-data-snapshots-to-partitioned.js`);
    process.exit(1);
  }
  console.log(`✅ Table ${tableName} exists`);

  let schemaPassed = true;
  let partitioningPassed = true;
  let indexesPassed = true;
  let performancePassed = true;

  // Schema verification
  if (!performanceOnly) {
    schemaPassed = await verifySchema(tableName);
    if (!schemaPassed) {
      console.error('\n❌ Schema verification failed');
      process.exit(1);
    }

    partitioningPassed = await verifyPartitioning(tableName);
    if (!partitioningPassed) {
      console.error('\n❌ Partitioning verification failed');
      process.exit(1);
    }

    indexesPassed = await verifyIndexes(tableName);
    if (!indexesPassed) {
      console.error('\n❌ Index verification failed');
      process.exit(1);
    }
  }

  // Performance tests
  if (!schemaOnly) {
    const perfResult = await testQueryPerformance('ES', '1m', '2024-01-01');
    performancePassed = perfResult.success !== false;

    if (verbose || !performancePassed) {
      await testPartitionPruning();
    }
  }

  // Summary
  console.log('\n' + '='.repeat(60));
  console.log('📊 Verification Summary:');
  console.log(`   Schema: ${schemaPassed ? '✅ PASSED' : '❌ FAILED'}`);
  console.log(`   Partitioning: ${partitioningPassed ? '✅ PASSED' : '❌ FAILED'}`);
  console.log(`   Indexes: ${indexesPassed ? '✅ PASSED' : '❌ FAILED'}`);
  console.log(`   Performance: ${performancePassed ? '✅ PASSED' : '⚠️  ISSUES DETECTED'}`);

  const allPassed = schemaPassed && partitioningPassed && indexesPassed && performancePassed;

  if (allPassed) {
    console.log('\n✅ All verifications passed! Partitioned table is ready for use.');
  } else {
    console.log('\n⚠️  Some verifications failed. Review output above for details.');
  }

  return {
    success: allPassed,
    schema: schemaPassed,
    partitioning: partitioningPassed,
    indexes: indexesPassed,
    performance: performancePassed
  };
}

/**
 * Main execution
 */
async function main() {
  try {
    const args = parseArgs();
    await verifyPartitionedTable(args);
    process.exit(0);
  } catch (error) {
    console.error('\n❌ Verification failed:', error.message);
    if (process.env.NODE_ENV !== 'production') {
      console.error(error.stack);
    }
    process.exit(1);
  } finally {
    await pool.end();
  }
}

// Run if called directly
if (require.main === module) {
  main();
}

module.exports = {
  verifyPartitionedTable,
  verifySchema,
  verifyPartitioning,
  verifyIndexes,
  testQueryPerformance
};

