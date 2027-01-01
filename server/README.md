# server · engine ของ Desktop แบบไม่มี Electron

ระยะ 2 ของ [ADR 0001](../docs/adr/0001-server-engine-direction.md) เป็น headless spike
พิสูจน์ว่า `WorkService` ของ Desktop รันบน Node ได้โดยไม่ต้องมี Electron และไม่ต้อง copy โค้ด engine

- engine มาจาก submodule `harness/` ที่ล็อกไว้ที่ `desktop-v0.6.48` (`npm run check:engine-pin` ตรวจว่าเป็น release tag)
- `src/engine.ts` สร้าง engine ของผู้ใช้ 1 คน มีโฟลเดอร์ของตัวเอง (`<data>/users/<id>/workspace.sqlite`, สิทธิ์ 0700)
  ใช้ `serverPolicy()`: เปิด privacy check, ปิด tool loop, shell, sandbox, MCP, Copilot, Vault, autopilot และ staff Skills โดยปริยาย
  (Cloud Workspace เปิด tool loop แบบอ่านอย่างเดียวด้วย `serverPolicy({ workspaceTools: true })` ดูหัวข้อด้านล่าง)
- `src/register.mjs` แทน `@github/copilot-sdk` ด้วย module ที่ไม่ยอมเริ่มทำงาน เพราะ `providers.ts` import มาแบบ static
  แต่ Copilot ปิดบน server ทำให้ไม่ต้องติดตั้ง native client
- dependencies ของ server มีแค่ 2 ตัว คือ `mdast-util-from-markdown` และ `@xmldom/xmldom` เวอร์ชันเดียวกับ Desktop

## Cloud Workspace · Runtime Manager (ระยะ 1–2)

`src/workspace/` เป็นโครงของ Cloud Workspace ตาม ADR 0001:

- `contract.ts` รูปแบบ Workspace, สถานะ runtime (`stopped`/`starting`/`running`/`stopping`/`failed`) และ `RuntimeDriver`
- `storage.ts` โฟลเดอร์ `<data>/users/<user>/workspaces/<ws>/` สิทธิ์ 0700 ตรวจ id ก่อนสร้าง path ทุกครั้ง
- `manager.ts` `RuntimeManager` ทุกคำสั่งรับผู้ใช้ที่กระทำ และหา Workspace ใต้โฟลเดอร์ของผู้ใช้คนนั้นเท่านั้น
- `process-driver.ts` + `runtime-main.ts` driver สำหรับพัฒนา: หนึ่ง Workspace เป็นหนึ่ง Node process ที่ cwd อยู่ใน `files/`
  และได้ environment แค่ id กับโฟลเดอร์ของตัวเอง production ต้องตั้ง `STEP_RUNTIME_SANDBOX=systemd` ([runtime-sandbox.md](../docs/runtime-sandbox.md))
- ระยะ 2: runtime เปิด engine ของ Desktop บน `<ws>/workspace.sqlite` ของตัวเอง Manager ส่งคำขอผ่านช่องทางส่วนตัว
  (`connect`/`ask`/`conversations`) `ask` กับ Workspace ที่หยุดอยู่จะ resume ให้เอง และ runtime ที่ยังมีงานค้างจะไม่ถูกหยุดเพราะ idle
- AI endpoint และ token มาจาก `grant()` ทุกครั้งที่ start/resume token อยู่ใน memory ของ runtime เท่านั้น ไม่ลง SQLite
  และไม่อยู่ใน environment; Workspace ยังไม่ต่อ tool host สำหรับค้นเว็บ แม้ `publicSearch` จะเป็น true

ช่องว่างที่รู้แล้วของระยะ 2:

- endpoint แบบ OpenAI-compatible ค้นเว็บไม่ได้ เดิมคำถามอย่าง "วันหยุดราชการปีนี้" จบด้วย `PROVIDER_CAPABILITY_UNSUPPORTED`
  ตั้งแต่มี tool loop ของ Workspace คำถามนี้ไปถึงเอกสาร STeP ตามปกติ (test วัดครบ 61/61) และ AI ได้รับคำสั่งให้บอกว่า
  Workspace ค้นข้อมูลปัจจุบันไม่ได้ แทนการเดา ค้นเว็บจริงยังรอ router proxy (ADR §7)
- AI skill selection (hybrid) ของ Desktop ยังปิดบน server แต่ตั้งแต่ 2026-11-22 Cloud Workspace มี tool loop: AI เปิด Skill เองได้ด้วย
  เครื่องมือ `skill` เมื่อ router แบบกฎหา Skill ไม่เจอ

## Tool loop ของ Cloud Workspace (2026-11-22)

ADR 0001 แยก client กับ server ไว้แล้ว: Web เป็นหน้าจอ ส่วน tool loop ของ Desktop รันใน runtime ของ Workspace บน server
`src/workspace-tools.ts` เป็น tool host แบบอ่านอย่างเดียว ไม่มีอะไรที่เปลี่ยนข้อมูลหรือออกนอก server

- `skill` อ่าน Skill ที่ router อนุญาต (และไฟล์ `references/`, `examples/` ของ Skill นั้น), `reference` อ่านเอกสาร STeP ที่ลงทะเบียน
  (outline หรือทีละหัวข้อได้), `files` list/read ไฟล์ข้อความใน `<ws>/files/` ของ Workspace นี้เท่านั้น ทีละ 40,000 ตัวอักษร,
  `doc_outline`/`doc_section` อ่าน DOCX/PDF ในโฟลเดอร์เดียวกันผ่าน document privacy
- ปฏิเสธ path นอกโฟลเดอร์, symbolic link, hard link, ไฟล์ที่ไม่ใช่ข้อความ และ path ที่ `sensitivePath` ของ Desktop ป้องกัน
  ทุกผลผ่าน privacy check ก่อนส่งให้ AI และ route ที่ถูก BLOCK/ESCALATE/CLARIFY หยุดทุกเครื่องมือ
