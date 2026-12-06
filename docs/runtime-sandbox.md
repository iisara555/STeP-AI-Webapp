# Sandbox ของ runtime แต่ละ Workspace

ทุก Workspace มี runtime (Node process) ของตัวเอง ก่อนหน้านี้ Gateway เปิด runtime เป็น process ลูกธรรมดา
ใน container เดียวกัน uid เดียวกัน การแยกผู้ใช้จึงมีแค่ในโค้ด (`storage.ts`, tool host แบบอ่านอย่างเดียว)
ถ้ามีบั๊กใน file tool หรือ prompt injection ที่ทำให้อ่านไฟล์นอก Workspace ได้ runtime จะเห็น
`/data/users/*` ของทุกคน และ `/proc/<gateway>/environ` ซึ่งมี secret จาก `gateway.env`

## โหมด

`STEP_RUNTIME_SANDBOX` ของ Gateway:

| ค่า               | runtime รันอย่างไร                                                           | ใช้เมื่อ                                  |
| ----------------- | ---------------------------------------------------------------------------- | ----------------------------------------- |
| `none` (ค่าเริ่ม) | process ลูกธรรมดา                                                            | พัฒนา/ทดสอบเท่านั้น Gateway เตือนตอนเริ่ม |
| `bwrap`           | Bubblewrap: mount, PID, IPC, user namespace ของตัวเอง ใช้ network ของ host   | host ที่ไม่มี systemd --user              |
| `systemd`         | `systemd-run --user --scope` ที่จำกัด RAM/CPU/จำนวน task แล้วเข้า Bubblewrap | production (ik-node-01)                   |

ใน sandbox runtime เห็นเฉพาะ: `/usr`, `/lib*`, `/bin`, โฟลเดอร์ node, โค้ดแอป (`node_modules`, `server/src`,
`harness`) และ Knowledge Pack แบบอ่านอย่างเดียว กับโฟลเดอร์ Workspace ของตัวเองแบบเขียนได้ ไม่มี `/home`,
ไม่มี Workspace อื่น และมองไม่เห็น process ของ Gateway (PID namespace ของตัวเอง)

ขีดจำกัดต่อ runtime (โหมด `systemd`): `STEP_RUNTIME_MEMORY_MAX` (ค่าเริ่ม `1G`, ปิด swap),
`STEP_RUNTIME_CPU_QUOTA` (`200%` = 2 core), `STEP_RUNTIME_TASKS_MAX` (`256`) runtime ที่เกิน RAM ถูกปิดตัวเดียว
คนอื่นไม่หลุด คำขอถัดไปของเจ้าของ Workspace เริ่ม runtime ใหม่จากข้อมูลเดิม
เมื่อช่องเต็ม Gateway หยุด runtime ที่ว่างและใช้งานล่าสุดนานที่สุด แล้วจึงเริ่มตัวใหม่ เมื่อทุกช่องกำลังเริ่มหรือทำงาน
คำขอได้ `RUNTIME_CAPACITY` และลองใหม่ได้ ข้อมูล Workspace ยังอยู่บนดิสก์

ถ้าตั้งโหมดไว้แต่ sandbox เปิดไม่ได้ (หรือเปิดได้แต่ยังเห็นไฟล์นอก Workspace / process ของ host) Gateway
ไม่ยอมเริ่ม (`exit 2`) ไม่มี fallback ไปโหมด `none`

## ทำไมต้องรัน Gateway บน host

Docker (seccomp + AppArmor `docker-default`) ไม่ยอมให้ process ใน container สร้าง user namespace
Bubblewrap ใน container gateway จึงขึ้น `No permissions to create a new namespace` (ทดสอบบน ik-node-01
2026-12-05) การผ่อน seccomp/AppArmor ของ container ทำให้ container ทั้งตัวอ่อนลง จึงไม่ใช้ ทางที่เลือกคือรัน
Gateway เป็น `systemd --user` service บน host ซึ่ง Ubuntu อนุญาต `/usr/bin/bwrap` ผ่าน AppArmor profile
`bwrap-userns-restrict` และ `systemd-run --user --scope` ใช้ได้ (systemd 259, cgroup v2, linger เปิด)

## ย้าย Gateway ของ ik-node-01 ออกจาก Docker

ต้องให้เจ้าของพิมพ์อนุมัติก่อน ทำช่วงที่ไม่มีงานค้าง web, OCR, search, browser และ AI gateway ไม่ต้องย้าย

