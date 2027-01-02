# AI ขององค์กร (OpenRouter ผ่าน gateway กลาง)

องค์กรซื้อเครดิต OpenRouter ไว้ใช้ร่วมกัน พนักงานไม่ได้รับ key เลย STeP Desktop และ Cloud Workspace เรียก AI ผ่าน
gateway บน `ik-node-01` ซึ่งถือ key ไว้ที่เครื่อง server เท่านั้น

```
STeP Desktop ── Google ID token ──┐
                                   ├─► AI gateway (ik-node-01, npm run ai-gateway) ── key ขององค์กร ──► OpenRouter
Cloud Workspace runtime ── token ──┘        ตรวจสิทธิ์ · เลือกโมเดล · บังคับ ZDR · นับเงินต่อคน/หน่วยงาน
```

## สิ่งที่ gateway ทำ

- **ตัวตน**: Google ID token ของบัญชีองค์กร (audience เป็น client ของเว็บหรือของ Desktop, `hd` ตรงโดเมน, อยู่ในไฟล์รายชื่อเชิญ
  ตัวเดียวกับ Gateway ของเว็บ) ลบชื่อออกจากไฟล์แล้วใช้ไม่ได้ตั้งแต่คำขอถัดไป runtime ของ Cloud Workspace ใช้ token ที่ Gateway ของเว็บ
  เซ็นให้ในชื่อเจ้าของ (`STEP_AI_INTERNAL_SECRET` ค่าเดียวกันทั้งสองฝั่ง) และถูกตรวจกับไฟล์รายชื่อทุกครั้งเช่นกัน ส่วนหน้าผู้ดูแลจากเว็บใช้ token เฉพาะสิทธิ์ผู้ดูแลอายุสั้นที่ส่งต่อผ่าน Workspace Gateway
- **โมเดล**: พนักงานเห็นแค่ชื่อในไฟล์ตั้งค่า เช่น `step-chat` และ `step-long` gateway แปลงเป็นโมเดลจริงของ OpenRouter เอง
  ขอโมเดลอื่นจะถูกปฏิเสธ เปลี่ยนโมเดลจริงได้โดยไม่ต้องออก Desktop รุ่นใหม่
- **แยกงานตามประเภท (task-based routing)**: แต่ละโมเดลมีรายชื่อผู้ให้บริการ (`providers`) และความละเอียดของโมเดล
  (`quantizations` เช่น `["fp8"]` เพื่อไม่ให้ไปลงเจ้าที่ลดเป็น FP4) ของตัวเองได้ `routes.images` ส่งคำขอที่มีรูปหรือ PDF
  (เช่นใบเสร็จ ภาพถ่ายเอกสาร หน้า PDF สแกนที่ Desktop ส่งเป็นภาพ) ไปโมเดลอ่านภาพเอง เมื่อพนักงานใช้โมเดลหลัก
  หรือโมเดลที่ตั้ง `"vision": false` (อ่านภาพไม่ได้) ถ้าพนักงานเลือกโมเดลอื่นที่อ่านภาพได้เองจะไม่ถูกเปลี่ยน
  ตั้ง `"vision": true` ที่โมเดลอ่านภาพ `/v1/models` จะบอก Desktop (`architecture.input_modalities` มี `image`)
  ว่าโมเดลไหนรับภาพได้ Desktop จึงขึ้นว่า "ให้ AI อ่านภาพ" ใช้ได้ แทน "ยังไม่ยืนยัน"
  `fallback` ส่งต่อให้โมเดลสำรอง 1 ครั้งเมื่อผู้ให้บริการของตัวหลักล่ม หนาแน่น หรือไม่มีเจ้าที่ผ่านเงื่อนไข ZDR
  (ไม่ส่งต่อเมื่อเครดิตหรือโควตาหมด) ตัวอย่างใน `deploy/ai-gateway/ai-gateway.trial-routing.example.json`
