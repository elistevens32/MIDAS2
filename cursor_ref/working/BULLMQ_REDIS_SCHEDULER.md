# MIDAS Jobs Scheduler - BullMQ & Redis Implementation

**Status:** ✅ WORKING (as of October 2, 2025)  
**Version:** 1.0 - Production Ready  
**Last Updated:** October 2, 2025

---

## Table of Contents

1. [Overview](#overview)
2. [Architecture](#architecture)
3. [System Components](#system-components)
4. [Configuration](#configuration)
5. [Job Scheduling Flow](#job-scheduling-flow)
6. [Phase Implementations](#phase-implementations)
7. [Key Files Reference](#key-files-reference)
8. [Provider Scripts Structure](#provider-scripts-structure)
9. [Workers Implementation](#workers-implementation)
10. [UI Integration](#ui-integration)
11. [Common Patterns](#common-patterns)
12. [Troubleshooting](#troubleshooting)
13. [Testing Procedures](#testing-procedures)

---

## Overview

### What This System Does

The MIDAS Jobs Scheduler is a production-ready job scheduling and execution system built on BullMQ and Redis. It:

- **Schedules recurring jobs** using cron expressions (EST timezone)
- **Executes jobs** at appointed times via workers
- **Manages 14 scheduled jobs** across 5 different queues
- **Provides UI** for monitoring and manual scheduling via Jobs Monitor page
- **Auto-recovers** from failures with built-in resilience
- **Prevents duplicates** with clean job update logic

### Key Technologies

- **BullMQ**: Advanced Node.js queue library for job scheduling and processing
- **Redis**: In-memory data store for job persistence and queue management
- **Node.js**: Runtime environment
- **Express**: Web framework for API endpoints
- **Moment-timezone**: Timezone handling (all times in EST)
- **Cron-parser**: Cron expression validation and parsing

---

## Architecture

### High-Level Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                     MIDAS Application                        │
│                         (app.js)                             │
└───────────────────┬─────────────────────────────────────────┘
                    │
                    │ initializes
                    ▼
┌─────────────────────────────────────────────────────────────┐
│                  Cron Scheduler Coordinator                  │
│                    (jobs/schedulers.js)                      │
│  - Loads provider scripts                                    │
│  - Validates job configurations                              │
│  - Creates repeatable jobs in BullMQ                         │
│  - Manages worker initialization                             │
│  - Handles auto-recovery                                     │
└───────────────────┬─────────────────────────────────────────┘
                    │
                    │ creates repeatable jobs
                    ▼
┌─────────────────────────────────────────────────────────────┐
│                    BullMQ Queues (Redis)                     │
│  ┌──────────────┬──────────────┬──────────────┬─────────┐  │
│  │ basic-queue  │ data-ingest  │ calculation  │ email   │  │
│  │              │    -queue    │   -queue     │ -queue  │  │
│  └──────────────┴──────────────┴──────────────┴─────────┘  │
│                      health-check-queue                      │
└───────────────────┬─────────────────────────────────────────┘
                    │
                    │ jobs picked up by
                    ▼
┌─────────────────────────────────────────────────────────────┐
│                       BullMQ Workers                         │
│                     (jobs/workers.js)                        │
│  - basicWorker (concurrency: 5)                             │
│  - dataIngestionWorker (concurrency: 3)                     │
│  - calculationWorker (concurrency: 2)                       │
│  - emailWorker (concurrency: 5)                             │
│  - healthCheckWorker (concurrency: 10)                      │
└───────────────────┬─────────────────────────────────────────┘
                    │
                    │ executes
                    ▼
┌─────────────────────────────────────────────────────────────┐
│                      Job Logic Execution                     │
│  - Provider scripts (spawn as child processes)              │
│  - Direct worker processing functions                        │
│  - Database operations                                       │
│  - API calls                                                 │
└─────────────────────────────────────────────────────────────┘
```

### Data Flow

```
User/System → Scheduler → BullMQ/Redis → Worker → Job Execution → Result
```

1. **Scheduling**: Jobs configured with cron expressions
2. **Storage**: BullMQ stores repeatable jobs in Redis
3. **Trigger**: At scheduled time, BullMQ creates job instance
4. **Pickup**: Worker picks up job from queue
5. **Execute**: Worker runs job logic
6. **Complete**: Result stored, job cleaned up

---

## System Components

### 1. Scheduler (jobs/schedulers.js)

**Class:** `CronScheduler extends BaseScheduler`

**Responsibilities:**
- Initialize all scheduled jobs on app startup
- Validate provider scripts before loading
- Create repeatable jobs in BullMQ
- Manage workers lifecycle
- Handle job updates
- Clean up duplicate jobs
- Provide scheduler status

**Key Methods:**
- `initialize()`: Main initialization method
- `initializeAllProviderScripts()`: Load and schedule provider scripts
- `initializeWorkers()`: Start all workers
- `validateProviderScript()`: Validate job configuration
- `updateScheduledJob()`: Update job schedule (clean removal + re-add)
- `cleanupDuplicateJobs()`: Remove duplicate repeatable jobs
- `getQueueByName()`: Map queue name string to queue instance

### 2. Base Scheduler (jobs/providers/base-scheduler.js)

**Class:** `BaseScheduler`

**Responsibilities:**
- Common scheduling functionality
- Job CRUD operations
- Status reporting

**Key Methods:**
- `scheduleJob()`: Create a single repeatable job
- `removeScheduledJob()`: Remove a job
- `updateScheduledJob()`: Update job configuration
- `getStatus()`: Get scheduler status
- `getQueueByName()`: Queue lookup by name

### 3. Queues (jobs/queues.js)

**5 BullMQ Queues:**
```javascript
- basicQueue: 'basic-queue'
- dataIngestionQueue: 'data-ingestion-queue'
- calculationQueue: 'calculation-queue'
- emailQueue: 'email-queue'
- healthCheckQueue: 'health-check-queue'
```

**Configuration:**
- Redis connection from `config/redisConfig.js`
- `maxRetriesPerRequest: null` (CRITICAL for BullMQ)
- All operations use EST timezone

### 4. Workers (jobs/workers.js)

**5 BullMQ Workers:**

| Worker | Queue | Concurrency | Rate Limit |
|--------|-------|-------------|------------|
| basicWorker | basic-queue | 5 | None |
| dataIngestionWorker | data-ingestion-queue | 3 | 10/sec |
| calculationWorker | calculation-queue | 2 | None |
| emailWorker | email-queue | 5 | None |
| healthCheckWorker | health-check-queue | 10 | None |

**Worker Pattern:**
```javascript
const workerName = new Worker('queue-name', async (job) => {
  console.log(`Processing job ${job.id}`);
  // Job logic here
  return result;
}, {
  connection: redis,
  concurrency: N
});
```

### 5. Provider Scripts

**Location:** `jobs/providers/[category]/[scriptName].js`

**Structure:**
```javascript
// Standard provider script structure
const jobConfig = {
  name: 'job-id',
  description: 'Job Description',
  queue: 'queue-name',  // String, not object
  cron: '0 5 * * 1-5',  // Cron expression
  data: {
    type: 'job-type',
    script: 'scriptName.js'
  },
  options: {
    priority: 1,
    attempts: 3,
    backoff: {
      type: 'exponential',
      delay: 2000
    },
    removeOnComplete: {
      age: 86400,
      count: 1000
    },
    removeOnFail: {
      age: 604800,
      count: 500
    }
  }
};

async function main() {
  // Job logic here
}

// Guard to prevent auto-execution on import
if (require.main === module) {
  main().catch(console.error);
}

module.exports = { jobConfig, main };
```

---

## Configuration

### Redis Configuration (config/redisConfig.js)

**CRITICAL SETTING:**
```javascript
const redisConfig = {
  host: process.env.REDIS_HOST || '127.0.0.1',
  port: process.env.REDIS_PORT || 6379,
  maxRetriesPerRequest: null,  // REQUIRED FOR BULLMQ
  enableReadyCheck: false,
  retryStrategy(times) {
    const delay = Math.min(times * 50, 2000);
    return delay;
  }
};
```

**Why `maxRetriesPerRequest: null` is Critical:**
- BullMQ requires this setting for proper operation
- Without it, Redis will timeout on long-running operations
- This allows workers to hold connections during job processing

### Environment Variables

```bash
# Redis
REDIS_HOST=127.0.0.1
REDIS_PORT=6379

# Node Environment
NODE_ENV=development  # or production

# Timezone (all operations)
TZ=America/New_York
```

---

## Job Scheduling Flow

### 1. Initialization Flow (App Startup)

```
app.js startup
    ↓
initializeAllServices()
    ↓
Initialize Cron Scheduler
    ↓
Step 1: Schedule data ingestion jobs
    ↓
Step 2A: Clean up duplicate jobs
    ↓
Step 2B: Initialize provider scripts
    ↓
Step 3: Start workers
    ↓
Step 4: List scheduled jobs
    ↓
Health checks
    ↓
Start auto-recovery monitor (every 5 min)
    ↓
Server listen on port 3000
```

### 2. Job Execution Flow

```
Scheduled time arrives
    ↓
BullMQ creates job instance
    ↓
Worker picks up job
    ↓
Job type = 'polygon-historical'?
    ↓ Yes
Spawn provider script as child process
    ↓
Script executes main()
    ↓
Script may create additional jobs
    ↓ No (other types)
Execute worker processing function
    ↓
Job completes
    ↓
Result stored/logged
    ↓
Job cleaned up (if configured)
```

### 3. Manual Schedule Update Flow (UI)

```
User opens Jobs Monitor
    ↓
Click "Edit" on Next Run
    ↓
Modal opens with current schedule
    ↓
User enters new time (24-hour format)
    ↓
Click "Save Changes"
    ↓
Frontend: saveScheduledJob()
    ↓
POST /api/dashboard/update-scheduled-job
    ↓
Backend: Parse time as EST
    ↓
Generate cron expression
    ↓
Call cronScheduler.updateScheduledJob()
    ↓
Phase 4 Logic:
  1. Find old repeatable job(s)
  2. Remove ALL old jobs
  3. Verify removal
  4. Add new job
  5. Verify addition
    ↓
Return success
    ↓
Frontend: Refresh job list
    ↓
UI shows updated "Next Run"
```

---

## Phase Implementations

### Phase 1: Scheduler Initialization & Strict Error Handling

**Status:** ✅ Complete

**Implementation:**
- Fixed `app.js` startup sequence
- Declared `cronScheduler` at module level for proper scope
- Added strict error handling (app exits on critical failures)
- Enhanced logging for initialization steps
- Startup health checks validate scheduler state

**Key Changes:**
- `app.js`: Module-level `cronScheduler` variable
- `app.js`: Enhanced `initializeAllServices()` with validation
- `app.js`: Health checks verify scheduler and jobs

**Files Modified:**
- `app.js`

### Phase 2: Start Workers from Scheduler

**Status:** ✅ Complete

**Implementation:**
- Integrated existing workers into scheduler
- Added `initializeWorkers()` method to CronScheduler
- Workers start automatically during scheduler initialization
- All 5 workers verified running before app continues
- Shutdown method enhanced to close workers gracefully

**Key Changes:**
- `jobs/schedulers.js`: Added `initializeWorkers()` method
- `jobs/schedulers.js`: Workers stored in `this.workers`
- `jobs/schedulers.js`: Enhanced `shutdown()` to close workers

**Files Modified:**
- `jobs/schedulers.js`

### Phase 3: Auto-Recovery with Fallback

**Status:** ✅ Complete

**Implementation:**
- Added `attemptSchedulerRecovery()` function
- Periodic health check (every 5 minutes)
- Maximum 3 recovery attempts before disabling
- API endpoint for scheduler status
- Frontend monitoring and warning banner
- UI buttons disabled when scheduler unavailable

**Key Changes:**
- `app.js`: Recovery function and periodic monitor
- `routes/dashboard.js`: `/api/dashboard/scheduler-status` endpoint
- `public/js/jobs-monitor.js`: Status checking (every 30 seconds)
- `views/pages/jobs-monitor.ejs`: Warning banner element

**Files Modified:**
- `app.js`
- `routes/dashboard.js`
- `public/js/jobs-monitor.js`
- `views/pages/jobs-monitor.ejs`

### Phase 4: Clean Job Updates (Remove Old, Add New)

**Status:** ✅ Complete

**Implementation:**
- Enhanced `updateScheduledJob()` with detailed logging
- Find ALL repeatable jobs with matching ID
- Remove old jobs using `removeRepeatableByKey()`
- Validate removal before adding new job
- Verify new job exists after creation
- Cleanup duplicate jobs during initialization
- Added `getQueueByName()` to BaseScheduler

**Key Changes:**
- `jobs/providers/base-scheduler.js`: Enhanced `updateScheduledJob()`
- `jobs/providers/base-scheduler.js`: Added `getQueueByName()` method
- `jobs/schedulers.js`: Added `cleanupDuplicateJobs()` method
- `jobs/schedulers.js`: Cleanup runs during initialization (Step 2A)

**Files Modified:**
- `jobs/providers/base-scheduler.js`
- `jobs/schedulers.js`

---

## Key Files Reference

### Core Scheduler Files

| File | Purpose | Key Exports |
|------|---------|-------------|
| `jobs/schedulers.js` | Main scheduler coordinator | `cronScheduler`, `CronScheduler` |
| `jobs/providers/base-scheduler.js` | Base scheduler class | `BaseScheduler` |
| `jobs/queues.js` | BullMQ queue instances | All 5 queues |
| `jobs/workers.js` | Worker definitions | All 5 workers |

### Configuration Files

| File | Purpose | Key Settings |
|------|---------|--------------|
| `config/redisConfig.js` | Redis connection | `maxRetriesPerRequest: null` |
| `config/dbConfig.js` | PostgreSQL connection | Pool configuration |
| `.env` | Environment variables | REDIS_HOST, NODE_ENV |

### API Routes

| File | Purpose | Endpoints |
|------|---------|-----------|
| `routes/dashboard.js` | Jobs API | `/api/dashboard/scheduled-jobs`<br>`/api/dashboard/update-scheduled-job`<br>`/api/dashboard/scheduler-status` |

### Frontend Files

| File | Purpose | Key Functions |
|------|---------|---------------|
| `public/js/jobs-monitor.js` | Jobs Monitor UI logic | `saveScheduledJob()`<br>`openEditModal()`<br>`checkSchedulerStatus()` |
| `views/pages/jobs-monitor.ejs` | Jobs Monitor page | Edit modal, scheduler warning banner |

### Provider Scripts Location

```
jobs/providers/
├── data-ingestion/
│   ├── dailyMarketDataIngestion.js
│   ├── hourlyMarketUpdates.js
│   └── polygonFetchDailyHistoricalData.js
├── calculations/
│   ├── dailyQualityScores.js
│   ├── hourlyTechnicalIndicators.js
│   └── weeklyPortfolioAnalysis.js
├── health-checks/
│   ├── systemHealthCheck.js
│   ├── databaseHealthCheck.js
│   └── redisHealthCheck.js
└── maintenance/
    ├── dailyLogCleanup.js
    ├── weeklyDbMaintenance.js
    └── monthlyReports.js
```

---

## Provider Scripts Structure

### Standard Provider Script Template

```javascript
#!/usr/bin/env node

/**
 * [Script Name]
 * [Description]
 */

require('dotenv').config();
const moment = require('moment-timezone');
const pool = require('../../../config/dbConfig');
const { queueName } = require('../../queues'); // If needed

/**
 * Job Configuration
 */
const jobConfig = {
  name: 'job-unique-id',
  description: 'Human Readable Description',
  queue: 'queue-name',  // String: 'basic-queue', 'data-ingestion-queue', etc.
  cron: '0 5 * * 1-5',  // Cron expression (EST)
  data: {
    type: 'job-type',
    script: 'scriptFileName.js',
    frequency: 'daily'
  },
  options: {
    priority: 1,
    attempts: 3,
    backoff: {
      type: 'exponential',
      delay: 2000
    },
    removeOnComplete: {
      age: 86400,  // 24 hours
      count: 1000
    },
    removeOnFail: {
      age: 604800,  // 7 days
      count: 500
    }
  }
};

/**
 * Main function
 */
const main = async () => {
  console.log('🚀 Script started:', new Date().toLocaleString());
  
  try {
    // Job logic here
    
    console.log('✅ Script completed successfully');
  } catch (error) {
    console.error('❌ Script failed:', error);
    throw error;
  }
};

// Graceful shutdown
process.on('SIGINT', async () => {
  console.log('\n🛑 Shutting down gracefully...');
  process.exit(0);
});

// Only run if executed directly
if (require.main === module) {
  main().catch(console.error);
}

// Export for scheduler
module.exports = {
  jobConfig,
  main
};
```

### Job Configuration Fields

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `name` | string | ✅ | Unique job identifier |
| `description` | string | ✅ | Human-readable description |
| `queue` | string | ✅ | Queue name (e.g., 'data-ingestion-queue') |
| `cron` | string | ✅ | Cron expression (EST timezone) |
| `data` | object | ✅ | Job payload/metadata |
| `options` | object | ✅ | BullMQ job options |

### Validation Rules

The scheduler validates provider scripts on startup:

1. ✅ File must exist
2. ✅ Must export `jobConfig`
3. ✅ All required fields present
4. ✅ `queue` must be a string (not object)
5. ✅ `queue` name must match valid queue names
6. ✅ `cron` must be valid cron expression
7. ✅ Cron expression parsed successfully with `cron-parser`

---

## Workers Implementation

### Worker Processing Pattern

```javascript
const workerName = new Worker('queue-name', async (job) => {
  console.log(`Processing ${job.name} job ${job.id}`);
  
  try {
    // Update progress
    await job.updateProgress(10);
    
    // Main processing logic
    const result = await processJobFunction(job.data);
    
    await job.updateProgress(100);
    
    return result;
  } catch (error) {
    // Error handling
    await errorHandler.handleJobFailure(job, error, {
      worker: 'worker-name',
      step: 'processing'
    });
    throw error; // Re-throw for retry
  }
}, {
  connection: redis,
  concurrency: N,
  limiter: {  // Optional rate limiting
    max: 10,
    duration: 1000
  }
});

// Event listeners
workerName.on('completed', (job, result) => {
  console.log(`Job ${job.id} completed`);
});

workerName.on('failed', (job, error) => {
  console.error(`Job ${job.id} failed:`, error.message);
});
```

### Job Type Routing in Workers

Workers route jobs based on `data.type`:

```javascript
async function processDataIngestion(data) {
  // Handle different job types
  if (data.type === 'daily' && data.ticker) {
    return await processPolygonDailyData(data);
  }
  
  if (data.type === 'polygon-historical') {
    return await processPolygonHistoricalScheduledJob(data);
  }
  
  // Default processing
  return { processed: true, data };
}
```

### Spawning Provider Scripts

For jobs that need to run provider scripts:

```javascript
async function processPolygonHistoricalScheduledJob(data) {
  const { spawn } = require('child_process');
  const scriptPath = 'jobs/providers/data-ingestion/polygonFetchDailyHistoricalData.js';
  
  return new Promise((resolve, reject) => {
    const child = spawn('node', [scriptPath], {
      cwd: process.cwd(),
      stdio: ['inherit', 'pipe', 'pipe']
    });
    
    let stdout = '';
    let stderr = '';
    
    child.stdout.on('data', (data) => {
      stdout += data.toString();
    });
    
    child.stderr.on('data', (data) => {
      stderr += data.toString();
    });
    
    child.on('close', (code) => {
      if (code === 0) {
        resolve({ processed: true, exitCode: code });
      } else {
        reject(new Error(`Script failed: ${stderr}`));
      }
    });
  });
}
```

---

## UI Integration

### Jobs Monitor Page

**Location:** `/jobs-monitor` (requires authentication)

**Features:**
- View all 14 scheduled jobs
- See next run time (EST)
- Edit job schedule via modal
- Real-time scheduler status
- Warning banner when scheduler unavailable

### Edit Modal (Next Run)

**UI Elements:**
- Job name (read-only)
- Hours input (number: 0-23)
- Minutes input (number: 0-59)
- 24-hour military time format
- Save button

**Frontend Logic (jobs-monitor.js):**

```javascript
async function saveScheduledJob() {
  const jobId = currentEditingJob;
  const hours = document.getElementById('editNewTimeHours').value;
  const minutes = document.getElementById('editNewTimeMinutes').value;
  
  // Validate inputs
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) {
    alert('Invalid time');
    return;
  }
  
  // Build EST datetime string
  const now = new Date();
  const estTimeString = now.toLocaleString('en-US', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  });
  
  const [month, day, year] = estTimeString.split(/[\/,\s]+/);
  const newDateTime = `${year}-${month}-${day} ${hours}:${minutes}:00`;
  
  // Send to API
  const response = await fetch('/api/dashboard/update-scheduled-job', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jobId, newDateTime })
  });
  
  // Handle response
  if (result.success) {
    $('#editScheduledJobModal').modal('hide');
    location.reload();
  }
}
```

**Backend Logic (routes/dashboard.js):**

```javascript
router.put('/api/dashboard/update-scheduled-job', async (req, res) => {
  const { jobId, newDateTime } = req.body;
  
  // Parse as EST with explicit format
  const estTime = moment.tz(newDateTime, 'YYYY-MM-DD HH:mm:ss', 'America/New_York');
  
  // Extract hour and minute
  const hour = estTime.hour();
  const minute = estTime.minute();
  
  // Generate cron expression
  const cronExpression = `${minute} ${hour} * * *`;
  
  // Update job via scheduler
  const updateResult = await cronScheduler.updateScheduledJob(jobId, {
    cronExpression: cronExpression
  });
  
  res.json({ success: true, data: { jobId, cronExpression } });
});
```

### Scheduler Status Checking

Frontend checks scheduler status every 30 seconds:

```javascript
async function checkSchedulerStatus() {
  const response = await fetch('/api/dashboard/scheduler-status');
  const result = await response.json();
  
  if (!result.data.canEdit) {
    // Disable edit buttons
    document.querySelectorAll('button[onclick^="openEditModal"]').forEach(btn => {
      btn.disabled = true;
    });
    
    // Show warning banner
    showSchedulerWarning(result.data);
  } else {
    // Enable buttons, hide warning
    hideSchedulerWarning();
  }
}
```

---

## Common Patterns

### Pattern 1: Timezone Handling (Always EST)

```javascript
// ✅ CORRECT: Parse as EST
const estTime = moment.tz(dateTimeString, 'YYYY-MM-DD HH:mm:ss', 'America/New_York');

// ❌ WRONG: UTC then convert
const utcTime = moment.utc(dateTimeString).tz('America/New_York');
```

### Pattern 2: Queue Reference (String, Not Object)

```javascript
// ✅ CORRECT: String-based queue name
const jobConfig = {
  queue: 'data-ingestion-queue'
};

// ❌ WRONG: Queue object
const jobConfig = {
  queue: dataIngestionQueue
};
```

### Pattern 3: Job Configuration (BullMQ Best Practices)

```javascript
const jobOptions = {
  repeat: {
    cron: cronExpression,
    tz: 'America/New_York',
    limit: 100
  },
  jobId: name,  // Prevents duplicates
  priority: 1,
  attempts: 3,
  backoff: {
    type: 'exponential',
    delay: 2000
  },
  removeOnComplete: {
    age: 86400,
    count: 1000
  },
  removeOnFail: {
    age: 604800,
    count: 500
  }
};
```

### Pattern 4: Clean Job Update (Phase 4)

```javascript
async updateScheduledJob(jobId, updates) {
  // 1. Get queue
  const queue = this.getQueueByName(scheduledJob.queue);
  
  // 2. Find ALL old repeatable jobs
  const repeatableJobs = await queue.getRepeatableJobs();
  const matchingJobs = repeatableJobs.filter(rj => rj.name === jobId);
  
  // 3. Remove ALL old jobs
  for (const oldJob of matchingJobs) {
    await queue.removeRepeatableByKey(oldJob.key);
  }
  
  // 4. Verify removal
  const afterRemoval = await queue.getRepeatableJobs();
  const stillExists = afterRemoval.filter(rj => rj.name === jobId);
  
  // 5. Add new job
  const newJob = await this.scheduleJob(jobId, ...newConfig);
  
  // 6. Verify addition
  const finalCheck = await queue.getRepeatableJobs();
  const newJobExists = finalCheck.find(rj => rj.name === jobId);
}
```

### Pattern 5: Provider Script Guard

```javascript
// Only run main() if executed directly (not when imported)
if (require.main === module) {
  main().catch(console.error);
}

// Export for scheduler to import and validate
module.exports = { jobConfig, main };
```

---

## Troubleshooting

### Issue: Jobs Not Executing

**Symptoms:**
- "Next Run" time passes but job doesn't execute
- No worker logs for the job

**Diagnosis:**
1. Check scheduler is initialized: `curl http://localhost:3000/api/dashboard/scheduler-status`
2. Check workers are running: `pm2 logs | grep "Running"`
3. Check job exists in BullMQ:
   ```javascript
   const { queueName } = require('./jobs/queues');
   const jobs = await queueName.getRepeatableJobs();
   console.log(jobs);
   ```

**Common Causes:**
- ❌ Scheduler not initialized (Phase 1 issue)
- ❌ Workers not started (Phase 2 issue)
- ❌ Job scheduled for tomorrow (scheduled time already passed today)
- ❌ Queue name mismatch

**Solutions:**
- Restart app: `pm2 restart all`
- Check logs: `pm2 logs --lines 200`
- Verify initialization logs show "✅ All workers started"

### Issue: Duplicate Jobs

**Symptoms:**
- Multiple instances of same job in BullMQ
- Jobs executing multiple times

**Diagnosis:**
```javascript
const { dataIngestionQueue } = require('./jobs/queues');
const repeatableJobs = await dataIngestionQueue.getRepeatableJobs();
const grouped = repeatableJobs.reduce((acc, job) => {
  acc[job.name] = (acc[job.name] || 0) + 1;
  return acc;
}, {});
console.log('Duplicates:', Object.entries(grouped).filter(([k,v]) => v > 1));
```

**Solutions:**
- Phase 4 cleanup runs automatically on startup
- Manual cleanup: Call `cronScheduler.cleanupDuplicateJobs()`
- Restart scheduler to trigger cleanup

### Issue: "queue.add is not a function"

**Symptoms:**
- Job update fails with this error
- Provider script fails when creating jobs

**Diagnosis:**
Check if queue is imported and is an object:
```javascript
console.log(typeof dataIngestionQueue);  // Should be 'object'
console.log(typeof dataIngestionQueue.add);  // Should be 'function'
```

**Common Causes:**
- ❌ Queue not imported in provider script
- ❌ Queue name string used instead of queue object when calling `.add()`

**Solutions:**
- Add import: `const { dataIngestionQueue } = require('../../queues');`
- Use queue object, not string, for `.add()` calls

### Issue: Time Conversion Problems

**Symptoms:**
- Saved time doesn't match displayed time
- Job scheduled for wrong hour

**Diagnosis:**
Check logs for datetime parsing:
```
Received datetime string (EST): 2025-10-02 08:26:00
Parsed with moment.tz as EST: 2025-10-02 08:26:00 EDT
Extracted hour: 8
Extracted minute: 26
Generated cron expression: 26 8 * * *
```

**Common Causes:**
- ❌ Parsing as UTC instead of EST
- ❌ Using `Date` object without timezone
- ❌ Not using explicit format in `moment.tz()`

**Solutions:**
- Always parse as EST: `moment.tz(dateTimeString, 'YYYY-MM-DD HH:mm:ss', 'America/New_York')`
- Never use `moment.utc()` for scheduling
- All times in system are EST (America/New_York)

### Issue: Redis Connection Errors

**Symptoms:**
- "ECONNREFUSED" errors
- "maxRetriesPerRequest" errors

**Diagnosis:**
```bash
# Check Redis is running
redis-cli ping  # Should return PONG

# Check config
cat config/redisConfig.js | grep maxRetriesPerRequest
```

**Common Causes:**
- ❌ Redis not running
- ❌ `maxRetriesPerRequest` not set to `null`
- ❌ Wrong Redis host/port

**Solutions:**
- Start Redis: `redis-server` or `brew services start redis`
- Verify config: `maxRetriesPerRequest: null` in redisConfig.js
- Check .env: `REDIS_HOST` and `REDIS_PORT`

---

## Testing Procedures

### Test 1: Verify Scheduler Initialization

```bash
# Restart app
pm2 restart all
sleep 5

# Check logs for initialization
pm2 logs --lines 200 --nostream | grep "✅"

# Expected output:
# ✅ Data ingestion jobs initialized
# ✅ Duplicate cleanup complete
# ✅ Provider scripts initialized
# ✅ All workers started
# ✅ Jobs: 14 jobs scheduled and ready
```

### Test 2: Verify Workers Running

```bash
pm2 logs --lines 100 --nostream | grep "Running"

# Expected output:
#    - basic-queue: ✅ Running
#    - data-ingestion-queue: ✅ Running
#    - calculation-queue: ✅ Running
#    - email-queue: ✅ Running
#    - health-check-queue: ✅ Running
```

### Test 3: Manual Job Scheduling (1 Minute Test)

```bash
# 1. Get current EST time
TZ=America/New_York date '+%H:%M'

# 2. Calculate time 1 minute in future
# If current time is 08:30, schedule for 08:31

# 3. Use API to schedule job
curl -X PUT http://localhost:3000/api/dashboard/update-scheduled-job \
  -H "Content-Type: application/json" \
  -d '{"jobId": "redis-health-check", "newDateTime": "2025-10-02 08:31:00"}'

# 4. Verify next run
curl -s http://localhost:3000/api/dashboard/scheduled-jobs | \
  jq '.data.scheduledJobs[] | select(.name == "redis-health-check") | {name, nextRun}'

# 5. Wait for scheduled time

# 6. Check execution logs
pm2 logs --lines 50 | grep "redis-health-check"

# Expected: "Processing health check job..."
```

### Test 4: Check for Duplicate Jobs

```javascript
// Run in node REPL or test script
const { dataIngestionQueue } = require('./jobs/queues');

(async () => {
  const jobs = await dataIngestionQueue.getRepeatableJobs();
  const counts = {};
  
  jobs.forEach(job => {
    counts[job.name] = (counts[job.name] || 0) + 1;
  });
  
  console.log('Job counts:', counts);
  
  // All should be 1
  const duplicates = Object.entries(counts).filter(([k,v]) => v > 1);
  
  if (duplicates.length > 0) {
    console.log('❌ Duplicates found:', duplicates);
  } else {
    console.log('✅ No duplicates');
  }
})();
```

### Test 5: Scheduler Status API

```bash
curl -s http://localhost:3000/api/dashboard/scheduler-status | jq '.'

# Expected output:
# {
#   "success": true,
#   "data": {
#     "available": true,
#     "initialized": true,
#     "recoveryAttempts": 0,
#     "autoRecoveryEnabled": true,
#     "canEdit": true,
#     "totalJobs": 14
#   }
# }
```

### Test 6: Verify No Time Conversion Issues

```javascript
// Test time parsing
const moment = require('moment-timezone');

const testTime = '2025-10-02 14:30:00';
const parsed = moment.tz(testTime, 'YYYY-MM-DD HH:mm:ss', 'America/New_York');

console.log('Input:', testTime);
console.log('Parsed hour:', parsed.hour());  // Should be 14
console.log('Parsed minute:', parsed.minute());  // Should be 30

// Generate cron
const cronExpression = `${parsed.minute()} ${parsed.hour()} * * *`;
console.log('Cron:', cronExpression);  // Should be "30 14 * * *"
```

---

## Current Scheduled Jobs (14 Total)

| Job Name | Queue | Schedule | Description |
|----------|-------|----------|-------------|
| daily-market-data-ingestion | data-ingestion | 0 6 * * 1-5 | Every weekday at 6:00 AM |
| hourly-market-updates | data-ingestion | 0 9-16 * * 1-5 | Every hour 9 AM-4 PM weekdays |
| polygon-daily-historical-data | data-ingestion | 0 5 * * 1-5 | Every weekday at 5:00 AM |
| weekly-data-cleanup | data-ingestion | 0 2 * * 0 | Every Sunday at 2:00 AM |
| daily-quality-scores | calculation | 0 7 * * 1-5 | Every weekday at 7:00 AM |
| hourly-technical-indicators | calculation | */30 9-16 * * 1-5 | Every 30 min 9 AM-4 PM weekdays |
| weekly-portfolio-analysis | calculation | 0 8 * * 6 | Every Saturday at 8:00 AM |
| system-health-check | health-check | */15 * * * * | Every 15 minutes |
| database-health-check | health-check | 0 * * * * | Every hour |
| redis-health-check | health-check | */5 * * * * | Every 5 minutes |
| daily-log-cleanup | basic | 0 1 * * * | Daily at 1:00 AM |
| weekly-db-maintenance | basic | 0 3 * * 0 | Every Sunday at 3:00 AM |
| monthly-reports | basic | 0 9 1 * * | 1st of month at 9:00 AM |
| email-notification | email | 0 9 * * 1-5 | Every weekday at 9:00 AM |

---

## System Requirements

### Software

- **Node.js**: v16+ (tested with v24.4.1)
- **Redis**: v6.0+
- **PostgreSQL**: v12+
- **PM2**: For process management

### NPM Packages

```json
{
  "bullmq": "^4.x",
  "ioredis": "^5.x",
  "moment-timezone": "^0.5.x",
  "cron-parser": "^4.x",
  "express": "^4.x"
}
```

### Environment

- **Timezone**: America/New_York (EST)
- **Node Environment**: development or production
- **Process Manager**: PM2

---

## Performance Considerations

### Worker Concurrency

Current settings optimized for:
- Health checks: High concurrency (10)
- Data ingestion: Lower concurrency (3) with rate limiting
- Calculations: Moderate concurrency (2)

### Job Cleanup

Automatic cleanup configured:
- Completed jobs: 24 hours or 1000 jobs
- Failed jobs: 7 days or 500 jobs

### Memory Management

- Provider scripts spawned as child processes
- Batch processing for large job creation (100 stocks per batch)
- Jobs removed from queue after completion

---

## Backup and Recovery

### Backup Jobs Configuration

All job configurations stored in provider scripts under `jobs/providers/`. These files should be:
- Version controlled (Git)
- Backed up regularly
- Tested before deployment

### Recovery Procedure

If scheduler fails:
1. Auto-recovery attempts 3 times (every 5 minutes)
2. If all fail, warning displayed to user
3. Manual restart: `pm2 restart all`
4. Check logs: `pm2 logs --lines 200`
5. Verify initialization: Check for "✅ All workers started"

### Redis Data Persistence

Configure Redis persistence if needed:
```bash
# redis.conf
save 900 1
save 300 10
save 60 10000
```

---

## Future Enhancements (Not Yet Implemented)

### Possible Improvements

1. **Job Priority Management**: UI for changing job priority
2. **Job History**: Store execution history in database
3. **Job Metrics**: Track success/failure rates
4. **Advanced Scheduling**: Support for more complex schedules
5. **Job Dependencies**: Chain jobs together
6. **Notification System**: Alert on job failures
7. **Job Templates**: Reusable job configurations

---

## Version History

### v1.0 (October 2, 2025) - Current

- ✅ Phase 1: Scheduler initialization with strict error handling
- ✅ Phase 2: Workers integration and startup
- ✅ Phase 3: Auto-recovery with fallback
- ✅ Phase 4: Clean job updates (remove old, add new)
- ✅ 14 scheduled jobs across 5 queues
- ✅ Jobs Monitor UI with manual scheduling
- ✅ Full EST timezone support
- ✅ Comprehensive logging and error handling

---

## Support and Maintenance

### Log Files

Monitor these logs for issues:
- `pm2 logs`: Application logs
- Redis logs: Check Redis server logs if connection issues
- Database logs: PostgreSQL logs for query issues

### Health Checks

The system performs automatic health checks:
- Scheduler status: Every 5 minutes (auto-recovery)
- Redis health: Every 5 minutes (scheduled job)
- Database health: Every hour (scheduled job)
- System health: Every 15 minutes (scheduled job)

### Monitoring Endpoints

- `/jobs-monitor`: Jobs Monitor page (requires auth)
- `/api/dashboard/scheduled-jobs`: Get all scheduled jobs
- `/api/dashboard/scheduler-status`: Get scheduler status

---

## Conclusion

This Jobs Scheduler implementation is **production-ready** and has been tested to:

✅ Schedule jobs reliably using cron expressions  
✅ Execute jobs at appointed times via workers  
✅ Handle manual scheduling through UI  
✅ Recover automatically from failures  
✅ Prevent duplicate jobs  
✅ Support 14 concurrent scheduled jobs  
✅ Operate entirely in EST timezone  
✅ Log comprehensively for debugging  

**Status:** ✅ WORKING - October 2, 2025

**Key Principle:** All times are EST. No timezone conversions. Queue names are strings. Workers are essential. Clean updates prevent duplicates.

---

**Document Version:** 1.0  
**Last Updated:** October 2, 2025  
**Maintained By:** MIDAS Development Team

