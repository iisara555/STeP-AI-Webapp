# ถอดเสียงประชุมใน Cloud Workspace

แบบเดียวกับ "อัดเสียงประชุม" ของ STeP Desktop (เจ้าของเลือก 2026-12-05): อัดเสียงจากไมค์ได้สูงสุด 60 นาที กดหยุดแล้วถอด
เป็นข้อความ ไม่ได้ขึ้นข้อความสดระหว่างประชุม หรือแนบไฟล์เสียงจากมือถือ (m4a, mp3, wav, ogg, webm, flac, aac) ก็ได้
บทถอดความเป็นไฟล์ `.md` ในเอกสารของคนนั้น แนบเข้าคำขอถัดไปเหมือนไฟล์อื่น แล้วใช้ Skill สรุปประชุมต่อ

```
เว็บ (ตัวอัดเสียงของ Desktop) ──► Gateway: ไฟล์เสียงรอคิวใน data/meeting-audio (0600) ──unix socket──►
ตัวถอดเสียง (deploy/thai-asr, ไม่มีเครือข่าย): ffmpeg → 16 kHz → ตัดตามช่วงเงียบ ≤ 25 วิ → OpenThai 2.1 ASR Edge (TDT ONNX)
──► บทถอดความ ──► Gateway บันทึกเป็นไฟล์ใน Workspace แล้วลบไฟล์เสียงทันที
```

- ค่าเริ่มต้นคือ OpenThai 2.1 ASR Edge รุ่น `20261205` หัว TDT รันบน CPU ตรวจ SHA-256 ตอนติดตั้งและเริ่มตัวบริการ
  [โมเดลและสัญญาอนุญาตของ iApp](https://huggingface.co/iapp/OpenThai2.1-ASR-Edge-20261205)
- ตรวจสิทธิ์ OpenThai สำหรับการใช้งานจริงในนามองค์กรก่อนสลับโมเดล สัญญาอนุญาตนับผู้รับสิทธิ์และหน่วยงานในกลุ่ม
  โดยใช้เกณฑ์งบประมาณหรือรายจ่ายสำหรับหน่วยงานที่มีงบเป็นแหล่งหลัก
- เลือก Typhoon ASR Real-Time ได้ผ่าน `STEP_ASR_MODEL=typhoon-asr-realtime` ผลเดิมบน ik-node-01 (4 เธรด) คือราว 17 เท่าของเวลาจริงและ RAM ราว 2 GB
- OpenThai ผ่านการติดตั้งและถอดเสียงไทย FLEURS 3 คลิปใน container ทดสอบบน ik-node-01 โดยปิดเครือข่าย
  คลิปสั้น 5–6 วินาทีใช้เวลา 0.74–0.76 วินาทีต่อคำขอ และหน่วยความจำสูงสุดราว 415 MiB ในการทดสอบนี้
  [ชุดข้อมูล FLEURS](https://huggingface.co/datasets/google/fleurs)
- บทถอดความประชุมขึ้นย่อหน้าใหม่พร้อมเวลา `[mm:ss]` ทุกราว 2 นาที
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
- ปุ่มพิมพ์ด้วยเสียงอยู่ข้างปุ่มส่งในแชต อัดได้สูงสุด 60 วินาทีและใช้คิวเดียวกับการถอดประชุม ข้อความกลับเข้าช่องพิมพ์ให้แก้ก่อนส่ง ผลอยู่ในหน่วยความจำ Gateway 5 นาทีและมีเฉพาะเจ้าของที่อ่านได้

## Route (Gateway)

- `GET /api/meeting-audio/status` → `{ available, minutesLeft }`
- `POST /api/workspaces/:ws/meeting-audio?type=<mime>&name=<ชื่อไฟล์ ถ้าเป็นไฟล์ที่เลือก>` body = เสียง (≤ 200 MB) → 202 งาน
- เพิ่ม `mode=dictation` สำหรับ WAV PCM mono 16 kHz สูงสุด 60 วินาที งานสำเร็จคืน `text` สำหรับช่องแชต
- `GET /api/meeting-audio/:id`, `POST /api/meeting-audio/:id/cancel` เฉพาะเจ้าของ (คนอื่นได้ 404)

## ติดตั้งบน ik-node-01 (ต้องให้เจ้าของพิมพ์อนุมัติก่อน)

1. คัดลอก `deploy/thai-asr/` ไปที่ `~/step-thai-asr` ใส่ `STEP_REPO=<checkout ของ Webapp ที่ Gateway ใช้>` ใน `.env`
   แล้ว `mkdir -p engine run`
2. `docker compose build` แล้ว `docker compose run --rm install` เพื่อติดตั้ง OpenThai ก่อน restart (ไฟล์โมเดลราว 141 MB)
3. `docker compose up -d asr` แล้วตรวจ `curl -s --unix-socket run/asr.sock http://asr/health` ได้ `{"ok":true,...}`
4. ตั้ง `STEP_ASR_SOCKET=/home/<user>/step-thai-asr/run/asr.sock` ในไฟล์ environment ที่ Gateway ใช้ สำหรับ Docker ให้ mount
   `~/step-thai-asr/run` เข้า container ที่ path เดียวกัน สำหรับ systemd ให้คง path บน host ใน `gateway-host.env`
   แล้วเริ่ม Gateway ใหม่
5. nginx หน้าเว็บ (สองจุด):
   - `client_max_body_size` ของ `/gateway/` ตอนนี้ 30m: อัดในเว็บใช้ราว 14 MB/ชม. แต่ไฟล์ m4a จากมือถือราว 60 MB/ชม.
     จึงควรเป็น 200m (เท่าเพดานของ Gateway) หรือเท่าที่ตกลง
   - ใช้ `Permissions-Policy` ตาม template ซึ่งกำหนด `microphone=(self)` ให้หน้าเว็บขอสิทธิ์ไมโครโฟนจากเบราว์เซอร์ได้
   - Gateway รันเป็น uid 1000 ตรงกับตัวถอดเสียง socket (0660) จึงเชื่อมกันได้โดยไม่ต้องเปิดสิทธิ์เพิ่ม

## ตรวจหลังเปลี่ยน Gateway

- จากบัญชีที่รัน Gateway ตรวจ `curl -fsS --unix-socket "$STEP_ASR_SOCKET" http://asr/health` และจากเว็บที่ลงชื่อแล้วตรวจ
  ว่า `/gateway/api/meeting-audio/status` ตอบ `available: true`
- ตรวจ response header ของหน้าเว็บ `:10000` ว่าอนุญาต `microphone=(self)` แล้วเลือก Skill สรุปประชุม อัดเสียงตัวอย่างสั้น ๆ
  กดหยุด และเปิดไฟล์ `.md` ที่แนบเข้าช่องแชต ทดสอบแยกอีกครั้งด้วยการเลือกไฟล์เสียง
- Browser test ใช้บัญชีสังเคราะห์และเสียงจาก Web Audio ผ่าน `MediaRecorder` จริงของเบราว์เซอร์ จนอ่านไฟล์ `.md` จาก Gateway ได้
- กดไมค์ข้างปุ่มส่งในแชตทั่วไป พูดแล้วกดหยุด ตรวจว่าข้อความต่อท้ายร่างเดิมและยังแก้ได้ก่อนส่ง

## ปิด

ลบ `STEP_ASR_SOCKET` ออกจาก `gateway.env` แล้ว recreate Gateway (ปุ่มไมค์หายเอง) จากนั้น `docker compose down` ใน `~/step-thai-asr`