- ไม่มี terminal, browser, web, การเขียนไฟล์, MCP หรือบัญชี จึงยังไม่ต้องมีช่องอนุมัติ การเขียนไฟล์จะมาพร้อมช่องอนุมัติในระยะ 4
- `runtime-main.ts` เปิดให้เอง ตั้ง `STEP_WORKSPACE_TOOLS=0` ใน environment ของ Gateway เพื่อปิดโดยไม่ต้องแก้โค้ด
  (Gateway ส่งต่อเฉพาะค่า `0` นี้เข้า runtime ค่าอื่นของ Gateway ไม่ถูกส่ง)
- คำขอแรกของแชตที่เข้าได้หลาย Skill ซึ่งให้งานต่างกัน (เช่น ร่างเอกสารใหม่ หรือตรวจเอกสารที่มี) การเลือก Skill จะถามก่อน
  หนึ่งครั้งบนการ์ดคำถามเดียวกับ `ask_user` ว่าหมายถึงงานไหน เหมือน Desktop (policy `chatClarification`)
  ตั้ง `STEP_CHAT_CLARIFICATION=0` ใน environment ของ Gateway เพื่อปิด (ส่งต่อเฉพาะค่า `0`)
- คำสั่งของเครื่องมือบอกชื่อไฟล์ใน Workspace ให้ AI รู้ (สูงสุด 40 ชื่อ ชั้นบนสุดกับโฟลเดอร์ย่อยหนึ่งชั้น ชื่อที่ privacy check
  จะปิดบังไม่ถูกบอก) และห้ามตอบว่าไม่มีไฟล์ก่อนเรียก `files` เพราะ Qwen 3.5 4B เคยตอบว่า "ไม่มีไฟล์แนบ" ทั้งที่มีไฟล์
- โมเดลผ่าน Ollama ต้องตั้ง context อย่างน้อย 16K (`num_ctx` 16384 เช่นโมเดล `qwen3.5-4b-ctx16k` บน ik-node-01)
  ค่า 4096 ตั้งต้นไม่พอเมื่อมีคำสั่งเครื่องมือ (คำขอประมาณ 4,500 token)
- ใช้ engine ที่ pin อยู่ (`desktop-v0.6.20`) ได้เลย ไม่ต้องขยับ pin

## ค้นเว็บด้วย SearXNG ขององค์กร (2026-11-23)

provider แบบ OpenAI-compatible (เช่น Qwen บน ik-node-01) ค้นเว็บเองไม่ได้ `src/web-search/` จึงให้ runtime ค้นผ่าน SearXNG
ของเราเอง วิธีติดตั้งและปิดอยู่ใน [`docs/web-search.md`](../docs/web-search.md)

- `service.ts` (`npm run web-search`) ตัวกลางบน 127.0.0.1:8890 ที่ทุก runtime ใช้ร่วมกัน: cache 6 ชั่วโมง, ห่างกันอย่างน้อย 2 วินาที
  และไม่เกิน 20 ครั้งต่อนาที (รอนานกว่า 15 วินาทีตอบ `WEB_SEARCH_BUSY`), เว็บ `go.th`/`ac.th`/`or.th`/`cmu.ac.th` ขึ้นก่อน
  ถ้าไม่มีเว็บทางการเลยค้นซ้ำด้วย `site:go.th` อีกครั้ง ไม่บันทึกข้อความคำถาม
- `evidence.ts` ตอบคำขอค้นเว็บของ engine แทน provider: อ่าน 2 หน้าแรกผ่าน `fetchPublic` ของ Desktop (DNS-pinned) แล้วตัดเฉพาะ
  บรรทัดที่ตรงกับคำถาม ไม่เกิน 6,000 ตัวอักษร ส่งเข้า `<web_evidence>` ตามเดิม คำขออื่นส่งถึง provider ตามปกติ
- engine เป็นผู้ตัดสินว่าคำถามไหนต้องค้น (`needsPublicWebSearch`, route `GENERAL`, ไม่ตรงเอกสาร STeP, privacy ผ่าน) คำถามแบบนี้
  ตอบโดยไม่เปิด tool loop เพราะ engine ค้นเองเฉพาะเมื่อ AI ไม่ได้คุมเครื่องมือ และ Qwen ไม่เรียกเครื่องมือเอง คำถามอื่นใช้ tool loop เหมือนเดิม
- เปิดด้วย `STEP_WEB_SEARCH_URL=http://127.0.0.1:8890` ใน environment ของ Gateway (รับเฉพาะ loopback, Gateway ส่งต่อเข้า runtime)
  ไม่ตั้ง = ไม่ค้นเว็บเหมือนเดิม ทดลองแบบไม่ต้อง login ได้ด้วย
  `npm run engine:ask -- --workspace-tools --web-search http://127.0.0.1:8890 "คำถาม"`

## ตรวจใบเสร็จ (2026-11-29, อ่านจากภาพ 2026-12-04)

`src/gateway/receipts.ts` ให้หน้า "ตรวจใบเสร็จ AFP" ใช้ได้ใน Cloud Workspace: AI ขององค์กรอ่านภาพใบเสร็จเองเมื่อโมเดลรับภาพ
ไม่อย่างนั้นหรือเมื่อ AI ล้ม Typhoon OCR บนเครื่องนี้อ่านข้อความไทยแล้ว AI จัดกลุ่มเป็นผลตรวจ วิธีติดตั้ง ข้อจำกัด และการปิดอยู่ใน
[`docs/receipts.md`](../docs/receipts.md)

- route: `GET /api/receipts/status`, `POST /api/workspaces/:ws/receipts?file=` (body = สำเนาที่เว็บปรับภาพแล้ว หรือว่างเพื่ออ่านไฟล์เดิม),
  `GET /api/receipts`, `GET /api/receipts/:id`, `PUT /api/receipts/:id/review`
- ถอดเสียงประชุม (`docs/meeting-audio.md`): ตั้ง `STEP_ASR_SOCKET=<path ของ socket ของ deploy/thai-asr>`; route `GET /api/meeting-audio/status`, `POST /api/workspaces/:ws/meeting-audio?type=&name=` (body = เสียง), `GET /api/meeting-audio/:id`, `POST /api/meeting-audio/:id/cancel`
- AI ขององค์กรอ่านภาพใบเสร็จเองเมื่อโมเดลรับภาพ (`STEP_RECEIPT_VISION=off` ปิด) และใช้ OCR สำรองเมื่อตั้ง `STEP_OCR_URL=http://127.0.0.1:8766` (รับเฉพาะ loopback) รายละเอียดใน `docs/receipts.md`

