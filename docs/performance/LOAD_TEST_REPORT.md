# Load test report

> สถานะเอกสาร: ผลชุดหนักบน ik-node-01 กำลังเติม (ส่วนที่ยังรอผลเขียนว่า _รอผล_)

## ขอบเขตและความปลอดภัย

- ทดสอบ **Webapp** (Cloud Workspace Gateway + เว็บ) เท่านั้น ไม่แก้ Harness ใช้ engine ที่ปักหมุด `desktop-v0.6.62` (`2206a2f`)
- ไม่ยิง production: ทุก profile เปิด Gateway **ตัวแยก** บน loopback พอร์ตสุ่ม ข้อมูลในโฟลเดอร์ชั่วคราว (ลบเมื่อจบ)
  บัญชีสังเคราะห์ `load-<n>@load-test.invalid` เท่านั้น ไม่แตะฐานข้อมูล/ไฟล์ของ Gateway จริง
- ไม่ใช้เครดิต AI: AI จำลองบน loopback (`tests/load/ai-stub.ts`) ตอบแบบ OpenAI-compatible SSE ตามความเร็วที่ตั้ง
  ฉีด 429/5xx/ตัดกลาง stream/ค้างได้
- ตัวหยุดอัตโนมัติ: RAM เหลือ < 8 GB, error > 30%, `/healthz` ของ production ช้า > 2 s หรือล้ม 2 ครั้งติด,
  ไฟล์ `/tmp/step-load-test.stop` (profile นี้) / `/tmp/step-load-suite.stop` (ทั้งชุด), Ctrl+C
- runtime ใช้ sandbox เดียวกับ production (`systemd` scope + bwrap, MemoryMax 1G, CPU 200%, TasksMax 256)
  และค่าเดียวกับ production: `STEP_MAX_RUNNING=50`, คิว 64 รอได้ 30 s, idle 30 นาที, งานพร้อมกันต่อคน 2

## สิ่งที่ผู้ใช้จำลองทำ (journey)

แต่ละคน sign-in ด้วย cookie `step_session` (เหมือนเบราว์เซอร์: Origin + `X-Step-Request`, keep-alive 6 connection)
เปิดแอป (snapshot เดียวกับที่เว็บโหลด) แล้ววนทำงานแบบสุ่มพร้อมพักคิด (ค่าเริ่ม 30 s ±):

| งาน | สัดส่วน | ตรวจอะไร |
|---|---|---|
| ถามในแชตแล้วอ่าน stream จนจบ | 70% ของการถาม | TTFT, เวลาจบ, ช่องว่างระหว่าง token, คำตอบครบ, ไม่ซ้ำ, ไม่หาย, อยู่ใน history |
| refresh กลางคำตอบแล้วต่อด้วย `Last-Event-ID` | 10% | ไม่ขาด ไม่ซ้ำ |
| ยกเลิกกลางคำตอบ | 5% | ยกเลิกได้ ไม่ค้าง |
| กดส่งซ้ำ (duplicate submission) | 5% | ได้ `RUN_ALREADY_ACTIVE` ไม่เกิดงานซ้ำ |
| เปิด 2 แท็บดูคำตอบเดียวกัน | 10% | ทั้งสองแท็บได้คำตอบครบ |
| สร้างงานใหม่, เปิดดูงานเก่า/history, สลับงาน | ระหว่างรอบ | – |
| อัปโหลด → list → ดาวน์โหลด (เทียบ byte) → ลบไฟล์ | ระหว่างรอบ | ไฟล์ตรงกัน |
| ส่ง cookie ที่ sign-out แล้ว | ระหว่างรอบ | ต้องได้ 401 |
| ทุกรอบที่ 8: อ่านงานและ event ของ **คนอื่น** | ระหว่างรอบ | ต้องถูกปฏิเสธ (cross-user leakage) |

`--client web` (ค่าเริ่มตั้งแต่ `6bba3ff`) เพิ่ม request ที่เว็บจริงทำรอบคำถาม (session read + snapshot + poll สถานะ)
ชุดบน ik-node-01 รอบนี้รันที่ `e4b4802` ซึ่งยังเป็น journey แบบ lean (เฉพาะ request ของงาน) จึงนับ API ต่อคำถามน้อยกว่าเว็บจริง
~2–3 เท่า; ผลจาก cloud ข้างล่างใช้แยกว่า request เพิ่มเหล่านั้นไม่ใช่คอขวด (P95 13 ms)

ขนาดคำตอบ: 400 token ที่ 60 token/s, token แรก 1.5 s (≈ 8 s ต่อคำตอบ) ยกเว้น long-stream: 2,400 token ที่ 20 token/s (≈ 2 นาที)

## เครื่องที่ใช้

| | ik-node-01 (production host) | cloud rehearsal |
|---|---|---|
| CPU/RAM | i7-10700K 8C/16T, 60 GB | 4 vCPU, 16 GB |
| OS | Ubuntu 26.04 | Linux container |
| sandbox | systemd + bwrap | bwrap / none |
| commit | `e4b4802` | `080a3d7`, `6bba3ff` |

## ผล profile บน ik-node-01 (วัดแล้ว)

รายงานดิบ: `~/step-load-test-reports/20261212T0033Z/<profile>/{summary.json,report.md,*.svg}` บน ik-node-01

