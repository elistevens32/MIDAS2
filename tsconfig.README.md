# TypeScript Configuration

**Purpose:** TypeScript compiler configuration for MIDAS project

**Status:** ✅ Phase 1.4.1 Complete

## Configuration File

**File:** `tsconfig.json`

## Overview

This TypeScript configuration is set up to support:
- **Shared Module:** TypeScript files in `shared/` directory
- **Future Modules:** TypeScript files in `src/` directory (when modules are created)
- **Type Safety:** Strict mode enabled for maximum type safety
- **Module Resolution:** CommonJS for Node.js compatibility

## Key Configuration Options

### Compiler Options

- **target:** `ES2022` - Modern JavaScript features
- **module:** `commonjs` - Node.js CommonJS module system
- **outDir:** `./dist` - Compiled JavaScript output directory
- **rootDir:** `./` - Root directory for source files
- **strict:** `true` - Enable all strict type checking options
- **esModuleInterop:** `true` - Enable ES module interoperability
- **skipLibCheck:** `true` - Skip type checking of declaration files
- **declaration:** `true` - Generate `.d.ts` declaration files
- **declarationMap:** `true` - Generate source maps for declarations
- **sourceMap:** `true` - Generate source maps for debugging

### Path Aliases

- `@shared/*` → `./shared/*` - Alias for shared module imports

**Example:**
```typescript
// Instead of: import { Signal } from '../../shared/types/Signal';
import { Signal } from '@shared/types/Signal';
```

### Include/Exclude

**Include:**
- `shared/**/*` - All TypeScript files in shared module
- `src/**/*` - All TypeScript files in src directory (for future modules)

**Exclude:**
- `node_modules` - Dependencies
- `dist` - Compiled output
- `tests` - Test files
- `**/*.js` - JavaScript files (not TypeScript)
- `**/*.ejs` - EJS template files
- `public`, `views`, `cursor_ref`, `docs`, `backups`, `logs`, `raw-data` - Non-source directories

## Usage

### Compile TypeScript Files

```bash
# Compile all TypeScript files
npx tsc

# Compile and watch for changes
npx tsc --watch

# Type check without emitting files
npx tsc --noEmit
```

### Type Checking

```bash
# Check specific file
npx tsc --noEmit shared/types/Signal.ts

# Check all files
npx tsc --noEmit
```

## Integration with Existing Code

The configuration is designed to work alongside the existing JavaScript codebase:

- **Shared Module:** TypeScript files in `shared/` are compiled to JavaScript
- **Gradual Migration:** New modules can be written in TypeScript while existing JavaScript code continues to work
- **Type Safety:** TypeScript files provide type definitions for JavaScript consumers

## Future Module Development

When creating new modules (Alpha Miner, Signal Generator, Trade Manager, etc.), they can be placed in `src/` directory:

```
src/
├── alpha-miner/
│   └── *.ts
├── signal-gen/
│   └── *.ts
├── trade-manager/
│   └── *.ts
└── ...
```

These will automatically be included in the TypeScript compilation.

## Notes

- The `rootDir` is set to `./` (root) because TypeScript files exist in `shared/` at the root level
- Future modules can be created in `src/` directory and will be automatically included
- The configuration supports both TypeScript and JavaScript files in the same project
- Path aliases (`@shared/*`) make imports cleaner and easier to refactor

---

**Last Updated:** November 2025  
**Foundation Phase:** 1.4.1 Complete (TypeScript Configuration)

