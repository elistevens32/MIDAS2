-- MIDAS v2 Initial Schema
-- Specifications §20 — Data Model (40 tables)

-- UP

CREATE TABLE instruments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  con_id INTEGER NOT NULL UNIQUE,
  symbol TEXT NOT NULL,
  sec_type TEXT NOT NULL DEFAULT 'STK',
  exchange TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'USD',
  multiplier INTEGER NOT NULL DEFAULT 1,
  tick_size_cents INTEGER NOT NULL,
  margin_requirement REAL,
  shortable INTEGER NOT NULL DEFAULT 1,
  trading_hours TEXT,
  last_updated INTEGER NOT NULL,
  CHECK (sec_type IN ('STK','OPT','FUT'))
);

CREATE TABLE trading_calendar (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,
  exchange TEXT NOT NULL,
  status TEXT NOT NULL,
  open_time TEXT,
  close_time TEXT,
  source TEXT NOT NULL,
  fetched_at INTEGER NOT NULL,
  UNIQUE(date, exchange),
  CHECK (status IN ('open','early_close','closed'))
);

CREATE TABLE config_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  yaml_content TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  loaded_at INTEGER NOT NULL,
  source TEXT NOT NULL
);

CREATE TABLE strategy_instances (
  id TEXT PRIMARY KEY,
  strategy_name TEXT NOT NULL,
  symbols TEXT NOT NULL,
  timeframes TEXT NOT NULL,
  category TEXT NOT NULL,
  params TEXT NOT NULL,
  config_version_id INTEGER,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (config_version_id) REFERENCES config_versions(id),
  CHECK (category IN ('dayTrade','swing','wheel'))
);

CREATE TABLE bars (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  symbol TEXT NOT NULL,
  con_id INTEGER NOT NULL,
  timeframe TEXT NOT NULL,
  open_time INTEGER NOT NULL,
  open_cents INTEGER NOT NULL,
  high_cents INTEGER NOT NULL,
  low_cents INTEGER NOT NULL,
  close_cents INTEGER NOT NULL,
  volume INTEGER NOT NULL,
  vwap_cents INTEGER,
  bar_count INTEGER,
  source TEXT NOT NULL,
  consumed_at INTEGER,
  created_at INTEGER NOT NULL,
  UNIQUE(symbol, timeframe, open_time),
  CHECK (source IN ('live','backfill','aggregated'))
);
CREATE INDEX idx_bars_symbol_tf ON bars(symbol, timeframe, open_time DESC);
CREATE INDEX idx_bars_unconsumed ON bars(symbol, timeframe) WHERE consumed_at IS NULL;

CREATE TABLE signals (
  id TEXT PRIMARY KEY,
  instance_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  con_id INTEGER NOT NULL,
  direction TEXT NOT NULL,
  target_position REAL NOT NULL,
  price_at_signal_cents INTEGER NOT NULL,
  bar_timestamp INTEGER NOT NULL,
  state_snapshot TEXT,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (instance_id) REFERENCES strategy_instances(id),
  CHECK (direction IN ('long','short','flat'))
);

CREATE TABLE orders (
  id TEXT PRIMARY KEY,
  client_order_id TEXT NOT NULL UNIQUE,
  perm_id INTEGER,
  signal_id TEXT,
  instance_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  con_id INTEGER NOT NULL,
  action TEXT NOT NULL,
  quantity INTEGER NOT NULL,
  order_type TEXT NOT NULL,
  limit_price_cents INTEGER,
  stop_price_cents INTEGER,
  tif TEXT NOT NULL,
  parent_id TEXT,
  status TEXT NOT NULL,
  filled_quantity INTEGER NOT NULL DEFAULT 0,
  avg_fill_price_cents INTEGER,
  submitted_at INTEGER,
  last_updated INTEGER NOT NULL,
  FOREIGN KEY (signal_id) REFERENCES signals(id),
  FOREIGN KEY (instance_id) REFERENCES strategy_instances(id),
  CHECK (action IN ('BUY','SELL')),
  CHECK (status IN ('pending','submitted','presubmitted','filled','cancelled','inactive','rejected','unknown','chasing'))
);
CREATE INDEX idx_orders_instance ON orders(instance_id, last_updated DESC);
CREATE INDEX idx_orders_status ON orders(status) WHERE status NOT IN ('filled','cancelled','rejected');

CREATE TABLE fills (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id TEXT NOT NULL,
  execution_id TEXT NOT NULL UNIQUE,
  quantity INTEGER NOT NULL,
  price_cents INTEGER NOT NULL,
  commission_cents INTEGER,
  commission_currency TEXT,
  realized_pnl_cents INTEGER,
  filled_at INTEGER NOT NULL,
  FOREIGN KEY (order_id) REFERENCES orders(id)
);
CREATE INDEX idx_fills_order ON fills(order_id);

