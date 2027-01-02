# แอปอื่นนอก Google (MCP connectors)

ให้ AI บนเว็บใช้แอปอื่น เช่น Notion และ Slack ผ่าน MCP (Model Context Protocol) แบบเดียวกับ `mcp_search` /
`mcp_call` ของ STeP Desktop (`harness/desktop/electron/mcp.ts`) แต่ตัวเชื่อมอยู่ที่ Gateway บนเครื่ององค์กร
ไม่ใช่ในเครื่องพนักงาน

ปิดเป็นค่าเริ่มต้น ไม่มีแอปไหนเปิดเองจนกว่าผู้ดูแลเครื่องจะใส่ไฟล์รายการแอปและรีสตาร์ต Gateway

## ทางเดินของคำขอ

```
AI ใน runtime ──mcp_search / mcp_call──▶ hostCall('mcp') ──▶ Gateway (mcp-connectors.ts)
                                                              │ ตรวจ run ที่กำลังทำงานในแชตนั้น / แอปอยู่ในรายการ
                                                              │ ตรวจข้อมูลที่จะส่งด้วย privacy gate
                                                              │ ถามพนักงาน (การ์ดในแชต) ก่อนเรียกเครื่องมือที่ไม่ใช่การอ่าน
                                                              ▼
                                         MCP server ของแอป (Streamable HTTP) ด้วย token ของคนนั้น
เว็บ (ConnectorsSettings.tsx) ◀── /api/connectors[/:id/connect | /:id | /callback] ── Gateway
```

- ชื่อเครื่องมือเป็นของเดิมใน Harness (`LOOP_TOOLS` มี `mcp_search` กับ `mcp_call` อยู่แล้ว) จึงไม่ต้องแก้ Harness
  หรือ bump pin
- runtime ไม่เคยเห็น token ได้แค่ชื่อแอป (`connectors` ใน grant) Gateway เก็บ token เข้ารหัส AES-256-GCM ใน
  `<STEP_DATA_ROOT>/users/<id>/mcp-connections.json` (0600) ผูกกับคนและแอป
- ตัวเชื่อม MCP เขียนเองใน `mcp-client.ts` (ไม่เพิ่ม dependency): ส่งไปที่อยู่ที่ตั้งไว้เท่านั้น ไม่ตาม redirect
  คำตอบไม่เกิน 1 MB เครื่องมือไม่เกิน 100 ตัวต่อแอป และไม่ให้ capability ใด ๆ กับ server (ขอ sampling, roots,
  elicitation ไม่ได้) เหมือน Desktop
- ใช้ได้เฉพาะแชตที่มีคนอยู่ (`browserRun`): งานตั้งเวลาเรียกแอปไม่ได้
- ข้อความจากแอปถือเป็นข้อมูลภายนอกที่เชื่อไม่ได้ ผ่าน privacy gate ก่อนถึง AI เหมือนหน้าเว็บ และส่งให้ AI เฉพาะข้อความ
  (สูงสุด 60,000 ตัวอักษร) รูปหรือไฟล์ในคำตอบนับไว้ใน `omittedParts`

## เมื่อไรถามพนักงาน

| การกระทำ                                                                 | ถามไหม                       |
| ------------------------------------------------------------------------ | ---------------------------- |
| ดูรายการแอป / ค้นเครื่องมือของแอป                                        | ไม่ถาม                       |
| เรียกเครื่องมือที่ผู้ดูแลใส่ไว้ใน `readTools` และข้อมูลผ่าน privacy gate | ไม่ถาม                       |
| เรียกเครื่องมืออื่นทั้งหมด หรือข้อมูลที่ privacy gate จะปิดบัง           | ถามทุกครั้ง แสดงข้อมูลที่ส่ง |
| คำสั่งเดิมซ้ำในแชตเดิม                                                   | ถาม พร้อมบอกว่าเคยทำแล้ว     |
| ข้อมูลที่ privacy gate บล็อก                                             | ไม่ส่งเลย                    |

`readOnlyHint` ที่ server ประกาศเองไม่ถือว่าเชื่อได้ (เหมือน Desktop) มีแต่ `readTools` ของผู้ดูแลที่ข้ามการ์ดได้
คำสั่งที่ไม่ใช่การอ่านบันทึกใน external action journal ตัวเดียวกับ Google: ผลไม่แน่นอนจะไม่ส่งซ้ำเอง

## ไฟล์รายการแอป

ไฟล์ JSON นอก repo (ตัวอย่าง `deploy/mcp-connectors/connectors.example.json`) ชี้ด้วย `STEP_MCP_CONNECTORS`
ไฟล์ผิดหรือขาด secret ทำให้ Gateway ไม่ยอมเริ่มและบอกเหตุผล

| ช่อง          | ความหมาย                                                                                                       |
| ------------- | -------------------------------------------------------------------------------------------------------------- |
| `id`          | ตัวพิมพ์เล็ก a-z 0-9 - ยาว 2–31 ตัว AI ใช้เรียก                                                                |
| `label`       | ชื่อที่พนักงานเห็น                                                                                             |
| `description` | หนึ่งบรรทัดว่าแอปนี้มีอะไร (AI ใช้ตัดสินว่าจะไปถามแอปไหน)                                                      |
| `url`         | ที่อยู่ MCP แบบ Streamable HTTP ต้องเป็น https (http ได้เฉพาะ 127.0.0.1)                                       |
| `auth`        | `{"type":"oauth"}` แต่ละคนเชื่อมบัญชีตัวเอง หรือ `{"type":"token","tokenEnv":"..."}` ใช้ token เดียวทั้งองค์กร |
| `allowTools`  | ถ้าใส่ AI เห็นเฉพาะเครื่องมือเหล่านี้ (วิธีทำให้แอปอ่านอย่างเดียว)                                             |
| `readTools`   | เครื่องมือที่ผู้ดูแลรู้ว่าแค่อ่าน เรียกได้โดยไม่ถาม                                                            |

