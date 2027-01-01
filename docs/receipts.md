# ตรวจใบเสร็จใน Cloud Workspace

สำหรับ Cloud Workspace (:8444/:10000) โค้ดอยู่ใน `server/src/gateway/receipts.ts` ส่วนเว็บ Supabase หลัก (:8443) ไม่ได้แตะ
เจ้าของเลือกเมื่อ 2026-12-04 ให้ AI อ่านภาพใบเสร็จเอง (Claude Haiku 5.5 ผ่าน AI gateway) และใช้ Typhoon OCR บน
ik-node-01 สำรองเมื่อ AI อ่านไม่ได้ (ก่อนหน้านี้ 2026-11-29 ใช้ Typhoon อย่างเดียว)

```
เว็บ ──► Gateway ──► AI ขององค์กร (ภาพใบเสร็จ หรือ PDF ทั้งไฟล์) ──► gateway ส่งต่อให้ตัวอ่านภาพ (routes.images) ──► ผลตรวจ
            │         ถ้า AI ล้มหรือตอบผิดรูป ▼
            └──────► Typhoon OCR 127.0.0.1:8766 ──► AI ขององค์กร (ข้อความที่อ่านได้เท่านั้น) ──► ผลตรวจ
                                                                         ผลตรวจ ──► users/<id>/receipts.json
```

- ใช้ภาพเมื่อ `/models` ของ AI ขององค์กรบอกว่าโมเดลที่ Gateway ใช้ (`STEP_AI_MODEL`) รับภาพ (`input_modalities`
  มี `image`) และไฟล์ไม่เกิน 15 MB เก็บผลที่อ่านได้ 10 นาที ถ้าไม่รับภาพหรืออ่าน listing ไม่ได้ ให้ใช้ OCR
  หาก listing ขัดข้อง ระบบจะตรวจใหม่ในคำขอถัดไป
- AI ล้ม (`AI_SERVICE_ERROR`) หรือคำตอบผิดรูป (`RECEIPT_AI_INVALID`) และมี `STEP_OCR_URL` อยู่ ใบนั้นอ่านด้วย OCR ต่อทันที
  ส่วนโควตา AI หมด (`AI_QUOTA`) จบที่นั่น เพราะทางข้อความก็ใช้โควตาเดียวกัน
- คำขออ่านภาพให้ AI ตอบได้ถึง 12,000 token (`RECEIPT_IMAGE_MAX_TOKENS`): ผลภาษาไทย 13 หัวข้อเคยเกิน 4,096 จน JSON
  ขาดกลางคันแล้วตกไป OCR คำตอบที่หยุดเพราะเพดาน (`finish_reason: length`) ไปอ่านด้วย OCR ต่อ เหตุผลแสดงว่า "ผลอ่านภาพยาวเกินจึงถูกตัด"
  AI gateway ตัดคำขอลงเหลือ `maxOutputTokens` ของโมเดลที่อ่านภาพจริง (`routes.images` เช่น `step-read`) ถ้าไม่ได้ตั้งค่าไว้
  จะเป็น 8,192 (`server/src/ai-proxy/config.ts`) จึงต้องตั้ง `maxOutputTokens` ของโมเดลนั้นใน `ai-gateway.json` ให้ไม่ต่ำกว่า
  12,000 (ตัวอย่างใน `deploy/ai-gateway/ai-gateway.example.json` ใช้ 32,000) ไม่อย่างนั้นใบยาวจะยังถูกตัดที่ 8,192 แล้วตกไป OCR
  ตรวจก่อน deploy: `node -e 'const c=require(process.argv[1]);const id=c.routes?.images;console.log(id,c.models.find(m=>m.id===id)?.maxOutputTokens??8192)' ~/step-ai-gateway/ai-gateway.json`
- Gateway เรียก OCR ด้วย `node:http` ไม่ใช่ `fetch` ของ Node ซึ่งเลิกรอเมื่อ 5 นาทียังไม่ได้ header ตอบกลับ (OCR ส่ง header
  ตอนอ่านเสร็จ) จึงรอได้ถึงเพดานของ OCR เอง 16 นาที