CREATE TABLE positions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  instance_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  con_id INTEGER NOT NULL,
  quantity INTEGER NOT NULL,
  avg_entry_cents INTEGER NOT NULL,
  unrealized_pnl_cents INTEGER,
  realized_pnl_cents INTEGER NOT NULL DEFAULT 0,
  accrued_costs_cents INTEGER NOT NULL DEFAULT 0,
  opened_at INTEGER NOT NULL,
  closed_at INTEGER,
  FOREIGN KEY (instance_id) REFERENCES strategy_instances(id),
  UNIQUE(instance_id, symbol)
);
CREATE INDEX idx_positions_open ON positions(instance_id) WHERE closed_at IS NULL;

CREATE TABLE position_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  position_id INTEGER NOT NULL,
  event_type TEXT NOT NULL,
  quantity_delta INTEGER NOT NULL,
  price_cents INTEGER NOT NULL,
  realized_pnl_cents INTEGER,
  order_id TEXT,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (position_id) REFERENCES positions(id),
  CHECK (event_type IN ('open','add','reduce','close','adjustment'))
);

CREATE TABLE slippage (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id TEXT NOT NULL,
  signal_price_cents INTEGER NOT NULL,
  limit_price_cents INTEGER,
  avg_fill_price_cents INTEGER NOT NULL,
  slippage_cents INTEGER NOT NULL,
  slippage_ticks INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (order_id) REFERENCES orders(id)
);

CREATE TABLE order_journal (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_order_id TEXT NOT NULL,
  intent TEXT NOT NULL,
  in_flight INTEGER NOT NULL DEFAULT 1,
  submitted_at INTEGER NOT NULL,
  confirmed_at INTEGER,
  outcome TEXT,
  UNIQUE(client_order_id)
);
CREATE INDEX idx_journal_inflight ON order_journal(submitted_at) WHERE in_flight = 1;

CREATE TABLE decision_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tick_timestamp INTEGER NOT NULL,
  instance_id TEXT NOT NULL,
  con_id INTEGER NOT NULL,
  config_version_id INTEGER,
  outcome TEXT NOT NULL,
  reason TEXT,
  signal_id TEXT,
  target_position REAL,
  rule_verdicts TEXT,
  risk_check_values TEXT,
  stage_timings_us TEXT,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (instance_id) REFERENCES strategy_instances(id),
  FOREIGN KEY (signal_id) REFERENCES signals(id)
);
CREATE INDEX idx_decision_tick ON decision_log(tick_timestamp DESC);
CREATE INDEX idx_decision_instance ON decision_log(instance_id, tick_timestamp DESC);

CREATE TABLE rule_evaluations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  decision_log_id INTEGER NOT NULL,
  rule_id TEXT NOT NULL,
  rule_version TEXT NOT NULL,
  passed INTEGER NOT NULL,
  reason TEXT,
  detail TEXT,
  duration_us INTEGER,
  FOREIGN KEY (decision_log_id) REFERENCES decision_log(id)
);

CREATE TABLE events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL,
  source TEXT NOT NULL,
  detail TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_events_type ON events(type, created_at DESC);

CREATE TABLE reconciliations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at INTEGER NOT NULL,
  completed_at INTEGER,
  positions_checked INTEGER,
  orders_checked INTEGER,
  breaks_found INTEGER NOT NULL DEFAULT 0,
  outcome TEXT NOT NULL,
  detail TEXT
);

CREATE TABLE reconciliation_breaks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL,
  symbol TEXT,
  detected_at INTEGER NOT NULL,
  first_detected_at INTEGER NOT NULL,
  cycle_count INTEGER NOT NULL DEFAULT 1,
  broker_value TEXT NOT NULL,
  local_value TEXT NOT NULL,
  envelope_min INTEGER,
  envelope_max INTEGER,
  classification TEXT NOT NULL,
  matched_expectation_id INTEGER,
  resolved_at INTEGER,
  duration_ms INTEGER,
  resolution TEXT,
  FOREIGN KEY (matched_expectation_id) REFERENCES expected_position_changes(id),
  CHECK (classification IN ('timing','expected','genuine'))
);