## งานตั้งเวลา (2026-11-29)

`src/gateway/schedules.ts` ทำ "งานตั้งเวลา" ของ Desktop บน Gateway: คนตั้งชื่องาน สิ่งที่ให้ผู้ช่วยร่าง และเวลา (cron 5 ช่องแบบ UTC
แบบเดียวกับ Desktop) แล้ว Gateway เริ่มงานใน Workspace ของเขาเองเมื่อถึงเวลา แม้ไม่มีใครเปิดเบราว์เซอร์ ผลแต่ละรอบเป็นร่างรอตรวจ
ในบทสนทนาใหม่ชื่อเดียวกับงาน (โครงการ "งานตั้งเวลา", `draftOnly` + `allowKnowledge` เหมือน Desktop)

- route: `GET /api/schedules`, `POST /api/schedules` (ใหม่หรือแก้เมื่อมี `id`), `DELETE /api/schedules/:id`,
  `POST /api/schedules/:id/run` (ทำตอนนี้), `POST /api/schedules/:id/cancel` (หยุดรอบนี้)
- เก็บที่ `<STEP_DATA_ROOT>/users/<id>/schedules.json` (0600 นอกทุก Workspace) คนละ 50 งาน ประวัติ 200 รอบ ตรวจทุก 15 วินาที
- ชื่องานและคำสั่งผ่าน privacy gate ของ Desktop ก่อนบันทึก (ต้องไม่มีข้อมูลส่วนบุคคล) audit มีแค่ใคร ทำอะไร ผลเป็นอย่างไร
- ทุกรอบนับโควตาเดียวกับงานในแชต (งานพร้อมกัน 2 งาน, 300 งานต่อวัน) คนที่ถูกเอาออกจาก invite list งานจะไม่ทำ (`INVITE_REQUIRED`)
- Gateway ปิดอยู่ตอนถึงเวลา: เปิดใหม่ภายใน 12 ชั่วโมงทำให้หนึ่งรอบ เกินนั้นข้ามไปรอบถัดไป รอบที่ถูกตัดกลางคันเป็น "หยุดระหว่างทำ"
  และไม่ทำซ้ำ (เหมือน Desktop) ไม่ต้องตั้ง environment เพิ่ม
- หน้าเว็บ "งานตั้งเวลา" (`web/src/Schedules.tsx`) มีเฉพาะโหมด Cloud Workspace เว็บ Supabase ไม่แสดง

## เชื่อม Google และสรุปเช้านี้ (2026-11-29)

`src/gateway/google.ts` เก็บสิทธิ์ Google อ่านอย่างเดียวของแต่ละคน `src/gateway/morning-brief.ts` ทำการ์ด "สรุปเช้านี้" ของ Desktop
วิธีตั้งใน Google Cloud และข้อควรระวังอยู่ใน [`docs/google.md`](../docs/google.md)

- route: `GET /api/google`, `POST /api/google/connect` (`{services}`), `PUT /api/google` (`{state: ready|paused|disconnect}`),
  `GET /api/google/callback` (สาธารณะ ผูกด้วย `state` ครั้งเดียว), `GET /api/brief`, `POST /api/brief/run`, `POST /api/brief/dismiss`,
  `PUT /api/brief`
- เปิดด้วย `STEP_GOOGLE_WORKSPACE_CLIENT_ID`, `STEP_GOOGLE_WORKSPACE_CLIENT_SECRET`, `STEP_GOOGLE_TOKEN_KEY` ไม่ตั้ง = ปิด
- อ่าน Google ในแชต: `POST /api/workspaces/:ws/runs` รับ `useGoogle` (คนติ๊กอนุญาตสำหรับคำขอนี้) งานได้ grant `{account, services}`
  แล้วเครื่องมือ `google_workspace` ใน runtime (`src/google-tool.ts`) ขอ Gateway อ่านแทนทางช่อง IPC (`HostCalls.googleRead`) Gateway
  อ่านเฉพาะงานที่กำลังทำและได้รับอนุญาต (`RunService.googleRun`) ไม่มี token ไปที่ runtime

## Gateway (ระยะ 3a)

`src/gateway/` เป็นทางเข้าเดียวของ Browser สู่ Cloud Workspace ตาม ADR 0001 §3 Browser ไม่เห็น port ของ runtime, IPC,
Docker socket หรือ SQLite

- `auth.ts` ตรวจ Google ID token (`Authorization: Bearer …`) จาก signing key ของ Google: audience ต้องเป็น client id ของเว็บ,
  อีเมลยืนยันแล้ว, `hd` และโดเมนอีเมลอยู่ในรายชื่อองค์กร และอีเมลอยู่ในไฟล์รายชื่อคนที่ได้รับเชิญ ซึ่งอ่านใหม่ทุกคำขอ
  ลบชื่อออกจากไฟล์แล้วเข้าไม่ได้ตั้งแต่คำขอถัดไป ผู้ใช้ได้ id `g<sub>` ซึ่งเป็นชื่อโฟลเดอร์ใต้ `users/`
- `sessions.ts` เมื่อเข้าสู่ระบบจากเว็บ Gateway แลก Google ID token ที่ `POST /api/auth/session` เป็น session cookie แบบ `HttpOnly; SameSite=Lax`
  (`step_session`) เก็บเฉพาะแฮช SHA-256 ลง `<STEP_DATA_ROOT>/gateway-sessions.sqlite` (0600) อายุเริ่มต้น 15 วัน (`STEP_SESSION_TTL_DAYS`,
  1–90 วัน) และต่ออายุแบบ sliding เมื่อใช้งานห่างจากครั้งก่อน ≥ 1 ชั่วโมง ออกจากระบบที่ `DELETE /api/auth/session` โดยยังตรวจรายชื่อเชิญใหม่ทุกคำขอ
- `runs.ts` งาน (run) เป็นของ Gateway ไม่ได้ผูกกับ HTTP request: ปิด Browser แล้ว runtime ยังทำต่อ ผลลัพธ์อยู่ในบทสนทนาของ
  Workspace และ event feed ต่อ Workspace เก็บ event ล่าสุด 2,000 รายการ ให้ client ที่กลับมาส่ง `Last-Event-ID`
  แล้วได้เฉพาะส่วนที่พลาด ถ้าเก่าเกินที่เก็บไว้จะได้ event `reset` ให้โหลดผลจาก API แทน
