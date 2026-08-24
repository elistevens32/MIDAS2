const pool = require('../config/dbConfig');

/**
 * Transaction Manager for MIDAS Database Operations
 * 
 * Provides ACID-compliant transaction management for critical operations
 * that require data consistency across multiple database operations.
 */

class TransactionManager {
  
  /**
   * Execute multiple operations within a single transaction
   * @param {Array} operations - Array of functions that take a client parameter
   * @param {Object} options - Transaction options
   * @returns {Promise<Array>} Results from all operations
   */
  static async executeTransaction(operations, options = {}) {
    const client = await pool.connect();
    const results = [];
    
    try {
      // Begin transaction
      await client.query('BEGIN');
      
      // Execute all operations
      for (let i = 0; i < operations.length; i++) {
        const operation = operations[i];
        
        try {
          const result = await operation(client);
          results.push(result);
          
          if (options.logProgress) {
            console.log(`✅ Transaction operation ${i + 1}/${operations.length} completed`);
          }
          
        } catch (operationError) {
          console.error(`❌ Transaction operation ${i + 1} failed:`, operationError.message);
          throw operationError;
        }
      }
      
      // Commit transaction
      await client.query('COMMIT');
      
      if (options.logProgress) {
        console.log('✅ Transaction committed successfully');
      }
      
      return results;
      
    } catch (error) {
      // Rollback transaction on any error
      try {
        await client.query('ROLLBACK');
        console.log('🔄 Transaction rolled back due to error');
      } catch (rollbackError) {
        console.error('❌ Error during rollback:', rollbackError.message);
      }
      
      throw error;
      
    } finally {
      // Always release the client
      client.release();
    }
  }
  
