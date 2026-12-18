# ถอดเสียงประชุมใน Cloud Workspace

แบบเดียวกับ "อัดเสียงประชุม" ของ STeP Desktop (เจ้าของเลือก 2026-12-05): อัดเสียงจากไมค์ได้สูงสุด 60 นาที กดหยุดแล้วถอด
เป็นข้อความ ไม่ได้ขึ้นข้อความสดระหว่างประชุม หรือแนบไฟล์เสียงจากมือถือ (m4a, mp3, wav, ogg, webm, flac, aac) ก็ได้
บทถอดความเป็นไฟล์ `.md` ในเอกสารของคนนั้น แนบเข้าคำขอถัดไปเหมือนไฟล์อื่น แล้วใช้ Skill สรุปประชุมต่อ

```
เว็บ (ตัวอัดเสียงของ Desktop) ──► Gateway: ไฟล์เสียงรอคิวใน data/meeting-audio (0600) ──unix socket──►
ตัวถอดเสียง (deploy/thai-asr, ไม่มีเครือข่าย): ffmpeg → 16 kHz → ตัดตามช่วงเงียบ ≤ 25 วิ → Paxa PoopeyASR 50M ONNX (int8)
──► บทถอดความ ──► Gateway บันทึกเป็นไฟล์ใน Workspace แล้วลบไฟล์เสียงทันที
```

