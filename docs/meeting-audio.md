# ถอดเสียงประชุมใน Cloud Workspace

แบบเดียวกับ "อัดเสียงประชุม" ของ STeP Desktop (เจ้าของเลือก 2026-12-05): อัดเสียงจากไมค์ได้สูงสุด 60 นาที กดหยุดแล้วถอด
เป็นข้อความ ไม่ได้ขึ้นข้อความสดระหว่างประชุม หรือแนบไฟล์เสียงจากมือถือ (m4a, mp3, wav, ogg, webm, flac, aac) ก็ได้
บทถอดความเป็นไฟล์ `.md` ในเอกสารของคนนั้น แนบเข้าคำขอถัดไปเหมือนไฟล์อื่น แล้วใช้ Skill สรุปประชุมต่อ

```
เว็บ (ตัวอัดเสียงของ Desktop) ──► Gateway: ไฟล์เสียงรอคิวใน data/meeting-audio (0600) ──unix socket──►
ตัวถอดเสียง (deploy/thai-asr, ไม่มีเครือข่าย): ffmpeg → 16 kHz → ตัดตามช่วงเงียบ ≤ 25 วิ → Typhoon ASR (sherpa-onnx)
──► บทถอดความ ──► Gateway บันทึกเป็นไฟล์ใน Workspace แล้วลบไฟล์เสียงทันที
```

- โมเดล: Typhoon ASR Real-Time (SCB 10X, 115M, CC-BY-4.0) ไฟล์ INT8 ONNX และ sherpa-onnx v2.0.3 ชุดเดียวกับ Desktop
  ติดตั้งด้วยตัวติดตั้งของ Desktop (`harness/desktop/electron/local-whisper.ts`, ตรวจ SHA-256 ทุกไฟล์) ตัวบริการตรวจ
  SHA-256 ซ้ำทุกครั้งที่เริ่ม ไฟล์ไม่ตรงจะไม่เริ่ม
- ต่างจาก Desktop หนึ่งจุด: Desktop ตัดเสียงช่วงละ 2 นาที เว็บตัดที่ช่วงเงียบไม่เกิน 25 วินาที เพราะวัดบน ik-node-01
  (2026-12-05, FLEURS ไทย 20 ประโยค) ป้อนทีละประโยคผิด 8.3% ตัวอักษร แต่ป้อนรวด 230 วินาทีผิด 13.6% (ข้อความหาย)
  บทถอดความยังขึ้นย่อหน้าใหม่พร้อมเวลา `[mm:ss]` ทุกราว 2 นาทีเหมือน Desktop
- ความเร็วบน ik-node-01 (4 thread): เร็วกว่าเวลาจริงราว 17 เท่า ประชุม 1 ชั่วโมงราว 3–4 นาที RAM ราว 2 GB ขณะอ่าน
- ถอดทีละไฟล์ทั้งเครื่อง (คิวสูงสุด 10 รวมไฟล์ที่กำลังอัปโหลด) แต่ละคนส่งได้ทีละไฟล์ เมื่อยกเลิกงาน
  คิวถัดไปรอให้ตัวถอดเสียงคืนช่องได้สูงสุด 15 วินาที งานถอดเสียงมีเวลาสูงสุด 15 นาที
  โควตา 240 นาทีเสียงต่อคนต่อวัน (`STEP_ASR_MINUTES_PER_DAY`)
  นับในหน่วยความจำ Gateway restart แล้วเริ่มนับใหม่ และไฟล์ที่รอคิวอยู่ถูกลบ (ต้องส่งใหม่)
- ความเป็นส่วนตัว: เสียงไม่ออกจากเครื่อง ไฟล์เสียงลบทันทีเมื่อถอดเสร็จ ล้ม หรือยกเลิก container ไม่มีเครือข่ายและเก็บไฟล์ใน
  `/tmp` (tmpfs) เท่านั้นขณะอ่าน audit มีแค่ใคร/Workspace/ผล ไม่มีชื่อไฟล์หรือข้อความ ส่วน AI ขององค์กรเห็นเฉพาะข้อความ
  ที่ถอดแล้วเมื่อพนักงานส่งคำขอพร้อมไฟล์นั้น
