# เชื่อม Google บน Cloud Workspace (:8444)

แต่ละคนกด "เชื่อมต่อ Google" ในหน้าตั้งค่า (เลือกได้ว่าให้อ่าน Calendar, Tasks, Gmail, Drive อะไรบ้าง) แล้ว Gateway ขอสิทธิ์
**อ่านอย่างเดียว** จาก Google ของคนนั้นเอง ใช้ทำ 2 อย่างแบบเดียวกับ Desktop v0.6.47:

- "สรุปเช้านี้" บนหน้าแชต (นัดวันนี้ใน Calendar และงานใน Google Tasks)
- ให้ AI อ่าน Google ในแชต เมื่อคนติ๊ก "ให้ AI อ่าน Google ของฉันสำหรับคำขอนี้" ในหน้าต่างก่อนเริ่มงาน

ไม่ตั้งค่า = ไม่มีหมวด Google ในหน้าตั้งค่า ไม่มีการ์ดสรุปเช้า และไม่มีตัวเลือกนี้ในหน้าต่างก่อนเริ่มงาน

## สิ่งที่ผู้ดูแลตั้งใน Google Cloud (ครั้งเดียว)

1. ใช้ OAuth client แบบ **Web application** ตัวเดิมของเว็บ :8443 (Google Workspace client) หรือสร้างตัวใหม่ใน project ของ STeP
   ไม่ใช้ client "STeP AI Login" ที่ใช้เข้าสู่ระบบ ให้แยกสิทธิ์ข้อมูลออกจากการเข้าสู่ระบบ
2. เพิ่ม Authorized redirect URI: `https://ik-node-01.tail17add1.ts.net:8444/gateway/api/google/callback`
3. เปิด API: **Google Calendar API**, **Google Tasks API**, **Gmail API**, **Google Drive API** และถ้าจะอ่านเนื้อหาไฟล์
   **Google Docs API**, **Google Sheets API**, **Google Slides API**
4. หน้า OAuth consent screen: User type = **Internal** (เฉพาะบัญชี step.cmu.ac.th) และเพิ่ม scope
   - `https://www.googleapis.com/auth/calendar.calendarlist.readonly`
   - `https://www.googleapis.com/auth/calendar.events.readonly`
   - `https://www.googleapis.com/auth/tasks.readonly`
   - `https://www.googleapis.com/auth/gmail.readonly` และ `https://www.googleapis.com/auth/drive.readonly` (เมื่อจะเปิดให้อ่าน
     Gmail และ Drive เป็น restricted scope แต่แอป Internal ไม่ต้องให้ Google ตรวจแอป)
5. ถ้า Workspace admin จำกัดแอปภายนอก ต้องตั้ง client นี้เป็น Trusted ใน Admin console (Security → API controls)

## ตั้งบน ik-node-01

เพิ่มใน environment ของ Gateway แล้ว recreate container (ประสานกับเธรด "Open Webapp to staff on Gemini and Qwen" ก่อนแก้ไฟล์):

```
STEP_GOOGLE_WORKSPACE_CLIENT_ID=<client id>
STEP_GOOGLE_WORKSPACE_CLIENT_SECRET=<client secret>
STEP_GOOGLE_TOKEN_KEY=<openssl rand -base64 32>
# ไม่ต้องตั้งถ้าใช้ค่าเริ่มต้น ${STEP_APP_ORIGIN}/gateway/api/google/callback
# STEP_GOOGLE_REDIRECT_URI=
```

`STEP_GOOGLE_TOKEN_KEY` ต้องเก็บไว้ตลอด ถ้าเปลี่ยนหรือหาย ทุกคนต้องเชื่อม Google ใหม่ (ไม่มีข้อมูลอื่นเสีย)

## ทำงานอย่างไร

- Authorization code + PKCE ฝั่งเซิร์ฟเวอร์ `state` ใช้ได้ครั้งเดียวภายใน 10 นาที และผูกกับคนที่กด
- Google ต้องตอบเป็นบัญชีเดียวกับที่เข้าสู่ระบบ (อีเมลยืนยันแล้ว) ไม่ตรง = ยกเลิกสิทธิ์ทันทีและบอก `GOOGLE_ACCOUNT_MISMATCH`
- refresh token เข้ารหัส AES-256-GCM ด้วย `STEP_GOOGLE_TOKEN_KEY` เก็บที่ `<STEP_DATA_ROOT>/users/<id>/google.json` (0600 นอกทุก
  Workspace) access token อยู่ในหน่วยความจำ ไม่มี token ไปถึงเบราว์เซอร์หรือ runtime ของ AI
- อ่านผ่านรายการคำสั่งอ่านของ Desktop (`googleInvocation`) เท่านั้น เขียน ส่ง หรือแก้ข้อมูลใน Google ไม่ได้
- พัก = หยุดอ่านชั่วคราว, ยกเลิกการเชื่อมต่อ = revoke ที่ Google และลบไฟล์
- สรุปเช้านี้คำนวณบนเซิร์ฟเวอร์ด้วยโค้ดของ Desktop ไม่เรียก AI ต้องกดอนุญาตทุกวัน หรือติ๊ก "อนุญาตทุกวัน" ซึ่งผูกกับการเชื่อมต่อครั้งนั้น
  (เชื่อมใหม่ = ถามใหม่) ผลของวันเก็บในหน่วยความจำเท่านั้น "ถาม AI ต่อ" แค่เติมข้อความในช่องพิมพ์ให้คนแก้ก่อนส่ง
- อ่านในแชต: การติ๊กในหน้าต่างก่อนเริ่มงานคือการอนุญาตครั้งเดียวสำหรับคำขอนั้น (แบบ Desktop ที่ถามครั้งเดียวต่อคำขอ) ไม่ติ๊ก = AI ไม่มี
  เครื่องมือ Google เลย runtime ของ AI ได้เครื่องมือ `google_workspace` ที่ทำได้แค่ขอให้ Gateway อ่านแทนผ่านช่องทางภายใน Gateway ตรวจว่า
  เป็นงานของเจ้าของที่กำลังทำอยู่และได้รับอนุญาตจริง แล้วอ่านด้วย token ของคนนั้น ผลที่ได้ผ่าน privacy check ก่อนส่งให้ AI
  งานจบ = หมดสิทธิ์ (`GOOGLE_NOT_ALLOWED`) อีเมลถอดเป็นข้อความแบบ Desktop ไม่ส่ง MIME หรือไฟล์แนบดิบ งานตั้งเวลาไม่อ่าน Google
- audit มีแค่ใคร ทำอะไร ผลเป็นอย่างไร ไม่มีชื่อนัด ชื่องาน เนื้ออีเมล หรือ token