  /**
   * Execute a single operation with retry logic
   * @param {Function} operation - Function that takes a client parameter
   * @param {Object} options - Retry options
   * @returns {Promise} Result from the operation
   */
  static async executeWithRetry(operation, options = {}) {
    const maxRetries = options.maxRetries || 3;
    const retryDelay = options.retryDelay || 1000;
    
    let lastError;
    
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        return await this.executeTransaction([operation], options);
      } catch (error) {
        lastError = error;
        
        if (attempt === maxRetries) {
          throw lastError;
        }
        
        console.log(`🔄 Retrying operation (attempt ${attempt}/${maxRetries}) in ${retryDelay}ms`);
        await new Promise(resolve => setTimeout(resolve, retryDelay));
      }
    }
  }
  
  /**
   * Update stock processing status and log job completion atomically
   * @param {string} stockId - Stock ID
   * @param {string} jobId - Job ID
   * @param {string} status - Job status
   * @param {Object} additionalData - Additional data to update
   * @returns {Promise<Array>} Results from both operations
   */
  static async updateStockAndLogJob(stockId, jobId, status, additionalData = {}) {
    return await this.executeTransaction([
      // Update stock processing status
      async (client) => {
        const query = `
          UPDATE stock_data 
          SET 
            daily_processed = $1,
            daily_last_date = $2,
            last_updated_utc = NOW()
          WHERE id = $3
        `;
        
        const result = await client.query(query, [
          status === 'completed',
          additionalData.lastDate || null,
          stockId
        ]);
        
        if (result.rowCount === 0) {
          throw new Error(`Stock with ID ${stockId} not found`);
        }
        
        return { stockUpdated: true, rowCount: result.rowCount };
      },
      
      // Log job completion
      async (client) => {
        const query = `
          UPDATE job_executions 
          SET 
            status = $1,
            completed_at = NOW(),
            duration_ms = EXTRACT(EPOCH FROM (NOW() - started_at)) * 1000,
            error_message = $2,
            updated_at = NOW()
          WHERE job_id = $3 AND status = 'running'
        `;
        
        const result = await client.query(query, [
          status,
          additionalData.errorMessage || null,
          jobId
        ]);
        
        if (result.rowCount === 0) {
          console.warn(`⚠️ No running job found to update for job ${jobId}`);
        }
        
        return { jobLogged: true, rowCount: result.rowCount };
      }
    ], { logProgress: true });
  }
  
  /**
   * Process stock data ingestion atomically
   * @param {string} stockId - Stock ID
   * @param {Array} dataPoints - Array of data points to insert
   * @param {Object} metadata - Additional metadata
   * @returns {Promise<Array>} Results from all operations
   */
  static async processStockDataIngestion(stockId, dataPoints, metadata = {}) {
    return await this.executeTransaction([
      // Insert data points
      async (client) => {
        let insertCount = 0;
        let errorCount = 0;
        
        for (const point of dataPoints) {
          try {
            const query = `
              INSERT INTO daily_massive_stock_history (
                id, stock_id, trade_date, price_bucket, volume, ticker,
                vw, open, close, high, low, num_trades, timestamp,
                formatted_timestamp, trading_hours, created_at
              ) VALUES (
                gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, NOW()
              )
            `;
            
            const tradeDate = new Date(point.t).toISOString().split('T')[0];
            const formattedTimestamp = new Date(point.t).toISOString();
            const priceBucket = Math.round(point.c * 100) / 100;
            const volume = Math.round(point.v || 0);
            
            // Determine trading hours
            const hour = new Date(point.t).getHours();
            const minute = new Date(point.t).getMinutes();
            let tradingHours = 'regular-market';
            
            if ((hour >= 4 && hour < 9) || (hour === 9 && minute < 30)) {
              tradingHours = 'pre-market';
            } else if (hour >= 16 || (hour === 16 && minute > 0)) {
              tradingHours = 'after-hours';
            }
            
            await client.query(query, [
              stockId,
              tradeDate,
              priceBucket,
              volume,
              metadata.ticker,
              point.vw || null,
              point.o,
              point.c,
              point.h,
              point.l,
              point.n || null,
              point.t,
              formattedTimestamp,
              tradingHours
            ]);
            
            insertCount++;
          } catch (insertError) {
            errorCount++;
            console.error(`❌ Error inserting data point:`, insertError.message);
          }
        }
        
        return { 
          dataInserted: true, 
          insertCount, 
          errorCount,
          totalPoints: dataPoints.length
        };
      },
      
      // Update stock processing status
      async (client) => {
        const query = `
          UPDATE stock_data 
          SET 
            daily_processed = true,
            daily_last_date = $1,
            last_updated_utc = NOW()
          WHERE id = $2
        `;
        
        const result = await client.query(query, [
          metadata.lastDate || new Date().toISOString().split('T')[0],
          stockId
        ]);
        
        return { stockUpdated: true, rowCount: result.rowCount };
      }
    ], { logProgress: true });
  }
  
  /**
   * Clean up failed jobs and update system status atomically
   * @param {Array} failedJobIds - Array of failed job IDs
   * @param {Object} cleanupOptions - Cleanup options
   * @returns {Promise<Array>} Results from cleanup operations
   */
  static async cleanupFailedJobs(failedJobIds, cleanupOptions = {}) {
    return await this.executeTransaction([
      // Mark jobs as failed
      async (client) => {
        const query = `
          UPDATE job_executions 
          SET 
            status = 'failed',
            completed_at = NOW(),
            duration_ms = EXTRACT(EPOCH FROM (NOW() - started_at)) * 1000,
            error_message = $1,
            updated_at = NOW()
          WHERE job_id = ANY($2) AND status = 'running'
        `;
        
        const result = await client.query(query, [
          cleanupOptions.errorMessage || 'Job cleanup - marked as failed',
          failedJobIds
        ]);
        
        return { jobsMarkedFailed: true, rowCount: result.rowCount };
      },
      
      // Reset stock processing status if needed
      async (client) => {
        if (cleanupOptions.resetStockStatus) {
          const query = `
            UPDATE stock_data 
            SET daily_processed = false
            WHERE id IN (
              SELECT DISTINCT stock_id 
              FROM job_executions 
              WHERE job_id = ANY($1)
            )
          `;
          
          const result = await client.query(query, [failedJobIds]);
          return { stockStatusReset: true, rowCount: result.rowCount };
        }
        
        return { stockStatusReset: false, rowCount: 0 };
      }
    ], { logProgress: true });
  }
  
  /**
   * Get transaction statistics
   * @returns {Object} Transaction statistics
   */
  static getStats() {
    return {
      poolTotalCount: pool.totalCount,
      poolIdleCount: pool.idleCount,
      poolWaitingCount: pool.waitingCount,
      lastActivity: new Date().toISOString()
    };
  }
}

module.exports = TransactionManager;
