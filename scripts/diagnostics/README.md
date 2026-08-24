# Phase 1.1: Deep Investigation - Diagnostic Tools

This directory contains diagnostic tools and scripts for Phase 1.1: Deep Investigation of the MIDAS application process audit.

## Tools Overview

### 1. Active Jobs Checker
**File:** `check-active-jobs.js`  
**Purpose:** Lists all active jobs across all BullMQ queues to identify which jobs are currently being processed.

**Usage:**
```bash
node scripts/diagnostics/check-active-jobs.js
```

**Output:** Shows active jobs with their age, progress, and data to identify CPU-intensive jobs.

---

### 2. Code Analysis Tool
**File:** `code-analysis.js`  
**Purpose:** Analyzes codebase for potential issues:
- Unbounded loops
- Missing await statements
- Synchronous operations that could block

**Usage:**
```bash
# Analyze jobs directory
node scripts/diagnostics/code-analysis.js jobs/

# Analyze forecast directory
node scripts/diagnostics/code-analysis.js forecast/

# Analyze specific file
node scripts/diagnostics/code-analysis.js jobs/workers.js
```

**Output:** Lists potential code issues with file locations and line numbers.

---

### 3. Event Loop Monitoring Setup
**File:** `setup-event-loop-monitoring.js`  
**Purpose:** Creates an event loop monitoring module that can be integrated into workers.

**Usage:**
```bash
node scripts/diagnostics/setup-event-loop-monitoring.js
```

**After running:** Add to `jobs/start-workers.js`:
```javascript
require("../utils/eventLoopMonitor");
```

**Environment Variables:**
- `EVENT_LOOP_BLOCK_THRESHOLD_MS=50` (default: 50ms)
- `EVENT_LOOP_LOG_STACK=true` (enable stack traces)

---

### 4. Isolation Test
**File:** `isolation-test.js`  
**Purpose:** Tests worker restart behavior to see if high CPU issue migrates to another worker.

**Usage:**
```bash
node scripts/diagnostics/isolation-test.js midas-workers-3
```

**What it does:**
1. Checks CPU usage before restart
2. Checks active jobs before restart
3. Restarts the specified worker
4. Checks CPU usage after restart
5. Checks active jobs after restart

**Analysis:**
- If CPU moves to another worker → issue is job-specific
- If CPU stays with same worker → issue is process-specific

---

### 5. Dependency Installer
**File:** `install-dependencies.js`  
**Purpose:** Installs required npm packages for event loop monitoring and profiling.

**Usage:**
```bash
node scripts/diagnostics/install-dependencies.js
```

**Installs:**
- `blocked` - Event loop blocking detection
- `blocked-at` - Event loop blocking with stack traces
- `clinic` - Performance profiling tools

---

### 6. Profiling Helper
**File:** `profiling-helper.js`  
**Purpose:** Provides instructions and commands for profiling the application.

**Usage:**
```bash
node scripts/diagnostics/profiling-helper.js
```

**Shows:**
- Node.js Inspector setup
- Clinic.js tool usage
- Event loop monitoring setup
- PM2 monitoring commands
- Manual CPU sampling

---

### 7. Investigation Report Generator
**File:** `investigation-report.js`  
**Purpose:** Generates a comprehensive investigation report with findings.

**Usage:**
```bash
node scripts/diagnostics/investigation-report.js
```

**Output:** Creates `cursor_ref/PHASE_1_1_INVESTIGATION_REPORT.md`

---

## Investigation Workflow

### Step 1: Basic Investigation
```bash
# Check active jobs
node scripts/diagnostics/check-active-jobs.js

# Check worker logs
pm2 logs midas-workers-3 --lines 100

# Check CPU usage
ps aux | grep "node.*start-workers" | grep -v grep | sort -k3 -rn
```

### Step 2: Install Dependencies
```bash
node scripts/diagnostics/install-dependencies.js
```

### Step 3: Setup Event Loop Monitoring
```bash
node scripts/diagnostics/setup-event-loop-monitoring.js
# Then manually add to jobs/start-workers.js:
# require("../utils/eventLoopMonitor");
```

### Step 4: Code Analysis
```bash
node scripts/diagnostics/code-analysis.js jobs/
node scripts/diagnostics/code-analysis.js forecast/
```

### Step 5: Profiling
```bash
# Get profiling instructions
node scripts/diagnostics/profiling-helper.js

# Run clinic flame (recommended)
clinic flame -- node jobs/start-workers.js
```

### Step 6: Isolation Testing
```bash
node scripts/diagnostics/isolation-test.js midas-workers-3
```

### Step 7: Generate Report
```bash
node scripts/diagnostics/investigation-report.js
```

---

## Key Findings So Far

1. **8 Active forecast-update Jobs:** All stuck at 10% progress, running for 53-83 seconds
2. **Nested Loops in updateAllForecasts:** 
   - Outer loop: All instruments
   - Inner loop: All timeframes
   - Sequential processing with staggered delays
3. **31 Synchronous Operations:** Found in forecast/ directory (JSON.parse, fs operations)
4. **High CPU Process:** One worker consuming 100%+ CPU continuously

---

## Next Steps

1. Install dependencies and setup event loop monitoring
2. Run profiling to identify hot functions
3. Analyze forecast engine processing logic
4. Test worker isolation to confirm job-specific vs process-specific issue
5. Generate final investigation report

---

**Phase:** 1.1 - Deep Investigation  
**Status:** In Progress  
**Last Updated:** December 15, 2025
