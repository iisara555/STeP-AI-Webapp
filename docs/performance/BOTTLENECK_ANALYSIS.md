# Bottleneck analysis

แต่ละข้อบอกว่า **วัดแล้ว** (มีผลดิบ), **ประมาณ** (คำนวณจากค่าที่วัด) หรือ **ยังไม่ยืนยัน** (อ่านจากโค้ด/ยังไม่ได้ทดสอบ)
ระดับ: P0 = ห้ามเปิดทั้งองค์กรก่อนแก้, P1 = ควรแก้ก่อนเปิด, P2 = แก้ในรอบถัดไป, P3 = เก็บไว้

เส้นทางจริง: เบราว์เซอร์ → Tailscale Funnel :10000 → nginx 127.0.0.1:8090 → Gateway 127.0.0.1:8787 (systemd `step-gateway`)
→ runtime ต่อ Workspace (systemd scope + bwrap, MemoryMax 1G) → AI gateway 127.0.0.1:8788 → OpenRouter

## ฝั่ง Webapp (แก้ได้ใน repo นี้)

| ID | ระดับ | คอขวด | หลักฐาน | สถานะ |
|---|---|---|---|---|
| B-01 | P0 → แก้แล้ว | เพดาน runtime พร้อมกัน `STEP_MAX_RUNNING=20` | วัดแล้ว 2026-12-11: 50 คน → 14/113 คำถามได้ `RUNTIME_CAPACITY`, 100 คน → 94/242 | เจ้าของอนุมัติ ตั้ง 50 แล้ว 2026-12-11 23:25 UTC |
| B-02 | P1 | runtime เริ่มเย็น (cold start) ตอนแตะ Workspace ครั้งแรก | วัดแล้ว: `POST /api/workspaces/:id/conversations` P95 750–900 ms ทุก profile บน ik-node-01 (route อื่น P95 ≤ 50 ms) | ยังไม่แก้ ทางเลือก: อุ่น runtime ตอน sign-in/เปิดแอป (Webapp) หรือให้ engine start เร็วขึ้น (Harness) |
| B-03 | P1 | CPU เมื่อ runtime stream พร้อมกันเกิน ~100 | วัดแล้ว (v1): 100–150 คน CPU peak 92–96% ที่ AI จำลอง 60 token/s | ข้อจำกัดเครื่อง (i7-10700K 8 core) ดู CAPACITY_PLAN |
| B-04 | P1 | nginx จริงไม่มี gzip, ไม่มี rate/connection limit, ไม่ส่ง `X-Forwarded-For` | อ่าน config จริง + วัด: JS/CSS ไม่บีบอัด 1.70 MB vs 488 KB | template แก้แล้ว `deploy/production/nginx.conf` (limit ต่อ session ไม่ใช่ต่อ IP เพราะพนักงานอยู่หลัง NAT เดียวกัน) ยังไม่ใส่ใน nginx จริง |
| B-05 | P1 | rate limit ของ sign-in นับจาก IP socket ซึ่งหลัง nginx เป็น 127.0.0.1 ทุกคน: token เสีย 15 ครั้ง/นาทีจากใครก็ได้ทำให้ทุกคนเข้าไม่ได้ | วัดแล้วใน load test (lockout ทั้งระบบ) + `server/test/gateway-auth-rate.test.ts` | แก้แล้วใน PR #189: นับความล้มเหลวแยก, sign-in ที่ถูกต้องไม่ถูกล็อก, ใช้ `X-Forwarded-For` ตัวสุดท้ายเมื่อ Gateway ฟังบน loopback ยังไม่ deploy |
| B-06 | P2 | เว็บเรียก API มาก: ~31–46 ครั้งต่อหนึ่งคำถาม (snapshot ทั้งหมด 2 รอบ + poll สถานะทุก 1.5 s ข้าง SSE) | วัดแล้ว (`--client web-v1`) | แก้บางส่วน: ใช้สถานะ run ซ้ำ 6 s ขณะ SSE ต่ออยู่ → GET สถานะ 16→5 ต่อคำถาม, รวม 45.7→35 (−23%) ที่เหลือ: refresh เฉพาะรายการงานของ Workspace ปัจจุบันแทน snapshot ทั้งหมด |
| B-07 | P1 → แก้แล้ว | bundle: React อยู่ใน chunk editor | วัดแล้ว 477→327 KB gzip | PR #189 |
| B-08 | P1 → แก้แล้ว | แชตยาว render ทั้งหมดพร้อมกัน | วัดแล้ว phone 4.8→2.2 s, CLS 0.58→0.02 | PR #189 (virtualization = P2) |
| B-09 | P1 → แก้แล้ว | CLS บนมือถือเกิน 0.1 | วัดแล้ว 0.118→0.069 | PR #189 |
| B-10 | P2 | สถานะ run และ event feed อยู่ใน memory ของ Gateway (`FEED_LIMIT` 2000 ต่อ Workspace) restart Gateway = งานที่กำลังทำถูกตัด (`RUN_INTERRUPTED` บันทึกใน RunStore) | อ่านโค้ด + test `PERF-001` | ยังไม่ได้ทดสอบ restart ระหว่างโหลด ต้อง deploy ช่วงไม่มีคนใช้ |
| B-11 | P2 | ไม่มีการเก็บ metric ต่อเนื่อง (มีแค่ `/healthz` และ log) | อ่านโค้ด | เสนอ: export จำนวน runtime/คิว/latency เป็น log รายนาที หรือ endpoint สำหรับผู้ดูแล |
| B-12 | P3 | idle timeout ของ runtime 30 นาที: คนที่เลิกใช้แล้วยังกินช่อง | อ่านโค้ด: เมื่อเต็ม Gateway ไล่ runtime ที่ว่างนานสุดก่อน จึงไม่ทำให้คนใหม่ถูกปฏิเสธ แต่ใช้ RAM ~0.2 GB/ตัว | เคยเสนอลดเป็น 10 นาที เจ้าของยังไม่อนุมัติ |

