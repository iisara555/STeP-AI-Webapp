# Frontend audit (เว็บ Cloud Workspace)

วันที่วัด 2026-12-12 · commit ก่อนแก้ `e4b4802` · หลังแก้ `6bba3ff` (branch `claude/gateway-load-test`, PR #189)

## วิธีวัด

- `npm run test:perf` (`tests/e2e/web-vitals.spec.ts`): build production (`vite build`) แล้วเสิร์ฟด้วย `vite preview`
  คู่กับ Gateway ทดสอบ (`server/test/support/e2e-gateway.ts`, AI จำลอง ไม่มี request ออกนอกเครื่อง ปุ่ม Google เป็นตัวแทนขนาดเท่าของจริง)
- วัดใน Chromium ด้วย PerformanceObserver: LCP, CLS (ผลรวม layout shift ที่ไม่ได้เกิดจาก input ตลอดหน้า ซึ่งเข้มกว่า CLS
  แบบ session window ของ web-vitals), INP (interaction ที่แย่ที่สุด), long task, ขนาด script ที่โหลด, DOM nodes, heap
- 2 อุปกรณ์: desktop 1440×900 และ phone 390×844 + CPU ช้าลง 4 เท่า + เครือข่าย 4G (500 KB/s, RTT 100 ms)
- 5 สถานการณ์: หน้า sign-in ครั้งแรก, เปิดแอปที่ login แล้ว, ถามคำถามแรกแล้วรอคำตอบ, คำตอบยาว stream ขณะพิมพ์ข้อต่อไป,
  เปิดแชตยาว 300 ข้อความ (คำตอบ markdown มีหัวข้อ ตาราง โค้ด) แล้วเลื่อนทั้งแชต
- ผลดิบ: `test-results/perf/web-vitals-<desktop|mobile>.json` (สำเนาใน `/mnt/project-files/load-test/cloud/perf-*`)
- ข้อจำกัด: วัดในเครื่อง cloud (4 vCPU) ไม่ใช่มือถือจริง, รอบละ 1 ครั้งต่อสถานการณ์ (ค่า LCP แกว่ง ±100 ms ระหว่างรอบ),
  ยังไม่ได้วัดผ่าน Funnel/nginx จริง ค่าเหล่านี้จึงเป็น **lab measurement** ไม่ใช่ field data (P75 ของผู้ใช้จริง)

## ผลก่อน/หลังแก้

| สถานการณ์                | ค่า                          | เกณฑ์    | ก่อน (desktop / phone)   | หลัง (desktop / phone)        |
| ------------------------ | ---------------------------- | -------- | ------------------------ | ----------------------------- |
| sign-in ครั้งแรก         | LCP                          | ≤ 2.5 s  | 244 ms / 2,072 ms        | 228–392 ms / 1,692–1,744 ms   |
|                          | CLS                          | ≤ 0.1    | 0 / **0.085**            | 0 / 0.001                     |
| เปิดแอป (login แล้ว)     | LCP                          | ≤ 2.5 s  | 460 ms / 2,348 ms        | 368–548 ms / 1,968–2,072 ms   |
|                          | พิมพ์ได้ (composer พร้อม)    | –        | 453 ms / 2,502 ms        | 371–534 ms / 2,182–2,260 ms   |
|                          | script ที่โหลด (gzip ไม่นับ) | –        | 471 KB                   | 318 KB                        |
| ถามคำถามแรก              | CLS                          | ≤ 0.1    | 0.002 / **0.098**        | 0.002 / 0.049                 |
|                          | INP                          | ≤ 200 ms | 16 / 32 ms               | 16 / 48 ms                    |
|                          | ตัวอักษรแรกขึ้นจอ            | –        | 1.36 s / 1.98 s          | 1.37 s / 2.00 s               |
| คำตอบยาว stream ขณะพิมพ์ | CLS                          | ≤ 0.1    | 0.001 / **0.118** ❌     | 0.001 / 0.069                 |
|                          | INP                          | ≤ 200 ms | 32 / 24 ms               | 48 / 24 ms                    |
|                          | long task (phone, 12 s)      | –        | 28 ครั้ง รวม 1.77 s      | 29 ครั้ง รวม 1.98 s           |
| แชตยาว 300 ข้อความ       | เวลาเปิด                     | –        | 862 ms / **4,789 ms**    | 435–478 ms / 2,148–2,194 ms   |
|                          | CLS                          | ≤ 0.1    | **0.313 / 0.578** ❌     | 0 / 0.023                     |
|                          | long task ยาวสุด (phone)     | –        | 412 ms                   | 346–391 ms                    |
|                          | เลื่อนทั้งแชต (phone)        | –        | 58 fps, เฟรมแย่สุด 33 ms | 53 fps, เฟรมแย่สุด 217–250 ms |

ทุกค่าหลังแก้ผ่านเกณฑ์ LCP/INP/CLS ทั้ง desktop และ phone (lab)

## สิ่งที่พบและแก้

| #    | ปัญหา                                                                                                                         | หลักฐาน                                     | การแก้                                                                                                                                    | ผล                                               |
| ---- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| F-01 | React ถูก rolldown ใส่ไว้ใน chunk `tiptap` ทำให้ทุกหน้าโหลด editor ทั้งตัว                                                    | initial JS+CSS 1,663 KB raw / 477 KB gzip   | `web/vite.config.ts` แยก `react`/`react-dom`/`scheduler` เป็น chunk `react`                                                               | 1,181 KB / 327 KB gzip (−31%), LCP phone −380 ms |
| F-02 | รูปประกอบ (`Art`) ไม่มีขนาด หน้าเลื่อนเมื่อรูปโหลดเสร็จ                                                                       | sign-in phone CLS 0.085                     | `web/src/components.tsx` ใส่ `width`/`height` ตามไฟล์จริง                                                                                 | 0.001                                            |
| F-03 | แชตยาว render ทุกข้อความพร้อมกัน (~10k DOM nodes) + เลื่อนลงล่างระหว่าง render                                                | phone เปิด 4.8 s, CLS 0.58                  | `web/src/ChatTranscript.tsx` แสดง 40 turn ล่าสุดก่อน ที่เหลือเติมทีละ 60 ตอน idle และคงตำแหน่ง scroll ไว้ (Safari ไม่มี scroll anchoring) | 2.2 s, CLS 0.02                                  |
| F-04 | ตัว render markdown โหลดหลังเปิดแชต คำตอบเปลี่ยนจากข้อความธรรมดาเป็น markdown (สูงไม่เท่ากัน)                                 | shift 0.087 ที่ `article.message.assistant` | `web/src/ChatAnswer.tsx` `preloadChatAnswer()` โหลดตอน browser ว่างหลังเปิดแอป                                                            | shift นี้หายไป                                   |
| F-05 | คำถามแรกจากหน้า home: layout เปลี่ยนหลัง 3 round trip (สร้างงาน → run.start → session.read) เกิน 500 ms หลังกด จึงนับเป็น CLS | phone ask CLS 0.098–0.118                   | `web/src/Chat.tsx` แสดง turn ของคำถามทันที (`pending`) ระหว่างรอ                                                                          | layout เปลี่ยนภายใน 500 ms หลังกด                |
| F-06 | top bar บนมือถือสูงขึ้น 25 px เมื่อเปิดงาน (บรรทัด "ส่วนตัว" + ปุ่ม 44 px)                                                    | `div.topbar-title h24→64`                   | `web/src/styles.css` ให้ top bar สูง 65 px ทั้งสองสถานะ, ปุ่มเมนูยื่นเกินบรรทัดโดยยังกดได้ 44 px                                          | shift นี้หายไป (+5 px บนหน้า home)               |

## ปัญหาที่เหลือ (ยังไม่แก้)

- **P2 แถบปุ่ม composer บนมือถือขึ้นบรรทัดใหม่เมื่อมีงาน** (แนบไฟล์ + เลือก AI + โน้ต กว้างเกิน 186 px) ทำให้ composer สูงขึ้น 48 px
  shift ~0.03 ยังผ่านเกณฑ์ แต่ต้องตัดสินใจเรื่องหน้าตา (เช่นย่อ select เป็นไอคอน) ตามหลัก minimal ของเจ้าของ
- **P2 คำตอบยาวระหว่าง stream บนมือถือช้า**: long task ~29 ครั้ง/12 s เพราะ markdown ทั้งคำตอบถูก parse ใหม่ทุก 80 ms
  INP ยังดี (24 ms) แต่กินแบตเตอรี่/CPU บนเครื่องช้า ทางแก้: render เฉพาะ block สุดท้ายที่ยังเปลี่ยน (memo ต่อ block)
- **P2 แชตยาวหลังเติมครบยังมี ~9.9k DOM nodes** และการเลื่อนเร็วระหว่างที่กำลังเติมมีเฟรมสะดุด ~250 ms บน phone ช้า
  ถ้าผู้ใช้มีแชตเกิน ~500 ข้อความควรเปลี่ยนเป็น virtualization (render เฉพาะที่อยู่บนจอ)
- **P1 production ไม่บีบอัด (gzip)**: nginx ที่ :10000 ส่ง JS/CSS แบบไม่บีบอัด initial 1.70 MB แทน 488 KB (ก่อนแก้ F-01)
  ผ่าน Wi-Fi/4G ช้า LCP จริงจะแย่กว่าใน lab มาก แก้แล้วใน `deploy/production/nginx.conf` แต่ยังไม่ได้ใส่ใน nginx ที่ใช้งานจริง
  (ต้องให้เจ้าของอนุมัติ)
- **P3 chunk ใหญ่ที่โหลดตามต้องการ**: `chat-markdown` 435 KB, mermaid/elk 1.5 MB, pdf worker 1.26 MB โหลดเฉพาะเมื่อใช้
  ไม่กระทบหน้าแรก แต่แชตแรกที่มี diagram บนมือถือจะรอนาน
- ยังไม่ได้วัด: Safari/iOS จริง, Android จริง, memory leak ในแท็บที่เปิดทั้งวัน (วัดได้แค่ heap หลังแต่ละสถานการณ์ 5–50 MB),
  field data จากผู้ใช้จริง (ยังไม่มี RUM เก็บ web-vitals)
