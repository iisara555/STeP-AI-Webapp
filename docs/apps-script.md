# Google Apps Script จากแชต (เว็บ :10000)

AI เขียนโค้ด Apps Script แล้วสร้างโปรเจกต์ อัปโหลดโค้ด ทำเวอร์ชัน และติดตั้ง (Deploy) ด้วยบัญชี Google ของพนักงานคนนั้นเอง
แบบเดียวกับ `clasp create / push / version / deploy` เพราะ clasp เรียก [Apps Script API](https://developers.google.com/apps-script/api)
ตัวเดียวกัน Gateway ใช้ refresh token ที่เข้ารหัสเก็บไว้แล้ว (`server/src/gateway/google.ts`) จึงไม่มีไฟล์ login ของ clasp บนเซิร์ฟเวอร์

## เปิดใช้ (ครั้งเดียว)

1. **Google Cloud (ผู้ดูแล OAuth client ของ Gateway):** เปิด _Google Apps Script API_ ใน project เดียวกับ client
   (`console.cloud.google.com/apis/library/script.googleapis.com`) ถ้าหน้า consent/Data access ระบุ scope ไว้ ให้เพิ่ม
   `script.projects`, `script.deployments`, `script.processes`
2. **Google Admin:** Apps Script เปิดเป็นค่าเริ่มต้น (Apps › Google Workspace › Drive and Docs › Google Apps Script)
   ถ้าองค์กรคุมสิทธิ์แอปภายนอกด้วย API controls ต้องให้ client นี้เข้าถึง Apps Script ได้
3. **พนักงานแต่ละคน:** เปิด “Google Apps Script API” ที่ https://script.google.com/home/usersettings แล้วไปที่ ตั้งค่า › Google
   เลือก “เขียนและติดตั้ง Google Apps Script” แล้วกด “อนุญาตตามที่เลือก” (หรือ “เชื่อมต่อ Google”)

ถ้าข้อ 3 ยังไม่ทำ Google ตอบ 403 และ AI จะได้รหัส `GOOGLE_SCRIPT_API_OFF` พร้อมลิงก์ให้บอกพนักงาน

## ทำงานอย่างไร

| ขั้น                                                     | คำสั่ง `google_workspace`                                  | การ์ด                                                   |
| -------------------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------- |
| สร้างโปรเจกต์ (แยก หรือผูกกับ Sheet/Doc ด้วย `parentId`) | `appscript.projects.create`                                | ถาม                                                     |
| อ่านโค้ด + `contentHash`                                 | `appscript.projects.getContent`                            | ไม่ถาม                                                  |
| อัปโหลดเฉพาะไฟล์ที่เปลี่ยน                               | `appscript.projects.updateContent` (`expectedContentHash`) | ถาม: ไฟล์, สิทธิ์ที่สคริปต์ขอ, ใครเปิดเว็บแอปได้        |
| บันทึกเวอร์ชัน                                           | `appscript.versions.create`                                | ถาม                                                     |
| Deploy / เปลี่ยนเวอร์ชันของ deployment เดิม (ย้อนกลับ)   | `appscript.deployments.create` / `.update`                 | ถาม: อ่าน manifest ของเวอร์ชันนั้น เตือนถ้าเปิดให้คนนอก |
| ดูว่ารันพังไหม                                           | `appscript.processes.list`                                 | ไม่ถาม                                                  |

- Gateway อ่านโปรเจกต์ล่าสุดก่อนเขียนทุกครั้ง hash ไม่ตรง = ไม่เขียนทับ (`GOOGLE_SOURCE_CHANGED`) และรวมไฟล์อื่นไว้ให้
- ก่อนอัปโหลด runtime เก็บโค้ดเดิมเป็น `apps-script-backup-*.json` ใน Workspace ของคนนั้น
- AI รันสคริปต์ไม่ได้ (`appscript.run` ไม่เปิดบนเว็บ) และอนุญาตสิทธิ์ของสคริปต์แทนไม่ได้: พนักงานเปิด
  `https://script.google.com/d/<scriptId>/edit` รันฟังก์ชันครั้งแรกและกดอนุญาตเอง
- คนที่อยากใช้ clasp บนเครื่องตัวเองยังทำได้ตามปกติ โปรเจกต์เป็นของบัญชีเขาเอง (`clasp clone <scriptId>`)
- ปิดทั้งหมด: ผู้ดูแลปิด “ให้ AI เขียน Google” (`tools.googleWrite`) หรือพนักงานเอาช่อง Apps Script ออก
