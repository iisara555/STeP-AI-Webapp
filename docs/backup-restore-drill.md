# ไฟล์สำรองก่อน deploy แบบเข้ารหัส และขั้นตอนซ้อมกู้ข้อมูล

ที่มา: [issue #62](https://github.com/iisara555/STeP-AI-Webapp/issues/62) (สำรองและทดสอบกู้ Workspace กับไฟล์)

ตั้งแต่ PR นี้ `deploy/gateway-host/deploy.sh` สำรองข้อมูล (`STEP_DATA_ROOT` ทั้งโฟลเดอร์) แบบเข้ารหัส AES-256-GCM ทุกครั้ง
ด้วย `scripts/backup-workspace-data.mjs --encrypt-key-file` ถ้าไม่มีคีย์ หรือคีย์ใช้ไม่ได้ deploy จะหยุดก่อน fetch และก่อนเปลี่ยนอะไร
ไม่มีตัวเลือกให้สำรองแบบไม่เข้ารหัส ส่วนสำเนาเว็บ `web-dist-<commit>` เป็นโค้ดสาธารณะ จึงยังคัดลอกตรง ๆ เหมือนเดิม

## 1. ตั้งคีย์ครั้งแรก (เจ้าของทำบนเครื่อง Gateway)

ที่ตั้งเริ่มต้นคือ `~/.config/step-backup/backup.key` เปลี่ยนได้ด้วย `STEP_DEPLOY_BACKUP_KEY_FILE`

```bash
(umask 077; set -C; mkdir -p ~/.config/step-backup && openssl rand -base64 32 > ~/.config/step-backup/backup.key)
ls -l ~/.config/step-backup/backup.key    # ต้องเป็น -rw------- ของผู้ใช้ที่รัน deploy
```

`set -C` ทำให้ `>` ไม่เขียนทับไฟล์ที่มีอยู่แล้ว ถ้าเผลอรันซ้ำจะขึ้น `cannot overwrite existing file` และคีย์เดิมที่ไฟล์สำรองเก่าต้องใช้ยังอยู่ครบ

deploy ตรวจก่อนทุกครั้งว่า

- มีไฟล์และอ่านได้
- สิทธิ์เป็นของเจ้าของคนเดียว (กลุ่มและคนอื่นอ่านไม่ได้ เช่น `600` หรือ `400`)
- เป็น base64 ของ 32 ไบต์พอดี
- ไม่อยู่ในโฟลเดอร์ข้อมูล (`STEP_DEPLOY_DATA_DIR`) โฟลเดอร์สำรอง (`STEP_DEPLOY_BACKUPS`) หรือโฟลเดอร์ archive เพราะถ้าคีย์อยู่ที่เดียวกับไฟล์สำรอง
  การเข้ารหัสก็ไม่ช่วยอะไร

ข้อความแจ้งพิมพ์แค่ที่อยู่ของคีย์ ไม่พิมพ์เนื้อคีย์

**เก็บสำเนาคีย์ไว้นอกเครื่องทันที** เช่นในตัวจัดการรหัสผ่านของเจ้าของ ห้ามเก็บใน Git ห้ามเก็บในโฟลเดอร์สำรอง และห้ามส่งในแชต
ถ้าคีย์หาย ไฟล์สำรองที่เข้ารหัสด้วยคีย์นั้นจะกู้ไม่ได้อีกเลย ถ้าคีย์รั่ว ให้สร้างคีย์ใหม่ deploy หนึ่งครั้งเพื่อให้มีชุดสำรองใหม่
แล้วค่อยพิจารณาลบชุดที่เข้ารหัสด้วยคีย์เก่า

ชุดสำรองเก่าที่ทำก่อน PR นี้ใน `~/step-gateway-backups-predeploy` และ `~/step-gateway-backups-predeploy-archive` ยังไม่เข้ารหัส
สคริปต์ไม่ลบให้ เจ้าของเป็นผู้ตัดสินใจว่าจะลบเมื่อใด (แนะนำหลังซ้อมกู้ชุดที่เข้ารหัสผ่านแล้วอย่างน้อยหนึ่งครั้ง)

## 2. ซ้อมกู้ข้อมูล (ทำในโฟลเดอร์แยกเท่านั้น)

ซ้อมบนเครื่อง Gateway หรือเครื่องทดสอบที่มีสำเนาชุดสำรองกับคีย์ ห้ามกู้ทับ `STEP_DATA_ROOT` ที่ใช้งานอยู่ และไม่ต้องหยุด Gateway
คำสั่ง `restore` ปฏิเสธโฟลเดอร์ปลายทางที่มีอยู่แล้ว และโฟลเดอร์ที่อยู่ในชุดสำรองเอง ผลลัพธ์บอกแค่จำนวน ไม่มีชื่อไฟล์หรือเนื้อหา

```bash
TOOL=~/step-gateway-host/scripts/backup-workspace-data.mjs
NODE=~/.local/node-v24/bin/node
KEY=~/.config/step-backup/backup.key
B=~/step-gateway-backups-predeploy/$(ls ~/step-gateway-backups-predeploy | grep -E '^[0-9]{8}T[0-9]{6}Z$' | tail -1)

# 2.1 ชุดนี้เข้ารหัสจริง และไม่มีไฟล์ที่อ่านออกเป็นข้อความธรรมดา
grep -q '"encrypted": true' "$B/manifest.json" && echo "เข้ารหัส"
find "$B/data" -type f ! -name '*.enc' | wc -l          # ต้องได้ 0

# 2.2 ตรวจทุกไฟล์กับ manifest (ถอดรหัสลงโฟลเดอร์ชั่วคราวแล้วลบเอง)
$NODE --no-warnings "$TOOL" verify --backup "$B" --encrypt-key-file "$KEY"

# 2.3 กู้ลงโฟลเดอร์ใหม่ที่ยังไม่มี
D=~/step-restore-drill/$(basename "$B")
$NODE --no-warnings "$TOOL" restore --backup "$B" --to "$D/data" --encrypt-key-file "$KEY"

# 2.4 ตรวจความครบและสิทธิ์
find "$D/data" -type f | wc -l                           # ต้องเท่ากับ "files" ในผลของ 2.3
find "$D/data" -type f ! -perm 600 | wc -l               # ต้องได้ 0
find "$D/data" -type d ! -perm 700 | wc -l               # ต้องได้ 0

# 2.5 คีย์ผิดต้องกู้ไม่ได้ (ใช้คีย์ทิ้งที่สร้างใหม่ ไม่ใช่คีย์จริง)
(umask 077; openssl rand -base64 32 > /tmp/wrong.key)
$NODE --no-warnings "$TOOL" verify --backup "$B" --encrypt-key-file /tmp/wrong.key; echo "exit=$?"   # ต้องได้ ok:false, exit=1
rm -f /tmp/wrong.key

# 2.6 ลบผลการซ้อม เพราะเป็นข้อมูลจริงที่ถอดรหัสแล้ว
rm -rf ~/step-restore-drill
```

คำสั่ง `restore` ตรวจ SHA-256 ของทุกไฟล์และ `PRAGMA integrity_check` ของทุกไฟล์ SQLite ก่อนเก็บโฟลเดอร์ไว้ ถ้ามีไฟล์ใดไม่ตรง
จะไม่เหลือโฟลเดอร์ปลายทางเลย และจบด้วย exit 1

บันทึกผลเป็นความเห็นใน issue #62: วันที่, ชื่อชุด (เวลา), จำนวน `files` และผล `ok` ของข้อ 2.2–2.5 ห้ามแปะชื่อไฟล์ เนื้อหา หรือคีย์

## 3. กู้จริงเมื่อข้อมูลเสีย (ต้องให้เจ้าของพิมพ์อนุมัติก่อน)

1. กู้ลงโฟลเดอร์ใหม่ตามข้อ 2.3 และให้ผลเป็น `ok: true`
2. `systemctl --user stop step-gateway`
3. ย้ายข้อมูลเดิมออกไปเก็บ ไม่ลบ: `mv ~/step-gateway-data ~/step-gateway-data.broken-$(date -u +%Y%m%dT%H%M%SZ)`
4. ย้ายผลที่กู้เข้าที่: `mv "$D/data" ~/step-gateway-data` (ชุดสำรองเก็บทั้งโฟลเดอร์ `STEP_DEPLOY_DATA_DIR` จึงได้ `data/` และ `invites.txt` ครบ)
5. `systemctl --user start step-gateway` แล้วตรวจ `/healthz` ทั้งสองจุดเหมือนหลัง deploy

ชุดสำรองไม่มี `gateway-sessions.sqlite`, ไฟล์ `.env`, ไฟล์คีย์ (`*.key`, `*.pem`, …) และไฟล์พักเสียงดิบ `meeting-audio` โดยตั้งใจ
หลังกู้ พนักงานทุกคนต้องเข้าสู่ระบบใหม่ และไฟล์ env ของ Gateway ต้องมาจากที่เก็บของมันเอง ไม่ใช่จากชุดสำรองนี้

## สิ่งที่ยังไม่ครอบคลุม (ตาม issue #62)

- สำรองรายวันจาก cron (`~/step-gateway-backup-tool/run.sh` ซึ่งอยู่บนเครื่อง ไม่ได้อยู่ใน repo นี้) ยังไม่ได้เปลี่ยนใน PR นี้
  ถ้าจะให้ชุดรายวันในเครื่องเข้ารหัสด้วย ต้องเพิ่ม `--encrypt-key-file` ใน `run.sh` บนเครื่องจริง (ต้องให้เจ้าของอนุมัติ)
- ซ้อมกู้ครั้งแรกบนเครื่องจริงทำแล้ว 2027-01-01 (490 ไฟล์ ผลอยู่ใน issue #62) ยังไม่ได้ทดลองเปิด Gateway จากข้อมูลที่กู้
- ระยะเวลาเก็บ: ก่อน deploy เก็บ 10 ชุดล่าสุด ชุดที่เก่ากว่าย้ายไป archive บนดิสก์เดียวกันโดยไม่ลบ ยังไม่มีกำหนดลบชุดใน archive
