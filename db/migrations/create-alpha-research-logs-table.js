/**
 * Phase 5.5: Create alpha_research_logs table for tracking weekly research history
 * 
 * This table stores:
 * - Research trigger events (when weekly research is triggered)
 * - Data freshness status at time of trigger
 * - Research job status and results
 * - Weekly research history tracking
 */

const pool = require('../../config/dbConfig');

async function createAlphaResearchLogsTable() {
  const client = await pool.connect();
  
  try {
    await client.query('BEGIN');

    // Check if table already exists
    const tableExists = await client.query(`
      SELECT EXISTS (
        SELECT FROM information_schema.tables 
        WHERE table_schema = 'public' 
        AND table_name = 'alpha_research_logs'
      );
    `);

    if (tableExists.rows[0].exists) {
      console.log('✅ alpha_research_logs table already exists');
      await client.query('COMMIT');
      return;
    }

    // Create alpha_research_logs table
    await client.query(`
      CREATE TABLE alpha_research_logs (
        id SERIAL PRIMARY KEY,
        research_type VARCHAR(50) NOT NULL DEFAULT 'weekly',
        triggered_at TIMESTAMPTZ NOT NULL,
        data_freshness_status VARCHAR(20) NOT NULL, -- 'fresh' or 'stale'
        data_last_update TIMESTAMPTZ,
        days_since_last_update INTEGER,
        total_data_rows BIGINT,
        status VARCHAR(50) NOT NULL DEFAULT 'triggered', -- 'triggered', 'running', 'completed', 'failed'
        research_job_id VARCHAR(255), -- BullMQ job ID
        report_job_id VARCHAR(255), -- Report generation job ID
        strategies_tested INTEGER DEFAULT 0,
        strategies_survived INTEGER DEFAULT 0,
        oos_survivors INTEGER DEFAULT 0,
        rejection_reasons JSONB, -- Store rejection statistics
        error_message TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    // Create indexes for efficient querying
    await client.query(`
      CREATE INDEX idx_alpha_research_logs_triggered_at ON alpha_research_logs(triggered_at DESC);
      CREATE INDEX idx_alpha_research_logs_status ON alpha_research_logs(status);
      CREATE INDEX idx_alpha_research_logs_research_type ON alpha_research_logs(research_type);
      CREATE INDEX idx_alpha_research_logs_research_job_id ON alpha_research_logs(research_job_id);
    `);

    // Create function to update updated_at timestamp
    await client.query(`
      CREATE OR REPLACE FUNCTION update_alpha_research_logs_updated_at()
      RETURNS TRIGGER AS $$
      BEGIN
        NEW.updated_at = NOW();
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;
    `);

    // Create trigger to auto-update updated_at
    await client.query(`
      CREATE TRIGGER alpha_research_logs_updated_at
      BEFORE UPDATE ON alpha_research_logs
      FOR EACH ROW
      EXECUTE FUNCTION update_alpha_research_logs_updated_at();
    `);

    await client.query('COMMIT');
    console.log('✅ alpha_research_logs table created successfully');
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('❌ Error creating alpha_research_logs table:', error);
    throw error;
  } finally {
    client.release();
  }
}

// Run migration if called directly
if (require.main === module) {
  createAlphaResearchLogsTable()
    .then(() => {
      console.log('✅ Migration completed');
      process.exit(0);
    })
    .catch((error) => {
      console.error('❌ Migration failed:', error);
      process.exit(1);
    });
}

module.exports = { createAlphaResearchLogsTable };

