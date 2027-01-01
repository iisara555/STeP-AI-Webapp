# Deploy เว็บบนเครื่อง Gateway ด้วยคำสั่งเดียว

`deploy/gateway-host/deploy.sh` ทำขั้นตอนที่เคยทำมือตาม `DEPLOY-NOTE.txt` ให้เหมือนกันทุกครั้ง:

0. ตรวจคีย์เข้ารหัสไฟล์สำรอง (`~/.config/step-backup/backup.key` หรือ `STEP_DEPLOY_BACKUP_KEY_FILE`) ถ้าไม่มี สิทธิ์เปิดกว้าง ไม่ใช่ 32 ไบต์
   หรืออยู่ในโฟลเดอร์ข้อมูล/สำรอง หยุดทันทีก่อนเปลี่ยนอะไร วิธีสร้างคีย์และซ้อมกู้: [backup-restore-drill.md](backup-restore-drill.md)
1. backup ข้อมูลแบบเข้ารหัสเสมอ (`scripts/backup-workspace-data.mjs --encrypt-key-file` → `~/step-gateway-backups-predeploy`, ถ้าผลไม่ได้เข้ารหัส หยุด, เก็บ 10 ชุดล่าสุด ชุดที่เก่ากว่าย้ายไป `~/step-gateway-backups-predeploy-archive` ไม่ลบทิ้ง) และเก็บเว็บที่กำลังเสิร์ฟไว้ที่
   `web-dist-<commit>`
2. checkout `~/step-gateway-tools` ไปยัง commit ใหม่ แล้ว build เว็บไว้ข้าง ๆ (`web/dist-next`) ด้วย `VITE_GATEWAY_URL=/gateway`
   และ Google client id จาก `gateway-host.env` ถ้าไฟล์ที่ build ไม่มีสองค่านี้ หยุดทันที เว็บเดิมไม่ถูกแตะ (กันเหตุ 2026-12-04)
3. รอจนไม่มีคำตอบของพนักงานกำลังทำ (`busy=0` จาก log ของ Gateway) สูงสุด 10 นาที `--force` ข้ามได้
4. checkout `~/step-gateway-host`, `npm ci` เฉพาะเมื่อ `package-lock.json` เปลี่ยน, `systemctl --user restart step-gateway`
5. ตรวจ `/healthz` ทั้งสองจุด ผ่าน = ย้ายเว็บใหม่เข้า `web/dist` (เปลี่ยนแค่ไฟล์ข้างใน เพราะ nginx mount โฟลเดอร์นี้ตรง ๆ), เก็บไฟล์
   hash เก่าไว้ 30 วันให้แท็บที่เปิดค้างใช้ต่อได้ และเก็บสำเนา `web-dist-<commit>` สำหรับ rollback ไว้ 10 ชุดล่าสุด (`STEP_DEPLOY_WEB_DIST_KEEP`) ไม่แตะชุดสำรองข้อมูล SQLite ไม่ผ่าน = ย้อนทั้งสองที่กลับ commit เดิมและ restart เอง เว็บหน้าเดิมไม่ถูกเปลี่ยน
6. บันทึก `~/step-gateway-trial/deploy-history.log` และส่งผลเข้า Telegram ถ้าตั้งตัวเฝ้าระบบไว้ ([watchdog.md](watchdog.md))

```bash
deploy/gateway-host/deploy.sh --dry-run <commit>   # ดูแผน ไม่เปลี่ยนอะไร
deploy/gateway-host/deploy.sh <commit>             # commit ต้องอยู่บน origin/main แล้ว
deploy/gateway-host/deploy.sh --rollback           # กลับไป commit ก่อน deploy ที่สำเร็จครั้งล่าสุด ใช้เว็บที่เก็บไว้ ไม่ build ใหม่
```

ไม่ทำให้: แก้ `gateway-host.env` / `.env` / compose, recreate container ถอดเสียง (สคริปต์เตือนเมื่อโค้ดถอดเสียงเปลี่ยน), รีโหลด nginx
ระหว่าง restart `step-gateway` รองรับ graceful drain เมื่อได้รับ `SIGTERM`: `/healthz` จะตอบ `503` (`Retry-After: 5`), ปฏิเสธคำขอเริ่มงานใหม่ด้วย `503 GATEWAY_DRAINING` (`Retry-After: 5`) โดยไม่หักโควตา, รอให้งานที่กำลังทำเสร็จภายใน `STEP_DRAIN_TIMEOUT_MS` (ค่าเริ่มต้น 45 วินาที ภายใน `TimeoutStopSec=60`), ปิด SSE stream พร้อมส่ง `retry: 2000`, แล้วจึงปิด HTTP connection และ SQLite อย่างสะอาด
การ deploy บน production ยังต้องให้เจ้าของพิมพ์อนุมัติทุกครั้งเหมือนเดิม