- OCR ใช้คิวเดียวกันทั้ง Gateway (`STEP_OCR_MAX_CONCURRENT` ค่าเริ่มต้น 1, `STEP_OCR_MAX_QUEUED` 12) งานที่คนรออยู่ตรงหน้า
  (อ่านโน้ตลายมือ) รอคิวได้ `STEP_OCR_QUEUE_WAIT_MS` (120,000) ส่วนงานเบื้องหลัง คือการตรวจใบเสร็จและการอ่านไฟล์ในเรื่องเบิก
  รอได้ `STEP_OCR_BACKGROUND_WAIT_MS` (900,000 = 15 นาที) คิวเต็มแล้วตอบ `OCR_BUSY` ทันทีทั้งสองแบบ
- ภาพไปที่ AI แบบ ZDR (gateway บังคับ `zdr:true`, `data_collection:'deny'`) ชื่อไฟล์จริงไม่ออกจาก Gateway (ใช้
  `receipt.<นามสกุล>`) ชนิดไฟล์ดูจาก byte แรก ไม่เชื่อชื่อหรือ header ปิดทางภาพด้วย `STEP_RECEIPT_VISION=off`
- ใบเสร็จต้องเป็นไฟล์ในเอกสารของคนนั้น (Workspace `files/`) เว็บส่งสำเนาที่ปรับภาพแล้วมากับคำขอ ต้นฉบับไม่ถูกแก้
- เมื่อ AI อ่านจากภาพ ลายเซ็นรายงานตามที่เห็นได้ (`normalizeReceipt` เตือนเสมอว่าไม่ยืนยันตัวบุคคล)
  เมื่ออ่านจากข้อความ OCR ลายเซ็นเป็น "ยังระบุไม่ได้" เสมอและเตือนให้ดูจากภาพ บรรทัด `[ตรวจ]` (ตัวอ่านสองตัวอ่าน
  ตัวเลขไม่ตรงกัน) ต้องเป็น uncertain ผลผ่าน `normalizeReceipt` ตัวเดียวกับเว็บ Supabase (เทียบเลขภาษีและที่อยู่ผู้ซื้อ)
- OCR ทำทีละใบทั้งเครื่อง (ใช้ CPU ราว 1 นาทีต่อหน้า) แต่ละคนตรวจได้ทีละใบ และนับเป็นงานหนึ่งครั้งของโควตารายวัน
- audit เก็บแค่ใคร ทำอะไร ผลเป็นอย่างไร ไม่มีชื่อไฟล์หรือข้อความจากใบเสร็จ ผลตรวจเก็บในไฟล์ของคนนั้น (0600) ล่าสุด 100 ใบ
- Gateway restart ระหว่างตรวจ ใบนั้นแสดงเป็น "งานหยุดก่อนเสร็จ" ให้เริ่มใหม่

## ตรวจเส้นทางที่ใช้จริง

เปิดใบที่ตรวจเสร็จจาก **ผลตรวจล่าสุด** ใต้หัวข้อประเภทใบเสร็จจะแสดงว่าอ่านภาพด้วย AI ขององค์กรหรือใช้ Typhoon OCR
พร้อมเวลารวมตั้งแต่เริ่มงานถึงเสร็จ ถ้าใช้ OCR เวลารวมมีทั้งเวลารอคิว อ่านข้อความ และให้ AI ตรวจข้อความ
รายการใหม่จะแสดงเหตุผลที่ใช้ OCR และชื่อโมเดลตามที่บริการ AI ส่งกลับเมื่อมีข้อมูล

ให้ทดสอบด้วยใบเสร็จสังเคราะห์หนึ่งใบผ่านเว็บที่ลงชื่อแล้ว ผลที่อ่านภาพด้วย Haiku ควรแสดงชื่อ Haiku เมื่อบริการส่งชื่อกลับ
ส่วนผลที่แสดง Typhoon ให้ใช้เหตุผลบนรายการนั้นตรวจ `STEP_RECEIPT_VISION`, การอ่าน `/v1/models` หรือสถานะของตัวอ่านภาพ
หากต้องเทียบกับ log ของ AI gateway ให้เทียบเวลาและชื่อโมเดล โดยเก็บภาพและข้อความใบเสร็จใน Workspace ของเจ้าของ

## ติดตั้งบน ik-node-01

