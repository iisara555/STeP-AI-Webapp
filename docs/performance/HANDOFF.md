# Handoff: load test และความพร้อมของเว็บ (2026-12-12)

## สรุปผู้บริหาร

- **คำตัดสิน: READY WITH CONDITIONS** รับคนที่ใช้งานอยู่ได้ 50 คนผ่านทุกเกณฑ์ (วัดแล้ว) ตอนนี้ใช้จริง ~15 คน
- 100 คนพร้อมกันระบบไม่ล่ม งานไม่หาย ไม่ซ้ำ ไม่รั่วข้ามคน แต่ช้ากว่าเกณฑ์ (API P95 ~1 s) เพราะเพดาน runtime 50
  ทางแก้คือขึ้นเพดาน (RAM พอ: ~0.23 GB ต่อคน)
- ฝั่งเว็บแก้ไป 8 จุด (มือถือ: หน้าแรกเล็กลง 31%, แชตยาวเปิดเร็วขึ้น 2 เท่า, หน้าไม่กระตุกแล้ว) และพบช่องโหว่ที่ทำให้ทุกคน
  sign-in ไม่ได้พร้อมกันถ้ามีคนใส่ token ผิดถี่ ๆ แก้แล้วแต่ยังไม่ deploy
- ก่อนเปิดทั้งองค์กร: deploy PR #189, เปิด gzip ใน nginx, ขึ้นเพดาน runtime, เพิ่มงบ AI, UPS + สาย LAN และลองกับ AI จริงแบบจำกัดงบ
  (รายละเอียด [PRODUCTION_READINESS.md](PRODUCTION_READINESS.md))

## เอกสาร

| ไฟล์                                               | เนื้อหา                                                 |
| -------------------------------------------------- | ------------------------------------------------------- |
| [LOAD_TEST_REPORT.md](LOAD_TEST_REPORT.md)         | วิธีทดสอบ, journey, ผลทุก profile, ผล v1 และ cloud      |
| [FRONTEND_AUDIT.md](FRONTEND_AUDIT.md)             | LCP/INP/CLS ก่อน/หลัง, สิ่งที่แก้, ที่เหลือ             |
| [BOTTLENECK_ANALYSIS.md](BOTTLENECK_ANALYSIS.md)   | คอขวด B-01…B-13 (Webapp) และ H-01…H-08 (Harness/ภายนอก) |
| [CAPACITY_PLAN.md](CAPACITY_PLAN.md)               | ความจุ, เพดานที่แนะนำ, ค่าใช้จ่าย AI/เครื่อง (ประมาณ)   |
| [PRODUCTION_READINESS.md](PRODUCTION_READINESS.md) | คำตัดสิน, เกณฑ์, เงื่อนไข P0–P2                         |

## เวอร์ชันและค่าที่ใช้