- backup เก็บบทถอดความใน Workspace และข้ามโฟลเดอร์พักไฟล์เสียง `meeting-audio`
- เว็บ: ปุ่มไมค์ขึ้นเมื่อเลือก Skill `meeting-summary` หรือเครื่องมือรายงานการประชุม (แบบ Desktop) แนบไฟล์เสียงได้ทุกเมื่อ
  ที่ server มีตัวถอดเสียง ถ้าถอดไม่สำเร็จ แถบอัดเสียงเก็บเสียงไว้ให้ลองใหม่หรือบันทึกลงเครื่อง

## Route (Gateway)

- `GET /api/meeting-audio/status` → `{ available, minutesLeft }`
- `POST /api/workspaces/:ws/meeting-audio?type=<mime>&name=<ชื่อไฟล์ ถ้าเป็นไฟล์ที่เลือก>` body = เสียง (≤ 200 MB) → 202 งาน
- `GET /api/meeting-audio/:id`, `POST /api/meeting-audio/:id/cancel` เฉพาะเจ้าของ (คนอื่นได้ 404)

## ติดตั้งบน ik-node-01 (ต้องให้เจ้าของพิมพ์อนุมัติก่อน)

1. คัดลอก `deploy/thai-asr/` ไปที่ `~/step-thai-asr` ใส่ `STEP_REPO=<checkout ของ Webapp ที่ Gateway ใช้>` ใน `.env`
   แล้ว `mkdir -p engine run`
2. `docker compose build` แล้ว `docker compose run --rm install` (ดาวน์โหลดราว 190 MB ครั้งเดียว)
3. `docker compose up -d asr` แล้วตรวจ `curl -s --unix-socket run/asr.sock http://asr/health` ได้ `{"ok":true,...}`
4. ตั้ง `STEP_ASR_SOCKET=/home/<user>/step-thai-asr/run/asr.sock` ในไฟล์ environment ที่ Gateway ใช้ สำหรับ Docker ให้ mount
   `~/step-thai-asr/run` เข้า container ที่ path เดียวกัน สำหรับ systemd ให้คง path บน host ใน `gateway-host.env`
   แล้วเริ่ม Gateway ใหม่
5. nginx หน้าเว็บ (สองจุด):
   - `client_max_body_size` ของ `/gateway/` ตอนนี้ 30m: อัดในเว็บใช้ราว 14 MB/ชม. แต่ไฟล์ m4a จากมือถือราว 60 MB/ชม.
     จึงควรเป็น 200m (เท่าเพดานของ Gateway) หรือเท่าที่ตกลง
   - header `Permissions-Policy` ตอนนี้มี `microphone=()` ซึ่งปิดไมค์ทั้งหน้า ต้องเปลี่ยนเป็น `microphone=(self)` ไม่งั้นกดอัดแล้วเบราว์เซอร์ปฏิเสธทันที
     (การเลือกไฟล์เสียงยังใช้ได้)
   - Gateway รันเป็น uid 1000 ตรงกับตัวถอดเสียง socket (0660) จึงเชื่อมกันได้โดยไม่ต้องเปิดสิทธิ์เพิ่ม

## ตรวจหลังเปลี่ยน Gateway

- จากบัญชีที่รัน Gateway ตรวจ `curl -fsS --unix-socket "$STEP_ASR_SOCKET" http://asr/health` และจากเว็บที่ลงชื่อแล้วตรวจ
  ว่า `/gateway/api/meeting-audio/status` ตอบ `available: true`
- ตรวจ response header ของหน้าเว็บ `:10000` ว่าอนุญาต `microphone=(self)` แล้วเลือก Skill สรุปประชุม อัดเสียงตัวอย่างสั้น ๆ
  กดหยุด และเปิดไฟล์ `.md` ที่แนบเข้าช่องแชต ทดสอบแยกอีกครั้งด้วยการเลือกไฟล์เสียง
- Browser test ใช้บัญชีสังเคราะห์และเสียงจาก Web Audio ผ่าน `MediaRecorder` จริงของเบราว์เซอร์ จนอ่านไฟล์ `.md` จาก Gateway ได้

## ปิด

ลบ `STEP_ASR_SOCKET` ออกจาก `gateway.env` แล้ว recreate Gateway (ปุ่มไมค์หายเอง) จากนั้น `docker compose down` ใน `~/step-thai-asr`
