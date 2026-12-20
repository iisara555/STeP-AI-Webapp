# เบราว์เซอร์ทำงานแทน (task browser)

ให้ผู้ช่วยบนเว็บเปิดเว็บไซต์ กด และกรอกฟอร์มได้แบบ `browser_control` ของ STeP Desktop
(`harness/desktop/electron/browser-agent.ts`) แต่เบราว์เซอร์อยู่บนเครื่ององค์กร (sidecar `step-browser`)
ไม่ใช่เครื่องพนักงาน พนักงานเห็นหน้าเว็บในแชตและกด "ควบคุมเอง" เพื่อล็อกอินหรือแก้ CAPTCHA ได้

ปิดเป็นค่าเริ่มต้น เปิดแล้วยังไม่มี Vault (เก็บรหัสผ่าน) ซึ่งเป็นงานถัดไป

## ทางเดินของคำขอ

```
AI ใน runtime ──browser_control──▶ hostCall('browser') ──▶ Gateway (browser-actions.ts)
                                                              │ ตรวจสวิตช์ / กลุ่มทดลอง / admin policy / run / โควตา
                                                              │ ถามพนักงาน (การ์ดในแชต) เมื่อต้องถาม
                                                              ▼
                                              sidecar /session/* (token ของ Gateway เท่านั้น)
                                                              ▼
                                   Chromium context ต่อแชต (sessions.ts) ──▶ egress proxy (กัน LAN/อินทราเน็ต)
เว็บ (BrowserPanel.tsx) ◀── /api/workspaces/:ws/conversations/:id/browser[/:tab/screenshot|input] ── Gateway
```

- runtime ไม่ถือ token ของการกระทำ (`STEP_BROWSER_ACTION_TOKEN`) มีแค่ token อ่านหน้าเว็บ (`STEP_BROWSER_TOKEN`)
  จึงกดหรือกรอกเองโดยไม่ผ่าน Gateway ไม่ได้ ทั้งสองค่าต้องไม่ซ้ำกัน
- 1 แชต = 1 Chromium context (คุกกี้แยก ไม่เขียนดิสก์) สูงสุด 2 แท็บต่อแชต 8 แชตพร้อมกันทั้งเครื่อง
  ปิดเองเมื่อไม่มีใครใช้ 15 นาที คนอื่นหรือแชตอื่นเข้าแท็บนี้ไม่ได้ (owner key = SHA-256 ของ user + Workspace + แชต)
- แท็บผูกกับเว็บที่เปิด ไปเว็บอื่นต้องสั่งเปิดใหม่ (และขออนุญาตใหม่) ไม่มี pop-up ดาวน์โหลด สิทธิ์กล้อง/ไมค์ หรือ dialog
- AI สั่งได้แค่ผ่าน ref จาก snapshot ล่าสุด (สคริปต์ชุดเดียวกับ Desktop ใน `page-scripts.ts` รันใน isolated world)
  หน้าเว็บแก้ helper หรือปลอม ref ไม่ได้ และ AI ส่ง JavaScript เองไม่ได้
- หน้าเว็บที่มีช่องรหัสผ่าน: snapshot ไม่มีปุ่มและข้อความ (`requiresManualLogin`) AI ต้องขอให้พนักงานล็อกอินเอง

## เมื่อไรถามพนักงาน

ตามโหมดอัตโนมัติของ Desktop (เว็บไม่มีโหมดถามทุกครั้ง):

| การกระทำ                                                              | ถามไหม                    |
| --------------------------------------------------------------------- | ------------------------- |
| เปิดเว็บใหม่ในแชตนี้                                                  | ถามครั้งแรกของแต่ละเว็บ   |
| เปิดที่อยู่ที่มี `?` หรือ `#`                                         | ถามทุกครั้ง               |
| อ่าน, กดทั่วไป, กรอกข้อความ                                           | ไม่ถาม (ดูได้ในแผงเว็บ)   |
| ขั้นสุดท้าย (ปุ่ม submit, ส่ง ชำระ สั่งซื้อ ยืนยัน ลบ จอง ลงทะเบียน…) | ถามเสมอ                   |
| งานตั้งเวลา                                                           | ใช้ไม่ได้ (ไม่มีคนอนุญาต) |

ข้อความที่ AI จะกรอกผ่านการตรวจข้อมูลส่วนบุคคลก่อน (เลขบัตรประชาชน ฯลฯ ถูกกันไว้) สิ่งที่พนักงานพิมพ์เองตอน
"ควบคุมเอง" ส่งตรงไปหน้าเว็บ ไม่ผ่าน AI และไม่ลง log

## บันทึกตรวจสอบ

ทุกการกระทำลง audit ของ Gateway (`browser.open|read|click|fill|close`, ผล, รหัสผิดพลาด) ตามกติกาของ `audit.ts`
ที่ไม่เก็บชื่อเว็บหรือค่าที่กรอก โควตา `STEP_BROWSER_ACTIONS_PER_DAY` (ค่าเริ่ม 400 ต่อคนต่อวัน นับ open/click/fill)

## เปิดใช้บน ik-node-01

1. สร้าง token ใหม่ (ห้ามใช้ค่าเดียวกับ `STEP_BROWSER_TOKEN`): `openssl rand -hex 32`
2. ใส่ `STEP_BROWSER_ACTION_TOKEN=<ค่า>` ใน `.env` ของ `deploy/browser` แล้ว `docker compose up -d --build browser`
   (`/health` จะมี `tasks`)
3. ใส่ใน `gateway-host.env` (และ `gateway.env`):
   `STEP_BROWSER_ACTION_TOKEN=<ค่าเดียวกัน>` และ `STEP_BROWSER_ACTIONS=admins` (ทดลองเฉพาะ `STEP_ADMINS`)
   หรือ `all` (ทุกคน) แล้ว `systemctl --user restart step-gateway` (log: `Task browser: admins`)
4. ปิด: ลบ `STEP_BROWSER_ACTIONS` หรือตั้ง `off` แล้ว restart Gateway หรือปิด "เปิดใช้ Web Browser และค้นเว็บ" ในหน้าแอดมิน
   (มีผลทันที เบราว์เซอร์ทั้งอ่านและทำงานแทน)

## ข้อจำกัดตอนนี้

- ทุกคนออกเน็ตด้วย IP เดียวของ ik-node-01 บางเว็บจะขึ้น CAPTCHA บ่อยกว่าบนเครื่องพนักงาน
- อินทราเน็ตมหาวิทยาลัย (MIS ฯลฯ) ยังถูกกันตามที่ตัดสินใจ 2026-12-04
- ยังไม่มี Vault, ยังไม่มี `browser_vision` (ส่งภาพหน้าจอให้ AI), ยังไม่หาปุ่มที่หน้าเว็บผูก click listener เอง
  ผ่าน DevTools (Desktop `markListeners`) จึงอาศัย cursor:pointer แทน
- แท็บยังไม่ปิดทันทีเมื่อลบแชตหรือถอนสิทธิ์คน (ปิดเองภายใน 15 นาที)