CREATE TABLE expected_position_changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  symbol TEXT NOT NULL,
  con_id INTEGER NOT NULL,
  source TEXT NOT NULL,
  expected_quantity_delta INTEGER NOT NULL,
  expected_cash_delta_cents INTEGER,
  expected_at INTEGER NOT NULL,
  valid_from INTEGER NOT NULL,
  valid_until INTEGER NOT NULL,
  consumed_at INTEGER,
  consumed_by_reconciliation_id INTEGER,
  created_at INTEGER NOT NULL,
  CHECK (source IN ('fill','split','dividend','assignment','manual'))
);
CREATE INDEX idx_expected_unconsumed ON expected_position_changes(symbol) WHERE consumed_at IS NULL;

CREATE TABLE strategy_state (
  instance_id TEXT PRIMARY KEY,
  state TEXT NOT NULL,
  state_version INTEGER NOT NULL DEFAULT 1,
  last_evaluation_at INTEGER,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (instance_id) REFERENCES strategy_instances(id)
);

CREATE TABLE instance_health (
  instance_id TEXT PRIMARY KEY,
  consecutive_errors INTEGER NOT NULL DEFAULT 0,
  circuit_state TEXT NOT NULL DEFAULT 'closed',
  last_error TEXT,
  last_signal_at INTEGER,
  signals_today INTEGER NOT NULL DEFAULT 0,
  vetoes_today INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY (instance_id) REFERENCES strategy_instances(id),
  CHECK (circuit_state IN ('closed','half_open','open'))
);

CREATE TABLE connection_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_type TEXT NOT NULL,
  detail TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_conn_events ON connection_events(created_at DESC);

CREATE TABLE ibkr_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code INTEGER NOT NULL,
  message TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE system_health (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  metric TEXT NOT NULL,
  value REAL NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_health_metric ON system_health(metric, created_at DESC);

CREATE TABLE account_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  net_liquidation_cents INTEGER NOT NULL,
  available_funds_cents INTEGER NOT NULL,
  buying_power_cents INTEGER NOT NULL,
  margin_used_cents INTEGER NOT NULL,
  unrealized_pnl_cents INTEGER NOT NULL,
  realized_pnl_cents INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE scheduled_tasks (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  schedule TEXT NOT NULL,
  last_run_at INTEGER,
  next_run_at INTEGER,
  catch_up_policy TEXT NOT NULL DEFAULT 'skip',
  failure_policy TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  CHECK (catch_up_policy IN ('skip','run_late','reduce_only'))
);

CREATE TABLE deferred_tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_type TEXT NOT NULL,
  payload TEXT NOT NULL,
  run_after INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  consumed_at INTEGER
);
CREATE INDEX idx_deferred_pending ON deferred_tasks(run_after) WHERE consumed_at IS NULL;

CREATE TABLE outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  channel TEXT NOT NULL,
  severity TEXT NOT NULL,
  message TEXT NOT NULL,
  alert_key TEXT,
  created_at INTEGER NOT NULL,
  sent_at INTEGER,
  delivered_at INTEGER,
  retry_count INTEGER NOT NULL DEFAULT 0,
  last_error TEXT
);
CREATE INDEX idx_outbox_pending ON outbox(created_at) WHERE sent_at IS NULL;

CREATE TABLE system_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE mode_causes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cause_key TEXT NOT NULL UNIQUE,
  mode TEXT NOT NULL,
  source_module TEXT NOT NULL,
  detail TEXT,
  clear_condition TEXT NOT NULL,
  raised_at INTEGER NOT NULL,
  cleared_at INTEGER,
  cleared_by TEXT,
  clear_reason TEXT,
  CHECK (mode IN ('reduce_only','wind_down'))
);
CREATE INDEX idx_halt_active ON mode_causes(raised_at) WHERE cleared_at IS NULL;

CREATE TABLE tripwires (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  position_id TEXT NOT NULL,
  instance_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  type TEXT NOT NULL,
  enforced_by TEXT NOT NULL,
  params TEXT NOT NULL,
  broker_order_id TEXT,
  armed_at INTEGER NOT NULL,
  fired_at INTEGER,
  fire_reason TEXT,
  disarmed_at INTEGER,
  CHECK (enforced_by IN ('broker','midas'))
);
CREATE INDEX idx_tripwires_active ON tripwires(position_id) WHERE fired_at IS NULL AND disarmed_at IS NULL;

CREATE TABLE rule_blocks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  signal_id TEXT,
  instance_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  direction TEXT,
  target_position REAL,
  price_at_block_cents INTEGER,
  bar_timestamp INTEGER,
  vetoing_rules TEXT NOT NULL,
  passing_rules TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE rule_health (
  rule_id TEXT PRIMARY KEY,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  circuit_state TEXT NOT NULL DEFAULT 'closed',
  last_error TEXT,
  last_veto_at INTEGER,
  vetoes_today INTEGER NOT NULL DEFAULT 0,
  vetoes_total INTEGER NOT NULL DEFAULT 0,
  CHECK (circuit_state IN ('closed','half_open','open'))
);

