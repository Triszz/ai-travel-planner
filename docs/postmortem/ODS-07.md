# ODS-07 – Observability Integration Test Race Condition

**Incident ID:** ODS-07
**Date identified and resolved:** 2026-12-20
**Category:** Engineering / Test Reliability
**Affected area:** API observability integration tests
**Status:** Resolved; verification completed
**Fix commit:** `75d9786ce182a7dc845b44395c181ce6c76d71ba`

## 1. Incident Summary

ODS-07 was an intermittent failure in the observability storage integration tests when multiple spec files ran concurrently against the same database.

The test `ODS-07: a concurrent evaluator is skipped, not duplicated` verifies that when two `evaluateOnce` executions run concurrently, one execution acquires the lease and records an alert while the other skips with `skipped_locked`.

The failure was initially observed as:

- ODS-07: `expected [] to have a length of 1`.
- ODS-04: duplicate alert appends.

Investigation identified a test-isolation problem rather than a concurrency defect in the application.

## 2. Impact and Scope

The confirmed impact was limited to integration-test reliability.

Multiple test files shared a database and generated identical alert records because they used the same hardcoded evaluation instant. Cleanup performed by one test file could therefore delete records another file was still asserting against.

**Confirmed impact:**
- Parallel observability integration runs were unreliable.
- ODS-04 and ODS-07 could fail intermittently.
- The test results could depend on execution and cleanup timing.

**Impact not established:**
- No production outage was established.
- No customer-facing impact was established.
- The application's lease logic was not identified as the root cause.

This incident is classified as an engineering/test reliability incident, not a production service outage.

## 3. Detection

The issue was detected through parallel integration-test execution.

Before the fix, all five recorded parallel reproduction runs failed at:

`apps/api/test/observability/observability-storage.integration-spec.ts:337`

The failure pattern, including duplicate alert appends in ODS-04, prompted investigation into shared database state and test cleanup behavior.

A successful isolated or serial run was not considered sufficient evidence that the issue was resolved.

## 4. Timeline

| Date / stage | Event |
|---|---|
| Before 2026-12-20 | ODS-07 was recorded as an intermittent race in the observability integration suite. |
| 2026-12-20, before the fix | Five parallel runs failed (5/5). |
| Investigation | The team identified shared alert IDs and dedupe keys caused by a hardcoded evaluation instant. |
| 2026-12-20 | The test evaluation instant was offset per run. |
| After the fix | Six parallel runs passed (6/6). |
| Full integration verification | The disposable PostgreSQL integration suite passed: 15 files, 98 tests. |

The exact initial occurrence time and duration were not established by the available evidence.

## 5. Root Cause Analysis

Alert IDs and dedupe keys are derived from the evaluation instant:

`ALERT_RULE.id + ':' + now`

The integration spec originally used one fixed timestamp:

```ts
const NOW = Date.parse('2026-12-20T00:00:00.000Z');
```

When multiple spec files shared the same database, they consequently generated identical alert IDs and dedupe keys.

This created the following failure sequence:

1. Two spec files started concurrently.
2. Both used the same hardcoded `NOW`.
3. Both generated identical alert rows.
4. One spec file completed and executed its `afterAll` cleanup.
5. That cleanup deleted rows the other spec file was still asserting against.
6. The remaining assertions failed intermittently.

The lease implementation itself was not the cause. The defect was insufficient test-data isolation across concurrently executing spec files.

## 6. Resolution and Verification

### Fix

The hardcoded evaluation instant was replaced with a per-run offset:

```ts
const NOW =
  Date.parse('2026-12-20T00:00:00.000Z') +
  Math.floor(Math.random() * 1_000_000) * 1000;
```

The `at()` helper continues to calculate timestamps relative to `NOW`.

This gives each test file a different evaluation instant in normal execution, preventing the parallel files from generating the same alert rows.

The fix did not:
- Weaken assertions.
- Increase timeouts.
- Skip tests.
- Change the product's lease logic.

### Verification evidence

| Verification | Result |
|---|---|
| Parallel runs before fix | 5 runs, 5 failed |
| Parallel runs after fix | 6 runs, 6 passed |
| Full integration suite on disposable PostgreSQL | 15 files, 98 tests passed |
| Serial runs of the same files | 8 runs, 0 failures |
| Reproduction attempt with the old fixed instant restored | 4 runs, 0 failures |

The failure is intermittent. Restoring the old instant did not reproduce it during four attempts. Therefore, the verification does not claim a guaranteed red-then-green reproduction.

The evidence for the resolution consists of the identified shared-state failure mechanism, the targeted isolation change, and successful verification after the fix.

**Fix commit:** `75d9786ce182a7dc845b44395c181ce6c76d71ba`

This commit also contains unrelated Phase 3.4 changes; it is not an ODS-07-only commit.

## 7. Lessons Learned and Preventive Actions

### Lessons learned

1. Tests sharing a database must not assume that a fixed timestamp guarantees isolated test data.
2. Cleanup hooks can affect concurrently running tests if generated records are not uniquely scoped.
3. A passing rerun does not prove an intermittent failure has been fixed.
4. Root-cause analysis should follow the observed failure mechanism instead of repeatedly rerunning tests until they pass.
5. Test isolation is part of integration-test reliability, particularly when multiple spec files share persistent storage.

### Preventive actions

| Action | Status |
|---|---|
| Use a per-run evaluation instant in the affected observability integration spec | Completed |
| Preserve assertions, timeouts and skip behavior while fixing isolation | Completed |
| Verify parallel execution after the fix | Completed: 6/6 passed |
| Verify the full integration suite on disposable PostgreSQL | Completed: 15 files, 98 tests passed |
| Continue monitoring parallel integration-test stability | Ongoing recommendation |
| Consider stronger per-test or per-suite database isolation if shared-state interference recurs | Future improvement |

## References

- `AI-LOG.md`, Phase 3.4, 2026-12-20.
- `docs/telemetry.md`, Section 15.1 – ODS-07 root cause.
- `apps/api/test/observability/observability-storage.integration-spec.ts`.
- Commit `75d9786ce182a7dc845b44395c181ce6c76d71ba`.

**Final assessment:** ODS-07's test-isolation root cause was identified and addressed. The recorded parallel and full-suite verification passed. No production outage or customer impact is claimed.
