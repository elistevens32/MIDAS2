# Trade Manager Risk Alerts

## Overview

Enhanced alert system for Trade Manager risk metrics. Provides specialized alert functions with:
- Standardized alert types and categories
- Alert correlation IDs for grouping related alerts
- Alert escalation logic (30-minute escalation for critical alerts)
- Automatic alert resolution when metrics return to normal
- Actionable alert messages with context

## Alert Types

### Portfolio Heat Alerts
- **Type**: `portfolio-heat-warning` / `portfolio-heat-critical`
- **Category**: `risk`
- **Severity**: `warning` (soft halt) / `critical` (hard halt)
- **Triggers**: When portfolio heat exceeds soft (2%) or hard (4%) halt thresholds

### Drawdown Alerts
- **Type**: `drawdown-warning` / `drawdown-critical`
- **Category**: `risk`
- **Severity**: `warning` (alert threshold) / `critical` (halt threshold)
- **Triggers**: When drawdown exceeds alert (2%) or halt (4%) thresholds

### Correlation Alerts
- **Type**: `correlation-exposure`
- **Category**: `risk`
- **Severity**: `warning`
- **Triggers**: When factor exposure exceeds 40% of portfolio risk

### Daily Loss Limit Alerts
- **Type**: `daily-loss-limit-warning` / `daily-loss-limit-critical`
- **Category**: `risk`
- **Severity**: `warning` (soft halt) / `critical` (hard halt)
- **Triggers**: When daily P&L exceeds volatility-scaled soft or hard halt limits

### Sector Exposure Alerts
- **Type**: `sector-exposure`
- **Category**: `risk`
- **Severity**: `warning`
- **Triggers**: When sector exposure exceeds max contracts limit

## Features

### Alert Correlation

Alerts are grouped by correlation ID using the format:
```
risk-monitor:{metric-type}:{YYYY-MM-DD}
```

This allows:
- Grouping related alerts by metric and date
- Resolving all alerts for a metric when it returns to normal
- Tracking alert history per metric type

### Alert Escalation

Critical alerts automatically escalate after 30 minutes:
- First alert: Normal severity (critical)
- After 30 minutes: Escalated alert with 🚨 prefix
- Escalation timestamp stored in Redis

### Automatic Resolution

When a risk metric returns to normal levels:
- All unresolved alerts for that metric are automatically resolved
- Resolution notes indicate the metric returned to normal
- Escalation timestamps are cleared

## Usage

### Sending Alerts

```javascript
const {
  sendPortfolioHeatAlert,
  sendDrawdownAlert,
  sendCorrelationAlert,
  sendDailyLossLimitAlert
} = require('./midas-trade-manager/alerts/riskAlerts');

// Portfolio heat alert
await sendPortfolioHeatAlert({
  portfolioHeat: 0.045, // 4.5%
  threshold: 0.04,      // 4% threshold
  action: 'HALT_ALL',
  dollarRisk: 50000,
  equity: 1000000
});

// Drawdown alert
await sendDrawdownAlert({
  drawdownPercent: 0.035, // 3.5%
  alertThreshold: 0.02,  // 2% alert
  haltThreshold: 0.04,   // 4% halt
  peakEquity: 1050000,
  currentEquity: 1015000,
  lookbackDays: 30
});

// Correlation alert
await sendCorrelationAlert({
  factorExposure: 0.45, // 45%
  factorType: 'momentum',
  threshold: 0.40,      // 40% max
  portfolioRisk: 50000
});

// Daily loss limit alert
await sendDailyLossLimitAlert({
  dailyPnL: -2500,
  maxDailyLoss: 2000,
  softHaltLimit: 1000,
  hardHaltLimit: 2000,
  equityATR: 1000,
  action: 'HARD_HALT'
});
```

### Resolving Alerts

```javascript
const { resolveMetricAlerts } = require('./midas-trade-manager/alerts/riskAlerts');

// Resolve all alerts for a metric type
const resolvedCount = await resolveMetricAlerts(
  'portfolio-heat',
  'system',
  'Portfolio heat returned to normal levels'
);
```

## Integration

The enhanced alert system is integrated into:
- **Risk Monitor Job** (`jobs/riskMonitor.js`) - Uses enhanced alerts for all risk metrics
- **Alert Manager** (`services/alerting/alert-manager.js`) - Stores alerts in database
- **Alert UI** - Displays alerts in Trade Hub dashboard

## Alert Flow

```
Risk Metric Check (riskMonitor.js)
    ↓
Threshold Exceeded?
    ↓ Yes
Check Alert Throttle (5 minutes)
    ↓
Send Alert (riskAlerts.js)
    ├─ Generate Correlation ID
    ├─ Check Escalation (30 minutes)
    ├─ Create Alert (alert-manager.js)
    └─ Store in Database
    ↓
Metric Returns to Normal?
    ↓ Yes
Resolve All Alerts (resolveMetricAlerts)
    ├─ Get Unresolved Alerts by Correlation ID
    ├─ Resolve All Alerts
    └─ Clear Escalation Timestamp
```

## Alert Context Data

All alerts include rich context data:

```javascript
{
  // Portfolio Heat
  portfolioHeat: 0.045,
  threshold: 0.04,
  action: 'HALT_ALL',
  dollarRisk: 50000,
  equity: 1000000,
  escalated: false,
  escalationMinutes: 30
  
  // Drawdown
  drawdownPercent: 0.035,
  alertThreshold: 0.02,
  haltThreshold: 0.04,
  peakEquity: 1050000,
  currentEquity: 1015000,
  lookbackDays: 30
  
  // Correlation
  factorExposure: 0.45,
  factorType: 'momentum',
  threshold: 0.40,
  portfolioRisk: 50000
  
  // Daily Loss Limit
  dailyPnL: -2500,
  maxDailyLoss: 2000,
  softHaltLimit: 1000,
  hardHaltLimit: 2000,
  equityATR: 1000,
  action: 'HARD_HALT'
}
```

## Testing

Test alert functions:

```javascript
const alerts = require('./midas-trade-manager/alerts/riskAlerts');

// Test portfolio heat alert
await alerts.sendPortfolioHeatAlert({
  portfolioHeat: 0.045,
  threshold: 0.04,
  action: 'HALT_ALL',
  dollarRisk: 50000,
  equity: 1000000
});
```

