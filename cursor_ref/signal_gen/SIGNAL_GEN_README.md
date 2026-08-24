# Signal Gen Documentation Index

**Last Updated:** December 2024  
**Version:** 1.0

## Documentation Overview

This directory contains comprehensive documentation for the Signal Generator (Signal Gen) system.

## Documentation Files

### 1. [Architecture Overview](./SIGNAL_GEN_ARCHITECTURE.md)

Complete architecture documentation covering:
- System overview and key principles
- Core components (Engine, Indicators, Strategies, TSN Filters, etc.)
- Data flow diagrams
- Signal generation process
- Database schema
- Configuration
- Monitoring

**Use this when:** You need to understand how Signal Gen works at a high level.

### 2. [Strategy Development Guide](./SIGNAL_GEN_STRATEGY_DEVELOPMENT.md)

Complete guide for developing new strategies:
- Creating a new strategy
- Base Strategy interface
- Required and optional methods
- Signal structure
- Using indicators
- Position state handling
- Regime filtering
- **EXPECTED_PARAMS format** (for Strategy Passport ingestion)
- Best practices
- Example strategies
- Common pitfalls

**Use this when:** You want to create a new trading strategy or understand how strategies work with Strategy Passport ingestion.

### 3. [API Documentation](./SIGNAL_GEN_API.md)

Complete API reference:
- REST API endpoints
- JavaScript API
- Signal object structure
- Error handling
- Rate limiting
- Authentication

**Use this when:** You need to integrate with Signal Gen programmatically or use the dashboard APIs.

### 4. [Troubleshooting Guide](./SIGNAL_GEN_TROUBLESHOOTING.md)

Comprehensive troubleshooting guide:
- Common issues and solutions
- No signals generated
- Signals inconsistent
- Performance issues
- Database errors
- Redis errors
- TSN filter issues
- Strategy issues
- Deployment issues
- Debugging tips

**Use this when:** You encounter issues or need to debug Signal Gen.

## Quick Start

### For Developers

1. **Understanding the System:** Start with [Architecture Overview](./SIGNAL_GEN_ARCHITECTURE.md)
2. **Creating Strategies:** Read [Strategy Development Guide](./SIGNAL_GEN_STRATEGY_DEVELOPMENT.md)
3. **API Integration:** Check [API Documentation](./SIGNAL_GEN_API.md)

### For Operators

1. **System Overview:** Read [Architecture Overview](./SIGNAL_GEN_ARCHITECTURE.md) sections on:
   - Data Flow
   - Signal Generation Process
   - TSN Filters
   - Database Tables

2. **Troubleshooting:** Use [Troubleshooting Guide](./SIGNAL_GEN_TROUBLESHOOTING.md) for common issues

3. **API Usage:** Reference [API Documentation](./SIGNAL_GEN_API.md) for dashboard endpoints

## Key Concepts

### Reproducibility

Signal Gen ensures **100% reproducible signals** identical to backtests by:
- Using pre-resampled data from `data_snapshots` table
- Using deterministic indicators from `technicalindicators` library
- Stateless strategy design
- No state leakage between instances

### TSN Filters

TSN (Thou Shalt Not) Filters are global market condition filters that run **BEFORE** strategy logic:
- ADX Filter - Blocks choppy markets
- Session Filter - Blocks opening/closing noise
- VIX Filter - Blocks extreme volatility
- Consecutive Loss Filter - Pauses after N losses
- ATR Spike Filter - Blocks volatility explosions

### Strategy System

Strategies extend `BaseStrategy` and implement `generateSignal()`:
- Stateless design
- Deterministic calculations
- Limit orders only (never market)
- Always include stop loss

### Data Flow

```
Data Snapshots → Bar Cache (Redis) → Signal Engine → TSN Filters → Strategy Logic → Signal Validation → Trade Signal Queue
```

## Strategy Passport Ingestion

Signal Gen supports importing strategies from external Python Alpha Miner applications via Strategy Passport JSON files.

### Workflow

1. **Python Alpha Miner** discovers winning strategies and exports Strategy Passport JSON
2. **MIDAS Ingestion** validates and imports the passport:
   - Validates JSON schema
   - Maps strategy to Signal Gen implementation file
   - Validates parameters against `EXPECTED_PARAMS`
   - Writes to `strategies` table
3. **Deployment Creation** (optional) - Creates `strategy_deployments` entry
4. **Signal Generation** - Signal Gen processes deployed strategy and generates signals

### Key Requirements

- **Strategy File Mapping:** Strategy Passport `strategy_id` must map to a file in `signal-gen/strategies/`
- **Parameter Validation:** Strategy must export `EXPECTED_PARAMS` static property
- **Data Availability:** Symbol/timeframe combination must exist in `data_snapshots` table

### Documentation

- **Ingestion Guide:** `docs/strategy-passport-ingestion.md`
- **Python to MIDAS Porting:** `docs/python-to-midas-porting.md`
- **Example Passport & Strategy:** `docs/templates/example-passport-and-strategy/`

## Related Documentation

- **Implementation Plan:** `cursor_ref/SIGNAL_GEN.md` - Complete implementation plan
- **Ensemble Guide:** `signal-gen/ENSEMBLE_DEPLOYMENT_GUIDE.md` - Ensemble deployment guide
- **Test Results:** `signal-gen/tests/PHASE10_*_SUMMARY.md` - Test summaries
- **Strategy Passport Ingestion:** `docs/strategy-passport-ingestion.md`

## Support

For issues or questions:
1. Check [Troubleshooting Guide](./SIGNAL_GEN_TROUBLESHOOTING.md)
2. Review test results in `signal-gen/tests/`
3. Check logs: `logs/midas-app.log`

## Version History

- **v1.0** (December 2024) - Initial documentation release

