# Real-World Workload & Performance Benchmark Suite

ชุด Benchmark แบบทำซ้ำได้ (Reproducible Local Benchmark Suite) สำหรับวัดประสิทธิภาพของ **STeP AI Webapp + Shared Harness Engine** โดยใช้ข้อมูลสังเคราะห์และ Local Mock OpenAI SSE Server ทั้งหมด (ไม่เรียก Paid AI API และไม่แตะข้อมูลพนักงานหรือเครื่อง Production)

## ชุดทดสอบที่มี

1. **`bench-lifecycle-context.ts`** — วัด Engine cold boot, Prompt Tax (4 โหมด), Context & FTS5 Scaling ที่ 10 / 30 / 50 / 100 Turns พร้อมตรวจ Retention 8 รายการ และรัน Synthetic Workloads Scenarios A–G (`TOR`, `Creative Design`, `Project Mgmt`, `Finance/Excel`, `Research`, `Complex Long Task`)
2. **`bench-failure-recovery.ts`** — วัด Scenario F (`Personal Assistant` + Google approval gate) และ Scenario H (Failure Recovery: 429 Rate Limit, 4× Tool Failure, Broken Tool JSON, Empty SSE Stream, Output Length Truncation, Context Limit, Browser Disconnect/Refresh SSE Replay, Runtime SIGKILL Crash, Server Restart)
3. **`bench-multiuser-load.ts`** — วัด Cold Runtime Start, Warm IPC Latency, RSS Memory ต่อ Runtime และ Multi-User Load 1 / 5 / 10 / 20 / 50 ผู้ใช้พร้อมกัน (Chat + Knowledge Search + Concurrent File Upload + SSE + Idle Cleanup)

## วิธีรัน (จากราก Repository)

```bash
# 1. Lifecycle, Context Scaling (10–100 Turns) & Workloads A–G
npx tsx --import ./server/src/register.mjs evals/real-world-workloads/bench-lifecycle-context.ts

# 2. Failure Recovery (Scenario H) & Personal Assistant (Scenario F)
npx tsx --import ./server/src/register.mjs evals/real-world-workloads/bench-failure-recovery.ts

# 3. Multi-User Load Test (1, 5, 10, 20, 50 Concurrent Users)
npx tsx --import ./server/src/register.mjs evals/real-world-workloads/bench-multiuser-load.ts
```

ดูผล Baseline ที่วัดจริงและข้อจำกัดของการทดสอบได้ที่ [`docs/performance-audit/README.md`](../../docs/performance-audit/README.md)