1. Node 24 แบบผู้ใช้ (ไม่ใช้ sudo): แตก `node-v24.*-linux-x64.tar.xz` จาก nodejs.org ที่ตรวจ SHA-256 แล้ว ไปที่
   `~/.local/node-v24`
2. checkout แยกสำหรับ host: `git -C ~/step-gateway-tools worktree add --detach ~/step-gateway-host origin/main`
   แล้ว `git submodule update --init harness` และ `npm ci` ด้วย Node 24 ของข้อ 1 ห้ามใช้ `node_modules` ของ
   `~/step-gateway-tools` เพราะติดตั้งใน alpine (musl) ซึ่ง esbuild ของ tsx เป็นคนละ platform
3. `cp -p gateway.env gateway-host.env` (สิทธิ์ 600) แล้วแปลง path ของ container เป็น path จริงของ host
   เช่น `STEP_DATA_ROOT=/data/...` → `/home/itsara/step-gateway-data/...` และ `STEP_INVITES_FILE`
   ค่าอื่นเหมือนเดิม (Gateway ใช้ host network อยู่แล้ว พอร์ต 127.0.0.1:8787 เดิม)
4. ทดสอบก่อนสลับ: รัน Gateway จาก `~/step-gateway-host` ด้วย `STEP_GATEWAY_PORT` อื่นและ
   `STEP_DATA_ROOT` ชั่วคราวที่ว่าง ต้องเห็น `Runtime sandbox: systemd` และ healthz ตอบ 200
5. backup ก่อนสลับ (`~/step-gateway-backups-predeploy`) แล้ว `docker compose stop gateway`
   ติดตั้ง `deploy/gateway-host/step-gateway.service` และ `systemctl --user enable --now step-gateway`
6. ตรวจ: `journalctl --user -u step-gateway` มี `Runtime sandbox: systemd`, healthz 127.0.0.1:8787 และ
   :10000/gateway/healthz ตอบ 200, ถามหนึ่งคำถามแล้ว `systemctl --user list-units 'step-runtime-*'` เห็น scope ของ
   Workspace นั้น จากนั้นตรวจใบเสร็จสังเคราะห์และอัดเสียงทดสอบตาม [ตรวจใบเสร็จ](receipts.md)
   และ [ถอดเสียงประชุม](meeting-audio.md) เพราะทั้งสองงานใช้บริการร่วมจาก Gateway

ย้อนกลับ: `systemctl --user disable --now step-gateway` แล้ว `docker compose up -d gateway` ใน
`~/step-gateway-trial` (ข้อมูลอยู่ที่เดียวกัน ไม่ต้องย้าย)

Deploy ครั้งต่อไป: `git -C ~/step-gateway-host checkout --detach origin/main`, `npm ci` เมื่อ lockfile เปลี่ยน,
`systemctl --user restart step-gateway` (web ยัง build ตามเดิม)

หากรุ่นใหม่เปลี่ยนวิธีรับงานผ่าน socket ของ ASR ให้อัปเดตและตรวจ health ของตัวถอดเสียงก่อน restart Gateway

ทดสอบโหลดและกู้สถานะด้วยข้อมูลสังเคราะห์จาก checkout บน Linux ที่มี systemd user และ Bubblewrap

```bash
node --import tsx --import ./server/src/register.mjs server/test/support/workspace-recovery-load.ts 180
```

## ช่องว่างที่ยังเหลือ

- network: runtime ใช้ network ของ host (ต้องเรียก AI gateway และ search front บน 127.0.0.1) จึงยังต่อบริการ
  loopback อื่นและ LAN ได้ บริการเหล่านั้นต้องมี auth ของตัวเอง ขั้นต่อไปคือ network namespace ของ runtime ที่
  เปิดเฉพาะพอร์ตที่จำเป็นผ่าน Unix socket
- Gateway service ยังอ่าน `gateway-host.env` ได้ทั้งไฟล์ตามปกติ runtime อ่านไม่ได้แล้ว
- โหมด `systemd` ทดสอบอัตโนมัติไม่ได้บน CI ที่ไม่มี systemd --user (test ข้ามพร้อมเหตุผล) จึงตรวจด้วย probe ตอน
  Gateway เริ่มทุกครั้ง และ acceptance บน ik-node-01