| profile | ผู้ใช้/เวลา | API P95 | API สำเร็จ | run สำเร็จ | TTFT P95 | จบ P95 | CPU เฉลี่ย/สูงสุด | RAM สูงสุด | runtime สูงสุด | ผล |
|---|---|---|---|---|---|---|---|---|---|---|
| baseline | 1 / 5 นาที | 30 ms | 100% | 100% | 1.78 s | 8.5 s | 0.6% | – | 1 | ✅ 8/8 |
| light | 5 / 10 นาที | 14 ms | 100% | 100% (64 เสร็จ, 2 ยกเลิกตามสั่ง) | 1.78 s | 8.5 s | 1% / 11.5% | 6.6% | 5 (1.4 GB) | ✅ 8/8 |
| normal | 10 / 15 นาที | 12 ms | 100% | 100% (178 เสร็จ, 6 ยกเลิก) | 1.78 s | 8.4 s | 1.3% / 22% | 7.4% | 10 (2.2 GB) | ✅ 8/8 |
| office | 25 / 30 นาที | 9 ms | 100% (4,499) | 100% (858 เสร็จ, 36 ยกเลิก) | 1.59 s | 8.3 s | 1.9% / 22.3% | 11.7% | 25 (5.7 GB) | ✅ 8/8 |
| peak | 50 / 30 นาที | 7 ms | 100% (9,003) | 100% (1,691 เสร็จ, 81 ยกเลิก) | 1.59 s | 8.3 s | 2.8% / 63.5% (ช่วง runtime 50 ตัว start พร้อมกัน) | 18.8% | 50 = เพดาน (11.5 GB), คิว 0 | ✅ 8/8 |
| stress | 100 / 15 นาที | _รอผล_ | | | | | | | | |
| spike | 5→100→5 / 10 นาที | _รอผล_ | | | | | | | | |
| resilience | 10 / 10 นาที + fault | _รอผล_ | | | | | | | | |
| long-stream | 25 / 60 นาที | _รอผล_ | | | | | | | | |
| soak | 25 / 2 ชั่วโมง | _รอผล_ | | | | | | | | |

ความถูกต้องทุก profile ที่จบแล้ว: cross-user leak 0 (probe 11+37+168+338+…), งานหาย 0, ซ้ำ 0, ดาวน์โหลดตรง byte ทุกไฟล์,
cookie ที่ sign-out แล้วถูกปฏิเสธทุกครั้ง, production `/healthz` 200 ทุกครั้ง (สูงสุด 10 ms)

route ที่ช้าสุดทุก profile: `POST /api/workspaces/:id/conversations` = runtime cold start (B-02) ช้าลงเมื่อเริ่มพร้อมกันมาก: P95 831 ms (5 คน), 867 ms (10), 922 ms (25), 1,219 ms (50, max 1,426 ms) route อื่น P95 ≤ 50 ms

RAM ต่อ runtime วัดได้ ~0.23 GB คงที่ทุก profile; Gateway RSS 118 MB (1 คน) → 213 MB (50 คน), event loop P99 ≤ 14 ms

## ผลก่อนหน้า (v1, 2026-12-11, วัดแล้ว)

สคริปต์ `server/src/load-test.ts` คิวรอ 0 s (ปฏิเสธทันทีเมื่อเต็ม ต่างจาก production ที่รอ 30 s) ผู้ใช้ poll ทุก 0.5 s

| เพดาน | ผู้ใช้ | ผล |
|---|---|---|
| 20 | 50 | 14/113 คำถามได้ `RUNTIME_CAPACITY` |
| 20 | 100 | 94/242 ได้ `RUNTIME_CAPACITY` |
| 150 | 150 | 453/453 สำเร็จ, เสร็จ P95 10.9 s, RAM runtime ~0.2 GB/ตัว (31 GB ที่ 150), CPU peak 92–96% ตั้งแต่ 100 คน |

## ผลบน cloud (rehearsal, วัดแล้ว)

| การทดสอบ | ผล |
|---|---|
| resilience 4 คน 90 s, 429/5xx/ตัด/ค้าง อย่างละ 10%, ฆ่า runtime ทุก 20 s | 46 run: 41 เสร็จ, `RUNTIME_EXITED` 3 (runtime ที่ถูกฆ่า), `PROVIDER_STREAM_INVALID` 1 (ตัดหลังมีข้อความ, H-02), 429/5xx engine ถามซ้ำผ่านหมด; หาย 0, ซ้ำ 0, leak 0 |
| web-client fidelity 4 คน 60 s | 31.2 API calls ต่อคำถาม, API P95 14 ms, เปิดแอป P95 93 ms |
| web-v1 vs web 6 คน 120 s | GET สถานะ run 16 → 5 ต่อคำถาม, API ทั้งหมด 45.7 → 35 ต่อคำถาม, P95 13 ms ทั้งคู่ |

## ไม่ได้วัด

AI จริง (OpenRouter latency, rate limit, งบ), Funnel/Wi-Fi, OCR/ถอดเสียง/browser sidecar ภายใต้โหลด,
Gateway restart ระหว่างโหลด, หลายเครื่อง, เบราว์เซอร์จริงจำนวนมากพร้อมกัน (ใช้ HTTP client สังเคราะห์ + Playwright 1 เบราว์เซอร์)
