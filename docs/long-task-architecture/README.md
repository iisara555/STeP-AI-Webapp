# STeP AI Harness — Long-Task Architecture & Bottleneck Blueprint

เอกสารนี้สรุปสถาปัตยกรรมการรันงานแบบ End-to-End ของ STeP AI Webapp + Shared Harness Engine (`desktop-v0.6.61` / `0306ab49`) คอขวดที่ยืนยันจาก Source Code และแผนสถาปัตยกรรมเป้าหมายเพื่อยกระดับจาก **Level 2.4–2.9** สู่ **Level 4 (Reliable Long-running Agent)** โดยไม่ลดมาตรฐานความปลอดภัย

## 1. Execution Flow (Current State)

```mermaid
flowchart TD
    A["User Request (PWA / SSE)"] --> B["Gateway HTTP + RunService"]
    B -->|"Metadata Ledger"| RS["gateway-runs.sqlite (PERF-001)"]
    B -->|"FIFO Admission Queue (PERF-003)"| RM["RuntimeManager (STEP_MAX_RUNNING)"]
    RM -->|"fork + tsx (~181 MB RSS)"| RT["Workspace Runtime (runtime-main.ts)"]
    RT --> WS["WorkService.run() + autoContinue"]
    WS --> P1["Privacy Gate + Route + Knowledge (Trigram)"]
    P1 --> P2["Prompt Builder + Compaction (checkpoint.ts)"]
    P2 --> TL["ToolLoop (<=40 turns, <=3 parallel readOnly)"]
    TL -->|"step-tool"| WT["workspace-tools.ts (19 tools + Google)"]
    TL -->|"OpenAI SSE"| AP["AI Proxy (ai-proxy/proxy.ts)"]
    WT -->|"HostCall IPC (Approval Gate)"| B
    TL --> QG["Output Quality + Skill Review"]
    QG --> DB["workspace.sqlite (Sessions + FTS5)"]
```

## 2. Verified Bottlenecks & Fixes

| ชั้นระบบ                | คอขวดเดิม                                                                                                                          | การแก้ไข P0/P1                                                                                                                                                 | เป้าหมายถัดไป (P2/P3)                                                                                              |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| **Gateway Admission**   | `maxRunning=8` ไม่มีคิว → `503` ทันทีที่ >8 users                                                                                  | เพิ่ม FIFO Waiting Queue (`STEP_RUNTIME_QUEUE_TIMEOUT_MS=30s`) + coalesce `workspace.json` (`PERF-003`)                                                        | Pre-compiled JS runtime + warm standby pool ลด cold start จาก `715 ms` (P95 `4.1s` @ 20u) เหลือ `<250 ms`          |
| **Run Durability**      | `RunService` อยู่ใน RAM 100%, Restart แล้วงานหาย                                                                                   | เพิ่ม `gateway-runs.sqlite` (`RunStore`) คงสถานะและ mark `RUN_INTERRUPTED` (`PERF-001`)                                                                        | Step-level `ToolLoop` checkpoint + API กู้คืนงานกลางคันโดยไม่ทำ side-effect ซ้ำ                                    |
| **Workspace Tools**     | `readOnly` รวม side-effect tools, `doc_outline` cap 1 MB                                                                           | จำกัด `readOnly` เฉพาะ read tools จริง + ขยาย `doc_outline` เป็น 8 MB (`PERF-003`)                                                                             | เพิ่ม `slides_create`, `sheet_edit`, `tool_search` และ parallel read-only subagents (`PERF-006`, `PERF-008`)       |
| **Context & Memory**    | Webapp ส่ง 59 skills + 44 docs (~10k tok), fallback 48k, ternary bug ใน `selectMemories`, 100-turn compaction ทิ้ง assistant facts | กรอง non-web skills ใน `engine.ts`, default 128k เมื่อใช้ AI Gateway, แก้ `selectMemories` + `cachedInput` cost (`PERF-004`, `PERF-005`)                       | Two-stage lazy skill discovery, incremental background compaction และ `<working_facts>` ใน Harness `checkpoint.ts` |
| **Completion & Review** | `skillReview` ปิดบน OpenRouter/Webapp, `PROVIDER_OUTPUT_LIMIT` ล้มในงานไม่ใช่ TOR                                                  | เปิด capability-driven `skillReview`, เพิ่ม `PROVIDER_STREAM_INCOMPLETE` ใน `RETRYABLE_CODES`, ข้าม FTS5 rebuild เมื่อ metadata เปลี่ยนอย่างเดียว (Harness PR) | Plan + Artifact DoD Gate และ general output continuation                                                           |
| **Sidecars**            | Browser sidecar ขาด `disconnected` handler                                                                                         | เพิ่ม auto-relaunch เมื่อ Chromium crash (`PERF-006`)                                                                                                          | Queue + backpressure ให้ Browser, OCR และ Meeting ASR                                                              |

## Manual continuation safety boundary (draft)

The existing `continuePlan` path uses persisted session history and checklist. For manual continuation, Google is read-only at both host and runtime even if the account had write scopes. If an external write remains, leave it blocked, inspect the actual external state, and require a separate explicit user request with fresh authorization/confirmation. This deliberately affects all manual continuations; initial approved-plan execution retains normal approvals. It does not establish automatic recovery, versioned checkpoints, or safe replay of other side effects. A future durable scheduler must preserve this boundary rather than inheriting an old approval.

## External action safety — journal first (draft)

Google writes reserve the owner/workspace/session/invocation digest durably before dispatch. The run ID is evidence, not the deduplication key. Pending becomes uncertain on restart. The journal is checked before the confirmation card: a repeated exact payload in the same conversation gets a card saying it was already done (or that its outcome is unknown, so check Google first), and it runs again only if the employee picks "ทำซ้ำอีกครั้ง"; one still in flight is refused (`EXTERNAL_ACTION_IN_PROGRESS`). A refusal that provably wrote nothing (not connected, missing scope, 401/403/429, invalid input) releases the reservation. No automatic replay is implemented; do not work around uncertainty by creating another session. Changed payloads/cross-session repeats are not deduplicated. Only metadata is stored, but digests and IDs are sensitive metadata: encrypt backups and restrict access. Before restoring an older backup, disable external writes until outstanding effects are reconciled; stale backups can omit reservations. This is not exactly-once delivery, automatic task resume, or a provider reconciliation API.
