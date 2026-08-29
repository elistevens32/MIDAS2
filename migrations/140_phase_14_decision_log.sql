-- Phase 14: Decision Log and Attribution
-- Enhanced decision logging, attribution computation, rollup

-- UP

-- Fills columns needed for attribution
ALTER TABLE fills ADD COLUMN side TEXT;
ALTER TABLE fills ADD COLUMN busted_at INTEGER;
ALTER TABLE fills ADD COLUMN bust_reason TEXT;

-- Phase 14 decision log columns
ALTER TABLE decision_log ADD COLUMN no_signal_reason TEXT;
ALTER TABLE decision_log ADD COLUMN risk_gate_result TEXT;
ALTER TABLE decision_log ADD COLUMN risk_gate_values TEXT;
ALTER TABLE decision_log ADD COLUMN sizing_result TEXT;
ALTER TABLE decision_log ADD COLUMN order_ids TEXT;
ALTER TABLE decision_log ADD COLUMN chain_id TEXT;
ALTER TABLE decision_log ADD COLUMN input_summary TEXT;
ALTER TABLE decision_log ADD COLUMN rolled_up_at INTEGER;

CREATE INDEX IF NOT EXISTS idx_decision_chain ON decision_log(chain_id);
CREATE INDEX IF NOT EXISTS idx_decision_outcome ON decision_log(outcome, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_decision_rollup ON decision_log(rolled_up_at) WHERE rolled_up_at IS NULL;

-- Pipeline metrics table
CREATE TABLE IF NOT EXISTS pipeline_metrics (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tick_timestamp INTEGER NOT NULL,
  instance_count INTEGER NOT NULL,
  evaluation_count INTEGER NOT NULL,
  signal_count INTEGER NOT NULL,
  order_count INTEGER NOT NULL,
  total_duration_ms INTEGER NOT NULL,
  max_duration_ms INTEGER NOT NULL,
  avg_duration_ms REAL NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pipeline_tick ON pipeline_metrics(tick_timestamp DESC);

-- Autonomy metrics table
CREATE TABLE IF NOT EXISTS autonomy_metrics (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL UNIQUE,
  manual_interventions INTEGER NOT NULL DEFAULT 0,
  system_interventions INTEGER NOT NULL DEFAULT 0,
  trade_count INTEGER NOT NULL DEFAULT 0,
  error_count INTEGER NOT NULL DEFAULT 0,
  uptime_seconds INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_autonomy_date ON autonomy_metrics(date DESC);

-- Attribution rollup table
CREATE TABLE IF NOT EXISTS attribution_rollup (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  instance_id TEXT NOT NULL,
  period_start INTEGER NOT NULL,
  period_end INTEGER NOT NULL,
  trade_count INTEGER NOT NULL DEFAULT 0,
  win_count INTEGER NOT NULL DEFAULT 0,
  loss_count INTEGER NOT NULL DEFAULT 0,
  gross_pnl_cents INTEGER NOT NULL DEFAULT 0,
  commission_cents INTEGER NOT NULL DEFAULT 0,
  slippage_cents INTEGER NOT NULL DEFAULT 0,
  net_pnl_cents INTEGER NOT NULL DEFAULT 0,
  max_drawdown_cents INTEGER NOT NULL DEFAULT 0,
  turnover_cents INTEGER NOT NULL DEFAULT 0,
  avg_win_cents INTEGER,
  avg_loss_cents INTEGER,
  expectancy_cents INTEGER,
  margin_bps INTEGER,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (instance_id) REFERENCES strategy_instances(id)
);
CREATE INDEX IF NOT EXISTS idx_attribution_instance ON attribution_rollup(instance_id, period_start DESC);

-- Decision log detail retention (for rollup tracking)
CREATE TABLE IF NOT EXISTS decision_log_retention (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  last_rollup_at INTEGER NOT NULL,
  rows_rolled INTEGER NOT NULL,
  rows_retained INTEGER NOT NULL,
  retention_days INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

-- DOWN

-- SQLite doesn't support DROP COLUMN easily
-- These changes are not easily reversible
