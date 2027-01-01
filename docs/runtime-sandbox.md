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

## เครือข่ายของ runtime (`STEP_RUNTIME_NETWORK`)

| ค่า               | runtime ออกเครือข่ายอย่างไร                                                                                |
| ----------------- | ---------------------------------------------------------------------------------------------------------- |
| `host` (ค่าเริ่ม) | ใช้ network ของเครื่อง (`--share-net`) เหมือนเดิม ต่อบริการ loopback อื่นและ LAN ได้ Gateway เตือนตอนเริ่ม |
| `isolated`        | network namespace ของตัวเอง มีแค่ loopback ของตัวเอง ออกได้ทาง broker ของ Gateway เท่านั้น                 |

`isolated` ต้องใช้คู่กับ `STEP_RUNTIME_SANDBOX=bwrap` หรือ `systemd` Gateway สร้าง broker หนึ่งชุดต่อ runtime
(`server/src/workspace/network-broker.ts`) ใน tmp ของ Gateway แล้ว bind แบบอ่านอย่างเดียวที่ `/run/step-broker`

- **บริการที่ลงทะเบียน:** Unix socket หนึ่งตัวต่อบริการ ต่อท่อไบต์ไปยังพอร์ต 127.0.0.1 ที่ Gateway อ่านจากค่าของตัวเอง
  `STEP_AI_BASE_URL` (`ai`, ต้องมี), `STEP_LOCAL_AI_BASE_URL` (`local-ai`), `STEP_WEB_SEARCH_URL` (`web-search`),
  `STEP_BROWSER_URL` (`browser`) ทุกค่าต้องเป็น `http://127.0.0.1:<port>` ไม่อย่างนั้น Gateway ไม่ยอมเริ่ม runtime รับ
  บนพอร์ตเดิมใน namespace ของตัวเองแล้วส่งต่อเข้า socket (`runtime-network.ts`) โค้ด engine จึงเรียกที่อยู่เดิม
  runtime เลือกปลายทางเองไม่ได้ ไม่มีการ forward ตาม URL ไม่ตาม redirect และ broker ไม่เติมหรืออ่าน credential
  บริการปลายทางยังตรวจ token อายุสั้นที่ Gateway ออกให้ตอนเริ่ม runtime เหมือนเดิม OCR, ASR, Python และ MCP
  ไม่ได้อยู่ในรายการ (เป็นของ Gateway หรือใช้ host call อยู่แล้ว) runtime จึงต่อไม่ได้
- **เว็บสาธารณะ** (`STEP_RUNTIME_PUBLIC_WEB=on` ค่าเริ่ม, `off` = ปิด): socket `public-web` รับเฉพาะ `CONNECT <IP>:80|443`
  ที่ `fetchPublic` ส่งมาหลังปักหมุด DNS IP ต้องเป็น public และเป็นที่อยู่ที่ DNS ของ Gateway เพิ่งตอบให้ runtime นี้
  (5 นาที) หรือเป็น IP literal ที่ไม่อยู่ในช่วงขององค์กร (`STEP_WEB_BLOCK_RANGES`) loopback, LAN, link-local/metadata,
  CGNAT, IPv6 loopback/ULA และพอร์ตอื่นได้ 403 คำขอ HTTP ธรรมดาได้ 405 จำกัด 16 tunnel พร้อมกันต่อ runtime
- **DNS:** runtime ไม่มี resolver ของเครื่อง `lookup` ของ `node:dns` ถูกแทนด้วย host call `dns` ที่ driver ตอบเอง
  Gateway ใช้ `webScope` เดิม (บล็อก `cmu.ac.th` ยกเว้น `STEP_WEB_ALLOW_HOSTS`) และตอบเฉพาะชื่อที่ทุกคำตอบเป็น public
- runtime หยุดหรือล้ม = broker ปิดทุก connection และลบโฟลเดอร์ทันที
- ตอนเริ่ม Gateway รัน probe: sandbox ทดลองต้องต่อบริการจำลองผ่าน socket ได้ ต่อพอร์ตเดียวกันบน loopback ของเครื่อง
  (IPv4/IPv6), 1.1.1.1, 10.0.0.1, 169.254.169.254 ไม่ได้ และ `CONNECT` ไป loopback ต้องได้ 403 ไม่ผ่าน = `exit 2`
  ไม่มี fallback ไป `host` log ที่ต้องเห็น: `Runtime network: isolated (ai, web-search, browser; public web on)`
- `STEP_REQUIRE_RUNTIME_NETWORK=1` ทำให้ Gateway ไม่ยอมเริ่มถ้าไม่ใช่ `isolated` ตั้งค่านี้ก่อนเชื่อมระบบ MIS

เปิดบน ik-node-01 (ต้องให้เจ้าของอนุมัติ ทำช่วงไม่มีงานค้าง):

1. deploy Gateway รุ่นที่มี broker ตามปกติ โดยยังเป็น `host` ตรวจว่าทุกอย่างทำงาน
2. ตรวจใน `gateway-host.env` ว่า `STEP_AI_BASE_URL`, `STEP_WEB_SEARCH_URL`, `STEP_BROWSER_URL` (และ local AI ถ้ามี) เป็น
   `http://127.0.0.1:<port>` แล้วเพิ่ม `STEP_RUNTIME_NETWORK=isolated` แล้ว `systemctl --user restart step-gateway`