- ค่าเริ่มต้นคือ **Paxa PoopeyASR 50M ONNX (int8)** ([`pythainlp/pythaiasr-paxa-poopeyasr-50m-onnx`](https://huggingface.co/pythainlp/pythaiasr-paxa-poopeyasr-50m-onnx),
  ฐานจาก [`paxalabs/paxa-poopeyasr-50m`](https://huggingface.co/paxalabs/paxa-poopeyasr-50m), สัญญาอนุญาต CC BY-SA 4.0)
  ขนาด ~55 MB รันบน CPU ด้วย Pure NumPy + ONNX Runtime (`poopey_runner.py`, Apache-2.0) รองรับทั้งภาษาไทย
  ไทย-อังกฤษสลับคำ และคำเมือง/อีสาน ตรึง revision และขนาด/SHA-256 ครบทุกไฟล์ทั้งตอนติดตั้งและตอนเริ่มบริการ
- โมเดลทางเลือกใน `engine/` สำหรับสลับกลับได้ทันทีผ่าน `STEP_ASR_MODEL`:
  - `visai-openspeech-beam4` — [VISAI OpenSpeech](https://huggingface.co/VISAI-AI/visai-openspeech-offline-flash-preview)
    (CC BY-SA 4.0, ราว 1.75 GB, ใช้ RAM ~3.6–4.2 GB)
  - `typhoon-asr-realtime` — Typhoon ASR Real-Time (sherpa-onnx, ราว 150 MB)
- ผลอ้างอิงเดิมของ VISAI / Typhoon (วัด 2026-12-11 บน FLEURS ไทยชุด test 100 ประโยค):

  | ตัวถอดเสียง                   | CER ทั้ง 100 | CER 70 ประโยคที่ไม่มีตัวเลข | ความเร็ว               | RAM สูงสุด |
  | ----------------------------- | ------------ | --------------------------- | ---------------------- | ---------- |
  | VISAI beam 4 + วรรคตอน/ตัวเลข | 7.6%         | 5.5%                        | ราว 18–20 เท่าเวลาจริง | 3.6–4.2 GB |
  | Typhoon ASR Real-Time         | 13.6%        | 7.5%                        | ราว 18 เท่าเวลาจริง    | 2.3 GB     |

  CER นับตัวอักษรหลังตัดช่องว่างและวรรคตอน คำตอบอ้างอิงของ FLEURS เขียนตัวเลขเป็นตัวเลข Typhoon เขียนเป็นคำ
  จึงเทียบ 70 ประโยคที่ไม่มีตัวเลขแยกไว้ด้วย ผ่านทั้งท่อ (webm 32 kbps → ffmpeg → ตัดช่วงเงียบ) เสียง 3 นาทีได้ CER 7.2%
  ใช้ 16 วินาทีรวมโหลดโมเดล และ 9 วินาทีเมื่อโมเดลโหลดค้างอยู่ ความเร็วบน ik-node-01 ยังต้องวัดซ้ำก่อนเปิดใช้

- เลือก Typhoon ASR Real-Time ได้ผ่าน `STEP_ASR_MODEL=typhoon-asr-realtime` (ไฟล์อยู่ใน `engine/` คนละโฟลเดอร์ จึงสลับกลับได้ทันที)
- ผู้ดูแลเลือกโมเดลได้เองที่หน้า **ผู้ดูแลระบบ → AI และเครดิต → ถอดเสียงประชุม** (ดูหัวข้อถัดไป)

## ผู้ดูแลเลือกโมเดลถอดเสียง

- ตัวถอดเสียงตรวจ SHA-256 ของทุกโมเดลที่พบใน `engine/` ตอนเริ่ม แล้วบอกใน `GET /health` เป็น `models` (ค่าเริ่มต้นคือ
  `STEP_ASR_MODEL` ซึ่งต้องติดตั้งอยู่เสมอ) หน้า admin แสดงทั้ง 3 ตัว ตัวที่ยังไม่ติดตั้งกดเลือกไม่ได้
- ตัวเลือกเก็บใน `data/admin-policy.json` (`asr.model`, 0600) มีผลกับไฟล์เสียงถัดไปทันทีไม่ต้อง restart เลือกตัวค่าเริ่มต้น
  = กลับไปตาม `STEP_ASR_MODEL` บันทึกใน Audit Log เป็น `admin.asr.model`
- Gateway ส่งชื่อโมเดลใน header `X-Step-Asr-Model` ทุกงาน งานที่กำลังถอดอยู่ใช้โมเดลเดิมจนเสร็จ งานที่รอคิวใช้ตัวใหม่
  ถ้าโมเดลที่เลือกหายไปจาก `engine/` ตัวถอดเสียงตอบ `ASR_MODEL_UNAVAILABLE` ก่อนรับเสียง แล้ว Gateway ถอดด้วยค่าเริ่มต้นแทน
- โหลดไว้ในหน่วยความจำทีละโมเดลเท่านั้น ก่อนอ่านด้วยตัวหนึ่ง ตัวอื่นคืนหน่วยความจำ (VISAI ราว 4 GB) จึงอยู่ใน `mem_limit: 6g` เดิม
  สลับไปมาครั้งแรกเสียเวลาโหลดโมเดลราว 5 วินาที
- ติดตั้งโมเดลเพิ่ม (ต้องใช้เครือข่าย จึงทำผ่าน service `install` เท่านั้น ไม่ใช่จากหน้าเว็บ):
  `docker compose run --rm -e STEP_ASR_MODEL=visai-openspeech-beam4 install` (หรือ `typhoon-asr-realtime`) แล้ว
  `docker compose up -d asr` ให้ตัวถอดเสียงตรวจไฟล์ใหม่ ตัวใหญ่ทำให้เริ่มบริการช้าลงเพราะตรวจ SHA-256 (VISAI 1.75 GB)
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
2. `docker compose build` แล้ว `docker compose run --rm install` เพื่อติดตั้ง Paxa PoopeyASR 50M INT8 ก่อน restart (ราว 55 MB)
3. `docker compose up -d asr` แล้วตรวจ `curl -s --unix-socket run/asr.sock http://asr/health` ได้ `{"ok":true,"busy":false,"model":"paxa-poopeyasr-50m-int8"}`
4. ตั้ง `STEP_ASR_SOCKET=/home/<user>/step-thai-asr/run/asr.sock` ในไฟล์ environment ที่ Gateway ใช้ สำหรับ Docker ให้ mount
   `~/step-thai-asr/run` เข้า container ที่ path เดียวกัน สำหรับ systemd ให้คง path บน host ใน `gateway-host.env`
   แล้วเริ่ม Gateway ใหม่
5. nginx หน้าเว็บ (สองจุด):
   - `client_max_body_size` ของ `/gateway/` ตอนนี้ 30m: อัดในเว็บใช้ราว 14 MB/ชม. แต่ไฟล์ m4a จากมือถือราว 60 MB/ชม.
     จึงควรเป็น 200m (เท่าเพดานของ Gateway) หรือเท่าที่ตกลง
   - ใช้ `Permissions-Policy` ตาม template ซึ่งกำหนด `microphone=(self)` ให้หน้าเว็บขอสิทธิ์ไมโครโฟนจากเบราว์เซอร์ได้
   - Gateway รันเป็น uid 1000 ตรงกับตัวถอดเสียง socket (0660) จึงเชื่อมกันได้โดยไม่ต้องเปิดสิทธิ์เพิ่ม

## AI Note บนมือถือและการแยกผู้พูด

เมื่อส่งเสียงด้วย `mode=note` Gateway ใช้คิว โควตาและสิทธิ์ของเจ้าของแบบเดียวกับเสียงประชุม ส่งข้อความพร้อมเวลาให้เจ้าของ
แล้วลบไฟล์ชั่วคราว โดยไม่สร้างเอกสารในพื้นที่ทำงาน ผู้ใช้แก้ต้นฉบับได้ก่อนสั่งสรุป ระบบตัดคำฟุ่มเฟือยที่แยกเป็นคำ
เฉพาะสำเนาที่จะสรุป และใช้ privacy gate ก่อนส่งข้อความให้ AI ขององค์กร

การแยกเสียงด้วย [Sherpa ONNX](https://github.com/k2-fsa/sherpa-onnx/blob/master/python-api-examples/offline-speaker-diarization.py)
เป็นทางเลือก ปิดไว้โดยค่าเริ่มต้น ใช้ CPU ภายในบริการถอดเสียงและเริ่มนับผู้พูดใหม่ทุกไฟล์
เมื่อผู้ดูแลได้รับอนุมัติให้ติดตั้ง ให้ตรวจสิทธิ์การใช้โมเดลและติดตั้งในโฟลเดอร์ของ Compose ดังนี้

1. วาง `model.onnx` จาก [ชุด segmentation](https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-segmentation-models/sherpa-onnx-pyannote-segmentation-3-0.tar.bz2)
   ที่ `engine/speakers/segmentation.onnx` และวาง [โมเดล 3D-Speaker](https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx)
   ที่ `engine/speakers/embedding.onnx` ตัวอ่านตรวจ SHA-256 ทั้งสองไฟล์ตาม `server/src/meeting-asr/speakers.py`
2. ตั้ง `STEP_ASR_SPEAKERS=on` ใน `.env` ของบริการเสียง แล้วเรียก `docker compose up -d --build asr`
3. ลองไฟล์ทดสอบที่มีสองเสียงสลับกันใน AI Note ตรวจเวลาและลำดับผู้พูด เสียงพูดพร้อมกันหรือสั้นมากอาจแยกผิด
   หากอ่านโมเดลไม่ได้ ระบบจะยังคืนข้อความตามเวลา หากต้องการปิด ตั้งค่าเป็น `off` แล้วเรียก `docker compose up -d asr`

## ตรวจหลังเปลี่ยน Gateway

- จากบัญชีที่รัน Gateway ตรวจ `curl -fsS --unix-socket "$STEP_ASR_SOCKET" http://asr/health` และจากเว็บที่ลงชื่อแล้วตรวจ
  ว่า `/gateway/api/meeting-audio/status` ตอบ `available: true`
- ตรวจ response header ของหน้าเว็บ `:10000` ว่าอนุญาต `microphone=(self)` แล้วเลือก Skill สรุปประชุม อัดเสียงตัวอย่างสั้น ๆ
  กดหยุด และเปิดไฟล์ `.md` ที่แนบเข้าช่องแชต ทดสอบแยกอีกครั้งด้วยการเลือกไฟล์เสียง
- Browser test ใช้บัญชีสังเคราะห์และเสียงจาก Web Audio ผ่าน `MediaRecorder` จริงของเบราว์เซอร์ จนอ่านไฟล์ `.md` จาก Gateway ได้
- กดไมค์ข้างปุ่มส่งในแชตทั่วไป พูดแล้วกดหยุด ตรวจว่าข้อความต่อท้ายร่างเดิมและยังแก้ได้ก่อนส่ง

## ย้อนกลับเป็น VISAI หรือ Typhoon

ใส่ `STEP_ASR_MODEL=visai-openspeech-beam4` หรือ `STEP_ASR_MODEL=typhoon-asr-realtime` ใน `.env` ของ `~/step-thai-asr` แล้ว `docker compose up -d asr` (ไม่ต้องติดตั้งใหม่ถ้า `engine/` มีไฟล์โมเดลเดิมอยู่แล้ว)

## ปิด

ลบ `STEP_ASR_SOCKET` ออกจาก `gateway.env` แล้ว recreate Gateway (ปุ่มไมค์หายเอง) จากนั้น `docker compose down` ใน `~/step-thai-asr`