`auth.type: "oauth"` เพิ่มได้: `clientId` + `clientSecretEnv` (แอปที่ไม่รับการลงทะเบียนอัตโนมัติ เช่น Slack),
`scopes`, และ `authorizationUrl` / `tokenUrl` ถ้า metadata ของแอปไม่ครบ

OAuth ทำตาม MCP authorization: หา authorization server จาก `/.well-known/oauth-protected-resource` แล้ว
`/.well-known/oauth-authorization-server` ลงทะเบียน client เอง (RFC 7591) ถ้าไม่ได้ใส่ `clientId` เก็บไว้ใน
`<STEP_DATA_ROOT>/mcp-clients.json` ใช้ PKCE S256 และส่ง `resource` (RFC 8707) ทุกครั้ง refresh token
หมุนใหม่ทุกครั้งและทำทีละคำขอต่อคน ถ้าแอปตอบ `invalid_grant` ขึ้น "ต้องเชื่อมอีกครั้ง" ไม่ลองซ้ำ
endpoint ที่ได้จาก metadata ต้องเป็น https และไม่ชี้เข้าเครือข่ายภายใน

## แอปที่ลองดูแล้ว (เอกสารผู้ให้บริการ ธ.ค. 2026)

- **Notion:** `https://mcp.notion.com/mcp` รับการลงทะเบียน client อัตโนมัติและ PKCE แต่ละคนเชื่อมบัญชีตัวเองได้เลย
  แผน Business/Enterprise ออก MCP token ให้ทั้ง workspace ใช้แบบ `token` แทนได้ เจ้าของ workspace จำกัด client
  ได้ที่ Settings → Notion MCP
- **Slack:** `https://mcp.slack.com/mcp` ไม่รับการลงทะเบียนอัตโนมัติ ต้องสร้าง Slack app ขององค์กร (internal app)
  ใส่ redirect `.../gateway/api/connectors/callback` แล้วใส่ `clientId` + `clientSecretEnv` และ user scopes
  ผู้ดูแล Slack workspace อาจต้องอนุมัติแอปก่อน
- **Canva:** `https://mcp.canva.com/mcp` ลงทะเบียนอัตโนมัติผ่าน แต่หน้าขออนุญาตขึ้น "Invalid redirect URI" (ลองบน :10000
  2027-01-02) ต้องสร้างแอปใน Canva Developer Portal เปิด Canva MCP ใส่ redirect `.../gateway/api/connectors/callback`
  แล้วใส่ `clientId` + `clientSecretEnv` เจ้าของบัญชีต้องเปิด MFA ก่อน
- **ข้อมูลองค์กร STeP:** `harness/gateway/mcp` (`node gateway/mcp/run.js --serve`) ใช้แบบ `token` บน 127.0.0.1

ยังไม่ได้ลองกับบัญชีจริงของแอปใด ทดสอบกับ MCP server สังเคราะห์ใน `server/test/mcp-connectors.test.ts`

## เปิดใช้บน :10000

1. วางไฟล์รายการแอปไว้นอก repo เช่น `~/step-gateway-trial/mcp-connectors.json` (0600)
2. เพิ่มใน `gateway-host.env`:
   ```
   STEP_MCP_CONNECTORS=/home/<user>/step-gateway-trial/mcp-connectors.json
   STEP_MCP_TOKEN_KEY=<openssl rand -base64 32>   # ต้องมีเมื่อมีแอปแบบ oauth
   # STEP_MCP_REDIRECT_URI=...  ค่าเริ่มต้น ${STEP_APP_ORIGIN}/gateway/api/connectors/callback
   # secret ที่ไฟล์อ้างถึง เช่น STEP_MCP_SLACK_CLIENT_SECRET, STEP_MCP_ORG_TOKEN
   ```
3. รีสตาร์ต `step-gateway` ดู log `Apps outside Google: notion, ...`
4. พนักงานเห็นแท็บ ตั้งค่า → แอปอื่น (แท็บไม่ขึ้นถ้าไม่มีแอป)
   แอปที่ `url` อยู่บนโดเมน canva.com, notion.com หรือ slack.com ขึ้นโลโก้ของแอปนั้น (`web/src/AppLogos.tsx`) แอปอื่นใช้ไอคอนเดิม

ปิด: ลบ `STEP_MCP_CONNECTORS` แล้วรีสตาร์ต token ที่เก็บไว้ยังอยู่ ลบได้ที่ `users/*/mcp-connections.json`

## ยังไม่มี

- สวิตช์เปิด/ปิดในหน้าผู้ดูแลบนเว็บ (ตอนนี้เปิด/ปิดด้วยไฟล์และรีสตาร์ต)
- การส่งรูปหรือไฟล์ในคำตอบของแอปให้ AI, resources และ prompts ของ MCP
- โควตาต่อวันต่อคน (มีแค่ต่อ run: ค้น 10 ครั้ง เรียก 20 ครั้ง)
- server แบบ SSE เก่าและแบบ stdio (ใช้ได้เฉพาะ Streamable HTTP)
