# MIDAS

**M**arket **I**ntelligent **D**ecision and **A**ction **S**ystem

A single-process algorithmic trading system connecting to Interactive Brokers. Plain JavaScript, SQLite, one process.

## Status

**Phase 0 Complete** - Repository stripped and reorganized. System starts but does nothing.

See `docs/V2PLAN2.0.md` for the full development plan.

## Quick Start

```bash
# Install dependencies
npm install

# Copy environment template
cp .env.example .env
# Edit .env with your settings

# Start the application
npm start
```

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

Current phase artifacts are tracked in `docs/V2PLAN2.0.md`.

## License

ISC