- ยกเลิกงาน: Gateway รอให้คำขอ ask ถูกส่งเข้า runtime ก่อนส่ง cancel (ช่อง IPC รักษาลำดับ) cancel ที่กดทันทีหลังเริ่มงานจึงไม่หลุด
- quota ต่อผู้ใช้: Workspace ไม่เกิน 10, งานพร้อมกันไม่เกิน 2, งานต่อวัน (UTC) ไม่เกิน 300 ตั้งได้ด้วย environment
- `audit.ts` บันทึก `<data>/audit/<วัน UTC>.jsonl` (0600) เฉพาะ actor, action, workspaceId, runId, outcome และ code
  ไม่มีช่องสำหรับคำถาม คำตอบ หรือชื่อ Workspace
- `GET /api/admin/health` สำหรับผู้ดูแลตาม `STEP_ADMINS`: นับ runtime และงานรายวัน ไม่มีชื่อ เจ้าของ หรือเนื้อหา และผู้ดูแลก็ยังเปิด
  Workspace ของคนอื่นไม่ได้

| Method | Path                                                  | ทำอะไร                                                                                                                               |
| ------ | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| GET    | `/healthz`                                            | liveness ไม่ต้อง login                                                                                                               |
| GET    | `/api/me`                                             | ตัวตนที่ Gateway เห็น                                                                                                                |
| GET    | `/api/workspaces`                                     | Workspace ของตัวเอง                                                                                                                  |
| POST   | `/api/workspaces`                                     | สร้าง `{ name }`                                                                                                                     |
| GET    | `/api/workspaces/:ws`                                 | สถานะ                                                                                                                                |
| POST   | `/api/workspaces/:ws/start` · `/stop`                 | เปิด/หยุด runtime (ข้อมูลอยู่ครบ)                                                                                                    |
| GET    | `/api/workspaces/:ws/conversations`                   | บทสนทนา (Workspace ที่หยุดอยู่อ่านจากดัชนี ไม่ปลุก runtime)                                                                          |
| POST   | `/api/workspaces/:ws/conversations`                   | สร้างบทสนทนาเปล่า                                                                                                                    |
| GET    | `/api/workspaces/:ws/conversations/:session/messages` | ข้อความในบทสนทนา                                                                                                                     |
| POST   | `/api/workspaces/:ws/runs`                            | เริ่มงาน `{ text, sessionId? }` ได้ 202 ทันที                                                                                        |
| GET    | `/api/workspaces/:ws/runs` · `/runs/:run`             | สถานะงาน                                                                                                                             |
| POST   | `/api/workspaces/:ws/runs/:run/cancel`                | ยกเลิก                                                                                                                               |
| GET    | `/api/workspaces/:ws/events`                          | SSE: `run`, `delta`, `discard`, `activity`                                                                                           |
| GET    | `/api/skills` · `/api/skills/:key`                    | Skill ขององค์กรจาก harness ที่ pin (ไม่รวม draft/retired และ Skill ของผู้ดูแล/นักพัฒนา ยกเว้น draft ที่เปิดไว้ใน `WEB_DRAFT_SKILLS`) |
| GET    | `/api/admin/health`                                   | ตัวเลขสำหรับผู้ดูแล                                                                                                                  |

```bash
STEP_DATA_ROOT=/srv/step/data \
STEP_INVITES_FILE=/srv/step/invites.txt \
STEP_GOOGLE_CLIENT_ID=… STEP_ALLOWED_DOMAINS=step.cmu.ac.th STEP_ADMINS=… \
STEP_APP_ORIGIN=https://… STEP_AI_BASE_URL=… STEP_AI_MODEL=… STEP_AI_KEY=… \
npm run gateway        # ฟังที่ 127.0.0.1:8787 ให้ reverse proxy/Cloudflare Tunnel อยู่ข้างหน้า
```

ข้อจำกัดของ 3a:

- สถานะงานและ event feed อยู่ใน memory ของ Gateway: restart แล้วงานที่ค้างหาย ส่วนบทสนทนาในแต่ละ Workspace ยังอยู่ครบ
- quota จำนวนงานต่อวันเก็บใน `<STEP_DATA_ROOT>/gateway-quotas.sqlite` (0600, เก็บแค่ user id, วันที่ UTC และจำนวน ย้อนหลัง 35 วัน)
  restart แล้วนับต่อจากเดิม ไม่เริ่มวันใหม่
- คำเชิญอ่านจาก `STEP_INVITES_FILE` ทุกคำขอ ลบบรรทัดออกแล้วบัญชีนั้นเข้าไม่ได้ทันทีโดยไม่ต้อง restart
- `STEP_JOIN_DOMAINS` (ไม่ตั้ง = ต้องเชิญเหมือนเดิม): โดเมนที่บัญชี Google ขององค์กรเข้าเว็บได้โดยไม่ต้องเชิญ ต้องอยู่ใน
  `STEP_ALLOWED_DOMAINS` ด้วย เทียบตรงตัวเท่านั้น (`email_verified` ต้องเป็นจริง และโดเมนของอีเมลต้องเท่ากับ `hd` ที่ Google ลงชื่อมา)
  subdomain ไม่นับจนกว่าจะใส่ชื่อนั้นเอง เข้าครั้งแรกแล้วอีเมลถูกเพิ่มใน `STEP_INVITES_FILE` (เห็นในหน้าสมาชิก ได้สิทธิ์และ quota
  เท่าคนที่ถูกเชิญ ไม่ใช่ผู้ดูแล และใช้ AI ขององค์กรบน Desktop ได้ด้วยเพราะใช้รายชื่อเดียวกัน) audit บันทึก `invite.auto_join`
  เป็น user id ไม่มีอีเมล ผู้ดูแลเอาใครออก อีเมลนั้นไปอยู่ใน `invites-removed.txt` ข้างไฟล์เชิญ และเข้าเองไม่ได้อีกจนกว่าผู้ดูแลจะเชิญใหม่
  ปิด: ลบ `STEP_JOIN_DOMAINS` แล้ว restart Gateway คนที่เข้ามาแล้วยังอยู่ในรายชื่อเชิญ เอาออกได้ที่หน้าสมาชิก
  ใช้กับการเข้าเว็บเท่านั้น การเข้าผู้ช่วยจาก Desktop และ AI gateway ยังต้องอยู่ในรายชื่อเชิญก่อน
