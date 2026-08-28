# MIDAS — Unblock: better-sqlite3 on Node 24

**For:** Claude Code
**Status:** Blocked in Phase 3. Resolvable in one command.

---

## The actual problem

The diagnosis is correct — `better-sqlite3` is failing to compile against Node 24's V8 headers with C++20 errors. But the cause is the **package version, not the Node version.**

`better-sqlite3` v11.x ships no prebuilt binary for Node 24. When `prebuild-install` finds no match, it falls back to `node-gyp rebuild`, which compiles from source against Node 24's V8 headers — and 11.x uses V8 APIs that were removed. That produces exactly the errors seen: `CopyablePersistentTraits is not a member of v8`, `#error "C++20 or later required."`

**Prebuilt Node 24 binaries were added in better-sqlite3 v12.0.0, and the V8 API incompatibilities were fixed in the 12.x branch.**

---

## The fix

```bash
npm install better-sqlite3@^12
```

That is the whole resolution. No compilation, no toolchain, no Node change.

### Verify it used a prebuilt binary

```bash
npm ls better-sqlite3
node -e "const db=require('better-sqlite3')(':memory:'); \
  db.pragma('journal_mode = WAL'); \
  console.log('ok', db.prepare('select sqlite_version() v').get());"
```

If the install log shows `node-gyp rebuild` rather than `prebuild-install`, it compiled. That works but is slow and fragile — report it and we will look at the platform triple.

---

## Reject the three proposed options

| Option | Verdict |
|---|---|
| **Downgrade to Node 20 or 22** | **No.** Node 24 is Active LTS and the recommended target. Node 20 reached EOL in April 2026. Downgrading puts a system intended to run for years onto Maintenance LTS to work around a problem that is already fixed upstream. |
| **Use `sql.js` for testing** | **No, and this one is actively harmful.** See below. |
| **Wait for an update** | **Unnecessary.** The update shipped in v12.0.0. |

### Why `sql.js` would be worse than staying blocked

`sql.js` is SQLite compiled to WebAssembly, in-memory, with different behaviour from the native library in exactly the areas MIDAS depends on:

- **No WAL mode.** Phase 1.2 requires it and Litestream in Phase 3B.3 requires it.
- **No real file durability.** The Phase 1.7 exit criterion — *kill the process immediately after a write-through call returns and confirm the row is on disk* — cannot be tested against an in-memory WASM database. It would pass vacuously.
- **Different `PRAGMA` support.** `foreign_keys`, `journal_mode`, and `synchronous` behave differently or not at all.
- **Different index planning.** The Phase 1.2 criterion verifying partial indexes with `EXPLAIN QUERY PLAN` would be testing a different planner.

Testing against a different database engine than production runs produces green tests over a system that has never been exercised. **Never test the persistence layer against a substitute for the persistence layer.**

---

## While you are here: pin the Node version properly

Phase −1 requires "Node.js version confirmed and pinned." This incident is that decision arriving by accident. Make it deliberate.

**1. Record the target in `package.json`:**

```json
{
  "engines": {
    "node": ">=24.0.0 <25.0.0"
  },
  "dependencies": {
    "better-sqlite3": "^12.0.0"
  }
}
```

**2. Add `.nvmrc` at the repo root** with the exact version in use (`24.4.1` or whatever `node --version` reports). This is what makes a fresh clone reproducible.

**3. The VPS must run the same major version.** A native module built against one Node ABI will not load against another. Add to the Phase 3B deployment checklist:

```
- [ ] VPS Node major version matches .nvmrc
- [ ] After any Node upgrade, run `npm rebuild better-sqlite3` before starting MIDAS
```

That second line matters: native modules are tied to the ABI. An in-place Node upgrade without a rebuild produces `Module did not self-register` at runtime, which looks nothing like a version problem.

**4. Update the Phase −1 checklist retroactively** — tick "Node.js version confirmed and pinned" and record the version and the `better-sqlite3` version in the Phase −1 log.

---

## If `^12` still fails on this machine

Unlikely, but if `prebuild-install` finds no binary for the platform triple (Apple Silicon macOS, Node 24) and falls back to compiling:

```bash
xcode-select --install          # Xcode Command Line Tools, if absent
npm install better-sqlite3@^12 --build-from-source
```

Compilation against 12.x succeeds because the V8 API usage was fixed — it is only slower. If it still fails, report the full error rather than working around it. Do not substitute a different database.

---

## After the fix

1. Run the Phase 1 test battery. It should now execute. Report which criteria pass and which fail on their own merits rather than on the build.
2. Re-verify the Phase 1.2 criteria that could not run — `PRAGMA foreign_keys` active, partial indexes used per `EXPLAIN QUERY PLAN`, every CHECK constraint rejecting an invalid value, migrations running down cleanly.
3. Re-verify the Phase 1.7 durability test — kill the process immediately after a write-through call and confirm the row is on disk.
4. Note in the Phase 1 log under **Deviations** that the tests were written before they could be executed, and which ones failed on first real run.

That last point is worth being honest about. Tests written but never run are not passing tests — they are untested tests. Any exit criterion ticked on the strength of code that had never executed should be unticked and re-verified.