- Branch `claude/gateway-load-test` (PR #189, draft) ชุดบน ik-node-01 รันที่ `e4b4802` การแก้ทั้งหมดอยู่ถึง `0e022ca`
- Harness ปักหมุด `desktop-v0.6.62` (`2206a2f`) ไม่ได้แก้
- Production ตอนทดสอบ: `STEP_MAX_RUNNING=50` (ตั้ง 2026-12-11 23:25 UTC), idle 30 นาที, คิว 64 รอ 30 s, sandbox systemd 1G/200%/256
- Test instance: ค่าเดียวกับ production, Gateway แยกบน loopback, ข้อมูลชั่วคราว, AI จำลอง

## คำสั่ง

```bash
# profile เดียว (ในเครื่องใดก็ได้; บน ik-node-01 ใช้ --sandbox systemd)
npm run load -- --profile office --sandbox systemd --watch-url http://127.0.0.1:8787/healthz --out /tmp/office
npm run load -- --phases 10:60,25:120 --client web --faults 429:0.05,5xx:0.05 --crash-every 60   # กำหนดเอง
# ทั้งชุดบน ik-node-01 (หยุด: touch /tmp/step-load-test.stop หรือ /tmp/step-load-suite.stop)
tests/load/suite.sh ~/step-load-test-reports/<stamp> [profile ...]
MAX_RUNNING=100 tests/load/suite.sh ~/step-load-test-reports/<stamp>-cap100 stress
# browser web vitals (cloud container: PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/opt/pw-browsers/chromium)
npm run test:perf
```

## ผลดิบ

- ik-node-01: `~/step-load-test-reports/20261212T0033Z/<profile>/` (`summary.json` = ทุก request/run/sample, `report.md`, กราฟ `chart-*.svg`)
- cloud: `/mnt/project-files/load-test/cloud/` (web vitals ก่อน/หลัง, web-v1 vs web)
- web vitals ล่าสุด: `test-results/perf/web-vitals-<desktop|mobile>.json`

## สิ่งที่แก้ (PR #189, ยังไม่ deploy)

| แก้                                                     | ไฟล์                                          | ก่อน → หลัง                                                   |
| ------------------------------------------------------- | --------------------------------------------- | ------------------------------------------------------------- |
| React แยก chunk                                         | `web/vite.config.ts`                          | หน้าแรก 477 → 327 KB gzip                                     |
| รูปจองขนาด                                              | `web/src/components.tsx`                      | CLS sign-in มือถือ 0.085 → 0.001                              |
| แชตยาวแสดงทีละชุด                                       | `web/src/ChatTranscript.tsx`                  | มือถือเปิด 300 ข้อความ 4.8 → 2.2 s, CLS 0.58 → 0.02           |
| preload ตัว render, คำถามแรกขึ้นทันที, top bar สูงคงที่ | `ChatAnswer.tsx`, `Chat.tsx`, `styles.css`    | CLS ถามบนมือถือ 0.118 → 0.049                                 |
| ใช้สถานะ run ซ้ำขณะ SSE ต่ออยู่                         | `web/src/gateway.ts`                          | API ต่อคำถาม 45.7 → 35                                        |
| sign-in limiter                                         | `server/src/gateway/http.ts`, `main.ts`       | ไม่ล็อกทั้งองค์กรอีก, ใช้ `X-Forwarded-For` เมื่อฟัง loopback |
| ตัวนับ churn                                            | `server/src/workspace/manager.ts`             | `stats()` มี `starts`, `evictions`                            |
| แชตเก่าเปิดจากไฟล์ ไม่ปลุก runtime                      | `manager.ts`, `runtime-main.ts`, `storage.ts` | cloud เพดาน 3: `GET messages` P95 4,711 → 4 ms                |
| prewarm Workspace แรกตอนเปิดแอป                         | `http.ts`, `manager.ts`, `main.ts`            | `POST conversations` P50 697 → 10 ms (เมื่อมีช่องว่าง)        |
| log สถิติ runtime รายนาที                               | `server/src/gateway/main.ts`                  | `runtimes running=… starts= evictions= …` ใน journal          |
| stream คำตอบยาววาดห่างขึ้น                              | `web/src/Chat.tsx`                            | phone long task รวม 1.32 → 0.89–1.05 s                        |
| ร่างเอกสาร/แผนของแชตเก่าอ่านจากไฟล์ด้วย                 | `manager.ts`, `runtime-main.ts`, `storage.ts` | ik-node-01 100 คน: `GET draft` P95 1,461 → 28 ms              |
| client ทดสอบส่ง GET ซ้ำบน connection ใหม่               | `tests/load/client.ts`                        | ECONNRESET 13 → 0 (เหมือน browser, ไม่กระทบ production)       |
| nginx template                                          | `deploy/production/nginx.conf`                | gzip, limit ต่อ session, cache header                         |

## Deploy (ต้องให้เจ้าของพิมพ์อนุมัติ)

1. merge PR #189 → บน ik-node-01 ตามขั้นตอนเดิม (`~/step-gateway-host` checkout + restart `step-gateway`,
   rebuild เว็บใน `~/step-gateway-tools` พร้อม `VITE_GATEWAY_URL=/gateway` และ Google client id) ช่วงไม่มีคนใช้
2. nginx จริง `~/step-gateway-trial/nginx.conf`: เพิ่ม gzip + `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`
   ใน `/gateway/` (เหมือน template; backup ก่อน, `nginx -t`, reload) Gateway ใช้ address ที่ไม่ใช่ loopback ตัวสุดท้าย
   ในหัวนี้ จึงต้องตรวจก่อนว่า Funnel เติม IP ผู้ใช้ไว้ใน `X-Forwarded-For` จริง (ยังไม่ยืนยัน) ถ้าไม่มี limiter จะกลับไป
   นับรวมเหมือนเดิมแต่ไม่ล็อกคนที่ sign-in ถูกต้องแล้ว
3. ~~`STEP_MAX_RUNNING` → 100~~ ทำแล้ว 2026-12-12 08:54:27 UTC (เจ้าของพิมพ์อนุมัติ) backup
   `gateway-host.env.bak-20261212-cap100`, healthz 8787/8090/:10000 = 200

## ข้อจำกัดของ Harness ที่พบ (ไม่ได้แก้ตามขอบเขต)

- H-01 runtime start ช้า (tsx) ~0.8–1.4 s, ช้าขึ้นเมื่อเริ่มพร้อมกันมาก
- H-02 provider ตัดกลาง stream หลังมีข้อความ = `PROVIDER_STREAM_INVALID` ไม่ถามซ้ำ
- H-08 แชตยาวย่อบทสนทนาด้วย AI หลายครั้งต่อกันก่อนตอบ (ขอบบนที่วัดด้วย AI จำลอง 494 s)

## งานต่อ

1. เจ้าของอนุมัติ deploy ตามลำดับข้างบน
2. ทดลอง AI จริงแบบจำกัดงบ + วัด token ต่อคำถามจาก ledger ของ AI gateway
3. P2: virtualization แชตยาว, ย่อแถบปุ่ม composer บนมือถือ (ต้องตัดสินใจเรื่องหน้าตา)
4. ลบสคริปต์ v1 (`server/src/load-test.ts`, `npm run gateway:load-test`) เมื่อไม่ต้องเทียบผลเดิมแล้ว