- ยังไม่ได้ทดสอบกับบัญชี Google จริง และ event stream ใช้ header `Authorization` จึงต้องอ่านด้วย `fetch` ไม่ใช่ `EventSource`
- ยังไม่มีช่องอนุมัติ เพราะ server ยังไม่มีเครื่องมือเขียนข้อมูล (tool loop ของ Workspace อ่านอย่างเดียว) จะทำพร้อมเครื่องมือเขียนในระยะ 4 ตาม ADR 0002
- process driver ยังไม่ใช่ security boundary ระดับ host เหมือนเดิม

## สำรองและกู้ข้อมูล Workspace

`scripts/backup-workspace-data.mjs` สำรองทั้งโฟลเดอร์ `STEP_DATA_ROOT` (Workspace ทุกคน, quota, รายงานการใช้ AI, audit) ระหว่างที่
Gateway ยังทำงานอยู่ได้ ไฟล์ SQLite คัดลอกด้วย online backup ของ SQLite จึงไม่ได้ไฟล์ที่เขียนค้างครึ่งทาง ไฟล์อื่นคัดลอกตรง ๆ
ข้าม symlink ไฟล์ข้าง SQLite (`-wal`, `-shm`) และโฟลเดอร์พักเสียงดิบ `meeting-audio` ส่วนบทถอดความที่บันทึกแล้วอยู่ใน backup
ทุกไฟล์มีขนาดและ SHA-256 ใน `manifest.json` ผลลัพธ์บอกแค่จำนวน ไม่มีชื่อไฟล์หรือเนื้อหา
ถ้า manifest รุ่นเก่าระบุไฟล์พักเสียงดิบ คำสั่ง `verify` จะแจ้งจำนวนใน `rawAudio` และข้ามไฟล์นั้นระหว่างกู้คืน
ต้องใช้ Node 22.16 ขึ้นไป

```bash
node --no-warnings scripts/backup-workspace-data.mjs backup --data ~/step-gateway-data --out ~/step-gateway-backups --keep 14 --encrypt-key-file ~/.config/step-backup/backup.key
node --no-warnings scripts/backup-workspace-data.mjs verify --backup ~/step-gateway-backups/<เวลา> --encrypt-key-file ~/.config/step-backup/backup.key   # กู้ลงโฟลเดอร์ชั่วคราวแล้วตรวจทุกไฟล์
node --no-warnings scripts/backup-workspace-data.mjs restore --backup ~/step-gateway-backups/<เวลา> --to <โฟลเดอร์ใหม่> --encrypt-key-file ~/.config/step-backup/backup.key
```

- โฟลเดอร์สำรองเป็น 0700 ไฟล์ 0600 และ `--out` ต้องอยู่นอก `--data`
- เก็บ `--keep` ชุดล่าสุด (ค่าเริ่ม 14) ลบเฉพาะโฟลเดอร์ที่ชื่อเป็นเวลา `YYYYMMDDTHHMMSSZ`
- `--encrypt-key-file` เข้ารหัสทุกไฟล์ด้วย AES-256-GCM (ไฟล์ลงท้าย `.enc`) `deploy.sh` ใช้เสมอและหยุดถ้าไม่มีคีย์ ชุดที่ไม่ใส่ตัวเลือกนี้ยังไม่เข้ารหัส
- ชุดสำรองอยู่บนเครื่องเดียวกัน ถ้าเครื่องเสียทั้งเครื่องข้อมูลหายด้วย ต้องมีสำเนานอกเครื่อง และเก็บคีย์แยกจากชุดสำรอง
- คืนข้อมูล: `restore` ถอดรหัสลงโฟลเดอร์ใหม่ (ไม่ยอมเขียนทับโฟลเดอร์ที่มีอยู่) แล้วจึงหยุด Gateway ย้ายเข้าที่และเปิดใหม่
  ขั้นตอนเต็มและการซ้อมกู้อยู่ใน [docs/backup-restore-drill.md](../docs/backup-restore-drill.md)

## หน้าเว็บโหมด Cloud Workspace (ระยะ 3b)

หน้าจอเดิมของ Webapp ใช้ Gateway แทน Supabase เมื่อ build ด้วย 2 ค่านี้ ถ้าไม่ตั้ง แอปทำงานกับ Supabase เหมือนเดิมทุกอย่าง

```bash
VITE_GATEWAY_URL=https://…/gateway   # แนะนำให้ reverse proxy เสิร์ฟ Gateway ใต้ origin เดียวกับหน้าเว็บ
VITE_GOOGLE_CLIENT_ID=….apps.googleusercontent.com   # client id เดียวกับ STEP_GOOGLE_CLIENT_ID ของ Gateway
VITE_GOOGLE_HD=step.cmu.ac.th   # ไม่บังคับ: โดเมนองค์กรโดเมนเดียว ปุ่ม Google จะแสดงเฉพาะบัญชีของโดเมนนี้
```

`deploy/gateway-host/deploy.sh` ใส่ `VITE_GOOGLE_HD` ให้เองจาก `STEP_ALLOWED_DOMAINS` เมื่อมีโดเมนเดียว ถ้า Google ส่งบัญชีนอกโดเมนมา
(เช่น Gmail ส่วนตัวในมือถือ) หน้าเว็บบอกอีเมลนั้นและให้เลือกบัญชีอื่นโดยไม่ส่งไป Gateway และไม่เลือกบัญชีนั้นเองอีก
ถ้าเปิดลิงก์ในเบราว์เซอร์ของ LINE หน้าเว็บขอให้ LINE เปิดในเบราว์เซอร์ของเครื่อง (`openExternalBrowser=1`) แอปอื่นที่ Google
ไม่ให้ลงชื่อเข้าใช้ (Facebook, Instagram, WeChat, Android WebView) ได้ปุ่มคัดลอกลิงก์แทนปุ่ม Google

