# MIDAS

**M**arket **I**ntelligent **D**ecision and **A**ction **S**ystem

A single-process algorithmic trading system connecting to Interactive Brokers. Plain JavaScript, SQLite, one process.

## Status (2026-12-21)

MIDAS connects to IB Gateway, streams bars, and runs one strategy instance
per process through the seven-stage pipeline to real IBKR order calls,
**paper accounts only**. The Control strategy (a seeded random open/close
test harness) is the first instance meant to trade.

- Orders are blocked by default (`MIDAS_NO_TRADE=true`). Setting it to
  `false` is only accepted when every enabled account passes the paper-only
  guard (DU account id, paper port, IBKR confirms only paper accounts).
- The live account is disabled in `config/accounts.yaml`.
- The order path, Control strategy, kill switch and end-of-day flatten are
  tested against a mock IB Gateway (`test/phase-overnight/`). They have
  **not yet run against IBKR**: `docs/GATEWAY_CHECKLIST.md` is the next step.
- Not wired yet: Telegram alerts, reconciliation against IBKR, holiday and
  early-close calendar, more than one strategy instance per process.

Plans: `docs/MODULE_HOOKUP.md` (hookup), `docs/CONTROL_PLAN_V2.md` and
`docs/CONTROL_STRATEGY_GAPS.md` (Control strategy).

## Quick Start

```bash
# Install dependencies
npm install

# Copy environment template
cp .env.example .env
# Edit .env with your settings

# Run every test file (each in its own process)
npm run test:all

# Start the application (orders blocked unless MIDAS_NO_TRADE=false)
npm start
```

First paper run against IB Gateway: follow `docs/GATEWAY_CHECKLIST.md`.

## Architecture

- **One process** - No queues, no workers, no Redis
- **SQLite** - Single database file, WAL mode
- **Plain JavaScript** - No TypeScript, no build step
- **Bootstrap 4 / SB Admin 2** - Dashboard UI

## Directory Structure

```
config/         # YAML configuration files (Phase 1+)
docs/           # Documentation and development plan
public/         # Static assets (CSS, JS, images)
routes/         # Express route handlers
views/          # EJS templates
```

## Development

The system is built in phases. Each phase has exit criteria that must pass before proceeding.

Current work is tracked in `docs/MODULE_HOOKUP.md` and `docs/CONTROL_PLAN_V2.md`; the original plan is `docs/V2PLAN2.0.md`.

## License

ISC