- **เรียกเครื่องมือหลายตัวในคำตอบเดียว (parallel tool calls)**: ตั้ง `"nativeTools": true` ที่โมเดลที่รองรับ (เช่น DeepSeek
  V4.1 Flash 1214) `/v1/models` จะบอก Desktop และเว็บ (`native_tool_calls: true`, `supports_tools: true`) ให้ส่งคำขอเครื่องมือ
  เป็น native function call (`step_tool`) แทนข้อความ step-tool โมเดลจึงขอเปิดเอกสารหรือค้นหลายอย่างในรอบเดียวได้ gateway
  ส่ง `tools`, `tool_choice`, `parallel_tool_calls` และ `tool_calls` ใน stream ต่อให้ตรง ๆ คำตอบที่มีแต่ tool call ไม่นับเป็น
  คำตอบว่าง ถ้าผู้ให้บริการที่อนุญาต (`providers`) ไม่รับ `tools` (OpenRouter ตอบ 4xx) แอปถามซ้ำแบบข้อความให้เอง ไม่ตั้งหรือ
  ลบออก = ข้อความ step-tool เหมือนเดิม Desktop เห็นค่าที่เปลี่ยนภายใน 1 วัน (หรือเมื่อกดโหลดรายชื่อโมเดล) เว็บ :10000 ต้องตั้ง
  `STEP_AI_NATIVE_TOOLS=step-chat` (รายชื่อโมเดลคั่นด้วย `,`) ใน gateway.env ให้ตรงกันแล้ว recreate gateway ทั้งสองทางต้องใช้
  harness ที่รู้จัก `native_tool_calls` (Desktop รุ่นที่มี STeP-AI-Harness #541 และ harness pin ของเว็บรุ่นเดียวกัน)
- **native tool loop**: ตั้ง `"nativeToolLoop": true` คู่กับ `"nativeTools": true` `/v1/models` จะบอก `native_tool_loop: true`
  แอปจะส่งเครื่องมือหลักเป็นฟังก์ชันแยกตัว (Desktop; เว็บยังใช้ `step_tool` ตัวเดียวเพราะชุดเครื่องมือ Workspace) และส่งผลแต่ละครั้ง
  กลับเป็นข้อความ `role: "tool"` แทนข้อความผู้ใช้ก้อนเดียว (STeP-AI-Harness #559, Desktop 0.6.72 ขึ้นไป) gateway ส่ง `messages`
  (รวม `tool_calls`, `tool_call_id`, `reasoning`) และ `tool_choice` ต่อให้ตรง ๆ เว็บ :10000 ต้องตั้ง `STEP_AI_NATIVE_TOOL_LOOP=step-chat`
  ใน gateway.env (ต้องอยู่ใน `STEP_AI_NATIVE_TOOLS` ด้วย) แล้ว recreate gateway ไม่ตั้ง = แบบเดิม ย้อนกลับ = ลบค่าทั้งสองที่
- **คำตอบว่าง**: ถ้า stream จบปกติ (`finish_reason: stop`) แต่ไม่มีข้อความคำตอบและไม่มี tool call (มีแต่ reasoning
  เช่น DeepSeek V4.1 Flash บางครั้ง) gateway เก็บท้าย stream ไว้ก่อนแล้วถามซ้ำหลัง response เดิม: รอบแรกโมเดลเดิมแบบปิด
  reasoning (`reasoning: { enabled: false }`) หรือถ้าว่างหลังผลเครื่องมือในรอบที่ปิดเครื่องมือแล้ว (`tool_choice: "none"`)
  ถามซ้ำโดยเติมคำสั่ง "เขียนคำตอบเลย" ท้ายผลเครื่องมือแทน ถ้ายังว่างและตั้ง `emptyAnswerFallback` ไว้ ส่งให้โมเดลนั้นตอบ client เห็นเป็น
  stream เดียวที่จบด้วยคำตอบ ทุกรอบบันทึกค่าใช้จ่ายแยกกัน หมดทางแล้วส่งท้ายเดิมออกไป (client ขึ้น `PROVIDER_STREAM_INCOMPLETE`
  เหมือนเดิม) log `ai stream empty answer <model> <finish_reason> reasoning=<chars>` ทุกครั้ง
- **error กลาง stream**: OpenRouter แจ้งผู้ให้บริการล่มหลังเริ่มตอบแล้วเป็น event `{"error": …}` ใน response 200 (client
  ขึ้น `PROVIDER_REQUEST_FAILED`) ถ้ายังไม่มีข้อความคำตอบหรือ tool call ออกไป gateway เก็บ error ไว้แล้วถามซ้ำหลัง response
  เดิม: รอบแรกคำขอเดิมกับโมเดลเดิม ยังพังจึงส่งให้ `fallback` (หรือ `emptyAnswerFallback` ถ้าไม่มี `fallback`) ที่เปิดให้คนนั้น
  หมดทางแล้วส่ง error สุดท้ายออกไปตามเดิม error ที่มาหลังคำตอบเริ่มแล้วส่งต่อทันที (ถามซ้ำไม่ได้เพราะผู้ใช้เห็นข้อความไปแล้ว)
  ทุกกรณีบันทึกในสมุดค่าใช้จ่ายเป็น `error` (เดิมเป็น `ok`) และ log `ai stream error <model> <code> before-answer|after-answer reasoning=<chars>`
- **stream เงียบ**: ผู้ให้บริการที่ไม่ส่ง event ใดเลย 5 นาทีแรก หรือเงียบไป 2 นาทีหลังเริ่มส่งแล้ว ถือว่าขาด (บรรทัด
  `: OPENROUTER PROCESSING` ไม่นับว่ายังทำงาน) เดิมรอได้ถึง 30 นาที ถ้ายังไม่มีคำตอบออกไป ถามซ้ำแบบเดียวกับ error กลาง stream
  ถ้าคำตอบเริ่มแล้วจะจบ stream โดยไม่มี `[DONE]` ให้แอปถามซ้ำเอง log ใช้รหัส `silent`
- **ข้อมูล**: คำขอแชตผ่าน OpenRouter ส่ง `provider: { zdr: true, data_collection: "deny" }` และรายชื่อผู้ให้บริการที่อนุญาต (`providers`)
  ส่งชื่อผู้ใช้ไป OpenRouter เป็นรหัสแฮชเท่านั้น ไม่มีอีเมล ไม่มีการเก็บหรือ log ข้อความคำถาม/คำตอบที่ไหนเลย
- **เงิน**: เพดานรายเดือน (ตามเวลาไทย) ต่อคน ต่อหน่วยงาน และทั้งองค์กร ถึงเพดานแล้วได้ 429 `quota_exceeded`
  (Desktop แสดงว่าโควตาหมด ไม่ใช่ให้ลงชื่อใหม่) ค่าใช้จ่ายใช้ตัวเลข `usage.cost` ที่ OpenRouter รายงาน ถ้าไม่มีใช้ราคาในไฟล์ตั้งค่า
  stream ที่ขาดกลางทางถามค่าใช้จ่ายจริงจาก OpenRouter ภายหลัง คำขอสุดท้ายก่อนถึงเพดานอาจเกินได้เล็กน้อย
  (จำกัดด้วย `maxOutputTokens` และงานพร้อมกันต่อคน) เพดานจริงที่กันเงินหมดคือวงเงินของ key ใน OpenRouter
- **งบทดสอบแยก**: `budget.testing` คือบัญชีที่ใช้รันทดสอบหรือ eval กับเพดานรายเดือนที่ใช้ร่วมกัน เช่น
  `"testing": { "monthlyUsd": 2, "users": ["eval@example.org"] }` ยอดของบัญชีเหล่านี้ไม่นับในงบองค์กร และใช้เพดานนี้แทนงบทีมและงบต่อคน
  ทดสอบจึงกินเงินพนักงานไม่ได้ และงบพนักงานหมดก็ยังทดสอบได้ มีผลย้อนทั้งเดือนเมื่อเพิ่มหรือเอาบัญชีออก รายงาน หน้าผู้ดูแล และตัวเฝ้าระบบ
  แสดงงบองค์กรเฉพาะพนักงาน ใส่เฉพาะบัญชีที่ใช้ทดสอบอย่างเดียว เพราะแยกตามคน ไม่ใช่ตามโมเดล วงเงินของ key ใน OpenRouter
  ต้องครอบคลุมสองงบรวมกัน ไม่ตั้ง = นับรวมเหมือนเดิม บัญชีทดสอบไม่ต้องอยู่ในรายชื่อเชิญ ใช้อีเมลที่ลงชื่อเข้าไม่ได้ เช่น
  `eval@step.invalid` แล้วเรียก gateway ด้วย token ภายในที่เซิร์ฟเวอร์เซ็น (`internalTokens(...).sign`) เท่านั้น จึงไม่ปนกับคนจริง
- **Prompt cache (ค่ามาตรฐานทุกโมเดล)**: ส่วนต้นของคำขอที่ส่งซ้ำ (system prompt, ประวัติแชต, ผลเครื่องมือรอบก่อน) อ่านจาก cache
  ของผู้ให้บริการได้ในราคาราว 0.1 เท่าของ input (Gemini 0.25 เท่า) gateway ทำให้ทุกโมเดลของ OpenRouter ทั้งในไฟล์ตั้งค่าและที่ผู้ดูแลเลือกจาก
  catalog: (1) ส่ง `session_id` ต่อบทสนทนา (แฮชของคน + โมเดล + system message แรก + ข้อความแรก) ให้ OpenRouter ส่งแชตเดิมไป
  ผู้ให้บริการรายเดิมตั้งแต่คำตอบแรก cache จึงไม่หายเมื่อมีหลายราย (step-chat มี 4 ราย) (2) โมเดลที่ cache เอง (DeepSeek, Gemini,
  OpenAI, Grok, Kimi) ไม่ต้องเพิ่มอะไร (3) โมเดลที่ cache เมื่อสั่งเท่านั้น (Claude, Qwen หรือโมเดลที่ราคาเขียน cache แพงกว่า input)
  ได้ `cache_control` เฉพาะคำขอที่ต่อจากรอบก่อน (มีคำตอบหรือผลเครื่องมือเดิมในคำขอ) เพราะการเขียน cache ของ Claude แพงกว่า input
  1.25 เท่า คำขอรอบเดียว เช่น อ่านรูปหนึ่งรูป จึงไม่ถูกคิดค่าเขียน ถ้า client ใส่ `cache_control` ในข้อความเองจะไม่เพิ่มซ้ำ
  ปรับต่อโมเดลด้วย `"promptCache": "always"` (ทุกคำขอ) หรือ `"off"` (ไม่ส่งทั้ง session_id และ cache_control) สมุดค่าใช้จ่ายบันทึก
  `cachedTokens` (อ่าน), `cacheWriteTokens` (เขียน) และ `cacheSavedUsd` (ประมาณเงินที่ประหยัดเทียบกับไม่มี cache ติดลบได้เมื่อ
  เขียนแล้วยังไม่ได้อ่าน) ราคาอ่าน/เขียน cache ใช้ `price.cachedInput` / `price.cacheWrite` ในไฟล์ตั้งค่า ไม่ตั้ง = ราคาจาก catalog
  ของ OpenRouter ยอดเงินที่คิดจริงยังเป็น `usage.cost` ของ OpenRouter หน้าผู้ดูแล › การใช้จ่ายและโควตา แสดงการ์ด Cache
  (สัดส่วนใช้ซ้ำ ยอดที่ประหยัด และ token ที่เขียน) และ `npm run ai-gateway:report` พิมพ์บรรทัด Cache
- **สร้างรูป**: `imageModels` ในไฟล์ตั้งค่าคือโมเดลภาพที่องค์กรเปิด (ว่าง = ปิดการสร้างรูป) Desktop เรียก `POST /v1/images`
  แล้ว gateway ส่งต่อไป Images API ของ OpenRouter (`POST /images`) ครั้งละ 1 รูป บังคับ `provider: { zdr: true }`
  นับทั้งเงิน (`usage.cost` หรือ `pricePerImageUsd`) และจำนวนรูปต่อคนต่อเดือน (`budget.userMonthlyImages` ค่าเริ่มต้น 20)
  ถ้าโมเดลภาพไม่มีผู้ให้บริการที่ผ่าน ZDR จะได้ `image_unavailable` รูปที่สร้างไม่สำเร็จ OpenRouter ไม่คิดเงิน
  ตัวอย่างโมเดล: `{ "id": "step-image", "label": "สร้างรูป", "upstream": "openai/gpt-image-2.5-sunburst",
"pricePerImageUsd": 0.2, "default": true }` (ราคาในไฟล์ใช้ประมาณเมื่อ OpenRouter ไม่รายงาน ตรวจราคาจริงก่อนตั้ง)
- **แก้รูป**: `POST /v1/images` รับ `input_references` (data URL ของ PNG/JPEG/WebP ไม่เกิน 3 รูป) แล้วส่งต่อให้ OpenRouter
  ใช้โมเดลและราคาเดียวกับการสร้างรูป
- **เสียงพูด**: `speechModels` คือโมเดลเสียงที่องค์กรเปิด (ว่าง = ปิด) เว็บเรียก `POST /v1/audio/speech` แล้ว gateway ส่งต่อ
  `POST /audio/speech` ของ OpenRouter ได้ MP3 กลับ บังคับ `provider: { zdr: true, data_collection: "deny" }` ข้อความไม่เกิน
  4,000 ตัวอักษรต่อครั้ง นับเงินจาก `pricePer1kCharsUsd` และจำนวนตัวอักษรต่อคนต่อเดือน (`budget.userMonthlySpeechChars`
  ค่าเริ่มต้น 20,000) รายชื่อโมเดลที่ `GET /v1/audio/models` ถ้าไม่มีผู้ให้บริการที่ผ่าน ZDR จะได้ `speech_unavailable`
  ตัวอย่าง: `{ "id": "step-speech", "label": "เสียงพูด", "upstream": "<โมเดลเสียงบน OpenRouter เช่น Inworld TTS-2>", "voice": "<เสียงที่ทดลองแล้ว>",
"pricePer1kCharsUsd": 0.02, "default": true }` (ทดลองเสียงไทยจริงและตรวจราคา/ZDR ก่อนตั้ง)
- **รายงาน**: `<STEP_DATA_ROOT>/ai-usage/<YYYY-MM>.jsonl` (0600) บันทึกเฉพาะ ใคร หน่วยงาน โมเดล จำนวน token และเงิน
  ดูด้วย `npm run ai-gateway:report -- 2026-11` บนเครื่อง server หรือ `GET /v1/admin/usage?month=2026-11` (เฉพาะ `STEP_ADMINS`)
  พนักงานดูของตัวเองที่ `GET /v1/usage`
- **ใช้ทำอะไร**: ทุกบรรทัดในรายงานมี `feature` ที่ gateway แยกเองจากคำขอ (ไม่ต้องแก้ Desktop): มีรูปหรือ PDF = `file`
  (อ่านรูป/ใบเสร็จ/PDF), ขอโมเดล `step-long` = `document` (ร่างเอกสาร), `POST /v1/images` = `image`, `POST /v1/audio/speech` = `speech`, ที่เหลือ = `chat`
  พร้อม `source` (`desktop` หรือ `web` จาก token ของ Workspace), `toolStep` (คำขอที่ส่งผลเครื่องมือกลับไป: ข้อความ
  `<tool_results>` หรือข้อความ role `tool`) และ `tools` (ชื่อเครื่องมือที่คำตอบขอ อ่านจาก fence `step-tool` หรือ native
  `step_tool` เท่านั้น ไม่เก็บข้อความอื่น) บรรทัดก่อนมีฟิลด์นี้นับเป็น "ก่อนเริ่มแยกประเภท" Desktop ที่ตรวจคำตอบเบื้องหลัง
  (เช่นตรวจร่าง) ก็นับเป็นแชตหรือร่างเอกสารตามโมเดลที่ขอ
- **ทีม**: ผู้ดูแลตั้งทีมและย้ายคนเข้าทีมได้ที่หน้าเว็บ (`PUT /v1/admin/teams`) เก็บใน `<STEP_DATA_ROOT>/ai-teams.json` (0600)
  เมื่อมีไฟล์นี้ ทีมในไฟล์แทน `departments` ของไฟล์ตั้งค่า ทีมที่ id ตรงกับหน่วยงานเดิมคงงบ `monthlyUsd`/`userMonthlyUsd`
  ไว้ หน้าเว็บไม่ตั้งหรือแก้งบ (`monthlyUsd` ไม่ใส่ = ไม่มีงบทีม ใช้แค่งบองค์กรและงบต่อคน) รายงานจัดคนตามทีมปัจจุบัน
  จึงเห็นยอดที่คนในทีมใช้ก่อนตั้งทีมด้วย ไฟล์เสียจะถูกข้าม (กลับไปใช้ `departments`) ไม่หยุด AI ทั้งองค์กร
  ย้อนกลับ: ลบหรือเปลี่ยนชื่อ `ai-teams.json`
- **งบต่อเดือนจากหน้าเว็บ**: ผู้ดูแลปรับงบทั้งองค์กรและโควตาต่อคนได้ที่ ตั้งค่า › ผู้ดูแลระบบ › การใช้จ่ายและโควตา › ปรับงบ
  (`PUT /v1/admin/budget`) เก็บใน `<STEP_DATA_ROOT>/ai-budget.json` (0600) มีผลทันทีไม่ต้องรีสตาร์ต เมื่อมีไฟล์นี้ ค่าในไฟล์แทน
  `budget.orgMonthlyUsd` และ `budget.userMonthlyUsd` ของไฟล์ตั้งค่า ทั้งตอนกั้นงบ รายงาน และข้อความของ watchdog (แก้สองค่านี้ใน
  `ai-gateway.json` หลังจากนั้นจึงไม่มีผล) ช่วงของสไลด์โตตามเครดิตและวงเงิน key ของ OpenRouter และพิมพ์ตัวเลขเองได้ จึงไม่ต้องแก้โค้ด
  เมื่อเครดิตเพิ่ม ไม่มีเพดานในตัว ถ้าต้องการให้ตั้ง `budget.orgMonthlyMaxUsd` ตัวกั้นจริงอีกชั้นคือวงเงิน key และเครดิตที่ OpenRouter
  งบทีมและงบบัญชีทดสอบยังตั้งในไฟล์ ไฟล์เสียจะถูกข้าม (กลับไปใช้ไฟล์ตั้งค่า) ย้อนกลับ: ลบหรือเปลี่ยนชื่อ `ai-budget.json`
- **เปลี่ยน OpenRouter API Key และผู้ให้บริการ AI สำรอง (OpenCode Zen / Go และค่าย OpenAI-compatible)**:
  - **ยอดเครดิตบัญชี OpenRouter**: `GET /v1/admin/openrouter` อ่าน `/api/v1/credits` ด้วย `OPENROUTER_MANAGEMENT_KEY_FILE` หรือ fallback ไปใช้ `OPENROUTER_API_KEY_FILE` อัตโนมัติเมื่อไม่ได้ตั้ง Management Key แยก
  - **เปลี่ยน OpenRouter Key ผ่านเว็บ**: `PUT /v1/admin/openrouter/key` ตรวจรูปแบบ `sk-or-...` และยิงตรวจ `/key` กับ OpenRouter จริงก่อนเขียนทับไฟล์ `OPENROUTER_API_KEY_FILE` แบบ atomic (`0600`) ส่งขาเข้าอย่างเดียว (Write-Only) ไม่เคยส่งค่าเต็มกลับหน้าเว็บ (แสดงเฉพาะป้ายย่อ `••••xxxx`)
  - **ผู้ให้บริการสำรอง (`<STEP_DATA_ROOT>/ai-providers.json` + `<STEP_DATA_ROOT>/ai-keys/<id>.key`, โหมด `0600`)**: รองรับ Preset `OpenCode Zen` (`https://opencode.ai/inference/openai/v1` + แคตตาล็อกสด `https://opencode.ai/zen/v1/models` กรองเฉพาะ `chat-completions` และตัดรุ่น `-free`), `OpenCode Go`, `Google Gemini`, `OpenAI`, `DeepSeek` และ `Custom HTTPS` (ตรวจบล็อก SSRF/IP ภายในทุกครั้ง) จับคู่โมเดลแยกสำหรับ `step-chat`, `step-long` และ `step-read` โดยที่ Desktop และ Cloud Workspace ยังเรียกชื่อโมเดลเดิม
  - **สลับอัตโนมัติ (Failover) และสลับเป็นตัวหลัก (Primary Override)**: ในโหมด `failover` เมื่อ OpenRouter ตอบ `402` (เครดิตหมด), `401/403/404/408/429`, `5xx`, ติดต่อไม่ได้ หรือ stream พังก่อนส่งคำตอบตัวแรก gateway จะสลับไปเรียกผู้ให้บริการสำรองที่เปิดไว้ทันที และบันทึกสมุดค่าใช้จ่ายเป็น `upstream: "<providerId>/<model>"` (เลือก `countInBudget` ได้สำหรับแพ็กเกจเหมาจ่าย) ส่วนโหมด `primary` จะส่งคำขอใหม่ไปที่ผู้ให้บริการสำรองก่อนแล้วใช้ OpenRouter เป็นตัวรับช่วงเมื่อขัดข้อง
  - **ระดับการคิดไปผู้ให้บริการสำรองด้วย**: ฟิลด์ `reasoning: { effort }` ของ OpenRouter ถูกแปลงเป็น `reasoning_effort` มาตรฐาน (minimal → low, xhigh/max → high; `{ enabled: false }` ไม่ส่งระดับ) ถ้าผู้ให้บริการตอบ `400/422` จะถามซ้ำหนึ่งครั้งโดยไม่ส่งระดับ ก่อนหน้านี้ระดับถูกตัดทิ้ง งานเล็กของ engine (แก้คำต่างภาษา ตรวจคำตอบ) บน OpenCode Zen จึงคิดเต็มที่และหมดเวลา
  - **ข้อมูลที่ออกไปผู้ให้บริการสำรองไม่ผ่านกฎ ZDR ของ OpenRouter** (`provider: { zdr: true }` ถูกตัดออก) รวมถึงกรณี OpenRouter ตอบ `404` เพราะหาผู้ให้บริการที่ผ่าน ZDR ไม่ได้ การเก็บข้อมูลจึงขึ้นกับเงื่อนไขของผู้ให้บริการสำรองเอง OpenCode Zen ระบุว่า "Zero retention by default, with some exceptions" (ตรวจ 2027-01-01 ที่ [opencode.ai/docs/zen](https://opencode.ai/docs/zen)): รุ่นฟรีอาจนำข้อมูลไปฝึก บางค่ายเก็บ 30–55 วัน และบัญชีที่ไม่ได้ชำระเงินอาจถูกนำเนื้อหาไปพัฒนาบริการ หน้าเอกสารไม่ได้ระบุว่า DeepSeek V4.1 Flash โฮสต์ที่ใด และไม่พบหน้าตั้งค่า Privacy ที่บล็อกผู้ให้บริการได้ ผู้ดูแลควรยืนยันเงื่อนไขของโมเดลที่เลือกก่อนเปิดใช้
- **ทีมที่พนักงานเลือกเอง**: หน้าผู้ดูแลบนเว็บส่งทีมหลักจากโปรไฟล์ (ตั้งค่าครั้งแรกหรือหน้าตั้งค่า) มากับคำขอรายงาน
  (`POST /v1/admin/usage`) คนที่ผู้ดูแลยังไม่ได้จัดทีมจึงนับในทีมที่ตัวเองเลือก ทีมที่ผู้ดูแลตั้งมาก่อนเสมอ ใช้กับรายงานเท่านั้น
  ไม่เก็บในเครื่องนี้และไม่เปลี่ยนงบ (งบดูจากทีมที่ผู้ดูแลตั้ง) `npm run ai-gateway:report` และคนที่ใช้แค่ Desktop จึงยังเห็นเฉพาะทีมที่ผู้ดูแลตั้ง

| Method | Path                       | ทำอะไร                                                         |
| ------ | -------------------------- | -------------------------------------------------------------- |
| GET    | `/healthz`                 | liveness                                                       |
| GET    | `/v1/models`               | โมเดลที่องค์กรเปิด (ตัวหลักอยู่ก่อน)                           |
| POST   | `/v1/chat/completions`     | OpenAI-compatible ทั้งแบบ stream และไม่                        |
| GET    | `/v1/images/models`        | โมเดลภาพที่องค์กรเปิด                                          |
| POST   | `/v1/images`               | สร้างรูป 1 รูป (Images API)                                    |
| GET    | `/v1/usage`                | ยอดใช้เดือนนี้ของตัวเอง                                        |
| GET    | `/v1/status?model=…`       | โมเดลที่ตอบตอนนี้ ตัวอ่านรูป ตัวสำรอง ระดับคิด และยอดของตัวเอง |
| GET    | `/v1/admin/usage`          | รายงานทีม งานที่ใช้ และรายคน (ผู้ดูแล)                         |
| POST   | `/v1/admin/usage`          | รายงานเดียวกัน พร้อมทีมที่พนักงานเลือก                         |
| PUT    | `/v1/admin/teams`          | ตั้งทีมและสมาชิก (ผู้ดูแล)                                     |
| PUT    | `/v1/admin/budget`         | ตั้งงบต่อเดือนขององค์กร (ผู้ดูแล)                              |
| PUT    | `/v1/admin/openrouter/key` | ตรวจและเปลี่ยน OpenRouter API Key แบบ Write-Only (ผู้ดูแล)     |
| GET    | `/v1/admin/providers`      | รายการผู้ให้บริการสำรอง หรือดึงแคตตาล็อกสด `?catalog=…`        |
| PUT    | `/v1/admin/providers`      | เพิ่ม/แก้ผู้ให้บริการสำรอง หรือสลับโหมด `failover` / `primary` |
| DELETE | `/v1/admin/providers?id=…` | ลบผู้ให้บริการสำรองและไฟล์ Key (ผู้ดูแล)                       |
| POST   | `/v1/admin/providers/test` | ยิงข้อความสังเคราะห์ทดสอบการเชื่อมต่อผู้ให้บริการสำรอง         |

ทุก path ใช้ได้ทั้งที่ราก และใต้ `/ai` (เช่น `/ai/v1/models`) คำขอที่มี header `Origin` (มาจากหน้าเว็บ) ถูกปฏิเสธ

## ทดลอง OpenRouter รุ่นฟรีด้วยข้อมูลสังเคราะห์

ปิดไว้โดยค่าเริ่มต้น ให้ผู้ดูแลระบบอนุมัติโมเดลและข้อความสังเคราะห์ก่อนตั้ง
`freeTrial.approved: true` ใน `ai-gateway.json` ตัวอย่างส่วนตั้งค่าที่ยังปิดอยู่

```json
{
  "freeTrial": {
    "approved": false,
    "upstream": "example/test-model:free",
    "syntheticPrompt": "แต่งประโยคภาษาไทยหนึ่งประโยคเกี่ยวกับดาวเคราะห์สมมติ"
  }
}
```

ตั้ง `OPENROUTER_FREE_TRIAL_KEY_FILE` ให้ชี้ไปยังไฟล์ key ทดลองแยก (สิทธิ์ 600)
คงการตั้งค่า ZDR ของบัญชีหลักไว้ ถ้าบัญชีหลักจำกัดให้ใช้ ZDR ให้ใช้บัญชีสำหรับทดลองที่แยกจากบัญชีหลัก
ผู้ดูแลที่ลงชื่อเข้าใช้เรียก `POST /v1/admin/openrouter/free-trial` จากฝั่งเซิร์ฟเวอร์ด้วย
`{"consent":true}` เพื่อยอมรับว่าผู้ให้บริการอาจเก็บข้อความหรือนำไปฝึกโมเดล
ส่งเฉพาะข้อความที่อนุมัติในไฟล์ตั้งค่า คำขอรับเพียงฟิลด์ `consent`
ทดลองได้ทีละหนึ่งคำขอ และระบบตรวจราคาเป็นศูนย์จากแค็ตตาล็อกก่อนส่งทุกครั้ง
ตั้ง `approved: false` เพื่อปิดการทดลองสำหรับคำขอใหม่

## ตั้งค่า OpenRouter (เจ้าของบัญชีทำเอง)

1. Settings → Privacy: เปิด Zero Data Retention ทุกกลุ่มโมเดล และเลือก "ZDR only" ถ้ามีให้เลือก
2. Guardrails: สร้าง guardrail ขององค์กร กำหนด model allowlist เป็นโมเดลใน `upstream` ของไฟล์ตั้งค่า, provider allowlist
   ตาม `providers`, budget รายเดือน แล้ว assign ให้ key ข้อ 3
3. สร้าง API key สำหรับ gateway 1 ตัว ตั้งวงเงิน (credit limit) ไม่เกินงบที่อนุมัติ และ key ทดสอบอีกตัววงเงิน $2
4. ส่ง key ให้ server ทางช่องทางที่ไม่ใช่แชต (เช่นพิมพ์ลงไฟล์บน ik-node-01 เอง) ห้ามใส่ใน repo, Desktop หรือหน้าเว็บ

## ติดตั้งบน ik-node-01

```bash
mkdir -p ~/step-ai-gateway && chmod 700 ~/step-ai-gateway
cp deploy/ai-gateway/ai-gateway.example.json ~/step-ai-gateway/ai-gateway.json   # แก้โมเดล เพดาน หน่วยงาน
cp deploy/ai-gateway/ai-gateway.env.example ~/step-ai-gateway/ai-gateway.env && chmod 600 ~/step-ai-gateway/ai-gateway.env
install -m 600 /dev/null ~/step-ai-gateway/openrouter-key && nano ~/step-ai-gateway/openrouter-key   # วาง key เอง
set -a && . ~/step-ai-gateway/ai-gateway.env && set +a && npm run ai-gateway   # ฟังที่ 127.0.0.1:8788
```

**ติดตั้งก่อนมี key ได้**: ถ้ายังไม่มีไฟล์ key (หรือไฟล์ว่าง/ผิดรูปแบบ/สิทธิ์ไม่ใช่ 600) gateway ยังเปิดอยู่ ตรวจ login ตามปกติ
แต่คำขอ AI ได้ 503 `ai_not_ready` และ `/healthz` ตอบ `"ready": false` พอวางไฟล์ key แล้วใช้ได้ทันทีไม่ต้องรีสตาร์ต
(gateway อ่านไฟล์ใหม่เมื่อไฟล์เปลี่ยน)

ถ้ารันใน container ให้ `STEP_AI_GATEWAY_HOST=0.0.0.0` และ publish port เป็น `127.0.0.1:8788:8788` เท่านั้น

**ให้เครื่องพนักงานเข้าถึง (เจ้าของเลือก Tailscale Funnel, 2026-11-18)**: เปิดสู่อินเทอร์เน็ตเฉพาะเส้นทาง `/ai`

```bash
tailscale funnel --bg --set-path /ai http://127.0.0.1:8788
```

แล้วตั้ง `organizationAi.url` ของ Desktop เป็น `https://ik-node-01.tail17add1.ts.net/ai` (ดู Harness `docs/organization-ai.md`)
ตรวจว่า `/healthz` ตอบจากเครื่องนอก tailnet และ `/v1/models` ไม่มี token ได้ 401

**ให้ Cloud Workspace ใช้ด้วย**: ใน environment ของ `npm run gateway` ตั้ง `STEP_AI_BASE_URL=http://127.0.0.1:8788/v1`,
`STEP_AI_MODEL=step-chat`, `STEP_AI_INTERNAL_SECRET=<ค่าเดียวกัน>` และเอา `STEP_AI_KEY` ออก
ตั้ง `STEP_AI_MAX_OUTPUT_TOKENS` ให้เท่ากับ `maxOutputTokens` ของโมเดลนั้นใน `ai-gateway.json` (เช่น `32000`)
ถ้าไม่ตั้ง engine จะขอคำตอบได้ไม่เกิน 8,192 token และร่างยาวเช่น TOR จะถูกตัด Desktop อ่านค่านี้จาก `/v1/models` เอง

**แชตยาว (หน้าต่าง context)**: ใส่ `contextWindow` ให้แต่ละโมเดลใน `ai-gateway.json` (เช่น `128000`, ไม่เกินหน้าต่างจริงของ
upstream) `/v1/models` จะส่งเป็น `context_length` ให้ Desktop และตั้ง `STEP_AI_CONTEXT_WINDOW` ใน environment ของ
`npm run gateway` เป็นค่าเดียวกัน (มีสองโมเดลให้ใช้ค่าที่น้อยกว่า) ถ้าไม่ตั้ง engine ไม่รู้ขนาดของ `step-chat` จึงย่อแชตตั้งแต่
48,000 token ตั้งแล้ว engine ใช้ 60% ของหน้าต่าง (128k → ราว 76,800 token, เพดาน 160,000) ค่าใช้จ่ายต่อรอบของแชตยาวจะสูงขึ้น
ตามจำนวน token ที่ส่ง ดูใน ledger ก่อนเพิ่มเกิน 128k

งานเอกสารทางการ (หน้าร่างเอกสาร หรือ Skill หนังสือราชการ TOR และบันทึกเสนอ) ใช้โมเดล `step-long` ให้เอง ตามกฎเดียวกับ Desktop
เพราะเพดานคำตอบของ `step-chat` (8,192 token) สั้นเกินสำหรับร่างเอกสารยาว ไฟล์ตั้งค่า AI Gateway จึงต้องมีโมเดลชื่อ `step-long`
Workspace ขอคำตอบจาก `step-long` ได้ถึง 32,000 token (ค่าเริ่มต้นของ engine คือ 8,192) โดย AI Gateway ยังตัดตามเพดานในไฟล์ตั้งค่าของตัวเอง
โมเดล Cloud Workspace ที่ผู้ดูแลเลือกในหน้าตั้งค่าใช้แทนเฉพาะโมเดลแชตหลัก ไม่แทน `step-long`
ตั้ง `STEP_AI_DOCUMENT_MODEL=none` ใน environment ของ Gateway เพื่อให้ทุกงานใช้ `STEP_AI_MODEL` เหมือนเดิม

## ดูยอดและเปลี่ยนโมเดลจากเว็บ

บน Cloud Workspace ที่เชื่อมกับ AI gateway ตามค่าด้านบน เปิด **การตั้งค่า → ผู้ดูแลระบบ → OpenRouter**
บัญชีผู้ดูแลต้องอยู่ใน `STEP_ADMINS` ของทั้งสองบริการ หน้าเว็บอ่านยอดใช้ วงเงิน และวงเงินคงเหลือของคีย์จาก `GET /api/v1/key`
โดยใช้คีย์เรียกโมเดลเดิม เครดิตรวมของบัญชีอ่านจาก `GET /api/v1/credits` (เครดิตที่ซื้อหักยอดใช้)
ตั้ง `OPENROUTER_MANAGEMENT_KEY_FILE` ในบริการ **ai-gateway** ให้ชี้ไปยังไฟล์ Management Key ของบัญชีเดียวกัน
ที่บริการอ่านได้และมีสิทธิ์ 0600 แล้วรีสตาร์ตบริการ ตัวเลขแสดงเป็น USD และโหลดใหม่ได้จากหน้าเว็บ

ค้นหาโมเดลด้วยชื่อหรือรหัสได้ในหน้าตั้งค่า รายการรวมโมเดลที่ตั้งไว้กับแคตตาล็อกสดจาก `GET /api/v1/models`
ที่รับและตอบเป็นข้อความและมีราคา token ที่อ่านได้ AI Gateway เก็บแคตตาล็อกไว้ 5 นาทีและแสดงราคาเป็น USD ต่อหนึ่งล้าน token
โมเดลในแคตตาล็อกต้องผ่านผู้ให้บริการที่องค์กรอนุญาต รวมทั้ง Zero Data Retention และวงเงินเดิม
หาก OpenRouter หาปลายทางที่ตรงกฎไม่ได้ คำขอจะแจ้งข้อผิดพลาด
คำตอบของโมเดลจากแคตตาล็อกยาวได้เท่า `maxOutputTokens` ของโมเดลที่มันมาแทน (เช่น แทน `step-long` ได้ 32,000 token)
แต่ไม่เกินเพดานของโมเดลนั้นเองที่ OpenRouter แจ้ง ถ้า OpenRouter ไม่แจ้งเพดานใช้ 8,192 token

เมื่อกด “บันทึกโมเดล” ตัวเลือกมีผลกับคำขอ AI ขององค์กรจาก Cloud Workspace และเก็บไว้ใน `STEP_DATA_ROOT/cloud-model`
เลือก “ตามการตั้งค่าเซิร์ฟเวอร์” เพื่อกลับไปใช้ `STEP_AI_MODEL` เส้นทางอ่านรูปและ PDF ที่ตั้งไว้มีลำดับก่อนตัวเลือกแชต
การเรียก AI ขององค์กรจาก Desktop ยังคงใช้รายการโมเดลตามไฟล์ตั้งค่าของ AI Gateway

## คลังความรู้ที่แก้จากเว็บ ให้ Desktop ดึง

เมื่อผู้ดูแลแก้คลังความรู้จากหน้าเว็บ (การตั้งค่า → คลังความรู้ STeP) แต่ละรุ่นจะเก็บไว้ใน `<data ของ Cloud Workspace>/knowledge-org/versions/` ถ้าตั้ง `STEP_KNOWLEDGE_DATA_ROOT` ให้ชี้ไปที่ data ของ Cloud Workspace แล้ว gateway นี้จะส่งรุ่นที่ใช้อยู่ให้ STeP Desktop ได้ทาง

- `GET /v1/knowledge/manifest.json`: manifest SHA-256 รูปแบบเดียวกับ Knowledge Pack ของ Desktop
- `GET /v1/knowledge/manifest/documents.yaml` และ `GET /v1/knowledge/docs/knowledge/*.md`: เฉพาะไฟล์ที่ manifest ของรุ่นนั้นระบุไว้

ต้องล็อกอิน Google ขององค์กรและอยู่ในรายชื่อที่เชิญเหมือนคำขอ AI ถ้ายังไม่มีคลังที่แก้จากเว็บจะตอบ 404 `knowledge_not_managed` และ Desktop จะใช้แหล่งเดิมต่อไป บริการนี้ต้องอ่านไฟล์ 0600 ของ Cloud Workspace ได้ จึงต้องรันด้วย uid เดียวกัน (บน ik-node-01 คือ 1000)

## ใช้ Local LLM ใน Cloud Workspace

เปิดเซิร์ฟเวอร์โมเดล OpenAI-compatible เช่น Ollama หรือ llama.cpp ให้ฟังบน loopback ของเครื่องเดียวกับ Workspace Gateway
ตั้ง `STEP_LOCAL_AI_BASE_URL` เช่น `http://127.0.0.1:11434/v1` และ `STEP_LOCAL_AI_MODEL` เป็นรหัสโมเดลที่โหลดไว้
ถ้าเซิร์ฟเวอร์ Local LLM ต้องใช้ Bearer token ให้ตั้ง `STEP_LOCAL_AI_KEY` ในบริการ Gateway แล้วรีสตาร์ตบริการ

ผู้ใช้เลือก **Local LLM** หรือ **AI ขององค์กร** ที่ช่องพิมพ์แชตได้ก่อนส่งแต่ละคำขอ เริ่มต้นใช้ AI ขององค์กร
คำขอต่อเนื่องใช้บริบทของบทสนทนาเดิมตามการทำงานของแชต การเลือก Local LLM ใช้ปลายทางบนเครื่องนั้น
หากปลายทางขัดข้อง ระบบแสดงข้อผิดพลาดและให้ผู้ใช้เลือกแหล่ง AI ใหม่เอง งานตั้งเวลาและตรวจใบเสร็จใช้ค่าขององค์กร

## โมเดลทดลองบนเซิร์ฟเวอร์ของเราเอง (เช่น Ollama บน Colab)

โมเดลใน `ai-gateway.json` ที่มี `endpoint` จะไม่ไป OpenRouter แต่ไปที่เซิร์ฟเวอร์ OpenAI-compatible ของเราเอง
ที่อยู่และ key อยู่ในไฟล์บน server (อ่านใหม่ทุกคำขอ ไม่ต้อง restart) ไม่อยู่ในไฟล์ตั้งค่า แชต หรือ repo
`allowUsers` ให้เฉพาะคนในรายการเห็นและใช้โมเดลนี้ (Desktop และเว็บ) เซิร์ฟเวอร์ของเราไม่มี ZDR แบบ OpenRouter จึงควรใช้คู่กันเสมอ

```json
{
  "id": "step-colab",
  "label": "Qwen 3.5 9B (ทดลอง)",
  "upstream": "qwen3.5:9b",
  "price": { "input": 0, "output": 0 },
  "maxOutputTokens": 4096,
  "endpoint": {
    "baseUrlFile": "/home/itsara/step-ai-gateway/colab/base-url",
    "keyFile": "/home/itsara/step-ai-gateway/colab/api-key",
    "connectTimeoutSeconds": 90,
    "reasoningEffort": "none"
  },
  "allowUsers": ["itsara@step.cmu.ac.th"],
  "fallback": "step-chat",
  "vision": false
}
```

- ใส่/เปลี่ยนที่อยู่: `bash deploy/ai-gateway/set-own-server.sh` (ถาม BASE_URL ทุกครั้ง ถาม key ครั้งแรก หรือเมื่อใส่ `--key`, key พิมพ์แล้วไม่แสดง)
  สคริปต์ตรวจ `/models` ให้ทันทีและบอกว่า 401 = key ไม่ตรง, 502/530 = Tunnel หรือ Ollama ไม่ทำงาน
- ไม่มีไฟล์ที่อยู่, ที่อยู่ไม่ใช่ https, key ไฟล์ไม่ใช่ chmod 600, เซิร์ฟเวอร์ตอบ 5xx/404/429 หรือไม่เริ่มตอบใน `connectTimeoutSeconds`
  คำขอไปที่ `fallback` 1 ครั้ง (เช่น `step-chat`) ผู้ใช้ไม่เห็น error
- คำขอที่ส่งไปมีเฉพาะฟิลด์ OpenAI ปกติ ไม่มี `provider` / `user` / `usage` ของ OpenRouter บันทึกในยอดใช้เป็น $0 (ตาม `price`)
- โมเดลที่มี `allowUsers` ตั้งเป็น `default` หรือ `routes.images` ไม่ได้ `vision: false` ส่งรูปไปโมเดลอ่านรูปขององค์กรแทน
- Quick tunnel (`trycloudflare.com`) เปลี่ยนที่อยู่ทุกครั้งที่ Colab เริ่มใหม่ ถ้าใช้นานควรทำ named tunnel กับโดเมนขององค์กรให้ที่อยู่คงที่
- Colab ฟรีไม่อนุญาตให้รันเป็น server ให้ผู้อื่นใช้ และเอกสารที่ส่งไปประมวลผลบนเครื่องของ Google จึงเหมาะกับการทดลองของผู้ดูแลเท่านั้น

## ประมาณค่าใช้จ่าย (ราคาจาก OpenRouter `/api/v1/models` วันที่ 18 พ.ย. 2026)

งบ 4,000 บาท ที่ราว 33 บาท/ดอลลาร์ หักค่าธรรมเนียมซื้อเครดิตด้วยบัตร 5.5% ได้เครดิตราว **$115**

| โมเดล (USD ต่อล้าน token เข้า/ออก)         | ZDR                                           | ถามทั่วไป 1 ครั้ง\* | งาน TOR 1 ชิ้น\*\* |
| ------------------------------------------ | --------------------------------------------- | ------------------- | ------------------ |
| `anthropic/claude-haiku-5.5` 0.10/0.50     | ได้ ไม่มี safety retention                    | ≈ 0.09 บาท          | ≈ 1.4 บาท          |
| `google/gemini-3.8-flash` 0.825/4.125      | ได้ แต่ Google เก็บคำขอที่ถูก flag ได้ 90 วัน | ≈ 0.75 บาท          | ≈ 12 บาท           |
| `anthropic/claude-sonnet-5.5` 2/10         | ได้ ไม่มี safety retention                    | ≈ 1.8 บาท           | ≈ 28 บาท           |
| `deepseek/deepseek-v4.1-flash` 0.051/0.203 | ยังไม่ได้ตรวจรายชื่อ ZDR ของเจ้า FP8          | ≈ 0.04 บาท          | ≈ 0.7 บาท          |

\* 20,000 token เข้า (คำถาม + เอกสาร STeP + ขั้นตรวจของ Desktop) และ 1,500 token ออก
\*\* 300,000 token เข้า และ 25,000 token ออก รวมหลายรอบ

พนักงานทั่วไป (ถามวันละ 10 ครั้ง 21 วันทำงาน บน `step-chat` + TOR เดือนละ 2 ชิ้นบน `step-long`) ≈ $2.3 หรือราว 75 บาท/คน/เดือน
คนใช้หนัก (วันละ 30 ครั้ง + TOR 6 ชิ้น) ≈ $6.8 หรือราว 225 บาท

ข้อเสนอเริ่มต้น: นำร่อง 20 คน เพดานคนละ $3 (≈100 บาท) ต่อเดือน เพดานองค์กร $55 ต่อเดือน งบ 4,000 บาทจึงพอราว 2 เดือนแม้ใช้เต็มเพดาน
(ตามการใช้ทั่วไปราว 2.5 เดือน) ตัวเลขเหล่านี้เป็นค่าประมาณ ใช้ตัวเลขจริงจาก `ai-gateway:report` หลังสัปดาห์แรกปรับเพดาน

**แบบที่ใช้นำร่อง (เจ้าของเห็นชอบ 18 พ.ย. 2026)**: `ai-gateway.example.json` ใช้ 2 โมเดล คือ Claude Haiku 5.5 (`step-chat`)
สำหรับงานทั่วไปและอ่านใบเสร็จ และ Claude Sonnet 5.5 (`step-long`) สำหรับเอกสารทางการ ซึ่ง Desktop เลือกให้เองตาม Skill
ทั้งสองตัวได้ ZDR แบบไม่มี safety retention DeepSeek และ Gemini Flash เป็นตัวทดลองระหว่างนำร่อง
(`ai-gateway.trial-routing.example.json`) สลับได้โดยแก้ไฟล์ตั้งค่าบน server อย่างเดียว

**ก่อนใช้ DeepSeek เป็นตัวหลัก**: เปิดหน้า model ของ DeepSeek V4.1 Flash บน OpenRouter ดูว่าเจ้า FP8 ที่จะใช้ (เช่น DeepInfra,
Novita) อยู่ในรายชื่อ ZDR และใช้ slug ตามหน้านั้นใน `providers` ถ้าไม่มีเจ้าไหนผ่าน ZDR ทุกคำขอจะตกไปโมเดลสำรองทั้งหมด
และต้องผ่านเกณฑ์คุณภาพด้านล่างเหมือนโมเดลอื่น

**ข้อแม้เรื่องคุณภาพ**: ยังไม่ได้วัดว่า Haiku 5.5 ตอบจากเอกสาร STeP และเลือก Skill ได้ไม่ด้อยกว่า Gemini Flash ที่ใช้อยู่ ต้องผ่าน
เกณฑ์ของ Harness (`knowledge-accuracy`, `eval:golden`, `eval:selection`) ผ่าน gateway ก่อนเปิดให้พนักงาน ถ้าไม่ผ่าน ใช้ Gemini 3.8 Flash
แทนได้ แต่ค่าถามทั่วไปแพงขึ้นราว 8 เท่า (≈ 160 บาท/คน/เดือน) และต้องยอมรับ safety retention ของ Google