## ฝั่ง Harness / ภายนอก (ไม่ได้แก้ ตามขอบเขต)

| ID | คอขวด/ข้อจำกัด | หลักฐาน |
|---|---|---|
| H-01 | engine runtime start ด้วย tsx (แปล TypeScript ตอน start) ทำให้ cold start ~0.7–1.3 s และ ~4 s P95 เมื่อเริ่มพร้อมกัน 20 ตัว | วัดแล้ว (ที่นี่ + `docs/performance-audit/README.md`) |
| H-02 | provider ตัดกลาง stream หลังมีข้อความแล้วไม่ถูกถามซ้ำ ได้ `PROVIDER_STREAM_INVALID` | วัดแล้วใน resilience test (1/46 run ที่ฉีด fault 10%) AI gateway ถามซ้ำได้เฉพาะก่อนมีข้อความ (#185) |
| H-03 | 429/5xx จาก provider: engine ถามซ้ำเองและผ่าน | วัดแล้ว (fault 10% ทุก run เสร็จ) |
| H-04 | ขีดจำกัดจริงของ OpenRouter (rate limit ต่อ key, ความหน่วงช่วงคนใช้เยอะ) และงบ AI | **ยังไม่ยืนยัน** ไม่ได้ยิง AI จริงเพราะไม่มีงบทดสอบที่อนุมัติ |
| H-05 | Tailscale Funnel: throughput และจำนวน connection พร้อมกัน | **ยังไม่ยืนยัน** load test วิ่งบน loopback ไม่ผ่าน Funnel |
| H-06 | เครื่องเดียว, Wi-Fi อย่างเดียว, ดิสก์เดียว | single point of failure (ไฟดับ/Wi-Fi หลุด = เว็บล่มทั้งองค์กร) |
| H-07 | OCR (Typhoon), ถอดเสียง (VISAI ASR), browser sidecar ใช้ CPU/RAM เครื่องเดียวกัน | **ยังไม่ยืนยัน** ไม่ได้รวมใน load test งานใบเสร็จ/ถอดเสียงพร้อมกันหลายคนจะแย่ง CPU กับ runtime |
