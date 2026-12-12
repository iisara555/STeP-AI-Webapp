# Load test ของ Cloud Workspace Gateway

> ชุดใหม่ที่ใช้ตั้งแต่ 2026-12-12 คือ `tests/load/` (`npm run load -- --profile <ชื่อ>` หรือ `tests/load/suite.sh <โฟลเดอร์ผล>`)
> ผลและวิธีอ่านอยู่ใน [performance/LOAD_TEST_REPORT.md](performance/LOAD_TEST_REPORT.md) สคริปต์ด้านล่าง (v1) เก็บไว้เทียบผลเดิม

`npm run gateway:load-test` เปิด Gateway อีกตัวบน loopback พอร์ตสุ่ม พร้อมโฟลเดอร์ข้อมูลชั่วคราว บัญชีสังเคราะห์
(`load-<n>`) และ AI จำลองบน loopback ที่ตอบเป็น stream เหมือนโมเดลจริง จึงไม่ใช้เครดิต AI และไม่แตะข้อมูลของ
Gateway ที่ใช้งานจริง runtime ของแต่ละ Workspace ใช้ sandbox เดียวกับ production (`--sandbox systemd`)

ผู้ใช้จำลองแต่ละคนถามคำถามหนึ่งข้อ รอจนเสร็จ (poll ทุก 0.5 วินาที) แล้วพักตามเวลาคิดแบบสุ่ม จากนั้นถามต่อ
ผู้ใช้จะเพิ่มขึ้นทีละขั้นตาม `--stages` และแต่ละขั้นรายงานจำนวนงาน, error แยกตาม code, เวลาตอบ p50/p95,
จำนวน runtime, หน่วยความจำของ runtime, หน่วยความจำที่เหลือ, CPU และ load

```
npm run gateway:load-test -- --stages 10,20,50,100 --stage-seconds 120 --max-running 20 \
  --sandbox systemd --tokens 400 --tokens-per-second 60 --first-token-seconds 1.5 --think-seconds 30 \
  --min-free-gb 8 --out load-test-report.json
```

- หยุดทันที: `touch /tmp/step-load-test.stop` (หรือ `--stop-file`), Ctrl+C หรือเมื่อหน่วยความจำเหลือน้อยกว่า `--min-free-gb`
- ทุกกรณีปิด runtime และลบโฟลเดอร์ข้อมูลชั่วคราว
- รันบนเครื่องเดียวกับ Gateway จริงได้ แต่ควรรันช่วงไม่มีคนใช้ เพราะใช้ CPU/RAM ร่วมกัน
- ไม่ได้วัด: ความหน่วงของ AI จริง (ขึ้นกับ provider), OCR, เสียง, Google, เครือข่าย Wi-Fi/Funnel
