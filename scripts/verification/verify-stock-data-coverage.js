#!/usr/bin/env node

/**
 * Verify Stock Data Coverage Script
 * 
 * This script verifies the statement:
 * "89.6% of stocks (2,758 out of 3,078) already had data for the requested date range (2019-09-01 to 2025-11-02)"
 */

require('dotenv').config();
const pool = require('../../config/dbConfig');
const moment = require('moment-timezone');

async function verifyDataCoverage() {
  console.log('═══════════════════════════════════════════════════════════════');
  console.log('🔍 STOCK DATA COVERAGE VERIFICATION');
  console.log('═══════════════════════════════════════════════════════════════\n');

  const startDate = '2019-09-01';
  // Flow execution was on 2025-11-03, so endDate would be 2025-11-02 (yesterday from flow execution)
  const endDate = '2025-11-02';

  try {
    // Query 1: Get total high-priority stocks
    console.log('📊 Query 1: Counting Total High-Priority Stocks...');
    console.log('─'.repeat(65));
    
    const totalStocksQuery = `
      SELECT COUNT(*) as total_count
      FROM stock_data
      WHERE high_priority = true
    `;
    
    const totalResult = await pool.query(totalStocksQuery);
    const totalHighPriorityStocks = parseInt(totalResult.rows[0].total_count);
    
    console.log(`✅ Total High-Priority Stocks: ${totalHighPriorityStocks.toLocaleString()}\n`);

    // Query 2: Count stocks that have ANY data in the date range
    console.log('📊 Query 2: Counting Stocks with Data in Date Range...');
    console.log('─'.repeat(65));
    console.log(`   Date Range: ${startDate} to ${endDate}\n`);
    
    const stocksWithDataQuery = `
      SELECT COUNT(DISTINCT s.id) as stocks_with_data
      FROM stock_data s
      INNER JOIN daily_massive_stock_history d ON s.id = d.stock_id
      WHERE s.high_priority = true
        AND d.trade_date >= $1::date
        AND d.trade_date <= $2::date
    `;
    
    const withDataResult = await pool.query(stocksWithDataQuery, [startDate, endDate]);
    const stocksWithData = parseInt(withDataResult.rows[0].stocks_with_data);
    
    console.log(`✅ Stocks with Data in Range: ${stocksWithData.toLocaleString()}\n`);

    // Query 3: Count stocks that have NO data in the date range
    console.log('📊 Query 3: Counting Stocks WITHOUT Data in Date Range...');
    console.log('─'.repeat(65));
    
    const stocksWithoutDataQuery = `
      SELECT COUNT(*) as stocks_without_data
      FROM stock_data s
      WHERE s.high_priority = true
        AND NOT EXISTS (
          SELECT 1 
          FROM daily_massive_stock_history d
          WHERE d.stock_id = s.id
            AND d.trade_date >= $1::date
            AND d.trade_date <= $2::date
        )
    `;
    
    const withoutDataResult = await pool.query(stocksWithoutDataQuery, [startDate, endDate]);
    const stocksWithoutData = parseInt(withoutDataResult.rows[0].stocks_without_data);
    
    console.log(`✅ Stocks WITHOUT Data in Range: ${stocksWithoutData.toLocaleString()}\n`);

    // Query 4: Calculate coverage percentage
    console.log('📊 Query 4: Calculating Coverage Percentage...');
    console.log('─'.repeat(65));
    
    const coveragePercentage = totalHighPriorityStocks > 0 
      ? ((stocksWithData / totalHighPriorityStocks) * 100).toFixed(2)
      : 0;
    
    console.log(`✅ Coverage Percentage: ${coveragePercentage}%`);
    console.log(`   (${stocksWithData} out of ${totalHighPriorityStocks} stocks)\n`);

    // Query 5: Get detailed breakdown - stocks with data, record counts, date ranges
    console.log('📊 Query 5: Detailed Breakdown of Stocks with Data...');
    console.log('─'.repeat(65));
    
    const detailedQuery = `
      SELECT 
        s.ticker,
        s.id,
        COUNT(DISTINCT d.trade_date) as unique_dates,
        COUNT(*) as total_records,
        MIN(d.trade_date) as earliest_date,
        MAX(d.trade_date) as latest_date,
        CASE 
          WHEN MIN(d.trade_date) <= $1::date AND MAX(d.trade_date) >= $2::date THEN 'full_range'
          WHEN MIN(d.trade_date) <= $1::date AND MAX(d.trade_date) < $2::date THEN 'starts_at_beginning'
          WHEN MIN(d.trade_date) > $1::date AND MAX(d.trade_date) >= $2::date THEN 'ends_at_end'
          ELSE 'partial_range'
        END as coverage_type
      FROM stock_data s
      INNER JOIN daily_massive_stock_history d ON s.id = d.stock_id
      WHERE s.high_priority = true
        AND d.trade_date >= $1::date
        AND d.trade_date <= $2::date
      GROUP BY s.ticker, s.id
      ORDER BY s.ticker
      LIMIT 20
    `;
    
    const detailedResult = await pool.query(detailedQuery, [startDate, endDate]);
    
    console.log(`✅ Sample Stocks with Data (First 20):`);
    detailedResult.rows.forEach((row, idx) => {
      console.log(`   ${idx + 1}. ${row.ticker}:`);
      console.log(`      Records: ${parseInt(row.total_records).toLocaleString()}, Dates: ${parseInt(row.unique_dates)}`);
      console.log(`      Range: ${row.earliest_date} to ${row.latest_date}`);
      console.log(`      Coverage: ${row.coverage_type}`);
    });
    console.log();

    // Query 6: Count by coverage type
    console.log('📊 Query 6: Coverage Type Breakdown...');
    console.log('─'.repeat(65));
    
    const coverageTypeQuery = `
      WITH stock_coverage AS (
        SELECT 
          s.id,
          MIN(d.trade_date) as earliest_date,
          MAX(d.trade_date) as latest_date
        FROM stock_data s
        INNER JOIN daily_massive_stock_history d ON s.id = d.stock_id
        WHERE s.high_priority = true
          AND d.trade_date >= $1::date
          AND d.trade_date <= $2::date
        GROUP BY s.id
      )
      SELECT 
        COUNT(CASE WHEN earliest_date <= $1::date AND latest_date >= $2::date THEN 1 END) as full_range,
        COUNT(CASE WHEN earliest_date <= $1::date AND latest_date < $2::date THEN 1 END) as starts_at_beginning,
        COUNT(CASE WHEN earliest_date > $1::date AND latest_date >= $2::date THEN 1 END) as ends_at_end,
        COUNT(CASE WHEN earliest_date > $1::date AND latest_date < $2::date THEN 1 END) as partial_range
      FROM stock_coverage
    `;
    
    const coverageTypeResult = await pool.query(coverageTypeQuery, [startDate, endDate]);
    const coverageTypes = coverageTypeResult.rows[0];
    
    console.log(`✅ Coverage Type Breakdown:`);
    console.log(`   Full Range (${startDate} to ${endDate}): ${parseInt(coverageTypes.full_range).toLocaleString()}`);
    console.log(`   Starts at Beginning (from ${startDate}): ${parseInt(coverageTypes.starts_at_beginning).toLocaleString()}`);
    console.log(`   Ends at End (to ${endDate}): ${parseInt(coverageTypes.ends_at_end).toLocaleString()}`);
    console.log(`   Partial Range: ${parseInt(coverageTypes.partial_range).toLocaleString()}\n`);

    // Query 7: Sample stocks without data
    console.log('📊 Query 7: Sample Stocks WITHOUT Data in Range...');
    console.log('─'.repeat(65));
    
    const noDataSampleQuery = `
      SELECT s.ticker, s.id
      FROM stock_data s
      WHERE s.high_priority = true
        AND NOT EXISTS (
          SELECT 1 
          FROM daily_massive_stock_history d
          WHERE d.stock_id = s.id
            AND d.trade_date >= $1::date
            AND d.trade_date <= $2::date
        )
      ORDER BY s.ticker
      LIMIT 20
    `;
    
    const noDataSampleResult = await pool.query(noDataSampleQuery, [startDate, endDate]);
    
    if (noDataSampleResult.rows.length > 0) {
      console.log(`✅ Sample Stocks WITHOUT Data (First 20):`);
      noDataSampleResult.rows.forEach((row, idx) => {
        console.log(`   ${idx + 1}. ${row.ticker} (${row.id})`);
      });
    } else {
      console.log(`✅ All high-priority stocks have at least some data in the range.`);
    }
    console.log();

    // Query 8: Verify the exact statement
    console.log('═══════════════════════════════════════════════════════════════');
    console.log('📝 VERIFICATION OF STATEMENT');
    console.log('═══════════════════════════════════════════════════════════════\n');
    
    const expectedStocksWithData = 2758;
    const expectedTotalStocks = 3078;
    const expectedPercentage = 89.6;
    
    console.log(`Statement to verify: "89.6% of stocks (2,758 out of 3,078) already had data"`);
    console.log(`\nActual Results:`);
    console.log(`   Total High-Priority Stocks: ${totalHighPriorityStocks.toLocaleString()}`);
    console.log(`   Stocks with Data: ${stocksWithData.toLocaleString()}`);
    console.log(`   Stocks without Data: ${stocksWithoutData.toLocaleString()}`);
    console.log(`   Coverage Percentage: ${coveragePercentage}%\n`);
    
    console.log(`Comparison:`);
    console.log(`   Expected Total: ${expectedTotalStocks.toLocaleString()} → Actual: ${totalHighPriorityStocks.toLocaleString()} ${totalHighPriorityStocks === expectedTotalStocks ? '✅' : '⚠️'}`);
    console.log(`   Expected with Data: ${expectedStocksWithData.toLocaleString()} → Actual: ${stocksWithData.toLocaleString()} ${stocksWithData === expectedStocksWithData ? '✅' : '⚠️'}`);
    console.log(`   Expected Percentage: ${expectedPercentage}% → Actual: ${coveragePercentage}% ${Math.abs(parseFloat(coveragePercentage) - expectedPercentage) < 0.1 ? '✅' : '⚠️'}\n`);
    
    if (totalHighPriorityStocks === expectedTotalStocks && 
        stocksWithData === expectedStocksWithData && 
        Math.abs(parseFloat(coveragePercentage) - expectedPercentage) < 0.1) {
      console.log(`✅ STATEMENT VERIFIED: The statement is TRUE.`);
    } else {
      console.log(`⚠️  STATEMENT DIFFERS: The statement has some discrepancies.`);
      if (totalHighPriorityStocks !== expectedTotalStocks) {
        console.log(`   - Total stocks count differs by ${Math.abs(totalHighPriorityStocks - expectedTotalStocks)}`);
      }
      if (stocksWithData !== expectedStocksWithData) {
        console.log(`   - Stocks with data count differs by ${Math.abs(stocksWithData - expectedStocksWithData)}`);
      }
      if (Math.abs(parseFloat(coveragePercentage) - expectedPercentage) >= 0.1) {
        console.log(`   - Coverage percentage differs by ${Math.abs(parseFloat(coveragePercentage) - expectedPercentage).toFixed(2)}%`);
      }
    }

    // Additional insights
    console.log('\n═══════════════════════════════════════════════════════════════');
    console.log('💡 ADDITIONAL INSIGHTS');
    console.log('═══════════════════════════════════════════════════════════════\n');
    
    console.log(`1. Coverage Analysis:`);
    console.log(`   - ${coveragePercentage}% of high-priority stocks have data for the range ${startDate} to ${endDate}`);
    console.log(`   - ${stocksWithoutData} stocks (${((stocksWithoutData / totalHighPriorityStocks) * 100).toFixed(2)}%) need data for this range\n`);
    
    console.log(`2. Data Completeness:`);
    console.log(`   - Full range coverage: ${parseInt(coverageTypes.full_range).toLocaleString()} stocks`);
    console.log(`   - This means these stocks have data from ${startDate} all the way to ${endDate}\n`);
    
    console.log(`3. Missing Data:`);
    console.log(`   - ${stocksWithoutData} stocks have no data at all for this date range`);
    console.log(`   - These stocks would have been processed by the jobs if they executed\n`);

  } catch (error) {
    console.error('\n❌ Error during verification:', error);
    console.error('Stack:', error.stack);
  } finally {
    await pool.end();
    console.log('\n✅ Verification complete. Database connection closed.');
  }
}

// Run the verification
verifyDataCoverage().catch(console.error);