- `web/src/gateway.ts` เป็น `Host` แบบที่สามของหน้าจอ (คู่กับ Supabase และ demo) แปลงคำสั่งเดิม (`snapshot`, `session.create`,
  `session.read`, `run.start`, `run.read`, `run.cancel`, `workspace.create`) ไปเป็น API ของ Gateway และตาม event stream เพื่อให้
  `run.read` มีข้อความที่กำลัง stream เหมือนเดิม คำสั่งอื่นตอบ `CLOUD_NOT_AVAILABLE`
- Workspace แรกของผู้ใช้เก็บงานของหน้าแรก (สร้างให้เมื่อเริ่มงานแรก ชื่อ "งานของฉัน") Workspace อื่นอยู่ในตัวเลือก workspace เดิม
  ทุกงานเป็นส่วนตัว และไม่มีปุ่มแชร์
- เมนูที่แสดง: แชต, ค้นงานเก่า, คู่มือ และศูนย์รวม Skill ส่วนความจำ เอกสาร ใบเสร็จ แบบฟอร์ม สื่อภายใน และการตั้งค่า ถูกซ่อน และในแชตไม่มีปุ่ม
  เลือกเอกสาร ใช้ความจำ บันทึกความจำ หรือใช้เป็นร่าง จนกว่า server จะรองรับ (ระยะ 4–5)
- Login: ปุ่ม Google Identity Services ส่ง ID token ไปแลก session cookie แบบ `HttpOnly` กับ Gateway (`POST /api/auth/session`)
  อยู่ได้นาน 15 วันแบบ sliding ข้ามแท็บและรีโหลดโดยไม่เก็บ token ไว้ใน `sessionStorage`
- CSP ของหน้าเว็บโหมดนี้ต้องเพิ่ม `https://accounts.google.com` ใน `script-src` และ `style-src` และ origin ของ Gateway ใน `connect-src`
  (ไม่ต้องเพิ่มถ้าเสิร์ฟใต้ origin เดียวกัน) `deploy/homelab/nginx.conf` ของ pilot ยังไม่ได้เปลี่ยน
- Test: `test/gateway-host.test.ts` เรียกคำสั่งของหน้าจอกับ Gateway จริง และ `test/e2e/cloud-workspace.spec.ts` เปิดหน้าจอจริงในโหมดนี้กับ
  Gateway ทดสอบ (`server/test/support/e2e-gateway.ts`) ส่งคำถาม ดูคำตอบ stream แล้ว reload กลางทาง และได้คำตอบที่จบแล้ว

## ทดลองค้นเว็บสาธารณะผ่าน ToolLoop

โหมดนี้ใช้กับ `engine:ask` และ `engine:bench` สำหรับเจ้าของโครงการคนเดียว โดยปิดเป็นค่าเริ่มต้น
เพิ่ม `--public-web` **เฉพาะรอบที่ผู้รันยินยอม** ให้ส่งข้อความคำถามสาธารณะทั้งข้อความไป Bing และให้ AI
อ่านหน้าสาธารณะที่อยู่ในผลค้นหา (รวม redirect ไปยังเว็บสาธารณะ) รวมถึงส่งผลค้นหา/เนื้อหาหน้าไปยัง AI endpoint
ที่ตั้งไว้ ใช้เฉพาะคำถามและเอกสารสาธารณะ ห้ามใส่ข้อมูลส่วนตัว ข้อมูลภายใน หรือ credential

```bash
STEP_AI_KEY=ollama STEP_AI_MODEL=gemma4:12b-32k STEP_AI_BASE_URL=http://127.0.0.1:11435/v1 \
  npm run engine:ask -- --public-web --user owner "วันหยุดราชการปีนี้"

STEP_AI_KEY=ollama STEP_AI_MODEL=gemma4:12b-32k STEP_AI_BASE_URL=http://127.0.0.1:11435/v1 \
  npm run engine:bench -- --public-web --question "วันหยุดราชการปีนี้"
```

ใช้ `11434` แทน `11435` เมื่อรันตรงบนเครื่อง Ollama; homelab ต้องมี reverse tunnel ตามตัวอย่างข้างล่าง
และต้องออกอินเทอร์เน็ตเพื่อค้น/อ่านเว็บได้เองด้วย การค้นเว็บไม่ได้ผ่าน tunnel ของ Ollama
`--question` เลือกคำถามที่ตรงทั้งข้อความจากชุด benchmark; ละตัวเลือกนี้เพื่อรันครบ 61 ข้อ

- Host เปิดเฉพาะ `web_search`/`web_fetch` และให้ค้นได้เฉพาะคำถามปัจจุบันตามตัวอักษร ไม่ส่ง query ที่ AI แต่งขึ้น
  อ่านได้เฉพาะ URL ที่ปรากฏในผลค้นหาของรอบนั้น ไม่เกิน 2 ครั้งค้นและ 5 ครั้งอ่าน เครื่องมืออื่นถูกปฏิเสธ
  และ AI skill selection ยังปิดในโหมดทดลองนี้
- ใช้ `searchPublicWeb` และ `fetchPublic` ของ Desktop เพื่อตรวจ public URL, DNS และ redirect;
  ผ่าน privacy scan ทั้งคำถาม URL ผลค้นและหน้าเว็บ หากต้องตรวจเพิ่มจะปฏิเสธแทนการส่งต่อ
- ผลเว็บเป็นข้อมูลที่ไม่น่าเชื่อถือ ไม่ใช่คำสั่ง AI ต้องตรวจแหล่งอ้างอิงและคำตอบเอง รายงาน benchmark เพิ่ม
  `webSearchSucceeded`, `webReadSucceeded`, `webToolFailures`, `webSources` และ `webCited`; การนับนี้ไม่ยืนยันว่าข้อมูลถูกต้อง
  หรือ URL ที่อ้างเป็น URL เดียวกับหน้าที่อ่าน หากโมเดลไม่ขอใช้ tool หรือค้นไม่สำเร็จ ต้องตรวจคำตอบเป็นพิเศษ
