# ตรวจใบเสร็จใน Cloud Workspace ด้วย Typhoon OCR

สำหรับเว็บทดลอง :8444 (Cloud Workspace) เจ้าของเลือกเมื่อ 2026-11-29 ให้อ่านใบเสร็จด้วย Typhoon OCR บน ik-node-01
โค้ดอยู่ใน `server/src/gateway/receipts.ts` ส่วนเว็บ Supabase หลัก (:8443) ไม่ได้แตะ

```
เว็บ ──► Gateway ──► Typhoon OCR 127.0.0.1:8766 (อ่านข้อความไทย + PaddleOCR ตรวจตัวเลข)
            └──────► AI ขององค์กร (ข้อความที่อ่านได้เท่านั้น ไม่ส่งภาพ) ──► ผลตรวจ ──► users/<id>/receipts.json
```

- ใบเสร็จต้องเป็นไฟล์ในเอกสารของคนนั้น (Workspace `files/`) เว็บส่งสำเนาที่ปรับภาพแล้วมากับคำขอ ต้นฉบับไม่ถูกแก้
- OCR ได้รับไฟล์ชื่อคงที่ `receipt.<นามสกุล>` ชื่อไฟล์จริงไม่ออกจาก Gateway ชนิดไฟล์ดูจาก byte แรก ไม่เชื่อชื่อหรือ header
- OCR ทำทีละใบทั้งเครื่อง (ใช้ CPU ราว 1 นาทีต่อหน้า) แต่ละคนตรวจได้ทีละใบ และนับเป็นงานหนึ่งครั้งของโควตารายวัน
- AI เห็นเฉพาะข้อความ จึงตั้งลายเซ็นเป็น "ยังระบุไม่ได้" เสมอและเตือนให้ดูจากภาพ บรรทัด `[ตรวจ]` (ตัวอ่านสองตัวอ่านตัวเลขไม่ตรงกัน)
  ต้องเป็น uncertain ผลผ่าน `normalizeReceipt` ตัวเดียวกับเว็บ Supabase (เทียบเลขภาษีและที่อยู่ผู้ซื้อ)
- audit เก็บแค่ใคร ทำอะไร ผลเป็นอย่างไร ไม่มีชื่อไฟล์หรือข้อความจากใบเสร็จ ผลตรวจเก็บในไฟล์ของคนนั้น (0600) ล่าสุด 100 ใบ
- Gateway restart ระหว่างตรวจ ใบนั้นแสดงเป็น "งานหยุดก่อนเสร็จ" ให้เริ่มใหม่

## ติดตั้งบน ik-node-01

1. คัดลอก `deploy/thai-ocr/` ไปที่ server (เช่น `~/step-thai-ocr`)
2. `./fetch-models.sh models` (ราว 1 GB ตรวจ SHA-256 ทุกไฟล์)
3. `docker compose up -d --build --wait` (build ราว 11 นาที image ราว 2.4 GB ใช้ `docker compose build` ได้โดยไม่ต้องมี buildx)
4. ตรวจ: `curl -s http://127.0.0.1:8766/api/health` ต้องได้ `"service": "STeP Local Thai OCR"` และ `"typhoon_installed": true`
   `ss -ltnp | grep 8766` ต้องเห็น 127.0.0.1 เท่านั้น ห้ามเปิดผ่าน `tailscale serve`/Funnel
5. ใน `gateway.env` ของ Gateway ใส่ `STEP_OCR_URL=http://127.0.0.1:8766` แล้ว recreate Gateway (รับเฉพาะ loopback)

## ปิด

ลบ `STEP_OCR_URL` ออกจาก `gateway.env` แล้ว recreate Gateway (หน้าตรวจใบเสร็จบอกว่ายังไม่เปิด) จากนั้น `docker compose down`
ใน `~/step-thai-ocr` ผลตรวจเดิมยังอยู่ใน `users/<id>/receipts.json`