3. `journalctl --user -u step-gateway` ต้องเห็น `Runtime network: isolated (...)` ถ้าเห็น `เปิดไม่ได้` ให้ย้อนกลับ
4. acceptance ด้วยบัญชีทดสอบ: ถามคำถามธรรมดาหนึ่งข้อ, ค้นเว็บหนึ่งข้อ (ต้องมีลิงก์ที่มา), เปิดเว็บด้วย browser,
   ตรวจใบเสร็จสังเคราะห์, ยกเลิกงานกลางคัน จดเวลาได้คำแรกและเวลารวมเทียบกับ `host` (ค่าเดียวกันทุกอย่าง)
5. ตรวจว่าแยกจริงระหว่างมีงาน: `systemctl --user status 'step-runtime-*'` เลือก PID ของ `node` ตัวล่างสุดใน scope แล้ว
   `cat /proc/<pid>/net/dev` ต้องมีแค่ `lo` (ผู้ใช้เดียวกันอ่านได้ ไม่ต้อง sudo) โฟลเดอร์ broker อยู่ใน PrivateTmp ของ
   service จึงมองจาก shell ไม่เห็น (ตั้งใจ)
6. ย้อนกลับ: ลบ `STEP_RUNTIME_NETWORK` (หรือตั้ง `host`) แล้ว restart ไม่ต้องย้ายข้อมูล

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

- network: โหมด `isolated` มีแล้วแต่ค่าเริ่มยังเป็น `host` จนกว่าจะผ่าน acceptance บน ik-node-01 ข้างบน ในโหมด
  `host` runtime ยังต่อบริการ loopback อื่นและ LAN ได้ บริการเหล่านั้นจึงต้องมี auth ของตัวเอง (OCR ใช้
  `STEP_OCR_TOKEN` แล้ว ดู [ตรวจใบเสร็จ](receipts.md))
- เว็บสาธารณะในโหมด `isolated` ยังส่งข้อมูลออกอินเทอร์เน็ตสาธารณะได้ตามฟีเจอร์ค้นเว็บ/เปิดเว็บ ถ้าต้องการปิดสนิท
  ตั้ง `STEP_RUNTIME_PUBLIC_WEB=off` (AI ยังค้นผ่าน search front และ browser ของ Gateway ได้ถ้าเปิดไว้)
- Gateway service ยังอ่าน `gateway-host.env` ได้ทั้งไฟล์ตามปกติ runtime อ่านไม่ได้แล้ว
- โหมด `systemd` ทดสอบอัตโนมัติไม่ได้บน CI ที่ไม่มี systemd --user (test ข้ามพร้อมเหตุผล) จึงตรวจด้วย probe ตอน
  Gateway เริ่มทุกครั้ง และ acceptance บน ik-node-01

## A1 — Migration to isolated runtime networking (draft)

**Current safety boundary:** the managed service sets `STEP_REQUIRE_RUNTIME_SANDBOX=1` and refuses anything except systemd resource scopes plus Bubblewrap. With the default `STEP_RUNTIME_NETWORK=host` this is filesystem/PID/resource isolation, NOT network isolation. `STEP_RUNTIME_NETWORK=isolated` (section above) removes `--share-net` and routes through the per-runtime broker; it is built and tested on synthetic services (`server/test/runtime-network.test.ts`) but not yet accepted on ik-node-01. Do not approve MIS integration until steps 5–6 below are done with `STEP_REQUIRE_RUNTIME_NETWORK=1`.

Status (2027-01-01): steps 1–4 are implemented as described in the Thai section above. Two deliberate choices differ from the wording below and need owner/IT agreement: (a) service channels are fixed byte pipes, so upstream services keep authenticating the runtime's own short-lived scoped token instead of the broker injecting credentials; (b) public web reading uses a CONNECT socket restricted to public addresses that the Gateway's own DNS returned (or scope-allowed public IP literals) on ports 80/443, because `fetchPublic` already pins DNS and speaks CONNECT. Steps 5–6 (staging/production measurement, IT sign-off) are open.

### Migration contract

1. Inventory the exact configured AI gateway, local model, browser and search API paths, transports, streaming behavior, and authorization. OCR and ASR belong to the Gateway; do not grant the runtime access merely because they share a machine. Never copy live credentials or network topology into Git.
2. Implement a fixed-service transport broker owned by the Gateway. Reuse the existing host-call IPC where bounded responses suffice; for provider SSE use a bounded, backpressured streaming channel (or a dedicated per-runtime Unix socket). The runtime may request only registered service/operation IDs; the host constructs the destination from trusted config. No generic URL forwarding, CONNECT, arbitrary socket mounts, redirects or runtime-supplied credentials. Bind every request to current workspace/run ownership, policy and quotas, including cancellation and revocation.
3. Move AI/search/browser/local model calls one at a time behind the broker, preserving stream framing, usage, error codes and cancellation. Test on synthetic loopback services first. Do not remove shared networking before all required routes work.
4. In the isolated candidate remove `--share-net`, launch a fresh network namespace, and expose only narrowly scoped broker channels. Prove that unrelated host loopback, LAN, DNS, metadata, IPv6 and external destinations cannot be reached; the existing `isolatedRuntimeArgs(spec)` test is a starting point, not real-runtime acceptance. Check filesystem and PID isolation again. Do not share broker credentials or mounts across workspaces.
5. On a staging Linux host with systemd user scopes and Bubblewrap, test all authorized provider streams, browser/search, local model, crash, quota and cancel paths. Run baseline and candidate with the same configuration and measure time-to-first-token, total task duration, RSS, throughput and errors. Preserve fail-closed behavior: if broker/probe fails, stop the candidate. Never fall back to host network for an isolated deployment.
6. Before MIS integration, require IT/owner sign-off on actual packet/connection tests, network segmentation, credential boundaries, operational rollback and backup restore. Roll back only to the non-MIS pilot with external/MIS access disabled; never silently weaken isolation.

Staging and production verification (steps 5–6) are still open.