1. คัดลอก `deploy/thai-ocr/` ไปที่ server (เช่น `~/step-thai-ocr`)
2. `./fetch-models.sh models` (ราว 1 GB ตรวจ SHA-256 ทุกไฟล์)
3. สร้าง token ร่วมครั้งเดียว: `openssl rand -hex 32` แล้วใส่ค่าเดียวกันสองที่ (chmod 600 ทั้งคู่ ห้ามลง Git ห้ามพิมพ์ใน log):
   `STEP_OCR_TOKEN=<ค่า>` ใน `gateway-host.env` ของ Gateway และใน `~/step-thai-ocr/.env`
4. `docker compose up -d --build --wait` (build ราว 11 นาที image ราว 2.4 GB ใช้ `docker compose build` ได้โดยไม่ต้องมี buildx)
   ถ้าไม่มี `STEP_OCR_TOKEN` compose ไม่ยอมเริ่ม และตัวบริการเองก็ไม่ยอมเริ่ม (`STEP_OCR_TOKEN_REQUIRED`)
5. ตรวจ: `curl -s http://127.0.0.1:8766/api/health` ต้องได้ `"service": "STeP Local Thai OCR"` และ `"typhoon_installed": true`
   (health เปิดโดยไม่ต้องใช้ token เพื่อ health check) `curl -s -o /dev/null -w '%{http_code}' -X POST http://127.0.0.1:8766/api/ocr`
   ต้องได้ `401` และ `ss -ltnp | grep 8766` ต้องเห็น 127.0.0.1 เท่านั้น ห้ามเปิดผ่าน `tailscale serve`/Funnel
6. ใน `gateway-host.env` ของ Gateway ใส่ `STEP_OCR_URL=http://127.0.0.1:8766` แล้ว restart Gateway (รับเฉพาะ loopback)
   เมื่อ `NODE_ENV=production` หรือ `STEP_REQUIRE_SIDECAR_AUTH=1` Gateway ไม่ยอมเริ่มถ้าตั้ง `STEP_OCR_URL` แต่ไม่มี `STEP_OCR_TOKEN`

### เปิด token บนเครื่องที่ใช้งานอยู่แล้ว (ลำดับที่ไม่ทำให้ตรวจใบเสร็จหยุด)

OCR รุ่นเดิม (`step-thai-ocr:65f9288`) ไม่อ่าน header `Authorization` จึงต้องให้ Gateway ส่ง token ก่อน แล้วค่อยเปลี่ยน OCR

1. ใส่ `STEP_OCR_TOKEN` ใน `gateway-host.env` แล้ว deploy Gateway รุ่นที่มีการเปลี่ยนนี้ (OCR เดิมยังรับคำขอตามปกติ)
2. ใส่ค่าเดียวกันใน `~/step-thai-ocr/.env` คัดลอก `compose.yml`, `Dockerfile`, `step_ocr_auth.py` ชุดใหม่ แล้ว
   `docker compose up -d --build --wait` (image ใหม่ชื่อ `step-thai-ocr:65f9288-auth` รุ่นเดิมยังอยู่ในเครื่อง)
3. ตรวจตามข้อ 5 ข้างบน แล้วตรวจใบเสร็จสังเคราะห์หนึ่งใบจาก :10000

ย้อนกลับ OCR: แก้ `image:` ใน `compose.yml` กลับเป็น `step-thai-ocr:65f9288` (image เดิมรัน `app.py` โดยตรง) แล้ว
`docker compose up -d` Gateway ที่ส่ง token ยังใช้กับ OCR เดิมได้ ส่วน Workspace runtime ไม่เคยได้ token นี้

## ปิด

ทางภาพ: `STEP_RECEIPT_VISION=off` ใน `gateway-host.env` แล้ว restart Gateway (กลับไปใช้ OCR อย่างเดียว)
OCR: ลบ `STEP_OCR_URL` ออกจาก `gateway-host.env` แล้ว restart Gateway จากนั้น `docker compose down` ใน `~/step-thai-ocr`
(ถ้าปิดทั้งสองทาง หน้าตรวจใบเสร็จบอกว่ายังไม่เปิด) ผลตรวจเดิมยังอยู่ใน `users/<id>/receipts.json`