- เมื่อเปิดโหมดนี้ CLI แสดงคำตอบหลังจบงาน เพื่อไม่ให้คำขอ tool ระหว่างทางปะปนกับคำตอบ ค่า latency และ token
  อาจเพิ่มจากการเรียกโมเดลหลายรอบ และต้อง benchmark กับโมเดลจริงอีกครั้ง `firstTextP50Seconds` คือข้อความแรก
  ของ provider ซึ่งอาจเป็นคำขอ tool ไม่ใช่เวลาเริ่มตอบให้ผู้ใช้
- นี่เป็นทดลอง CLI ยังไม่เปิดบน Cloud Workspace: `publicSearch` grant ยังไม่ใช่หน้ารับ consent สำหรับ
  การส่ง query ไป Bing และการส่งผลเว็บไป provider ต้องมี gateway และ consent ก่อนเปิดให้ผู้ใช้หลายคน

## ตรวจ

```bash
git submodule update --init harness
npm ci
npm run test:engine        # 61/61 คำถามพนักงานผ่าน engine ทั้งเส้น, แยก SQLite รายคน, server profile, Runtime Manager
npm run check              # รวม type check ของ server (ส่วน engine ให้ CI ของ Desktop ตรวจ)
npm run check:engine-pin   # ต้องต่อเน็ตเพื่ออ่าน tag ของ Harness
```

`test:engine` ใช้ adapter สังเคราะห์ที่บันทึก prompt ไว้ ไม่เรียก AI จริง ข้อที่ตรวจคือเอกสารอันดับแรกใน
`<organization_knowledge>` ที่ engine จะส่งให้ AI ต้องตรงกับคำตอบที่คาดไว้ ถ้าไม่มีเอกสาร engine ก็ต้องไม่ส่งเอกสาร
ซึ่งเข้มกว่า benchmark เดิมใน Desktop ที่วัดแค่ `OrganizationKnowledge.search`

## ลองบน homelab (เจ้าของโครงการคนเดียว)

```bash
export STEP_AI_KEY=…            # อ่านจาก environment เท่านั้น ห้ามใส่ในไฟล์ที่ commit
export STEP_AI_MODEL=…          # ชื่อรุ่นของ endpoint
# STEP_AI_BASE_URL ตั้งต้นที่ https://openrouter.ai/api/v1 ใช้ endpoint ที่เข้ากับ OpenAI ได้ทุกตัว
npm run engine:ask -- --user owner "ติดต่อฝ่ายบุคคลช่องทางไหน"
```

ข้อมูลอยู่ใน `.data/users/owner/` (มีใน .gitignore แล้ว) เปลี่ยนที่เก็บได้ด้วย `STEP_AI_DATA`

`npm run engine:bench` (environment เดียวกัน, `-- --limit n` รันแค่ n ข้อแรก) ถามคำถามพนักงานชุด 61 ข้อกับ provider จริง
แต่ละรอบใช้โฟลเดอร์ผู้ใช้ใหม่แล้วลบทิ้ง ตรวจอัตโนมัติว่า engine ส่งเอกสารถูก ได้คำตอบ และคำตอบอ้างเอกสารที่ควรอ้าง
(ข้อที่ไม่ควรมีเอกสารต้องไม่อ้างเอกสารใด) พร้อมเวลาและ token ชุดคำถามไม่มีคำตอบอ้างอิง ความถูกต้องของเนื้อหา
จึงต้องให้คนอ่านจากรายงานเต็มใน `.data/bench/`

### local LLM ผ่าน Ollama

ไม่ต้องใช้คีย์จริง (adapter ต้องมีค่า จึงใส่อะไรก็ได้) และข้อมูลไม่ออกนอกเครื่อง Ollama เปิดรุ่นที่ context 4,096 token
ซึ่งสั้นกว่า prompt ของ engine จะล้มด้วย `PROVIDER_STREAM_INCOMPLETE` ให้สร้างรุ่นที่ context 32k ก่อน:

```bash
printf 'FROM gemma4:12b\nPARAMETER num_ctx 32768\n' > Modelfile.32k
ollama create gemma4:12b-32k -f Modelfile.32k
STEP_AI_KEY=ollama STEP_AI_MODEL=gemma4:12b-32k STEP_AI_BASE_URL=http://127.0.0.1:11434/v1 \
  npm run engine:ask -- --user owner "ติดต่อฝ่ายบุคคลช่องทางไหน"
```

homelab ไม่มี GPU ให้รัน engine บน homelab แล้วเรียก Ollama บนเครื่องที่มี GPU ผ่าน SSH reverse tunnel
ซึ่งเปิดเฉพาะระหว่างคำสั่ง (`ssh -R 127.0.0.1:11435:127.0.0.1:11434 <user>@homelab` แล้วใช้
`STEP_AI_BASE_URL=http://127.0.0.1:11435/v1`) ไม่ต้องเปิด Ollama ออกเครือข่าย

ข้อจำกัดของ spike นี้:

- ยังไม่บังคับนโยบายข้อมูลของ provider (`data_collection: deny`) งานนี้เป็นของ router proxy ในระยะ 4
  ระหว่างนี้ให้ถามเฉพาะคำถามที่ไม่ลับ
- เมื่อไม่เปิด `--public-web` endpoint แบบ compatible ไม่มี web search ของ provider และคำถามที่ต้องค้นเว็บจะไม่สำเร็จ
- ใน CLI tool loop เปิดเฉพาะเมื่อเลือก `--public-web` (Cloud Workspace ใช้ tool host แบบอ่านอย่างเดียวของตัวเอง)
- ยังไม่มี gateway, login หรือการแยกผู้ใช้ระดับ process ตอนนี้เป็น process เดียวต่อคำสั่ง

## หน้าเว็บทดลอง engine สำหรับเจ้าของ

รัน `npm run engine:owner-trial` บน homelab แล้วเปิด URL ที่แสดงใน terminal ผ่าน SSH local
port forwarding (`ssh -L 8766:127.0.0.1:8766 <user>@homelab`); เปิด URL บนเครื่องเจ้าของ
เท่านั้น อย่าส่ง URL ให้ผู้อื่น token ใน URL เปลี่ยนทุกครั้งที่เริ่มใหม่และเก็บไว้ในหน่วยความจำ
ของหน้าเว็บ หลัง reload ให้เปิด URL จาก terminal อีกครั้ง ใช้ Ctrl-C เพื่อหยุด

