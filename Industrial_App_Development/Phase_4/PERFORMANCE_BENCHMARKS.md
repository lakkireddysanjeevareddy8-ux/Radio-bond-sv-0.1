# WSG-01 Phase 4 — Performance Qualification & Latency Benchmarks

**Important Qualification Notice:** Benchmarks below reflect **controlled test-environment execution** (`handleDeviceEmergencyIngress` with real WebCrypto SHA-256 token verification, JSON/timestamp validation, rate-limit accounting, and stubbed Supabase/fetch transport inside Jest, plus 10 real HTTP ingress calls against ephemeral Docker Supabase inside GitHub Actions CI). They MUST NOT be extrapolated into guaranteed mobile cellular/production SLA times.

---

## 1. Concurrent Emergency Ingestion Benchmark (Jest Runtime, `N = 50`)

Executed via `app/src/services/__tests__/phase4EmergencyDeliveryEscalation.test.ts` (5 concurrent batches × 10 simultaneous distinct emergencies = 50 requests):

| Metric | Full-Suite Parallel Run | Isolated Suite Run |
|---|---|---|
| Sample Size (`N`) | 50 simultaneous requests | 50 simultaneous requests |
| Median (`p50`) | `14.44 ms` | `7.30 ms` |
| 95th Percentile (`p95`) | `418.83 ms` | `71.84 ms` |
| 99th Percentile (`p99`) | `436.04 ms` | `73.67 ms` |
| Worst Observed (`max`) | `436.04 ms` | `73.67 ms` |
| Failures (`status !== 200`) | `0` | `0` |

*(Note: `p95`/`p99` spike occurs on the first parallel cold-start batch where Promise scheduling/WebCrypto hashing contends across all 10 simultaneous workers; steady-state requests settle near `14.44 ms`.)*

---

## 2. Live Local Supabase Docker Stack Ingress (`N = 10`, GitHub Actions Runner)

`tests/integration/backendSecurity.integration.mjs` measures 10 sequential real HTTP POST calls through local `supabase functions serve` -> PostgreSQL `ingest_emergency_atomic` + outbox enqueue (`[PERF] Real local ingress N=10 p50=... p95=... max=...`) inside the Phase 4 CI workflow run (results recorded in `CI_EXECUTION_REPORT.md`).
