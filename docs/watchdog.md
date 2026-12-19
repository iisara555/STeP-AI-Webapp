# ตัวเฝ้าระบบ (watchdog) และการแจ้งเตือน Telegram

ตัวเฝ้าระบบบอกเจ้าของทาง Telegram เมื่อเครื่องเว็บมีปัญหา ก่อนที่พนักงานจะแจ้ง มีสองส่วน:

| ส่วน                         | รันที่                                                    | ตรวจอะไร                                                                                                                                                                                       |
| ---------------------------- | --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `server/src/ops/watchdog.ts` | ik-node-01 ทุก 2 นาที (`deploy/watchdog/step-watchdog.*`) | healthz, systemd unit ล้ม/เริ่มใหม่เอง, ดิสก์, CPU ร้อน, RAM, runtime ใกล้เต็มเพดาน, backup เก่าเกิน/ขึ้น Google Drive ไม่สำเร็จ, งานพนักงานล้มผิดปกติ, เครดิต OpenRouter, งบ AI เดือนนี้, UPS |
| `deploy/watchdog/probe.sh`   | อีกเครื่อง (Homelab) ทุก 1 นาที                           | เรียก healthz ของ ik-node-01 ทาง Tailscale ถ้าเครื่องดับทั้งเครื่อง ตัวเฝ้าบนเครื่องเองแจ้งไม่ได้                                                                                              |

## พฤติกรรม

- อ่านอย่างเดียว ไม่ restart ไม่แก้ไฟล์ ไม่ลบอะไร ปิดได้ด้วย `systemctl --user disable --now step-watchdog.timer`
- ปัญหาต้องเกิด `STEP_WATCH_FAIL_AFTER` รอบติดกัน (ค่าเริ่มต้น 2 รอบ = ~4 นาที) จึงแจ้ง แจ้งครั้งเดียว แจ้งซ้ำทุก
  `STEP_WATCH_REPEAT_H` ชั่วโมงถ้ายังไม่หาย และแจ้งอีกครั้งเมื่อหาย ปัญหาที่หายก่อนถูกแจ้งไม่ส่งอะไร
- สรุปเช้าวันละครั้งตั้งแต่ `STEP_WATCH_SUMMARY_HOUR` (เวลา `STEP_WATCH_TZ`): สิ่งที่ยังผิดปกติ งาน 24 ชม. เครดิตและงบ AI
- ข้อความไม่มีชื่อคน อีเมล คำถาม คำตอบ หรือ key มีแต่ตัวเลข รหัส error และชื่อบริการ
- อ่าน `gateway-runs.sqlite` แบบ read-only ไม่นับรหัสที่เป็นการกระทำของพนักงานเอง (`RUN_ALREADY_ACTIVE`, `RUN_NOT_ACTIVE`,
  `RUNTIME_CAPACITY`)
- ถ้าส่ง Telegram ไม่ได้ จะไม่บันทึกสถานะใหม่ รอบหน้าจึงส่งข้อความเดิมอีกครั้ง
- แต่ละการตรวจเปิดเมื่อมีค่าตั้งของมันเท่านั้น (`deploy/watchdog/watchdog.env.example`)

## ติดตั้งบน ik-node-01 (ต้องให้เจ้าของพิมพ์อนุมัติ)

1. เจ้าของสร้าง bot ใหม่ที่ @BotFather แยกจาก bot อื่น ส่งข้อความหา bot หนึ่งครั้ง แล้ววาง token ใน
   `~/.config/step-watchdog/telegram-token` (chmod 600) เอง token ไม่ผ่านแชต
2. `cp deploy/watchdog/watchdog.env.example ~/.config/step-watchdog/watchdog.env` แล้วใส่ chat id และ path จริง
   (chmod 600) หา chat id ได้จาก `https://api.telegram.org/bot<token>/getUpdates` หลังส่งข้อความหา bot
3. ทดลอง: `cd ~/step-gateway-host && set -a && . ~/.config/step-watchdog/watchdog.env && set +a &&
node --import tsx server/src/ops/watchdog.ts --dry-run` แล้ว `--test` (ส่งข้อความทดสอบ)
4. ติดตั้ง unit + timer ตามหัวไฟล์ `deploy/watchdog/step-watchdog.service`
5. ดูผล: `journalctl --user -u step-watchdog -n 20`

## ติดตั้งบน Homelab

ตามหัวไฟล์ `deploy/watchdog/step-probe.service` ใช้ bot เดียวกันได้ ค่าตั้งตาม `deploy/watchdog/probe.env.example`
user timer ทำงานโดยไม่ต้อง login ค้างเมื่อเปิด `loginctl enable-linger <user>`

## ยังไม่ได้ทำ

- SMART ของดิสก์ (ต้องใช้ root) และสถิติการใช้งานแบบไม่ระบุตัวคน
- แจ้งเตือนจาก Desktop ("แจ้งปัญหา" ใน Apps Script) อยู่ใน Harness/Apps Script แยกกัน