CREATE TABLE exposure_reservations (
  id TEXT PRIMARY KEY,
  instance_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  quantity INTEGER NOT NULL,
  notional_cents INTEGER NOT NULL,
  order_id TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  released_at INTEGER,
  release_reason TEXT,
  FOREIGN KEY (instance_id) REFERENCES strategy_instances(id)
);
CREATE INDEX idx_reservations_active ON exposure_reservations(symbol) WHERE released_at IS NULL;

CREATE TABLE market_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,
  type TEXT NOT NULL,
  name TEXT NOT NULL,
  event_time TEXT,
  impact TEXT,
  source TEXT NOT NULL,
  fetched_at INTEGER NOT NULL,
  UNIQUE(date, type)
);

CREATE TABLE calendar_fetches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL,
  attempted_at INTEGER NOT NULL,
  result TEXT NOT NULL,
  validation_outcome TEXT,
  records_returned INTEGER,
  consecutive_failures INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE calendar_discrepancies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,
  instrument TEXT,
  ibkr_value TEXT NOT NULL,
  other_value TEXT NOT NULL,
  other_source TEXT NOT NULL,
  resolution TEXT NOT NULL,
  logged_at INTEGER NOT NULL
);

CREATE TABLE notification_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  alert_key TEXT NOT NULL,
  severity TEXT NOT NULL,
  channel TEXT NOT NULL,
  sent_at INTEGER,
  delivered_at INTEGER,
  suppressed_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_notification_key ON notification_log(alert_key, created_at DESC);

CREATE TABLE backup_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  completed_at INTEGER,
  size_bytes INTEGER,
  result TEXT NOT NULL,
  verified INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE pipeline_metrics (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tick_timestamp INTEGER NOT NULL,
  instance_id TEXT,
  stage TEXT NOT NULL,
  duration_us INTEGER NOT NULL
);
CREATE INDEX idx_pipeline_tick ON pipeline_metrics(tick_timestamp DESC);

CREATE TABLE autonomy_metrics (
  date TEXT PRIMARY KEY,
  disconnects INTEGER NOT NULL DEFAULT 0,
  auto_recovered INTEGER NOT NULL DEFAULT 0,
  manual_interventions INTEGER NOT NULL DEFAULT 0,
  clean_restart_streak INTEGER NOT NULL DEFAULT 0,
  breaks_auto_classified INTEGER NOT NULL DEFAULT 0,
  breaks_escalated INTEGER NOT NULL DEFAULT 0
);


-- DOWN

DROP TABLE IF EXISTS autonomy_metrics;
DROP TABLE IF EXISTS pipeline_metrics;
DROP TABLE IF EXISTS backup_runs;
DROP TABLE IF EXISTS notification_log;
DROP TABLE IF EXISTS calendar_discrepancies;
DROP TABLE IF EXISTS calendar_fetches;
DROP TABLE IF EXISTS market_events;
DROP TABLE IF EXISTS exposure_reservations;
DROP TABLE IF EXISTS rule_health;
DROP TABLE IF EXISTS rule_blocks;
DROP TABLE IF EXISTS tripwires;
DROP TABLE IF EXISTS mode_causes;
DROP TABLE IF EXISTS system_state;
DROP TABLE IF EXISTS outbox;
DROP TABLE IF EXISTS deferred_tasks;
DROP TABLE IF EXISTS scheduled_tasks;
DROP TABLE IF EXISTS account_snapshots;
DROP TABLE IF EXISTS system_health;
DROP TABLE IF EXISTS ibkr_messages;
DROP TABLE IF EXISTS connection_events;
DROP TABLE IF EXISTS instance_health;
DROP TABLE IF EXISTS strategy_state;
DROP TABLE IF EXISTS expected_position_changes;
DROP TABLE IF EXISTS reconciliation_breaks;
DROP TABLE IF EXISTS reconciliations;
DROP TABLE IF EXISTS events;
DROP TABLE IF EXISTS rule_evaluations;
DROP TABLE IF EXISTS decision_log;
DROP TABLE IF EXISTS order_journal;
DROP TABLE IF EXISTS slippage;
DROP TABLE IF EXISTS position_history;
DROP TABLE IF EXISTS positions;
DROP TABLE IF EXISTS fills;
DROP TABLE IF EXISTS orders;
DROP TABLE IF EXISTS signals;
DROP TABLE IF EXISTS bars;
DROP TABLE IF EXISTS strategy_instances;
DROP TABLE IF EXISTS config_versions;
DROP TABLE IF EXISTS trading_calendar;
DROP TABLE IF EXISTS instruments;