หน้านี้แยกจาก Supabase pilot และรับฟังเฉพาะ `127.0.0.1`; gateway ตรวจ token, Host และ Origin
และส่งคำขอไปยัง Workspace ของ owner ผ่าน Runtime Manager และ Desktop engine ตัว provider จำลอง
ทำงานใน process เดียวกัน รับข้อมูลเฉพาะในเครื่องและตอบข้อความคงที่ ไม่สามารถตั้ง provider จริง
หรือเปิด public web ในหน้านี้ได้ ใช้เฉพาะข้อมูลสังเคราะห์ ข้อมูลบทสนทนายังคงอยู่ใน
`.data/owner-trial` (เปลี่ยนได้ด้วย `STEP_TRIAL_DATA`) และไม่ได้เข้ารหัสโดยตัวทดลอง
ลบทิ้งเมื่อไม่ต้องการแล้ว `STEP_TRIAL_PORT` เปลี่ยนพอร์ตได้ (ต้องปรับ SSH forwarding ให้ตรงกัน)

นี่ไม่ใช่ระบบ login หรือ isolation สำหรับพนักงาน ผู้ที่เข้าถึงเครื่องหรือ URL อาจใช้การทดลองได้
process driver ไม่ใช่ขอบเขตความปลอดภัย และยังไม่ได้ทดสอบบน homelab จริง ไม่มีการ deploy จากงานนี้

## ทดลอง Google identity กับ gateway

`npm run engine:identity-trial` เป็นการทดลองแยกจาก owner trial และ Supabase pilot ใช้ provider จำลอง
ในเครื่องเท่านั้น ตั้งค่า `STEP_GOOGLE_CLIENT_ID`, `STEP_GOOGLE_DOMAIN` และ `STEP_INVITATIONS_FILE`
(absolute path ของไฟล์ JSON ที่ operator ดูแล ไม่ commit) ก่อนรัน ใช้พอร์ต `127.0.0.1:8767` หรือ
`STEP_IDENTITY_PORT`; เปิดผ่าน SSH local forwarding และลงทะเบียน origin localhost ที่ตรงกับพอร์ตใน
Google OAuth client โดยเปิด `http://localhost:8767` บนเครื่องเจ้าของ ข้อมูลให้ใช้สังเคราะห์เท่านั้น

ไฟล์คำเชิญเป็น JSON array เช่น (ข้อมูลสมมติ):

```json
[
  {
    "id": "unique-random-id-123456",
    "email": "alice@example.org",
    "expiresAt": "2099-01-01T00:00:00.000Z",
    "revoked": false
  }
]
```

ใช้ ID สุ่มใหม่ทุกครั้งที่ออกคำเชิญ ตั้งสิทธิ์ไฟล์ให้เฉพาะ operator อ่าน/แก้ได้ และแก้แบบ atomic
gateway ตรวจลายเซ็นและ audience ของ Google ID token ผ่าน Google auth library ตรวจ `email_verified`,
`hd`, email และคำเชิญที่ยังไม่หมดอายุ; ทุกคำขอและก่อนตอบจะอ่านคำเชิญซ้ำ การลบหรือ revoke คำเชิญ
ตัดสิทธิ์ session เดิม session อยู่ในหน่วยความจำและหมดอายุใน 8 ชั่วโมงหรือเมื่อ server หยุด
ผู้ใช้ไม่สามารถเลือก owner หรือ workspace ID; runtime manager ใช้ Google subject ที่ hash เป็น owner ID
และ SQLite แยกต่อ workspace

ยังไม่มีระบบจัดการคำเชิญผ่านเว็บ ไม่มี HTTPS สำหรับเผยแพร่ และยังไม่ได้ทดสอบ sandbox บนเครื่ององค์กร
และยังไม่ได้ทดสอบ Google บัญชีจริง การผ่าน synthetic test ไม่ใช่การอนุมัติเปิดให้พนักงานใช้
ข้อมูลทดลองอยู่ใน `.data/identity-trial` หรือ `STEP_IDENTITY_DATA`; ลบเมื่อไม่ใช้และอย่าใส่ข้อมูลจริง

## ทดลอง runtime หลายผู้ใช้

Gateway identity ทดลองหยุด runtime ที่ไม่มีคำขอค้างและไม่มีการใช้งานเป็นเวลา 30 นาที โดยตรวจทุก 1 นาที
คำขอถัดไปเริ่ม process ใหม่และใช้ SQLite เดิม คำขอที่กำลังทำงานจะไม่ถูกหยุดโดยตัวตรวจ idle
runtime สร้างไฟล์ใหม่ด้วย umask 077 และโฟลเดอร์ผู้ใช้มีสิทธิ์ 0700 ไฟล์ที่มีอยู่ก่อนหน้าต้องตรวจสิทธิ์แยก

Gateway identity ใช้ Bubblewrap (`/usr/bin/bwrap`, Linux พร้อม unprivileged user namespaces) แยก mount,
user, PID, IPC และ network namespace ต่อ runtime เปิดอ่านเฉพาะ runtime code, dependencies และ Harness
ที่ติดตั้งโดยผู้ดูแล และเปิดเขียนเฉพาะโฟลเดอร์ workspace ของตน ไม่ mount workspace อื่นหรือ environment
ของ gateway ไม่มี network ภายนอกและใช้ provider จำลองภายใน sandbox เท่านั้น หาก sandbox เริ่มไม่ได้จะ
ปฏิเสธคำขอ ไม่มี fallback ไป process ปกติ ชุดทดสอบตรวจการอ่านไฟล์ข้าม workspace รวม symlink และการต่อ
localhost ของ host รวมทั้ง browser สองบัญชีพร้อมกัน

Sandbox นี้ยังไม่มี cgroup CPU/RAM quota, การทดสอบบน host องค์กร หรือ real-account acceptance และข้อมูล
บนดิสก์ไม่ได้เข้ารหัสโดยตัวทดลอง ต้องตรวจสิ่งเหล่านี้ก่อนเปิดให้พนักงานใช้ ห้ามใส่ข้อมูลจริงใน trial
process driver แบบไม่ sandbox ยังใช้สำหรับ CLI/test เดิมเท่านั้น
