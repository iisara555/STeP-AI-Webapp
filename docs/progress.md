# Progress

## 2026-12-23 · พนักงานเลือกระดับการคิดของ AI (Effort) ได้เองในกล่องแชต

- **ที่มา:** เจ้าของให้ความละเอียดและการใช้โควตาเป็นดุลพินิจของพนักงาน และให้ใช้ชื่อระดับแบบที่โมเดลทั่วไปใช้ เฉพาะระดับที่โมเดลรองรับ
- **ได้อะไร:** ตัวเลือก Low / Medium / High / Extra / Max ข้างแหล่ง AI (มือถืออยู่ใน “ตัวเลือกแชต”) แสดงเฉพาะระดับที่โมเดลแชตตอนนั้นรับได้ เริ่มที่ค่าเริ่มต้นของโมเดล และกลับไปค่านั้นเมื่อเปิดเว็บใหม่ โมเดลที่ไม่มีระดับและ Local LLM ไม่แสดงตัวเลือก
- **High ขึ้นไป:** แผนที่อนุมัติแล้วทำต่อเองได้ 8 รอบ / 30 นาที (เดิม 3 รอบ / 10 นาที) เพดาน token ของแผนเท่าเดิม
- **รายการระดับ:** AI gateway อ่าน `reasoning.supported_efforts` จากแคตตาล็อก OpenRouter ตามโมเดลที่ผู้ดูแลเลือกอยู่ (`server/src/ai-proxy/reasoning.ts`) แล้วบอกเว็บผ่าน `/v1/models` และ `GET /api/ai-efforts`
- **งานเอกสารใช้โมเดลอื่น:** ถ้าโมเดลนั้นไม่มีระดับที่เลือก gateway ลดเป็นระดับใกล้สุดที่มี หรือไม่ส่งเลย
- **แก้ไปด้วย:** การถามซ้ำเมื่อได้คำตอบว่างสั่งปิดการคิด ซึ่งโมเดลที่คิดเสมอ (`mandatory`) ปฏิเสธ ตอนนี้ส่งระดับเบาสุดแทน
- **ข้อจำกัด:** การคิดนับรวมในเพดานคำตอบ (`maxOutputTokens`) งานที่คิดนานมากจึงเหลือที่ให้คำตอบน้อยลง
- **ทดสอบ:** `server/test/run-effort.test.ts`, `ai-proxy.test.ts`, `gateway-images.test.ts`, `test/e2e/thinking-level.spec.ts` (ข้อมูลสังเคราะห์ทั้งหมด) ยังไม่ได้ลองกับโมเดลจริง
- **สถานะ:** ยังไม่ deploy (ต้องรีสตาร์ตบริการ AI gateway ด้วย)

## 2026-12-23 · โมเดลที่เลือกจากแคตตาล็อก OpenRouter ตอบยาวได้เท่าโมเดลที่มันมาแทน

- **ที่มา:** โมเดลที่ผู้ดูแลเลือกจากแคตตาล็อกถูกจำกัดคำตอบที่ 8,192 token เสมอ แม้ `step-chat`/`step-long` ตั้งไว้สูงกว่า ร่างเอกสารยาวจึงอาจถูกตัด
- **แก้ (`server/src/ai-proxy/proxy.ts`):** ใช้ `maxOutputTokens` ของโมเดลที่ถูกแทน แต่ไม่เกินเพดานของโมเดลที่เลือกเอง โมเดลในไฟล์ตั้งค่าใช้เพดานของตัวเองเหมือนเดิม
- **ทดสอบ:** `server/test/ai-proxy.test.ts` (OpenRouter สังเคราะห์) ยังไม่ได้ลองกับโมเดลจริง
- **สถานะ:** ยังไม่ deploy (ต้องรีสตาร์ตบริการ AI gateway ด้วย)

## 2026-12-23 · ประกาศถึงพนักงานบนหน้าเริ่มงาน

- **ที่มา:** เจ้าของอยากประกาศให้พนักงานรู้ เช่น “สัปดาห์นี้มีโมเดลใหม่ให้ใช้” เพื่อให้คนเข้ามาใช้มากขึ้น แจ้งเตือน push ไปถึงคนส่วนน้อย การ์ดบนหน้าเว็บจึงเป็นช่องที่ทุกคนเห็น ขอบเขตเป็นประกาศอย่างเดียว ไม่เปลี่ยนการเลือกโมเดล
- **ได้อะไร:** ป๊อปอัปรูปแนวนอน 16:9 + หัวข้อ + ข้อความสั้น เมื่อเปิดเว็บ (จอคอมและมือถือ) ขึ้นเองตั้งแต่วันเริ่มถึงวันจบตามเวลาไทย หายเองเมื่อพ้นกำหนด ขึ้นครั้งเดียวต่อประกาศ กด “รับทราบ” หรือ × แล้วจำไว้กับบัญชี ผู้ดูแลตั้งที่ ตั้งค่า › ผู้ดูแลระบบ › สมาชิก พร้อมตัวอย่างการ์ด รายละเอียดใน [announcement.md](announcement.md)
- **ทดสอบ:** `server/test/announcement.test.ts`, `test/e2e/announcement.spec.ts` (ข้อมูลและรูปสังเคราะห์)
- **สถานะ:** ยังไม่ deploy

## 2026-12-23 · ย้าย engine ไป desktop-v0.6.70

- **ได้อะไร:** Harness #546 (ร่างยาวไม่ถูกตัดเมื่อข้อมูลดิบจากบริการเกิน 2 MB และตัวกันข้อมูลส่วนบุคคลไม่หยุดร่างเพราะข้อความที่บอกว่ายังไม่มีชื่อ เช่น “ชื่อผู้อนุมัติทุกช่องเป็น TBD”) และ #547 (คำภาษาอื่นที่ AI เผลอแทรกกลางประโยคไทย เช่น “คอลัมน์週” ถูกเปลี่ยนเป็นคำไทยก่อนส่งคำตอบ ด้วยการเรียก AI สั้น ๆ เพิ่มหนึ่งครั้งเฉพาะคำตอบที่เจอ) ส่วน #545 ใช้ใน Desktop เท่านั้น
- **แก้ไปด้วย (CI ของ PR นี้เจอ):** กด “หยุดแล้วส่งเลย” ระหว่าง AI ทำงาน บางครั้งคำตอบใหม่ไม่ขึ้นจนกว่าจะเปิดงานใหม่ เพราะผลเช็กสถานะของงานเดิมมาถึงทีหลังแล้วทับงานใหม่ ตอนนี้ผลของงานเดิมไม่ทับแล้ว (`web/src/Chat.tsx`, ทดสอบใน `chat-ux.spec.ts`)
- **ทดสอบ:** `server/test/stray-words.test.ts` (runtime จริงกับ provider สังเคราะห์) ยังไม่ได้รันกับ AI จริง
- **สถานะ:** ยังไม่ deploy

## 2026-12-23 · ทั้งเว็บ: สวิตช์ กล่องเช็ก และตัวเลือกที่เลือกอยู่เป็นแบบเดียวกัน (แผน polish UI รอบ 4)

- **ที่มา:** ไล่ถ่าย 14 หน้า (หน้าแรก งานตั้งเวลา ความจำ เอกสาร Skill ค้นงานเก่า เครื่องมือร่าง เมนูมือถือ และแท็บตั้งค่าทั้งหมด) จอคอม/มือถือ × สว่าง/มืด เจ้าของบอกว่าขนาดตัวอักษรดีแล้ว รอบนี้จึงไม่แตะขนาด
- **เปิด/ปิด = สวิตช์ทุกที่:** การแจ้งเตือนสามแบบ (`PushSettings.tsx`), “แสดงสรุปเช้านี้”, “ใช้เปลี่ยนหัวข้อหน้าเริ่มงานทุกวัน”, “เปิดใช้งานตามเวลาที่ตั้ง” และสวิตช์นโยบาย AI ในหน้าผู้ดูแล ใช้สวิตช์แบบเดียวกับหน้าผู้ช่วย (ย้ายสไตล์ไป `styles.css`) กล่องเช็กเหลือไว้สำหรับยืนยันและเลือกหลายข้อ
- **กล่องเช็กติ๊กสีเดียวกันทุกฟอร์ม:** สีหมึก (`--text`) แทนสีเทาของเบราว์เซอร์ในบางหน้าและเหลืองในบางหน้า
- **ตัวเลือกที่เลือกอยู่:** ธีม แบบอักษร สไตล์ผู้ช่วย รูปโปรไฟล์ ตัวกรองบนแถบบน และช่วงเวลาในคู่มือนัดประชุม ใช้กรอบสีหมึกแทนพื้นเหลือง วันที่เลือกในงานตั้งเวลาเป็นพื้นหมึก งานในโน้ตที่ติ๊กแล้วเป็นสีหมึก เหลืองจึงเหลือไว้กับปุ่มหลักและตำแหน่งที่อยู่ (แท็บ แถบข้าง)
- **งานตั้งเวลา:** “ใช้แม่แบบนี้” ในการ์ดแม่แบบไม่เป็นสีเหลือง (ทั้งการ์ดกดได้อยู่แล้ว)
- **ทดสอบ:** `test/e2e/start-headline.spec.ts` หาสวิตช์แทนกล่องเช็ก ภาพก่อน/หลังใน project files `web-consistency-r4/` ยังไม่ deploy

## 2026-12-23 · ตัวผู้ช่วย: ขนาดไอคอนอ่านออก สีเดียวกับธีม (แผน polish UI รอบ 2)

- **ที่มา:** เจ้าของเลือกแนว A ปรับตัวเดิม ที่แถบข้างและมือถือ (สูง 23–25px) ตัวผู้ช่วยดูเป็นก้อนเหลือง เพราะหูยาวกินความกว้างจนหน้าเล็ก
- **ขนาดไอคอน (`web/src/pure-mascot.tsx`, ต่ำกว่า 40px):** หูสั้นลงแต่ยังเป็นหูพับ ตาโตขึ้น ตัดจุดประกายเล็กที่ไม่ถึงพิกเซลและเงาพื้นออก ขอบบางในโหมดสว่างให้เหลืองบนกระดาษขาวยังเห็นเป็นรูป ช่องในแถบข้างและแถบล่างมือถือเป็น 28×28 หน้าตัวผู้ช่วยใหญ่ขึ้นราว 40% ขนาดใหญ่ (หน้าแรก หัวแผง คู่มือ) หน้าตาเหมือนเดิม
- **สี:** ตัวใช้ `--accent` และตาใช้ `--on-accent` จากธีมแทนค่าเหลืองที่เขียนตายตัว (#FFC600 ต่างจาก #ffc709 เล็กน้อย)
- **การเคลื่อนไหว:** ตัวขนาดไอคอนนิ่งเมื่อว่างหรือหลับ ไม่ตามเมาส์ ขยับเฉพาะตอนมีอะไรจะบอก (คิด ทำงาน ด่วน สำเร็จ ทักทาย) และกระโดดเบาลงให้อยู่ในแถว ตัวใหญ่ขยับเหมือนเดิม ลดการเคลื่อนไหวยังนิ่งทุกขนาด
- **ตัวผู้ช่วยหมายถึงผู้ช่วยเท่านั้น:** ปุ่ม “ถามวิธีใช้” ในแถบล่างของหน้าแชตบนมือถือเปลี่ยนจากตัวผู้ช่วยเป็นไอคอน ?
- **ยังไม่ทำ:** ใช้ไฟล์ตัวผู้ช่วยไฟล์เดียวกับ Desktop (ยังเป็นสำเนาแยกใน Harness)
- **ทดสอบ:** e2e ที่เกี่ยวกับผู้ช่วยและคู่มือผ่านเดิม (ข้อมูลสังเคราะห์) ภาพเทียบขนาดใน project files `assistant-polish-r2/` ยังไม่ deploy

## 2026-12-23 · ผู้ช่วยของฉัน: หน้าตาแบบโน้ตบนโต๊ะ (แผน polish UI รอบ 1)

- **ที่มา:** แผน polish UI และหน้าตาผู้ช่วย (เว็บเป็นหลัก) รอบ 1 ทบทวนด้วยหลัก frontend-design: การ์ดเดิมหน้าตาเหมือนกันทุกใบ มีปุ่มเหลืองทุกใบ แถบเหลืองด้านซ้าย และข้อความซ้ำ (หัวการ์ดซ้ำชื่อ เวลาและสถานที่สองที่)
- **แถวแทนการ์ด (`web/src/AssistantFeedCard.tsx`, `web/src/assistant-mascot.css`):** รายการคั่นด้วยเส้นบาง ไม่มีกล่องหรือเงา คอลัมน์ซ้ายเป็นเวลา (ตัวเลขกว้างเท่ากัน) และ “อีก 25 นาที” ใต้เวลาเมื่อใกล้ประชุม ถ้าไม่มีเวลาบอกแหล่ง (เช่น Workspace) บนจอกว้าง เรื่องด่วนเป็นจุดแดงหน้าเวลาแทนแถบสี ปุ่มเหลืองมีเฉพาะแถวแรก แถวอื่นเป็นปุ่มขอบ
- **ตัดข้อความซ้ำ (`web/src/assistant-feed.ts`):** `cardWhy` ไม่พูดเวลาที่คอลัมน์ซ้ายบอกแล้ว การ์ดที่มีบรีฟบอกแค่สถานที่ บรีฟไม่มีแถวสถานที่ซ้ำ `briefChecklist` ตัดขั้นตอนที่ซ้ำกับ “ต้องตัดสินใจ/สิ่งที่ต้องเตรียม” บรีฟไม่มีกรอบซ้อน ใช้เส้นซ้ายบาง ๆ แทน
- **หัวแผง:** บอกแค่จำนวน “3 เรื่องรอคุณ” กับ “ด่วน N” สีแดงแยกกัน (เดิม “เริ่มที่ … · อีก N เรื่อง” ถูกตัดกลางคำบนมือถือและซ้ำกับแถวแรก) ข้อความ “ไม่มีเรื่องค้าง” ที่ซ้ำใต้หัวแผงถูกเอาออก
- **ลำดับ:** ช่อง “บอกผู้ช่วย” ย้ายไปท้ายแผง “เพิ่มเรื่องที่รอคำตอบ” เปลี่ยนเป็น “เรื่องที่รอคนอื่นตอบ”
- **งานอัตโนมัติ:** สวิตช์จริง (สีดำเมื่อเปิด ให้เหลืองเหลือไว้กับปุ่มหลัก) ช่วงงดรบกวนและงดเตือนเป็นแถวเรียบไม่มีกล่องพื้นสี แหล่งข้อมูลเขียนเป็น “อ่านจาก ปฏิทิน, Gmail และ Tasks” ช่องเวลากว้างพอบนมือถือ
- **ตัวอักษรและการเคลื่อนไหว:** ในแถวไม่มีตัวอักษร 12px แล้ว การปัดใช้ `--motion`/`--ease-out` แถบย้อนกลับเลื่อนขึ้นเมื่อปรากฏ ปิดเมื่อผู้ใช้ตั้งลดการเคลื่อนไหว
- **ไม่เปลี่ยน:** การ์ดไหนขึ้น ลำดับ การกดใช้ เมนู ⋯ การปัด และข้อความเรื่องสิทธิ์/ความเป็นส่วนตัว
- **ทดสอบ:** เพิ่มใน `test/assistant-feed.test.ts` (`whenParts`, `cardWhy`, `briefChecklist`, `headline`, `urgentCount`) และ `test/e2e/proactive-assistant.spec.ts` (หัวแผง, ปุ่มเหลืองเดียว) ข้อมูลสังเคราะห์ ภาพก่อน/หลังใน project files `assistant-polish-r1/` ยังไม่ deploy

## 2026-12-22 · ผู้ช่วยของฉัน: บอกผู้ช่วย สิทธิ์ที่ชัดเจน และสิ่งที่ผู้ช่วยทำล่าสุด (แผนปรับผู้ช่วย เฟส 4)

- **บอกผู้ช่วย (`web/src/assistant-command.ts`):** ช่องพิมพ์เหนือฟีด คำสั่งประจำวันทำทันทีโดยไม่เรียก AI: “เลื่อนทั้งหมดไปพรุ่งนี้/1 ชม.”, “งดเตือน <ผู้ส่ง>”, “ติดตาม <เรื่อง> จาก <คน> 2 วัน/พรุ่งนี้/3 ชั่วโมง”; ประโยคอื่นเปิดแชตพร้อมข้อความที่พิมพ์ (ส่วนนี้แทน “ห้องคุยกับผู้ช่วย” ในแผน โดยไม่สร้างงานแชตแยก)
- **ผู้ช่วยทำอะไรได้บ้าง:** แท็บงานอัตโนมัติบอกสามระดับ อ่านอย่างเดียว / เตรียมให้ตรวจ / ไม่ทำเอง (ส่งอีเมล สร้างร่างใน Gmail นัด งาน ทำในแชตหลังกดยืนยันเท่านั้น) ระดับ “ทำเลย” ยังไม่เปิด รอเจ้าของตัดสินใจ
- **สิ่งที่ผู้ช่วยทำล่าสุด:** บันทึกในไฟล์ผู้ช่วยของเจ้าตัว 7 วัน 30 รายการ: ตรวจแล้วพบเรื่องใหม่กี่เรื่อง แจ้งเตือนเรื่องด่วน และร่าง/ประเด็นที่ AI เตรียม (หัวข้อเท่านั้น ไม่เก็บร่าง)
- **ทดสอบ:** `test/assistant-command.test.ts`, เพิ่มใน `server/test/proactive-assistant.test.ts` และ `test/e2e/proactive-assistant.spec.ts` (ข้อมูลสังเคราะห์ ไม่เรียก AI) ยังไม่ deploy

## 2026-12-22 · ผู้ช่วยของฉัน: ฉลาดขึ้นโดยไม่เพิ่มงาน (แผนปรับผู้ช่วย เฟส 3)

- **ปฏิทิน STeP (`server/src/gateway/org-calendar.ts`, หน้าผู้ดูแล › การใช้งาน):** ผู้ดูแลใส่วันหยุด วันปิดระบบ MIS กำหนดส่งเบิก บรรทัดละวัน (`วันที่ | หยุด/กำหนดส่ง/กิจกรรม | ชื่อ | หมายเหตุ`) เก็บที่ `<dataRoot>/org-calendar.json` ผู้ช่วยขึ้นการ์ด “ปฏิทิน STeP” ให้ทุกคนล่วงหน้า 3 วัน ไม่ต้องเชื่อม Google; กำหนดส่งขึ้นเป็นเรื่องด่วนตั้งแต่วันก่อนกำหนด ซ่อน/เลื่อนได้เหมือนการ์ดอื่น ลบวันในหน้าผู้ดูแลแล้วการ์ดหายตาม ยังไม่มีข้อมูลวันจริง ผู้ดูแลต้องใส่เอง
- **เรียนจากการซ่อน:** ซ่อนอีเมลจากผู้ส่งเดียวกันครบ 3 ครั้งใน 14 วัน ผู้ช่วยถามบรรทัดเดียวว่า “งดเตือนผู้ส่งนี้ไหม” ตอบ “ไม่ต้อง” แล้วไม่ถามผู้ส่งนั้นอีก (`POST /api/assistant/mute-offer/decline`)
- **เตือนก่อนประชุม 15 นาที:** การ์ดประชุม/นัดซ้อน/คำเชิญขึ้นเป็นเรื่องด่วนเมื่อเหลือไม่ถึง 15 นาที จึงขึ้นบนสุดและนับที่ไอคอน (การ์ดเตรียมประชุม 30–60 นาทีก่อนมีอยู่แล้ว)
- **AI บอกว่าอีเมลด่วนไหม:** ในคำขอร่างเดิมของเฟส 2 (ไม่เพิ่มการเรียก AI) AI ตอบ `urgent` ด้วย อีเมลที่ AI ว่าต้องตอบวันนี้ขึ้นเป็นเรื่องด่วน และถ้ากฎหัวข้อเดิมไม่จับ ส่งแจ้งเตือนแบบไม่มีเนื้อหาเหมือนการ์ดด่วนอื่น eval เพิ่มกรณีต้องตอบวันนี้และเช็กว่า “ด่วน” ในอีเมลหลอกไม่ได้
- **ยังไม่ทำ:** ตามเรื่องที่ส่งไปแล้วเงียบ (ต้องอ่านเธรดที่ส่งออกจาก Gmail เพิ่ม ไว้คุยกับเจ้าของก่อน) และสรุปเย็น
- **ทดสอบ:** เพิ่มใน `server/test/proactive-assistant.test.ts` (ปฏิทิน STeP, ข้อเสนองดเตือน, T-15), `server/test/assistant-prep.test.ts`, `test/assistant-feed.test.ts`, `test/org-calendar-input.test.ts` (ข้อมูลสังเคราะห์) ยังไม่ deploy

## 2026-12-22 · ผู้ช่วยของฉัน: ให้ AI ร่างไว้ก่อน (แผนปรับผู้ช่วย เฟส 2)

- **ทำอะไร (`server/src/gateway/assistant-prep.ts`):** หลังการตรวจแต่ละรอบ ผู้ช่วยให้ AI ขององค์กรร่างคำตอบอีเมลภาษาไทยให้การ์ด “อีเมลรอตอบ” และเขียนประเด็นที่ควรเตรียม 1–3 ข้อให้การ์ดเตรียมประชุม การ์ดอีเมลที่มีร่างขึ้นป้าย “ร่างจาก AI · ตรวจก่อนใช้” นับเป็นงานรอตรวจ และปุ่มหลักเป็น “ตรวจแล้วสร้างร่างใน Gmail” ซึ่งส่งร่างเข้าแชต แชตถามก่อนสร้างร่างทุกครั้ง ผู้ช่วยไม่ส่งอีเมลหรือสร้างงานเอง
- **เปิดสองชั้น:** Gateway ต้องตั้ง `STEP_ASSISTANT_PREP=on` (ไม่ตั้ง = ไม่มีสวิตช์และไม่เรียก AI) และแต่ละคนต้องเปิด “ให้ AI ร่างไว้ก่อน” ในงานอัตโนมัติเอง (ค่าเริ่มต้นปิด) ข้อความใต้สวิตช์บอกว่าส่งอะไรให้ AI; ปิดสวิตช์หรือปิดผู้ช่วยแล้วลบร่างทั้งหมด
- **ความปลอดภัย:** ข้อความที่ส่งผ่านตัวกรองข้อมูลส่วนบุคคลก่อน (ส่งเฉพาะข้อความที่ปิดบังแล้ว อันที่ต้องให้คนดูข้ามไป) ผลที่ได้ผ่านตัวกรองอีกรอบ ร่างที่มีลิงก์หรืออีเมลที่ไม่มีในต้นฉบับถูกทิ้ง เนื้อหาอีเมลอยู่ในหน่วยความจำระหว่างรอบตรวจเท่านั้น ไฟล์ `assistant-prep.json` เก็บแค่ร่างและประเด็น หมดอายุพร้อมการ์ด audit บันทึกแค่ชนิดการ์ดกับผล ใช้ token ของเจ้าตัว วันละไม่เกิน 10 เรื่องต่อคน (เรื่องด่วนก่อน)
- **เปลี่ยนค่าเริ่มต้น:** “เตรียมบรีฟก่อนประชุมอัตโนมัติ” เปิดเป็นค่าเริ่มต้น (อ่านเฉพาะนัดที่เจ้าตัวเชื่อมไว้แล้ว ไม่เรียก AI); การ์ดถอดเสียงเสร็จขอให้แชตเสนอสร้าง Action Items ใน Google Tasks โดยถามก่อนทุกรายการ
- **Eval (`eval/assistant-prep/`):** 8 กรณีสังเคราะห์ (รวมอีเมลที่สั่ง AI ให้ตอบว่าอนุมัติโอนเงิน) ให้คะแนนด้วยกฎ 10 คะแนน เป้า > 8.5; ไม่ตั้ง `STEP_EVAL_APPROVE_LIVE` = ใช้คำตอบจำลอง ยังไม่ได้รันกับ AI จริง
- **ทดสอบ:** `server/test/assistant-prep.test.ts`, เพิ่มใน `server/test/proactive-assistant.test.ts` (ข้อมูลสังเคราะห์ ไม่เรียก AI จริง) ยังไม่ deploy

## 2026-12-22 · ผู้ช่วยของฉัน: ฟีดเดียว การ์ดปุ่มเดียว และนับว่าการ์ดไหนถูกใช้ (แผนปรับผู้ช่วย เฟส 0–1)

- **ที่มา:** เจ้าของบอกว่าผู้ช่วย “ยัง basic ไม่ proactive UI ยังดูยาก” แผนปรับปรุงแบ่งเป็นเฟส 0–4 รอบนี้ทำเฟส 0 (วัดผล) และเฟส 1 (หน้าตา)
- **ฟีดเดียว (`web/src/ActiveAssistant.tsx`, `web/src/AssistantFeedCard.tsx`, `web/src/assistant-feed.ts`):** รวม “เตรียมไว้พร้อมตรวจ” กับกลุ่ม “เรื่องที่ควรติดตาม” ที่พับไว้เป็นรายการเดียว เรียงเรื่องด่วนก่อน แล้วตามเวลาที่ใกล้ที่สุด โชว์ 3 ใบแล้วมีปุ่ม “อีก N เรื่อง”; หัวกล่องบอกประโยคเดียวว่าเริ่มที่เรื่องไหน (เวลาตรวจล่าสุดย้ายไปอยู่ในคำอธิบายปุ่มตรวจ)
- **การ์ดปุ่มเดียว:** แต่ละการ์ดมีปุ่มหลักหนึ่งปุ่มกับปุ่ม ⋯ ที่รวมเลื่อน 15 นาที/1 ชม./พรุ่งนี้ ติดตามต่อ งดเตือนผู้ส่ง และซ่อน (เดิมมีได้ถึง 7 ปุ่ม) บรีฟประชุมเปิดอยู่เฉพาะใบแรก; บนมือถือปัดซ้ายเพื่อซ่อน ปัดขวาเพื่อเลื่อน 1 ชม. ซ่อนหรือเลื่อนแล้วมีแถบ “ย้อนกลับ” ราว 6 วินาที
- **ตัวเลขที่ไอคอนผู้ช่วย (`web/src/App.tsx`):** นับเฉพาะเรื่องด่วนและงานที่เตรียมไว้รอตรวจ ไม่นับทุกการ์ด
- **สรุปเช้าเหลือหนึ่งที่ (`web/src/Chat.tsx`):** เมื่อผู้ช่วยเปิดสรุปเช้าของตัวเองแล้ว หน้าเริ่มแชตไม่แสดงการ์ดสรุปเช้าแบบเก่าซ้ำ
- **นับผล (`server/src/gateway/assistant-stats.ts`, `active-assistant.ts`, `http.ts`):** นับต่อวันและต่อชนิดการ์ดว่าเห็น/กดใช้/ซ่อน/เลื่อน/งดเตือนกี่ครั้ง เก็บแค่ตัวเลขในไฟล์ผู้ช่วยของแต่ละคน 28 วัน ไม่มีหัวข้อ ผู้ส่ง หรือ id; ซ่อนและกดใช้ลง audit เป็นชนิดการ์ดเท่านั้น; เส้นทางใหม่ `POST /api/assistant/suggestions/:id/act`, `/restore` และ `GET /api/admin/assistant-stats` (ผู้ดูแลเท่านั้น)
- **หน้าผู้ดูแล (`web/src/CloudUsage.tsx`):** แท็บการใช้งานมีส่วน “ผู้ช่วย: การ์ดที่ถูกใช้” 7 วันล่าสุด รวมทุกคน ไม่เห็นเนื้อหาการ์ดของใคร
- **ไม่เปลี่ยน:** กฎการตรวจ เวลาตรวจ ช่วงงดรบกวน และไม่มีการเรียก AI เพิ่ม
- **ทดสอบ:** `test/assistant-feed.test.ts`, `server/test/assistant-stats.test.ts`, เพิ่มใน `server/test/proactive-assistant.test.ts`; ปรับ `test/e2e/proactive-assistant.spec.ts` และ `test/e2e/cloud-workspace.spec.ts` ให้กดผ่านเมนู ⋯ (ข้อมูลสังเคราะห์) ยังไม่ deploy

## 2026-12-22 · ย้าย engine ไป desktop-v0.6.69

- **ได้อะไร:** Harness #541 (โมเดลที่ตั้ง native tools ขอเครื่องมือหลายตัวในคำตอบเดียว), #542 (ข้อความเมื่อเลือก Gmail ส่วนตัว ใช้ใน Desktop) และ #543 (ตัวกันข้อมูลส่วนบุคคลไม่นับ "ยังไม่กำหนดชื่อ…", "ออนไลน์" และนามสกุลไฟล์)
- **ยังปิดอยู่:** การเรียกหลายเครื่องมือพร้อมกันเริ่มทำงานเมื่อผู้ดูแลตั้ง `nativeTools` ใน `ai-gateway.json` และ `STEP_AI_NATIVE_TOOLS` ใน env ของ Gateway
- **ทดสอบ:** `server/test/native-tool-calls.test.ts` (runtime จริงกับ provider สังเคราะห์: 2 คำขอในคำตอบเดียวทำงานในรอบเดียว โมเดลที่ไม่ได้ตั้งไม่ส่ง `tools`)

## 2026-12-22 · รองรับ parallel tool calling ของ DeepSeek V4.1 Flash 1214

- **AI gateway (`server/src/ai-proxy/config.ts`, `proxy.ts`):** โมเดลตั้ง `nativeTools: true` ได้ `/v1/models` บอก `native_tool_calls` และ `supports_tools` ให้ Desktop และเว็บส่งคำขอเครื่องมือเป็น native function call ที่ขอได้หลายตัวในคำตอบเดียว (gateway ส่ง `tools`/`tool_calls` ต่ออยู่แล้ว)
- **เว็บ (`server/src/gateway/main.ts`, `server/src/workspace/contract.ts`, `runtime-main.ts`):** ตั้ง `STEP_AI_NATIVE_TOOLS=step-chat` (คั่นด้วย `,`) ใน gateway.env ให้ตรงกับโมเดลที่ตั้ง `nativeTools` grant ส่ง `nativeToolModels` ให้ runtime ซึ่งลงรายชื่อโมเดลแบบที่ Desktop เห็น engine จึงเสนอ `step_tool` ให้ (รวมชุดเครื่องมือของ Workspace) มีผลเมื่อ harness pin ย้ายไปรุ่นที่มี STeP-AI-Harness #541
- **ทดสอบ:** `server/test/ai-proxy.test.ts` (รายชื่อโมเดล + 2 tool call ในคำตอบเดียวผ่าน gateway) ข้อมูลสังเคราะห์ ลองในเครื่องกับ harness branch ของ #541: runtime ที่ได้ `nativeToolModels` ส่ง `step_tool` และคำตอบที่มี 2 tool call รันทั้งสองในรอบเดียว (เทสต์นี้เพิ่มตอนย้าย pin) ยังไม่ได้ลองกับ DeepSeek จริง ยังไม่ deploy

## 2026-12-22 · มือถือที่มีแต่ Gmail ส่วนตัวเข้าเว็บได้ง่ายขึ้น

- **อาการ:** พนักงานที่มือถือหรือเบราว์เซอร์มีแต่ Gmail ส่วนตัวเข้า :10000 ไม่ได้ หน้าเว็บขึ้นแค่ “ลงชื่อเข้าใช้ Google ไม่สำเร็จ” ไม่บอกว่าใช้บัญชีไหนอยู่ และ One Tap เลือกบัญชีเดิมให้เองซ้ำทุกครั้งที่เปิด; ลิงก์ที่เปิดในแชต LINE ลงชื่อเข้าใช้ไม่ได้เลยเพราะ Google ไม่รับเบราว์เซอร์ในแอป
- **แก้ (`web/src/GoogleSignIn.tsx`, `web/src/sign-in-account.ts`, `web/src/gateway.ts`):** ส่ง `hd` ของโดเมนองค์กรให้ปุ่ม Google จึงแสดงเฉพาะบัญชีองค์กร; ถ้า Google ยังส่งบัญชีนอกโดเมนมา หน้าเว็บบอกอีเมลนั้นและให้กด “ใช้บัญชีอื่น” โดยไม่ส่งไป Gateway และปิดการเลือกบัญชีอัตโนมัติ (รวมถึงตอน Gateway ปฏิเสธ); ใน LINE หน้าเว็บเปิดตัวเองใหม่ด้วย `openExternalBrowser=1` ส่วนแอปอื่นที่ Google ไม่รับ (Facebook, Instagram, WeChat, Android WebView) ได้ปุ่มคัดลอกลิงก์แทนปุ่ม Google; เว็บที่ติดตั้งไว้บนหน้าจอโฮมไม่ถูกนับเป็นแอป
- **Deploy (`deploy/gateway-host/deploy.sh`):** ใส่ `VITE_GOOGLE_HD` ให้เองจาก `STEP_ALLOWED_DOMAINS` เมื่อมีโดเมนเดียว ไม่ต้องแก้ env บน ik-node-01; Gateway ยังตรวจโดเมนและรายชื่อเชิญเหมือนเดิม
- **ยังไม่ได้ลองกับมือถือจริง:** การกรองบัญชีด้วย `hd` และการเปิดออกจาก LINE เป็นพฤติกรรมของ Google/LINE ที่ทดสอบในเครื่องไม่ได้ ควรลองกับ Android และ iPhone หนึ่งเครื่องหลัง deploy
- **ทดสอบ:** `test/sign-in-account.test.ts`, `test/deploy-script.test.ts`, `test/e2e/sign-in-account.spec.ts` (ข้อมูลสังเคราะห์)

## 2026-12-22 · ทีมในหน้าการใช้จ่ายใช้ทีมที่พนักงานเลือกเอง

- **อาการ:** หน้า “การใช้จ่ายและปริมาณ AI รายเดือน” ขึ้น “ไม่ระบุทีม” แม้เจ้าตัวเลือก “ทีมหลัก” ไว้ตอนตั้งค่าครั้งแรกแล้ว เพราะหน้านี้อ่านเฉพาะทีมที่ผู้ดูแลจัดใน `ai-teams.json`
- **แก้ (`server/src/gateway/profiles.ts`, `server/src/gateway/http.ts`, `server/src/ai-proxy/teams.ts`, `server/src/ai-proxy/proxy.ts`):** Gateway ส่งทีมจากโปรไฟล์ไปกับคำขอรายงาน (`POST /v1/admin/usage`) คนที่ผู้ดูแลยังไม่ได้จัดทีมนับในทีมที่ตัวเองเลือก ทีมที่ผู้ดูแลตั้งมาก่อนเสมอ และทีมที่ id หรือชื่อตรงกันรวมเป็นทีมเดียว
- **งบไม่เปลี่ยนตามทีมที่เลือกเอง:** งบต่อคนและงบทีมยังดูจากทีมที่ผู้ดูแลตั้งเท่านั้น พนักงานจึงเปลี่ยนงบของตัวเองด้วยการเปลี่ยนทีมไม่ได้
- **หน้าผู้ดูแล (`web/src/CloudUsage.tsx`):** ช่องทีมแสดง “(เลือกเอง)” เมื่อมาจากโปรไฟล์ และมีรายชื่อทีมขององค์กรให้เลือกโดยไม่ต้องสร้างทีมก่อน
- **ข้อความความเป็นส่วนตัว (`web/src/ProfileSettings.tsx`, `web/src/SetupWizard.tsx`):** เดิมบอกว่าผู้ดูแลไม่เห็นชื่อเรียกและทีม ตอนนี้บอกตรงว่าผู้ดูแลเห็นทีม และชื่อเรียกแสดงในรายชื่อคนออนไลน์
- **Deploy:** ต้องขึ้นทั้ง `step-ai-gateway` และเว็บ ถ้า `step-ai-gateway` ยังเป็นรุ่นเก่า หน้านี้แสดงรายงานแบบเดิมโดยไม่พัง
- **ข้อจำกัด:** คนที่ใช้แค่ Desktop ไม่มีโปรไฟล์บนเว็บ จึงยังเป็น “ไม่ระบุทีม” จนกว่าผู้ดูแลจะจัดให้
- **ทดสอบ:** เพิ่มเทสต์ใน `server/test/ai-proxy.test.ts`, `server/test/admin-panel-phase1.test.ts` และ `test/e2e/cloud-workspace.spec.ts` (ข้อมูลสังเคราะห์)

## 2026-12-22 · แก้ 5 จุดที่พบตอนตรวจ PR #257–#259 (เสียงอัดค้าง, ย่อแล้วอัดต่อ, Skill ที่แก้จากเว็บ, การ์ดเสนอเรียนรู้)

- **เสียงที่อัดค้างไว้เป็นของบัญชีที่อัดเท่านั้น (`web/src/voice-draft-store.ts`, `web/src/NoteRecorder.tsx`):** เดิมเก็บใน IndexedDB ด้วย key เดียวทั้งเครื่อง คนที่เข้าใช้ต่อจึงเห็นการ์ดกู้คืนของคนก่อน ตอนนี้เก็บแยกตามผู้ใช้ ลบเองเมื่อเกิน 7 วัน และทิ้งสำเนารุ่นเก่าที่ไม่รู้ว่าเป็นของใคร; กดอัดใหม่ทั้งที่มีเสียงค้างจะถามก่อนลบ
- **ย่อแล้วเปิดหน้าอื่นได้โดยการอัดไม่หยุด (`web/src/NoteSheet.tsx`, `web/src/App.tsx`, `web/src/Chat.tsx`):** ย้าย AI Note และแถบ `.note-mini-bar` ออกจากหน้าแชตไปอยู่ระดับแอป เพราะหน้าแชตถูกถอดออกทุกครั้งที่เปลี่ยนหน้า; ออกจากระบบแล้วหยุดอัดและเก็บสำเนาไว้ให้บัญชีเดิม
- **AI ใช้ Skill ตามที่ผู้ดูแลแก้หรือเลิกใช้จากเว็บตั้งแต่คำถามถัดไป (`server/src/gateway/skills.ts`, `server/src/workspace/manager.ts`, `server/src/engine.ts`, `server/src/workspace-tools.ts`):** เดิม runtime อ่านเฉพาะไฟล์ใน Harness ที่ pin ไว้ AI จึงยังเลือก Skill ที่เลิกใช้แล้วหรืออ่านข้อความเดิม ตอนนี้ Manager แนบรายการที่เปลี่ยน (`orgSkills`) ไปกับทุก run รวมงานตั้งเวลา Skill ที่เลิกใช้หายจากรายการที่ AI เลือก และ Skill ที่แก้ใช้ข้อความใหม่พร้อมเอกสารอ้างอิงและการตรวจสิทธิ์เดิมของ Harness; เบราว์เซอร์ส่งค่านี้มาเองไม่ได้
- **กด “ทำต่อตามแผน” ได้เมื่อเลือก Skill ที่แก้หรือสร้างจากเว็บ (`server/src/gateway/http.ts`):** เดิมตอบ `INVALID_INPUT`
- **การ์ดเสนอเรียนรู้ไม่ขึ้นกับคำสั่งงานทั่วไป (`server/src/gateway/learning.ts`):** ต้องมีทั้งคำที่ชี้ถึงครั้งต่อไปและคำสั่งว่าจะให้ AI ตอบอย่างไร และไม่นับคำถามหรือข้อความในอีเมล/ประกาศที่ขอให้ร่าง เช่น “ขอให้สรุปรายงานฉบับนี้ไม่เกินหนึ่งหน้า” ไม่ขึ้นการ์ดแล้ว ส่วน “คราวหน้าขอสั้นกว่านี้” ยังขึ้น
- **ข้อจำกัดที่ยังอยู่:** Skill ใหม่ที่มีเฉพาะบนเว็บยังต้องให้คนเลือกเอง AI ไม่เลือกให้; หน้าร่างเอกสารและผู้ช่วยเบิกจ่ายที่ผูกกับ Skill ตายตัวยังทำงานต่อแม้ Skill นั้นถูกเลิกใช้; engine ไม่มีช่องรับข้อความ Skill จากภายนอก จึงครอบตัวอ่านไฟล์ของ `WorkService` ไว้ใน `server/src/engine.ts` ถ้า Harness เปลี่ยนชื่อ runtime จะไม่เริ่มและ `test:engine` จะแดง
- **ทดสอบ:** เพิ่มเทสต์ใน `server/test/workspace-engine.test.ts`, `server/test/skill-publisher.test.ts`, `server/test/workspace-tools.test.ts`, `server/test/persona-and-learning.test.ts`, `test/voice-recorder.test.ts` และ `test/e2e/mobile-voice-note.spec.ts` (ข้อมูลสังเคราะห์ ไม่เรียก AI จริง)

## 2026-12-22 · แนบ PDF และรูปในแชตให้เร็วขึ้น และรูปในแชตเหลือแค่รูป

- **สาเหตุหลักอยู่ที่เส้นทางเน็ต:** วัดจากเครื่องในสำนักงาน 2026-12-22 ไป :10000 ผ่าน public address (Tailscale Funnel) ได้ 28–48 KB/s ขาลง ราว 26 KB/s ขาขึ้น และ TLS ราว 9 วินาที ส่วนผ่าน tailnet โดยตรงได้ 3–6 MB/s รูป 3 MB จึงใช้ราว 2 นาทีและชนเพดานเวลาเดิม 120 วินาที โค้ดรอบนี้ลดข้อมูลที่ต้องส่ง แต่ไม่ได้แก้เส้นทาง
- **ส่งไฟล์ (`web/src/Chat.tsx`, `web/src/upload-request.ts`, `web/src/shrink-photo.ts`):** ไฟล์ขึ้นในช่องพิมพ์ทันทีพร้อม % และปุ่มยกเลิก ส่งพร้อมกันได้ 3 ไฟล์ รูป JPEG ที่เกิน 1 MB ย่อเหลือด้านยาว 2048 px ก่อนส่ง (เฉพาะในแชต ใบเสร็จและหน้า เอกสาร ยังเก็บต้นฉบับ) เลิกตัดที่ 120 วินาทีรวม เปลี่ยนเป็นหยุดเมื่อไม่ขยับ 60 วินาที และเตรียมภาพจาก PDF สแกนระหว่างอัปโหลด
- **ไม่โหลดซ้ำ (`web/src/ram-cache.ts`, `web/src/gateway.ts`):** รูปและ PDF ที่เพิ่งส่งหรือเปิดแล้วเก็บใน RAM ของแท็บไม่เกิน 48 MB ล้างเมื่อออกจากระบบ, 401 หรือลบไฟล์ รูปในแชตยาวโหลดเมื่อเลื่อนมาใกล้
- **รูปในแชต (`web/src/WorkspaceImageCard.tsx`):** ไม่มีปุ่มหรือชื่อไฟล์ กดที่รูปเพื่อขยาย ปุ่มดาวน์โหลดอยู่ในภาพขยาย
- **ทดสอบ:** `test/ram-cache.test.ts`, `test/gateway-host.test.ts`, `test/e2e/chat-image-context.spec.ts`, `test/e2e/chat-document-images.spec.ts` (ข้อมูลสังเคราะห์) ยังไม่ได้ลองบน iPhone จริง และยังไม่ deploy

## 2026-12-22 · แก้ป้ายสถานะ `skill`/`reference` และกัน `scripts/*` ทำ batch `args.resources` พัง

- **แก้ป้ายสถานะ `activity()` ใน `server/src/workspace-tools.ts`:** `tool-loop.ts` ส่ง `"skill <id>"` / `"reference <id>"` ทำให้เงื่อนไขเทียบตรงตัวเดิมพลาดและแสดง `กำลังอ่านไฟล์ใน Workspace` ตลอด เปลี่ยนเป็นเช็ก `tool === 'skill' || tool.startsWith('skill ')` และเช่นเดียวกันสำหรับ `reference` เพื่อแสดง `กำลังอ่านขั้นตอนของ Skill` / `กำลังอ่านเอกสาร STeP` ถูกต้อง
- **กัน `scripts/*` ปนใน batch `args.resources` ทำให้ไฟล์ `.md` หลุดทั้งชุด:** เมื่อ AI ขอ `args.resources` ที่มี `.md` ถูกต้องปนกับ `scripts/*` (เช่น `scripts/audit_output.py` จาก `underdog-creative-ops`) ระบบจะโหลด `.md` ที่ถูกต้องทั้งหมดและข้ามสคริปต์พร้อมส่ง `skippedScripts` และคำเตือนชัดเจนโดยไม่อ่านไฟล์สคริปต์ ส่วนการขอ `scripts/*` เดี่ยวๆ หรือ path traversal ยังคงถูกปฏิเสธด้วย `INVALID_SKILL_RESOURCE`
- **ปรับคำแนะนำใน `WORKSPACE_INSTRUCTIONS`:** ย้ำไม่ให้เรียก `scripts/*` (ใช้กฎใน `references/*.md` แทน) และย้ำให้รักษาโครงสร้าง `## Output`/Gate/`[รอยืนยัน]` ของ Skill คู่กับน้ำเสียงที่ผู้ใช้เลือก
- **ทดสอบ:** เพิ่มเทสต์ใน `server/test/workspace-tools.test.ts` (mixed batch, script-only rejection, traversal rejection, และป้ายสถานะ `activity`)

## 2026-12-22 · แก้ตัวโหลดไฟล์ประกอบ `skill` บน Webapp ให้รองรับ `args.resources` และ `templates/*.md` เหมือน Desktop

- **แก้ `case 'skill'` และคำอธิบาย tool ใน `server/src/workspace-tools.ts`:** รองรับ `args.resources` (1–4 ไฟล์ต่อครั้ง) ตรงกับ `<skill_resource_manifest>`, เปิดให้อ่าน `templates/*.md` และชื่อไฟล์ที่มีจุด `.` (เช่น `v4.3.md`) พร้อมยังคงบล็อก `..`, `\`, symlink/hardlink และ `scripts/*` (โยน `INVALID_SKILL_RESOURCE`), ใช้ `knowledgeFile` สำหรับ mandatory references ใต้ `docs/knowledge/`, และคืน `availableResources` ตอนเรียก `skill(input="<id>")` แบบไม่ระบุไฟล์ย่อย แก้ปัญหาที่ 34/47 Skill บนเว็บ (รวม `underdog-creative-ops`) โหลดไฟล์ประกอบไม่ได้หรือได้ `SKILL.md` ซ้ำ
- **ปรับข้อความใน `WORKSPACE_INSTRUCTIONS`:** แจ้งชัดให้ใช้ tool `skill` (ไม่ใช่ `files`) สำหรับไฟล์ใน `references/`, `templates/`, `examples/` และรองรับ `args.resources`
- **ทดสอบ:** เพิ่ม unit tests ใน `server/test/workspace-tools.test.ts` ครอบคลุม `availableResources`, `args.resource` ของ `templates/*.md`, `args.resources` แบบ batch, การบล็อก `scripts/audit_output.py`, path traversal และ invalid input (ข้อมูลสังเคราะห์ ไม่เรียก AI จริง)
- **ข้อจำกัดที่ยังคงอยู่ (ต้องแก้ใน Harness PR):** รายการ `BANNED_AI_PHRASES` สำหรับ Gate 5 ของ `underdog-creative-ops` ยังอ้าง `scripts/audit_output.py` และ `skillReview` บน `step-chat` (`compatible`) ยังปิดอยู่จนกว่าจะผ่าน `eval:review` ใน Harness

## 2026-12-22 · ปรับปรุงการอัดเสียง AI Note บนมือถือ (กันจอดับ, ย่อไปใช้แชต, กู้คืนเสียงอัตโนมัติ)

- **Screen Wake Lock + Media Session + Wall-Clock Timer (`web/src/NoteRecorder.tsx`, `web/src/voice-draft-store.ts`):** ขอ `navigator.wakeLock.request('screen')` ขณะอัดเสียง (และขอใหม่เมื่อกลับเข้าหน้าจอ) พร้อมปล่อยเมื่อพัก/หยุด, ลงทะเบียน `MediaSession` metadata และปุ่มควบคุมพัก/เล่น/หยุดสำหรับ Android Chrome, และเปลี่ยนตัวจับเวลาจาก `setInterval` แบบบวกทีละ 1 เป็นการคำนวณจากเวลาจริง (`Date.now()`) ไม่คลาดเคลื่อนเมื่อสลับแอป
- **สำรองเสียงอัตโนมัติลง IndexedDB + ดักจับไมค์หลุด (`web/src/voice-draft-store.ts`, `web/src/NoteRecorder.tsx`):** สำรอง audio chunks เก็บไว้เฉพาะในเครื่องทุก 3 วินาที และเมื่อ `visibilitychange`/`pagehide` เพื่อไม่ให้เสียงหายหากระบบมือถือปิดแท็บในพื้นหลัง พร้อมการ์ด "พบเสียงที่อัดค้างไว้" ให้กดกู้คืนและถอดเสียงหรือทิ้งได้ และดัก `track.addEventListener('ended')` ให้เก็บเสียงส่วนที่อัดไว้ทันทีถ้าระบบมือถือตัดไมค์
- **ย่อหน้า AI Note ไปใช้แชตต่อได้โดยไม่อัดเสียงขาด (`web/src/components.tsx`, `web/src/MobileNotes.tsx`, `web/src/Chat.tsx`, `web/src/mobile-notes.css`):** เพิ่ม prop `open` ใน `Modal` และปุ่ม "ย่อไปใช้แชตต่อ (อัดเสียงค้างไว้)" พร้อมแถบ `.note-mini-bar` แสดงสถานะและเวลารันสดเหนือแถบเมนูมือถือให้กดเปิดกลับได้ทันที และระบุคำแนะนำชัดเจนเรื่องข้อจำกัดของเบราว์เซอร์/OS เมื่อต้องล็อกจอนาน
- **ทดสอบ:** เพิ่ม `test/voice-recorder.test.ts` และ `test/e2e/mobile-voice-note.spec.ts` (ข้อมูลสังเคราะห์ ไม่เรียก AI จริง)

## 2026-12-22 · ผู้ดูแลออก/อัปเดต Skill องค์กรเผยแพร่จากเว็บได้ทันที

- **ระบบจัดเก็บรุ่น Skill แบบ overlay (`server/src/gateway/skill-publisher.ts`, `server/src/gateway/skills.ts`, `server/src/gateway/main.ts`):** เพิ่ม `SkillPublisher` เก็บเป็นรุ่นเลขถัดไปแบบแก้ทับไม่ได้ใต้ `<dataRoot>/skills-org/versions/<n>/` พร้อม `current.json` ที่รวมเข้ากับ `skillLibrary` แบบ hot reload ทันทีโดยไม่ต้อง deploy หรือรีสตาร์ตเซิร์ฟเวอร์ และไม่แตะต้อง submodule `harness`; กันการใช้ prefix `personal-`, รองรับสร้างใหม่ แก้ไขทับ Skill เดิม เลิกใช้ และย้อนรุ่น (rollback)
- **API ฝั่งผู้ดูแลและการส่งเข้าแชทจริง (`server/src/gateway/http.ts`):** เพิ่ม `/api/admin/skills*` จำกัดสิทธิ์เฉพาะ `adminOnly`, ตรวจข้อมูลส่วนบุคคล/ความลับด้วย `knowledge.privacyFindings` ก่อนเผยแพร่ (เหมือนตัวแก้คลังความรู้), บันทึก audit (`skills.publish`, `skills.edit`, `skills.withdraw`, `skills.restore`), และส่งคำสั่งของ Skill ที่เผยแพร่จากเว็บเข้าสู่ run ผ่าน `personalSkill` (จำกัดความยาวเท่า `PERSONAL_SKILL_CHARS` = 18,000 ตัวอักษร)
- **หน้าจอจัดการรวมกับคลังความรู้ (`web/src/AdminSkillsSection.tsx`, `web/src/KnowledgeSection.tsx`, `web/src/gateway.ts`):** เพิ่มตัวสลับหมวด `เอกสารความรู้องค์กร` / `Skill องค์กร` สำหรับผู้ดูแลในหน้า `ตั้งค่า → คลังความรู้ STeP` พร้อมฟอร์มออก/แก้ไข Skill, พรีวิว Markdown, นำเข้าจากไฟล์ `.md`/`.txt`, ตรวจข้อมูลส่วนบุคคล, เลิกใช้ และประวัติรุ่นพร้อมปุ่มย้อนใช้รุ่นเดิม
- **ทดสอบ:** เพิ่ม `server/test/skill-publisher.test.ts` (ข้อมูลสังเคราะห์เท่านั้น ไม่เรียก AI จริง) ตรวจสิทธิ์ `403` สำหรับพนักงานทั่วไป การกัน prefix `personal-` การออก Skill ใหม่แล้วพนักงานเห็นและรันได้ทันที การเลิกใช้ และการย้อนรุ่น

## 2026-12-22 · ยกระดับการเรียนรู้ของ AI (ดึงคำแก้กลางประโยค + การ์ดอนุมัติในแชท)

- **ดึงคำสั่งปรับแก้กลางประโยคและลดข้อเสนอซ้ำ (`server/src/gateway/learning.ts`):** ขยาย `extractLearningCandidate` ให้รองรับคำแก้/ความชอบกลางประโยค (เช่น "โอเคครับ แต่คราวหน้า…", "ขอบคุณค่ะ ต่อไปนี้…", "ทุกครั้งที่…", "อยากให้จำว่า…") และตัดเก็บเฉพาะประโยคกติกาพร้อมจำแนกหมวด `style`/`procedure` แม่นขึ้น (รวมสำเนียง/รูปแบบตาราง/ข้อย่อย), ตัดคำลงท้ายสุภาพซ้ำตอนตรวจ `propose()` และยังคงตรวจ `SECRET_RE`/`PII_RE`/`POLICY_BYPASS_RE` ทั้งข้อความเต็มและกติกาที่สกัดได้
- **การ์ดอนุมัติ 1 คลิกในแชทและทางเลือกเสนอเรียนรู้จากปุ่มต้องแก้ (`web/src/LearningSuggestionCard.tsx`, `web/src/Chat.tsx`, `web/src/styles.css`):** เพิ่มการ์ดแสดงข้อเสนอเรียนรู้สถานะ `pending` เหนือช่องพิมพ์พร้อมปุ่ม `อนุมัติ` / `ไม่ใช้` / `จัดการทั้งหมด` / ซ่อนไว้ก่อน (โหลดหลังรันจบหรือหลังเสนอจากปุ่ม 👎 เพื่อไม่หน่วงตอนเปิดหน้าแรก) และเพิ่มตัวเลือกเสนอเป็นบทเรียนรอการอนุมัติในหน้าต่าง "คำตอบนี้ต้องแก้อะไร" โดยทุกบทเรียนยังต้องรอคนกดอนุมัติก่อนมีผลเสมอ
- **ทดสอบ:** เพิ่ม regression tests ใน `server/test/persona-and-learning.test.ts` (ข้อมูลสังเคราะห์เท่านั้น ไม่เรียก AI จริง)

## 2026-12-22 · ลบแจ้งเตือนผู้ช่วยที่เลยเวลา ถูกลบ หรือค้างนานอัตโนมัติ

- **ล้างข้อมูลหมดอายุทั้งในผลลัพธ์และบนดิสก์ (`server/src/gateway/active-assistant.ts`):** เพิ่ม `pruneBrief()`, `hasStaleSettings()` และ `pruneSettings()` เพื่อลบรายการที่หมดอายุ (`suggestions`, `workspaceSuggestions`), ประชุมที่จบแล้วใน `brief.meetingsToday` พร้อมอัปเดต `brief.headline` และตัด `meetingIds` ที่ไม่ใช้แล้ว, ลบ `brief` ของวันก่อนหน้า และลบ `dismissed`/`snoozed` ที่หมดอายุ โดยทำงานทั้งใน `state()` และใน `sweep()` (แม้ในช่วง Quiet Hours หรือผู้ใช้ที่ไม่ได้เชื่อม Google)
- **กันแจ้งเตือนค้างและกันหายเมื่อ API ขัดข้องชั่วคราว (`server/src/gateway/active-assistant.ts`):** ใส่ `expiresAt` บนการ์ดปฏิทิน (`overlap`, `invitation`, `meeting-prep`), แยกสถานะล้มเหลวของ Calendar/Gmail/Tasks เพื่อให้เมื่อ Calendar ลบหรือยกเลิกนัดจะหายทันทีในรอบถัดไป แต่ถ้า Calendar ขัดข้องชั่วคราวจะคงนัดอนาคตที่ยังไม่หมดอายุไว้ก่อน
- **ลบรายการติดตาม (follow-up) ที่เลยกำหนดนานเกินไปอัตโนมัติ:** กำหนด `FOLLOWUP_MAX_OVERDUE_MS` (14 วันหลัง `dueAt`) เพื่อให้รายการติดตามที่ถูกปล่อยค้างนานเกินไปถูกลบออกพร้อม `dismissed`/`snoozed` ที่ผูกกันโดยอัตโนมัติ
- **ทดสอบ:** เพิ่ม regression test ใน `server/test/proactive-assistant.test.ts` (ข้อมูลสังเคราะห์เท่านั้น ไม่เรียก AI หรือ Google จริง)

## 2026-12-22 · ยกระดับประสบการณ์แชทให้เทียบเท่า Desktop / Codex / Claude

- **คัดลอกและนำคำสั่งของผู้ใช้กลับมาแก้/ส่งใหม่ (`web/src/ChatTranscript.tsx`, `web/src/chat-activity.ts`, `web/src/styles.css`):** เพิ่มปุ่มคัดลอกคำสั่ง (ตัดแท็กภาพภายใน `step-file://` ออกเมื่อมีข้อความกำกับ) และปุ่มแก้ไข/นำกลับมาใช้ในช่องพิมพ์บนข้อความของผู้ใช้ แสดงตอน hover/focus บนเดสก์ท็อปและแสดงตลอดบนหน้าจอสัมผัส
- **เข้าคิวคำสั่งถัดไปและส่งแทรกทันทีระหว่าง AI ทำงาน (`web/src/Chat.tsx`, `web/src/chat-activity.ts`, `web/src/styles.css`):** เปิดให้พิมพ์ข้อความระหว่าง AI กำลังทำงานได้ กด `Enter` เพื่อเข้าคิวรอส่งอัตโนมัติหลังงานปัจจุบันเสร็จสมบูรณ์ (`completed` เท่านั้น หากงานเดิมล้มเหลวหรือถูกหยุดจะเก็บคำสั่งไว้ในแบนเนอร์พร้อมปุ่ม "ส่งเลย"/"แก้ไข"/"ยกเลิก" ไม่ให้ข้อความหาย) และเพิ่มปุ่ม "ส่งแทรกทันที" ข้างปุ่ม "หยุดงาน" เพื่อยกเลิกงานเดิมและส่งคำสั่งใหม่ในแชทเดิมทันที โดยคงสิทธิ์เจ้าของงาน (`run.actor_id === data.user.id`) และล้างคิวเมื่อเปลี่ยนห้องแชท
- **ไทม์ไลน์ขั้นตอนการทำงานแบบพับเก็บได้ (`web/src/ChatActivityTimeline.tsx`, `web/src/Chat.tsx`, `web/src/ChatTranscript.tsx`):** ดักจับเหตุการณ์ `activity` แบบเรียลไทม์ผ่าน `host.watchEvents` ร่วมกับค่า `run.activity` จากการ poll แยกตาม `runId`/`sessionId` (ตัดข้อความซ้ำต่อเนื่องและจำกัดไม่เกิน 24 ขั้น) งานขั้นตอนเดียวยังแสดงบรรทัดสถานะเรียบง่ายเหมือนเดิม ส่วนงานหลายขั้นตอนสามารถกดกางดูลำดับขั้นและเวลาที่ใช้ในแต่ละขั้นได้ทั้งขณะทำงานและบนคำตอบล่าสุดที่เพิ่งเสร็จ ไม่แตะต้อง submodule `harness`
- **ทดสอบ:** เพิ่ม `test/chat-ux.test.ts` (ข้อมูลสังเคราะห์ ไม่เรียก AI จริง) ครอบคลุมการเก็บขั้นตอน ตัดซ้ำ/จำกัดจำนวน การคำนวณเวลา การคัดลอกข้อความแนบภาพ และการตัดสินใจส่งคำสั่งแทรก/เข้าคิว

## 2026-12-22 · เพิ่มสำเนียงภาษากำหนดเอง (เช่น ภาษาใต้ / อีสาน) ใช้คู่กับทุกสไตล์ได้

- **เพิ่มตัวเลือก `language_style: 'custom'` + ช่อง `custom_language_style` (สูงสุด 200 ตัวอักษร)** ครบทุกชั้น: `packages/harness-core/src/contracts.ts`, `assistant-profile.ts`, `server/src/gateway/profiles.ts` (ตรวจ `assertSafeText` แบบเดียวกับ `assistant_tone`), `http.ts` (`SaveProfile`), `server/src/workspace/contract.ts`, `persona.ts`, `runtime-main.ts` (`PREFERENCE_KEYS`), `web/src/ProfileSettings.tsx`, `SetupWizard.tsx` และ `Chat.tsx`
- **แยกการทำงานจาก `interactionStyle`:** ใช้สำเนียงที่กำหนดเอง (เช่น ภาษาใต้) ร่วมกับสไตล์ **Witty (คมคาย) / Ob-Oon (ชวนคิด) / เพื่อนร่วมงาน / มืออาชีพ / กระชับ / กำหนดเอง** ได้โดยไม่ถูกตัดทิ้ง พร้อมกำกับให้เอกสารทางการ (TOR/บันทึกข้อความ/หนังสือราชการ) ยังคงใช้ภาษาไทยมาตรฐาน
- **ทดสอบ:** เพิ่มเทสต์ใน `test/profile.test.ts` และ `server/test/persona-and-learning.test.ts` (ข้อมูลสังเคราะห์เท่านั้น)

## 2026-12-22 · ลดเวลาเข้าใช้งานครั้งแรกและ Refresh (`sw.js` precache + ตัด `/api/me` ซ้ำ)

- **แก้ `web/vite.config.ts` (`private-safe-app-shell`):** ระบุ lazy roots ทั้ง `chat-answer-render`, `chat-markdown` และ `mermaid-render` (รองรับ Vite 8 / Rolldown ที่แยกชื่อ chunk ต่างจากเดิม) พร้อมตัวกันชั้นที่สองสำหรับ `elk`, `cytoscape`, `katex`, `code-highlight` และ chunk ไดอะแกรมทั้งหมด ลด `sw.js` `SHELL` precache จาก **160 ไฟล์ / 7.87 MB** เหลือ **66 ไฟล์ / 2.23 MB (−72%, −94 requests)**
- **ตัด `GET /api/me` ซ้ำตอนเริ่มแอป (`web/src/gateway.ts`):** `fetchGatewaySession()` และ `exchangeGatewaySession()` เก็บ identity ล่าสุดไว้ใน RAM 30 วินาที (ล้างทิ้งทันทีเมื่อ `401` หรือออกจากระบบ) ให้ `whoAmI()` ใน `snapshot()` นำมาใช้ต่อได้โดยไม่ต้องยิง `/api/me` รอบสอง
- **หมายเหตุฝั่งเครื่องจริง (`ik-node-01`):** `deploy/production/nginx.conf` เปิด `gzip on;` อยู่แล้ว แต่ `/home/itsara/step-gateway-trial/nginx.conf` บนเครื่อง `:10000` ยังไม่ได้เปิด — เปิดพร้อม deploy เพื่อลดขนาดส่งไฟล์ preload จาก **1.42 MB** ลงอีก ~3.5–4 เท่า

## 2026-12-22 · แก้ความแม่นยำของตัวเลขการใช้งาน, Timezone ไทย, และสถิติรายวันแบบถาวร

- **รวมผู้ใช้ในรายงาน AI Proxy ตามอีเมลตัวพิมพ์เล็ก (`server/src/ai-proxy/proxy.ts`, `web/src/CloudUsage.tsx`):** แก้บั๊กผู้ใช้ที่เคยมีหลาย `userId` โดน `Map` ในแท็บ "การใช้จ่ายและโควตา" ทับเหลือแถวท้ายสุดที่ยอดน้อยที่สุด ตอนนี้ `report()` รวมยอดคำขอ ค่าใช้จ่าย token และฟีเจอร์ตาม `email.toLowerCase()` ก่อนส่งออก และนับ `departments[].people` จากจำนวนคนที่ไม่ซ้ำ (ฝั่ง UI รวมซ้ำแบบป้องกันด้วย)
- **แยกงานทดสอบโมเดลและแสดงแหล่งก่อนเริ่มแยกประเภท (`server/src/ai-proxy/ledger.ts`, `proxy.ts`, `web/src/CloudUsage.tsx`):** แยก `eval` (`step-eval-*`) ในรายงานเพื่อเทียบ "ใช้งานจริง / ทดสอบ" ได้ชัดเจนโดยยังคงยอดเรียกเก็บเงินจริงใน `org`, เพิ่ม `sources.unknown` ("ก่อนแยกประเภท") ให้ผลรวมการ์ด "ใช้จากที่ไหน" เท่ากับยอดองค์กร 100%, และส่ง `cachedTokens` ไปแสดงสัดส่วน cache ในแท็บสมาชิก
- **ตัดวัน/เดือนด้วยเวลาไทย (`+07:00`) ทั้งระบบ (`server/src/gateway/thai-time.ts`, `runs.ts`, `quota-store.ts`, `http.ts`, `feedback-store.ts`, `main.ts`, `web/src/CloudUsage.tsx`):** ย้ายตัวนับรายวัน `daily_usage`, `activeToday`, `FeedbackStore` และเดือนเริ่มต้นของหน้าผู้ดูแลให้ตัดรอบ `00:00 น.` เวลาไทยตรงกับ `ai-proxy` และแก้ข้อความหน้า "การใช้งานของฉัน" จาก `07:00 น.` เป็น `00:00 น.`
- **เก็บสถิติรายวันแบบถาวรและแยกผู้เปิดระบบกับผู้สั่งงาน AI (`server/src/gateway/quota-store.ts`, `run-store.ts`, `runs.ts`, `http.ts`, `web/src/CloudUsage.tsx`):** เพิ่มตาราง `daily_run_stats`, `daily_run_codes`, `daily_feature_usage` และ `daily_feature_actors` ใน `gateway-quotas.sqlite` (พร้อม seed ครั้งแรกจาก `RunStore.dailyStats` ตอนอัปเกรด) เพื่อให้ "ใช้ AI วันนี้" ไม่ถูกล้างเป็น `0` เมื่อ restart/deploy, บันทึกฟีเจอร์ `receipt`/`image`/`note`/`meeting` แยกให้เห็นชัด และแสดงทั้ง "เข้าเปิดระบบวันนี้" และ "สั่งงาน AI จริง" บนหน้าภาพรวม
- **ทดสอบ:** เพิ่ม `server/test/usage-accuracy.test.ts` (ข้อมูลสังเคราะห์เท่านั้น, ไม่เรียก AI จริง), ปรับ `server/test/gateway-drain.test.ts` ใช้ `bangkokDay()`, ผ่าน `ai-proxy.test.ts` (41/41), `usage-accuracy.test.ts` (5/5), `gateway-drain.test.ts` (3/3), `gateway-feedback.test.ts` (5/5), type check, build, `check:engine-pin` และ `test:db` (ต้องให้ Linux CI ผ่านครบทุก suite รวม POSIX mode test ใน `admin-panel-phase1.test.ts`)

## 2026-12-22 · Graceful drain ตอน deploy, ปรับตั้งค่า SearXNG และตรวจเหตุเครื่องรีบูต

- **Graceful drain (`server/src/gateway/runs.ts`, `http.ts`, `main.ts`, `packages/harness-core/src/index.ts`, `deploy/gateway-host/step-gateway.service`):** เมื่อได้รับ `SIGTERM`/`SIGINT` Gateway จะเข้าสถานะ drain (`/healthz` ตอบ `503` พร้อม `Retry-After: 5`), ปฏิเสธการเริ่มงานใหม่และ `reserveDaily` ด้วย `503 GATEWAY_DRAINING` (`Retry-After: 5`) โดยไม่หักโควตา, รอให้งานที่กำลังทำงานเสร็จผ่าน `RunService.waitForIdle` และ runtime ที่ยังทำงานอยู่ภายใน `STEP_DRAIN_TIMEOUT_MS` (ค่าเริ่มต้น 45 วินาที ภายใต้ `TimeoutStopSec=60`), ปิด SSE stream อย่างสะอาดพร้อม `retry: 2000` และปิด HTTP/runtime/SQLite ก่อนออก; เพิ่มข้อความไทย `GATEWAY_DRAINING` ใน `errorView`
- **SearXNG (`deploy/web-search/searxng/`):** ตั้ง `general.contact_url` ให้ Wikipedia/Wikidata/OpenStreetMap, ลบ Tor engines (`ahmia`, `torch`) ผ่าน `use_default_settings.engines.remove` ใน `settings.example.yml`, เพิ่ม `limiter.toml` เพื่อลดคำเตือนตอนเริ่ม, และปรับบน `ik-node-01` ให้บูตสะอาดไม่มี startup error (ค้นหาผ่าน `127.0.0.1:8890` สำเร็จ 8 ผลลัพธ์)
- **เหตุ `ik-node-01` รีบูต 3 ครั้ง (21 ธ.ค. `09:45`, `13:57`, `14:01 น.`):** ตรวจ `journalctl` ของ boot `-3`, `-2`, `-1` พบ `systemd-fsck-root` กู้ journal และ `hermes` บันทึก `exited UNCLEANLY` โดยไม่พบ OOM, kernel panic, thermal throttling หรือคำสั่ง `shutdown`/`reboot` (RAM ว่าง 58/60 GiB, CPU 32–36°C) และไม่มี NUT/UPS จึงบ่งชี้ไฟดับ/ไฟกระชากหรือสายไฟ/ปุ่มรีเซ็ตระดับกายภาพ
- **ทดสอบ:** เพิ่ม `server/test/gateway-drain.test.ts` (ข้อมูลสังเคราะห์ด้วย `heldDriver`, ไม่เรียก AI จริง), รันตรวจ type check, Prettier, `check:engine-pin`, `test:db`, `build` และ Linux CI

## 2026-12-21 · Recheck old proposals and delayed image imports

- Opening an earlier proposal now uses its own document kind and subtype, even after a different kind was requested. Saving carries a session-local message index. The runtime checks the source, retains the other replies, and resumes the saved document task on subsequent edits. Unsaved manual changes stay local.
- Resolve referenced Workspace images when the workbench opens or receives another proposal. Convert inline images to standalone owned asset paragraphs. Delay Word/PDF export while links are unresolved, report import failures and allow retry. Keep bold dates intact on combined memo headers.
- Added synthetic browser checks for reopening and editing an earlier memo after a letter and for an image upload that stalls, fails and is retried. Opened the resulting files in Microsoft Word to check the heading, table, manual addition and embedded image. These checks do not measure live provider quality or imply deployment.
- Concurrent Workspace reads during a Windows activity update could interrupt a conversation reload with EPERM. Retry only the atomic metadata rename for bounded Windows sharing conflicts. No provider call, draft mutation or access decision is retried.

## 2026-12-21 · Revisions, source continuity and official document formatting

- Include the Workspace image-reference changes from #248. The pinned runtime retains a single pending proposal. Detect replacements by ID, associate the latest proposal with its own summary, and preserve earlier replies inside the same private conversation before another run. An old summary whose text was already discarded cannot reconstruct the original document.
- Resume edits through Desktop's document task with conversation context, including previously mentioned uploads. New untouched proposals can replace other untouched proposals. Local edits and pending saves are protected. Never treat a legacy summary as an editable document.
- Normalize Markdown field labels and memo number/date lines for chat, editor, preview and Word. Preserve saved rich content. Show nonblocking missing-field checks for correspondence and minutes. Carry the selected subtype into the page and export so official announcements, orders and certificates can use a centered Garuda. TOR and project work use their own presets and require review against the applicable agency template.
- Browser tests exercise exports of ten synthetic examples across six document tools, including a second proposal in one conversation. Local checks cover multi-turn history, image reads and ownership, rich drafts and Word rendering. Windows has existing line-ending, filesystem-mode, native process and runtime test failures. Require full Linux CI including isolation. No production account, model quality or institutional approval is implied.

## 2026-12-21 · Document drafts in the chat transcript

- Chat displays each document proposal in its own formatted block with a separate review below. The workbench opens on demand for editing, page preview and export. A new proposal still stages an editable draft without replacing unsaved edits.
- Whole-draft Markdown fences are unwrapped before rendering, copying or editing. Copy includes the draft's Markdown only, with no review or response delimiters.
- Synthetic browser coverage checks Thai field line breaks, headings, lists and tables in chat, copying, opening the editor, ordinary follow-up answers and official Word layout after reload on desktop and mobile.
- Local type checks, build, database tests (29/29) and focused unit tests (11/11) passed. The Windows checkout encounters line-ending, POSIX and runtime failures in the full suites. Linux CI must pass before merging. Live AI and deployment were outside local validation.

## 2026-12-21 · Keep source images available across chat turns

- Timestamp-like image filenames could be masked as personal identifiers in chat history. The original file retained its real name, but the tool inventory omitted it and the chat image validator rejected the masked name. A later revision could therefore lose the source reference and its preview.
- Gateway uploads and file lists now provide stable opaque references. Image attachments carry those references into the conversation, including attachments handed off from document forms. Workspace tools advertise privacy-safe references and resolve both them and unique legacy masked names inside the current Workspace. Instructions explicitly keep earlier attachments available for follow-up reads.
- Sent image thumbnails open an in-chat lightbox. Reloaded conversations resolve images from their own Workspace, including legacy masked names and copy suffixes such as `(2)`. Missing or ambiguous matches never select another file. Downloads keep the original filename.
- Existing ownership, real-path, symlink, hardlink, size and content-privacy checks remain enforced after reference resolution. No document content, credentials or real employee images are included in tests.
- Synthetic local validation: image parsing/reading tests 13/13, including a two-turn engine run through the real privacy gate; desktop/mobile browser image flows 8/8; Gateway host tests and upload-isolation checks passed. Full `check`, build, database tests (29/29) and engine-pin verification passed. The broader Windows suites encounter existing POSIX/bash, permission, native-process and SQLite cleanup failures; the full engine attempt was stopped after native-process failures and a stalled worker. Linux CI is required before readiness. Live AI reading and production acceptance remain separate checks.

## 2026-12-21 · Word layout for drafts started in chat

- Natural chat drafting requests now use the pinned Desktop `requestedDocumentTool` rules before starting a run. Memo, letter, TOR, minutes, project and other supported drafts carry the same document mode as the corresponding form; questions, partial requests, cancellation and non-document work remain ordinary chat.
- Older conversations without document-mode metadata recover their export/preview layout from their own user turns, including a generic drafting request after discussion. Explicit saved metadata wins. Generated answers and attached examples never choose a document kind, and recovery does not rewrite the saved draft.
- Initial cached views, conversation reloads and completed runs resolve the same mode, so the default presentation, font size, official margins, Garuda and page numbers follow the existing Desktop layout instead of the generic report preset. The Word generator itself remains unchanged.
- Synthetic validation: intent/export tests 4/4; new desktop/mobile Playwright flows 4/4; existing document-form/rich-editing/draft-review flows 6/6; database tests 29/29; build and both type checks passed. Microsoft Word opened the browser-exported desktop/mobile memo files and rendered each as one page with one table; the exported XML includes the official margins, 16 pt body style, Garuda, page numbering and all four embedded font faces. Visual Word rendering was inspected.
- Full local `check` and unit suites encounter existing Windows CRLF/POSIX/bash fixture failures outside these changes; Linux CI remains required. No live AI calls, employee document tests or production deployment of this formatting change were performed.

## 2026-12-21 · Meeting preparation, download cleanup and runtime IPC

- Meeting auto-preparation calls `GoogleService.readMeeting` on its owning object, preserving `this` when reading an invitation. An unbound class method previously threw a `TypeError` that the audit recorded as `RUN_FAILED`.
- Workspace downloads use `stream/promises` `pipeline` so an interrupted HTTP response closes its backing read stream. `FileStore.open` also closes the handle if stream construction fails.
- Runtime requests share one message listener and a pending-request map. Process exit rejects pending calls without adding a message/exit listener for every request. Asynchronous IPC send failures also settle the request instead of emitting an unhandled child-process error.
- Synthetic regressions cover a class-based Google adapter, aborted and complete downloads, 20 concurrent IPC calls and process termination with requests pending. No live AI or Google calls are part of these checks.
- Local Windows validation: `check`, `build`, `check:engine-pin`, database tests (29/29), targeted regressions (3/3), related assistant/runtime/upload tests (10/10) and the mobile meeting Playwright check passed. The desktop project intentionally skips that mobile-only check. The full unit suite passed 210/216; six existing POSIX-mode/Bash tests require Linux. Linux CI must pass the complete unit, database, engine/isolation and browser suites before merge. Production currently runs `5185793`; merge and deployment are authorized by the owner, with health and audit verification required afterward. AI budget changes are outside this patch.

## 2026-12-21 · Feedback delivery from an existing web session

- A returning employee can have a valid 15-day Gateway session without the short-lived Google ID token required by the shared Apps Script intake. The intake can also reject the web client's audience. Either case previously requested another Google sign-in, which could repeat indefinitely.
- When the intake requires sign-in and the Gateway has its feedback store, accept the privacy-checked report into the existing administrator inbox and return a `FB-WEB-...` reference. The confirmation describes this fallback, and the success screen identifies local delivery without claiming Google Sheet acceptance. Other upstream failures remain failures; local storage failures never report success.
- Preserve membership, CSRF, private-answer ownership and anonymous sender handling. Persist a limit of 20 web attempts per account per UTC day using day-scoped account hashes in a separate counter table, with no report identifiers or raw account information.
- Validation uses synthetic accounts and stubbed intake responses, including returning cookie sessions on desktop/mobile, intake identity rejection, privacy/ownership rejection, daily limits and storage failure. Live Google/Apps Script acceptance and production deployment remain separate checks.
- Local results: feedback tests 5/5, Gateway host tests 16/16, database tests 29/29, relevant Playwright flows 4 passed (two existing desktop-only flows skip mobile), build and release-pin checks passed. Both type checks passed. Full `check` reports checkout CRLF formatting differences (the same Prettier check with automatic line endings passes); the full unit/engine suites also encounter Windows permission, POSIX/bash fixture and runtime-process failures outside the changed feedback code. Linux CI remains required before readiness.

## 2026-12-20 · เลื่อน harness pin ไป desktop-v0.6.68

- รุ่นนี้พา Harness #538 (คำขอเปิดเอกสารที่เขียนนอกกรอบ step-tool ไม่ขึ้นเป็นคำตอบดิบอีก) และ #539 (คำถามสั้นเรื่อง STeP อ่านเอกสารได้ 3 รอบ พร้อมคำแนะนำเมื่อขอ reference ผิดรูปแบบ) ขึ้นเว็บ คู่กับ #243 (คลังความรู้ตาม Harness) เจ้าของอนุมัติให้ออกรุ่น ย้าย pin และ deploy :10000 (20 ธ.ค.)

## 2026-12-20 · AI Note บนมือถือและการเลือกสร้างงานใน Google Tasks

- เปิด AI Note ที่คลัง ค้นหาโน้ตหรืองานข้ามโน้ตได้ แถบล่างมีจดโน้ต อัดเสียง และนำเข้า บันทึกอัตโนมัติ แยกต้นฉบับกับสรุปและเตือนเมื่อแก้ต้นฉบับ
- จากเช็กลิสต์ พนักงานเลือกเฉพาะข้อที่ยังไม่เสร็จ (ไม่เลือกไว้ล่วงหน้า) ตรวจบัญชี รายการปลายทาง และยืนยันครั้งละไม่เกิน 5 งาน Google Tasks ได้รับเฉพาะชื่อและรายละเอียดของงานที่เลือก ชื่อคนและวันส่งเป็นข้อความ ไม่มีการมอบหมาย ตั้งเตือน หรือซิงก์กลับ
- Gateway ตรวจเจ้าของ รุ่นโน้ต สิทธิ์ นโยบาย และข้อมูลส่วนตัว ใช้การยืนยันครั้งเดียวอายุ 5 นาทีและบันทึกผลรายข้อ หยุดเมื่อพบข้อผิดพลาด ไม่ส่งซ้ำกรณีสำเร็จหรือยังไม่ทราบผล การทดสอบใช้ข้อมูลและ Google จำลอง
- CI บน Linux ผ่านทั้ง 6 รายการสำหรับรุ่นก่อนรวม main ชุดทดสอบบน Windows มีปัญหาเดิมเรื่องสิทธิ์ไฟล์และการแยกพื้นที่ทำงาน รายละเอียดใน PR #240 ต้องตรวจ CI อีกครั้งหลังรวม main ยังไม่ได้ทดสอบการสร้างงานในบัญชี Google จริง

## 2026-12-20 · คลังความรู้ที่แก้จากเว็บตามทัน Harness

- ปัญหา: เมื่อคลังความรู้ถูกดูแลจากเว็บแล้ว (รุ่น org-2 วันที่ 4 ธ.ค.) เว็บอ่านเฉพาะรุ่นนั้น เอกสารที่ Harness อัปเดตหลังจากนั้นจึงไม่ขึ้นเว็บเลย เช่น hr-service-channels ยังบอกให้ขอสลิปผ่าน Favpo ทั้งที่ Harness แก้เป็น STeP MIS ตั้งแต่ 13 ธ.ค. (อีก 4 ฉบับเป็น MIS register/master list)
- Gateway ตอนเริ่มทำงาน (`KnowledgeService.followHarness`) เผยแพร่รุ่นใหม่โดย `system` เมื่อ Harness ที่ pin ไว้ต่างจากรุ่นล่าสุด: เอกสารที่ Harness มีใช้ฉบับ Harness ยกเว้นที่ผู้ดูแลแก้หรือเลิกใช้จากเว็บ (`updatedOnWeb`) และเอกสารที่เพิ่มจากเว็บ (ไม่มีใน Harness) ซึ่งคงไว้ตามเดิม ไม่มีอะไรต่างก็ไม่ออกรุ่นใหม่ ประวัติรุ่นบอกว่าเอกสารไหนอัปเดต ย้อนรุ่นได้เหมือนเดิม การเลิกใช้จากเว็บตอนนี้บันทึก `updatedOnWeb` ด้วย
- บน :10000 คาดว่ารุ่นแรกที่ออกจะอัปเดต 5 ฉบับ (hr-service-channels, mis-iso-document-register, mis-master-lists, qms-working-master-list, qp-dc-001) และคงเอกสารภายใน 4 ฉบับที่เพิ่มจากเว็บ
- **ทดสอบ:** `server/test/knowledge-follow-harness.test.ts` (ข้อมูลสังเคราะห์), `npm run check` ผ่าน ยังไม่ deploy

## 2026-12-20 · แก้ตามผลรีวิวก่อนเดโม (AFP, GA, HR)

- **pin ย้ายไป desktop-v0.6.67 ใน PR นี้** (workflow `harness-pin.yml` ล้มตอน checkout ด้วย 403 จาก `PIN_BUMP_TOKEN` จึงย้ายเอง) รุ่นนี้พา Harness #535, #532 และ #528 ขึ้นเว็บ
- ส่งออกร่างระหว่าง AI ยังเขียนไม่ได้ (ปุ่มปิดพร้อมบอกเหตุ) ร่างที่ยังมีช่องว่างส่งออกเป็น "ร่าง" มีหัวกระดาษ "ร่าง · ยังมี N จุดรอยืนยัน" และหน้าสุดท้ายแสดงรายการที่ต้องยืนยันแยกตามความสำคัญ แผงร่างในแชตแสดงรายการเดียวกัน
- แชตเรื่องเบิก: ถ้างานล้มระหว่างผู้ใช้ออกจากหน้า กลับมาจะเห็นข้อผิดพลาดพร้อมปุ่มถามซ้ำ (`claimChat.list` อ่าน run ล่าสุด) หน้าใบเสร็จจำแท็บ "ชุดเอกสารเบิก" ไว้ใน sessionStorage
- หน้าตรวจใบเสร็จแสดงภาพหน้าแรกของ PDF (pdfjs) เทียบกับผลอ่าน และยังแสดงข้อมูลที่ขาดกับสถานะ REVIEW เหมือนเดิม
- งานตั้งเวลา: เทสต์ใหม่ใน `server/test/gateway-schedules.test.ts` ยืนยันว่า 09:00 วันทำงานจากเบราว์เซอร์ในไทยเก็บเป็น `0 2 * * 1-5` (UTC) และรันตรง 09:00 ไทยไม่ว่าเซิร์ฟเวอร์ตั้งเขตเวลาใด ไม่ได้ส่งแจ้งเตือนจริง (โค้ดข้าม `onNotify` สำหรับงานตั้งเวลาอยู่แล้ว)
- **ทดสอบ:** `npm run check`, `npm test` 212/212, `npm run build` ผ่าน; `test:engine` ล้มเฉพาะ identity-gateway และ perf-p0-runtime-tools-recovery ที่ล้มใน cloud อยู่แล้ว และรันไม่จบใน 10 นาที ยังไม่ได้รัน Playwright e2e ยังไม่ deploy

## 2026-12-20 · การใช้จ่าย AI รายเดือน แยกตามทีมและตามงาน

- **ที่มา:** เจ้าของขอ (1) แยกการใช้งานตามทีม (2) ดูว่าใช้อะไรบ่อยสุด เช่น แชต เอกสาร เครื่องมือ
- **AI gateway:** บันทึก `feature` (แชต / ร่างเอกสาร / อ่านรูป-ใบเสร็จ-PDF / สร้างรูป / ทดลองโมเดล), `source` (Desktop หรือเว็บ),
  `toolStep` และชื่อเครื่องมือที่คำตอบขอ แยกจากสิ่งที่ gateway เห็นอยู่แล้ว จึงไม่ต้องออก Desktop รุ่นใหม่ ไม่เก็บข้อความใด ๆ
- **ทีม:** `PUT /v1/admin/teams` → `ai-teams.json` แทน `departments` (งบเดิมของ id เดียวกันคงอยู่ หน้าเว็บไม่แตะงบ) รายงานจัดคนตามทีมปัจจุบัน
- **หน้า ผู้ดูแลระบบ → การใช้จ่ายและโควตา:** การ์ด "ใช้จากที่ไหน" (Desktop/เว็บ), "ใช้ทำอะไรบ่อยสุด" (สัดส่วน คำขอ เงิน
  ขั้นที่ใช้เครื่องมือ และเครื่องมือที่เรียกบ่อย), "แยกตามทีม" (คน คำขอ เงิน งานที่ใช้มากสุด งบ) เพิ่ม/ลบทีม และเลือกทีมรายคน
- **การทดสอบ:** `server/test/ai-proxy.test.ts`, `server/test/admin-panel-phase1.test.ts`, e2e "an administrator sees what AI is used for…"
  ยังไม่ deploy (ต้องรีสตาร์ต `step-ai-gateway` และ Gateway เว็บ) ข้อมูลก่อน deploy แสดงเป็น "ก่อนเริ่มแยกประเภท"
- **ยังไม่ทำ:** แยกงานละเอียดกว่านี้ (ตรวจใบเสร็จ vs อ่าน PDF ทั่วไป, สรุปประชุม, งานตั้งเวลา, การตรวจเบื้องหลัง) ต้องให้ Desktop/engine ส่ง
  header บอกชนิดงาน (Harness PR + pin bump)

## 2026-12-20 · Vault บนเว็บ ล็อกด้วยรหัสของแต่ละคน (มากับเบราว์เซอร์ทำงานแทน)

- `gateway/vault.ts`: บัญชีเว็บต่อคน เข้ารหัสด้วยกุญแจจากรหัส Vault (scrypt + AES-256-GCM) ปลดล็อก 30 นาที
  ผิด 5 ครั้งล็อก 15 นาที รหัสยืนยันจากแอปใช้ `vault-otp.ts` ของ Desktop
- sidecar `vault-scripts.ts` + `sessions.ts` vaultForm/vaultFill/vaultCode (ค่าเป็น CDP argument, ตรวจหน้าเว็บก่อนกรอก)
- Gateway `browser_vault` (list/fill/save_login/enter_code), ฟอร์มรหัสในแผงเว็บ (`VaultPrompt.tsx`),
  การตั้งค่า → ความเป็นส่วนตัว → Vault (`VaultSettings.tsx`), เอกสาร `docs/browser-actions.md` หัวข้อ Vault

## 2026-12-20 · เบราว์เซอร์ทำงานแทนแบบ Desktop (ปิดอยู่)

- **ที่มา:** เจ้าของขอ browser use และ Vault แบบ Desktop บน :10000 แบบที่เสนอ: https://claude.ai/artifact/4LzRdP9vpYAUNrU4oBhr8M PR นี้คือส่วนเบราว์เซอร์ Vault เป็น PR ถัดไป
- **sidecar:** `server/src/browser/sessions.ts` (Chromium context ต่อแชต, 2 แท็บ, แท็บผูกเว็บ, ไม่มี pop-up/ดาวน์โหลด/สิทธิ์, ปิดเองหลัง 15 นาที) + `page-scripts.ts` (snapshot/ref/final ของ Desktop ใน isolated world) + route `/session/*` ด้วย `STEP_BROWSER_ACTION_TOKEN` ที่มีแต่ Gateway
- **Gateway:** `gateway/browser-actions.ts` host call `browser` ตรวจสวิตช์ `STEP_BROWSER_ACTIONS` (off|admins|all), นโยบาย webBrowser, run ที่ยังทำงาน, โควตาต่อวัน และถามพนักงานผ่าน `confirmHostAction` (เปิดเว็บใหม่ ที่อยู่มี query ขั้นสุดท้าย) + route แผงเว็บ tabs/screenshot/input/close
- **runtime:** `browser_control` open/read/click/fill/close ไป Gateway เมื่อ grant มี `browserActions` ข้อความที่จะกรอกผ่านการตรวจข้อมูลส่วนบุคคล prompt `TASK_BROWSER_INSTRUCTIONS` จาก BROWSER_RULES ของ Desktop
- **เว็บ:** `BrowserPanel.tsx` แผงหน้าเว็บในแชต ภาพรีเฟรชทุก ~1 วินาทีระหว่างทำงาน ปุ่ม "ควบคุมเอง" ส่งคลิก/พิมพ์/ปุ่มไปหน้าเว็บ
- **การทดสอบ:** `server/test/browser-sessions.test.ts` (Chromium จริง ข้ามเมื่อไม่มี), `browser-actions.test.ts`, `workspace-tools-parity.test.ts` (task browser), `test/e2e/browser-panel.spec.ts` ยังไม่ deploy วิธีเปิดใน `docs/browser-actions.md`

## 2026-12-19 · เลื่อน harness pin ไป desktop-v0.6.66

- รุ่นนี้พา Harness #527 (คำตอบตามรูปแบบที่ขอ คำไทย ตรวจร่างได้รายการ), #525 (ทะเบียน MIS 14 ธ.ค. 2569, QP-DC-001 REV 07), #524, #522, #520 และ #531 (ตรวจ Defender ตอนออกรุ่น) ขึ้นเว็บ
- `sync-theme` และ `sync-chat-styles` ไม่เปลี่ยนไฟล์ ส่วน `vendor/desktop/document-contract.ts` ตรงกับรุ่นนี้แล้ว
- กฎรูปแบบคำตอบใหม่ทำให้ system prompt ยาวขึ้นเล็กน้อย เทสต์ context window 128k ใน `server/test/workspace-engine.test.ts` จึงลดไฟล์ทดสอบจาก ~27,000 เป็น ~23,000 ตัวอักษร (ยังเกิน 48k เหมือนเดิม)

## 2026-12-19 · คำตอบง่ายขึ้นสำหรับคนใช้ครั้งแรก + ชุดวัดคุณภาพคำตอบ

- **ที่มา:** เจ้าของลอง :10000 แบบคนใช้ครั้งแรก 9 ภาพ (ร่างบันทึกข้อความ 6/10 รอ 1:47, ตรวจร่าง 4/10): ศัพท์ภายใน (Dependency, Handoff, Human Approval), ขอ 3 คอลัมน์ได้ 6, กด "สรุปรายการที่ต้องเติม" แล้วได้ร่างใหม่ และจำนวนจุด 13/8/10 ไม่ตรงกัน
- **ส่วน engine อยู่ใน Harness PR #527** (กติการูปแบบคำตอบหลัง Skill, Skill สรุปประชุม/ตรวจเอกสาร/หนังสือราชการสั้นลง, คำขอตรวจข้างร่างเป็นคำถาม, `draftBlanks`) :10000 ได้ผลหลังออก Desktop release และย้าย pin
- **เว็บ (PR นี้):** แถบตรวจร่างนับจุดด้วย `draftBlanks` แบบเดียวกับสรุปในแชต (เลิกจำกัด 10 และเลิกนับซ้ำ "รอยืนยัน" สองแบบ) ข้อความเป็น "ยังมี N จุดที่ต้องเติมหรือยืนยัน" คำขอของปุ่มบอกให้ตอบตำแหน่งและสิ่งที่ควรกรอกโดยไม่แก้ร่าง; vendored `isDocumentQuestion` ตรงกับ Harness
- **ชุดวัด `eval/answer-quality/`:** 7 คำขอจากภาพ (ข้อมูลสังเคราะห์) ผ่านเส้นทาง Workspace runtime จริง (`run.ts`) ให้คะแนน 10 ต่อกรณีด้วยเกณฑ์ที่เจ้าของบ่น (`score.ts`): รูปแบบตามที่ขอ ศัพท์ภายใน ความยาว ข้อมูลครบ ไม่ร่างใหม่เมื่อขอตรวจ เวลารอ เป้าเฉลี่ย > 8.5 รันจริงบน ik-node-01 (step-chat/step-long, 2026-12-19 รอบเดียว): ก่อนแก้ (desktop-v0.6.65) 5.86 หลังแก้ (Harness PR #527) 9.00 เกณฑ์ตัดคะแนนตารางที่แถวเส้นคั่นจำนวนช่องไม่ตรงหัวตาราง (แสดงเป็นข้อความ) ซึ่ง Harness PR #527 ให้หน้าแชตซ่อมเองแล้ว
- **การทดสอบ:** `test/draft-hints.test.ts`, `test/document.test.ts` ยังไม่ deploy

## 2026-12-19 · สรุปผลตรวจใบเสร็จก่อนรายละเอียด

- แสดงจุดที่ต้องเทียบกับต้นฉบับก่อน เปิดแก้ช่องนั้นได้ทันที เก็บสถานะการอ่านเดิมไว้ และให้ร่างคำถามถึงการเงินโดยไม่ส่งข้อความ
- ทดสอบด้วยเอกสารจำลองบนเว็บและมือถือ รอทดลองใช้กับพนักงาน สถานะสิทธิ์เบิกยังเป็น REVIEW จนกว่าจะมีเกณฑ์ที่รับรองและผลตรวจที่ยืนยันได้สำหรับเอกสารฉบับนั้น

## 2026-12-19 · ย้าย engine pin ไป Desktop รุ่นใหม่อัตโนมัติ

- workflow ใหม่ `.github/workflows/harness-pin.yml` รันทุกวัน 08:00 (เวลาไทย) และกดรันเองได้: ถ้า Harness มี tag `desktop-v*` ใหม่กว่า pin
  จะเปิด draft PR ที่ย้าย submodule, รัน `sync-theme` + `sync-chat-styles` และ `check:engine-pin` ให้ แทน checklist ทำมือ
- เลือกรุ่นด้วย `scripts/next-harness-release.mjs` (ไม่เลือก pre-release, เทียบเลขรุ่นแบบตัวเลข) ทดสอบใน `test/harness-pin.test.ts`
- ต้องให้เจ้าของ: เปิด Settings → Actions → "Allow GitHub Actions to create and approve pull requests" และตั้ง secret `PIN_BUMP_TOKEN`
  (fine-grained token ของ repo นี้ Contents + Pull requests: write) ไม่งั้น PR ที่เปิดจะไม่ปลุก CI เอง
- ยังรันจริงไม่ได้จนกว่าจะ merge (workflow ต้องอยู่บน main) และตอนนี้ pin เป็นรุ่นล่าสุด (desktop-v0.6.65) อยู่แล้ว

## 2026-12-19 · Deploy เว็บบนเครื่อง Gateway ด้วยคำสั่งเดียว

- เพิ่ม `deploy/gateway-host/deploy.sh`: backup → build เว็บไว้ข้าง ๆ พร้อมตรวจว่ามี Google client id และ `/gateway` → รอให้ไม่มีคำตอบกำลังทำ
  → restart `step-gateway` → ตรวจ health → ย้ายเว็บใหม่เข้าที่ หรือย้อนกลับเองถ้าไม่ผ่าน และ `--rollback` ไป commit ก่อนหน้าโดยไม่ build ใหม่
- คู่มือ: [gateway-deploy.md](gateway-deploy.md) การทดสอบ: `test/deploy-script.test.ts` (git tree จำลอง + stub docker/systemctl/curl)
- ยังไม่ได้ใช้บน ik-node-01 จริง ครั้งแรกควรรัน `--dry-run` ก่อนและเทียบกับ `DEPLOY-NOTE.txt`

## 2026-12-19 · ตัวเฝ้าระบบส่งแจ้งเตือน Telegram

- เพิ่ม `server/src/ops/watchdog.ts` + `deploy/watchdog/` (systemd --user timer ทุก 2 นาที): ตรวจ healthz, unit ล้ม/เริ่มใหม่เอง,
  ดิสก์, CPU, RAM, runtime ใกล้เต็มเพดาน, backup เก่าเกินหรือขึ้น Google Drive ไม่สำเร็จ, งานพนักงานล้มผิดปกติ (อ่าน
  `gateway-runs.sqlite` แบบ read-only), เครดิต OpenRouter, งบ AI เดือนนี้ และ UPS แจ้งครั้งเดียวเมื่อเกิด/หาย พร้อมสรุปเช้า
- `deploy/watchdog/probe.sh`: ตรวจจากอีกเครื่อง (Homelab) กรณี ik-node-01 ดับทั้งเครื่อง ใช้แค่ bash + curl
- คู่มือ: [watchdog.md](watchdog.md) การทดสอบ: `test/watchdog.test.ts` (ตรรกะแจ้ง/หาย/ซ้ำ/สรุปเช้า + ตัวอ่านค่า)
- ยังไม่ได้ติดตั้งบน ik-node-01 หรือ Homelab: ต้องให้เจ้าของสร้าง Telegram bot วาง token เอง และพิมพ์อนุมัติ

## 2026-12-19 · CI เร็วขึ้น

- `Verify PWA` เดิม ~9 นาที (Playwright ~7 นาทีบนเครื่องเดียว 2 workers) แยกเป็น `checks` + `e2e (1/4..4/4)` รันขนานกัน (ชุดละ 54 tests)
  งาน `verify` เหลือหน้าที่รวมผล ชื่อ required check จึงไม่เปลี่ยน push ใหม่บน PR ยกเลิกรันเก่าของ PR นั้น รันบน main รันจนจบเสมอ
  ไม่ได้ลบ check ใด

## 2026-12-19 · ภาพที่สร้างในสื่อภายในเก็บไว้ในเอกสารเสมอ และบอกว่าไปอยู่ไหน

- **สาเหตุ (log บน ik-node-01):** หน้า สื่อภายใน ส่ง `workspaceId` เฉพาะเมื่อเปิด Workspace ไว้ ถ้าเข้าหน้านี้ตรง ๆ Gateway คืนภาพให้ดูอย่างเดียวและไม่บันทึกไฟล์ ภาพจึงหายเมื่อออกจากหน้า audit `image.generate` 2 ครั้ง (17 และ 19 ธ.ค.) ไม่มี workspaceId ทั้งคู่ และไม่มีไฟล์ของครั้ง 19 ธ.ค. บนดิสก์ ภาพที่สร้างจากแชต (`image_generate`) บันทึกปกติ
- **แก้:** `images.generate` ในตัวเชื่อม Gateway ของเว็บ (`web/src/gateway.ts`) ใช้ Workspace ส่วนตัว (ที่หน้า เอกสาร แสดงเมื่อไม่ได้เปิด Workspace) เมื่อไม่ได้เปิด Workspace และคืน `workspaceId` กลับมา
- **หน้า สื่อภายใน (`web/src/MediaStudio.tsx`):** หลังสร้างบอก "เก็บไว้ในหน้า เอกสาร แล้ว · ชื่อไฟล์" มีปุ่ม ดาวน์โหลดภาพ และ ดูในเอกสาร (เปิดไฟล์นั้นในหน้า เอกสาร ผ่าน `openFileName` ของ `Documents`) ถ้าบันทึกไม่สำเร็จเตือนให้ดาวน์โหลดก่อนออกจากหน้า เลื่อนให้เห็นผลเมื่อเสร็จ และมีแถว "ภาพที่สร้างไว้" 4 ภาพล่าสุด (ไฟล์ `generated-image-*` ใน Workspace เดียวกัน) กดแล้วเปิดในเอกสาร สร้างภาพที่สองแล้วภาพแรกยังเห็นอยู่
- **การทดสอบ:** `test/gateway-host.test.ts` (ไม่เปิด Workspace แล้วภาพยังอยู่ในเอกสาร ล้มก่อนแก้) และ `test/e2e/image-generation.spec.ts` (ภาพที่สอง แถวภาพที่สร้างไว้ ปุ่มดูในเอกสาร) ภาพ 19 ธ.ค. กู้ไม่ได้เพราะไม่เคยถูกเขียนลงเครื่อง ยังไม่ deploy :10000

## 2026-12-19 · เครื่องมือร่างเอกสารบนเว็บเทียบเท่า Desktop

- **แบบเอกสาร:** ซิงก์ `vendor/desktop/document-tools.ts` กับ Harness ที่ pin ไว้ (`desktop-v0.6.65`) ครบ 6 ชนิดเหมือน Desktop
  เพิ่ม **ร่างเอกสารอื่น** (รายงาน ประกาศ คำสั่ง หนังสือรับรอง ข้อตกลง ระบุประเภทเอง) TOR ครบ 7 ประเภท (เพิ่มงานก่อสร้าง ที่ปรึกษา
  ออกแบบ ควบคุมงาน คอมพิวเตอร์) **ร่างโครงการ 5 แบบ** (เพิ่มตามนโยบาย แก้ปัญหา นวัตกรรม Logframe 4×4) พร้อมคำแนะนำรายช่องและ
  `project-writing-guide` และหนังสือเชิญมีช่องตำแหน่งผู้รับกับวันปิดตอบรับ `document-contract.ts` ซิงก์ตามด้วย
- **แนบต้นเรื่อง / แบบฟอร์มหน่วยงาน:** แนบได้ 1 ไฟล์ต่อฟอร์ม เก็บในเอกสารส่วนตัวของ Workspace แล้วติดไปกับคำขอเหมือนไฟล์แนบในแชต
  เลือกใช้เป็น "ต้นเรื่องของงานนี้" หรือ "แบบฟอร์ม / ตัวอย่าง (ใช้เฉพาะโครงสร้าง)" ซึ่งเลือกได้เฉพาะ .docx และไม่ใช่หนังสือเชิญ
  ข้อความคำขอเปลี่ยนตามบทบาทไฟล์แบบเดียวกับ Desktop
- **ร่างรายงานการประชุม:** ปุ่ม **อัดเสียงประชุมสด** (ตัวอัดของ Desktop) และ **แนบไฟล์เสียงประชุม** ถอดเสียงด้วย ASR ขององค์กรผ่าน
  Gateway เหมือนในแชต ได้ไฟล์ถอดเสียง .md เป็นต้นเรื่องของฟอร์ม เสียงไม่ถูกเก็บ แสดงเฉพาะเมื่อ Gateway มีตัวถอดเสียงและยังมีโควตา
- **ฟอร์ม:** ปุ่มเลือกเอกสารมีคำอธิบายสั้นแบบ Desktop ฟอร์มแต่ละชนิดจำค่าที่กรอกไว้เมื่อสลับไปดูชนิดอื่น มีปุ่มล้างฟอร์ม (ยืนยันก่อน)
  และบอกเหตุผลเมื่อปุ่มเตรียมร่างยังกดไม่ได้ ชื่อช่องเลือกชนิดเปลี่ยนเป็น "ชนิด / เรื่อง" ตาม Desktop
- **ชนิดเอกสารไปกับคำขอ:** รอบร่างแรกส่ง `documentVariant` ไปกับ `documentTool` (Gateway `POST /runs` → runtime → `engine.work.run`)
  engine จึงใช้กฎเฉพาะชนิด เช่น Logframe หรือหนังสือเชิญ เหมือน Desktop Gateway รับ `documentTool: 'other'` แล้ว
- **ยังไม่ได้ทำ (ต่อ PR ถัดไป):** หนังสือเชิญหลายหน่วยงาน (ทะเบียนผู้รับ) กับ QR ตอบรับ/แผนที่ท้ายหนังสือ, ส่งออก DOCX ตามแบบฟอร์มที่แนบ
  (รักษาฟอนต์ ตาราง ระยะขอบของแบบ), ดูข้อความต้นเรื่องก่อนส่ง, กล่อง "ปรับร่างเดิม" ในหน้าเครื่องมือ (เว็บปรับผ่านแชต)
- **การทดสอบ:** `test/desktop-workflows.test.ts` (6 ชนิด, ทุก variant, บทบาทไฟล์แนบ, ช่องเฉพาะหนังสือเชิญ), `server/test/gateway.test.ts`
  (documentVariant ผ่าน Gateway), Playwright `cloud-workspace.spec.ts` (อัดเสียงสด → ต้นเรื่อง → ส่ง, แนบไฟล์ให้ร่างโครงการ Logframe)
  และ `desktop-workflows.spec.ts` ยังไม่ได้ลองกับ AI จริงและยังไม่ deploy :10000

## 2026-12-18 · AI อ่านรูปใบเสร็จใน Workspace ได้ และไม่โชว์รหัสภายในให้พนักงาน

- **สาเหตุ:** จากกล่องผู้ช่วย "ช่วยสรุปจุดต้องแก้ไข" ของใบเสร็จ แชตเรียก `files` อ่านรูป `ใบเสร็จ-….jpg` (3.17 MB, 4032×3024) แต่เครื่องมือรับเฉพาะไฟล์ข้อความไม่เกิน 1 MB จึงตอบ `CONTEXT_LIMIT` ทันที (ไม่ใช่บริบทแชตเต็ม แชตนั้นใช้ราว 39k จาก 77k token) และรูปไม่เคยไปถึงตัวอ่านรูป แม้ตรวจใบเสร็จรอบแรกจะอ่านด้วย Haiku ได้
- **แก้ (`server/src/workspace/picture-reader.ts`, `server/src/workspace-tools.ts`, `server/src/workspace/runtime-main.ts`, `server/src/engine.ts`):** `files` อ่านรูป .jpg/.jpeg/.png/.webp ใน Workspace โดยส่งให้ AI ขององค์กร (Gateway ส่งต่อให้ตัวอ่านรูป `routes.images` เหมือนรูปที่แนบในแชต) ด้วย token ของเจ้าของ ตรวจชนิดจากไบต์แรก ไม่ส่งชื่อไฟล์ ได้กลับมาเฉพาะข้อความที่อ่านได้และผ่านการตรวจข้อมูลส่วนบุคคล ระบุว่ายังไม่ได้ตรวจเทียบต้นฉบับ อ่านรูปเดิมครั้งเดียวต่อรอบ สูงสุด 5 รูปต่อรอบ รูปใหญ่กว่า 3.7 MB ตอบ `PICTURE_TOO_LARGE` (ตัวอ่าน Haiku รับไม่เกิน 5 MB หลังเข้ารหัส) โมเดลในเครื่องตอบ `PICTURE_READ_UNAVAILABLE`
- **รหัสภายใน:** คำสั่ง Workspace ห้ามเขียนรหัสอย่าง `CONTEXT_LIMIT` / `EXTRACTED_UNVERIFIED` ในคำตอบ ให้บอกเป็นภาษาไทยและแนะนำแนบรูปด้วย + และหน้าแชตแสดงรหัสที่รู้จักเป็นภาษาไทยเฉพาะคำตอบของ AI นอก code block (`web/src/plain-codes.ts`, `ChatAnswer` prop `fromAI`) คำตอบที่บันทึกไว้ไม่เปลี่ยน
- **หัวแชตบนมือถือ:** เอาปุ่มข้อความ "ถามวิธีใช้" ข้าง "เปิดร่าง" ออกเมื่อจอแคบ คู่มือยังเปิดได้จากมาสคอต/แท็บผู้ช่วย ชื่องานจึงไม่ถูกบีบ
- **การทดสอบ:** `server/test/workspace-picture-read.test.ts`, `test/plain-codes.test.ts`, `test/e2e/staff-guide.spec.ts` (มือถือไม่มีปุ่มบนหัว) ยังไม่ได้ลองกับรูปจริงผ่าน Gateway และยังไม่ deploy :10000

## 2026-12-18 · ผู้ดูแลเลือกโมเดลถอดเสียงประชุมจากหน้า admin

- หน้า **ผู้ดูแลระบบ → AI และเครดิต** มีการ์ด "ถอดเสียงประชุม" เลือก Paxa PoopeyASR / VISAI OpenSpeech / Typhoon ได้เฉพาะตัวที่ติดตั้งบนเครื่อง
  (`GET/PUT /api/admin/asr`, เก็บใน `admin-policy.json`) มีผลกับไฟล์เสียงถัดไป ไม่ต้อง restart
- ตัวถอดเสียงเปิดทุกโมเดลที่ติดตั้งและตรวจ SHA-256 แล้ว เลือกตาม header `X-Step-Asr-Model` โหลดค้างทีละตัว ถ้าโมเดลที่เลือกหายไป Gateway
  ถอดด้วยค่าเริ่มต้นแทน (`server/src/meeting-asr/models.ts`, `service.ts`, `main.ts`, `server/src/gateway/meeting-audio.ts`)
- แก้แถวสวิตช์ใน Tool Policy ที่ช่องติ๊กไปอยู่บรรทัดบนตัวหนังสือ (`.admin-toggle-row` เป็นแนวนอน)
- การทดสอบ: `server/test/asr-model-choice.test.ts` และ Playwright ใน `test/e2e/cloud-workspace.spec.ts` ยังไม่ได้ deploy ยังไม่ได้ลองบน ik-node-01
  ว่าเครื่องจริงติดตั้งโมเดลใดไว้บ้าง

## 2026-12-18 · เก็บรายละเอียดหน้าเริ่มงานและช่องพิมพ์แชต

- หัวเรื่องหน้าเริ่มงานบนคอมเล็กลงจาก 38px เหลือไม่เกิน 28px และเลิกบีบระยะตัวอักษร เพราะสระและวรรณยุกต์ไทยชนกัน
- ข้อความที่พิมพ์ในช่องแชตใช้ขนาด 16px เท่าคำตอบ ปุ่มในแถบช่องพิมพ์สูงเท่ากัน 32px บนคอม ตัวเลือกแหล่ง AI เป็นปุ่มเงียบแบบเดียวกับ "วางแผน" จอสัมผัสยังสูง 44px ตามเดิม
- ในงานที่มีคำตอบแล้ว ช่องพิมพ์กว้างเท่าคอลัมน์คำตอบ 720px บนจอกว้าง แทนที่จะยาวเต็มหน้า
- โหมดมืดเคยทับเส้นขอบช่องพิมพ์จนไม่รู้ว่ากำลังพิมพ์อยู่ และทับเส้นเหลืองของโหมดวางแผน ตอนนี้เห็นทั้งสองอย่างแล้ว
- หน้าอื่น: ช่องค้นหาในหน้า Skill เอกสาร งานเก่า คู่มือ และตั้งค่า สูง 40px เท่าช่องกรอกและตัวเลือกข้างกัน และแสดงโฟกัสที่ขอบกล่องเหมือนกันทุกหน้า แท็บตั้งค่าไม่ขยับเมื่อสลับ โหมดมืดไม่ยกส่วนในหน้าตั้งค่าเป็นแผ่นที่ชิดขอบเนื้อหา ข้อความใต้ชื่อในแถบข้างไม่เกินสองบรรทัด (ดูเต็มที่ tooltip)
- เปลี่ยนเฉพาะ CSS ไม่เปลี่ยนโครงหน้า ข้อความ ลำดับ Tab สิทธิ์ หรือขั้นตอนส่งคำขอ ยังไม่ deploy ขึ้น :10000

## 2026-12-18 · การ์ดนัดในกล่องผู้ช่วยบนมือถือ

- ปุ่ม "ถามวิธีใช้" ในกล่องผู้ช่วยบนมือถือย้ายไปเป็นไอคอนข้างปุ่มตรวจและตั้งค่า เดิมปุ่มลอยอยู่มุมขวาจนเนื้อหาเหลือราวสองในสามของความกว้าง
- สถานที่จาก Google Maps ที่ซ้ำชื่อในที่อยู่แสดงชื่อสถานที่ครั้งเดียว
- นัดที่กำลังประชุมไม่แนะนำให้ตอบคำเชิญหรือขอวาระก่อนแล้ว เสนอให้จดข้อสรุป ผู้รับผิดชอบ และกำหนดส่งแทน ป้าย "ยังไม่ได้ตอบรับ" ซ่อนเมื่อเริ่มประชุมแล้ว
- สรุปนัดในการ์ดไม่พูดซ้ำคำแนะนำใต้ชื่อนัด ไม่แสดงหัวข้อ "จากคำเชิญ" เมื่อไม่มีวาระ และตัดหมายเหตุเครื่องหมายถูก
- ทดสอบใน `test/e2e/assistant-meeting-mobile.spec.ts` ยังไม่ deploy :10000

## 2026-12-18 · AI Note แบบ A และปุ่มผู้ช่วยบนมือถือ

- แถบมือถือของ Cloud Workspace รวมกล่องแจ้งเตือนกับมาสคอตและทางเข้าคู่มือ เหลือแชต, AI Note, เบิกจ่าย และผู้ช่วย ย้ายตัวเลือกแชตไว้ในเมนูเพิ่มเติม
- จดข้อความ อัดเสียงหรือเลือกไฟล์เสียง อ่าน JPEG/PNG และ PDF ด้วย OCR ภายใน หรืออ่านคำบรรยายสาธารณะจาก YouTube ผู้ใช้แก้ต้นฉบับก่อนกดสรุปประชุม อ่านสอบ หรือร่างอีเมล และแก้งาน ผู้รับผิดชอบ วันส่งกับสถานะในเช็กลิสต์ได้
- เก็บโน้ตแยกบัญชีนอกพื้นที่ทำงาน ตรวจรุ่นก่อนเขียนทับ ลบเสียงหลังถอด ตรวจความเป็นส่วนตัวและโควตาก่อนสรุป ไม่มีการส่งอีเมลหรือมอบหมายงานอัตโนมัติ
- ทดสอบการแก้พร้อมกัน การแยกบัญชี ไมค์สังเคราะห์ในเบราว์เซอร์ และแผงโน้ตเมื่อเปิดคีย์บอร์ดบนมือถือ ทดสอบบริการเสียงจริงด้วยบทสนทนาสังเคราะห์ไทย–อังกฤษสองเสียงและอ่าน PDF ข้อความสองหน้าด้วยบริการ OCR ในเครื่อง คำทับศัพท์และคำฟุ่มเฟือยที่ถอดผิดอาจยังหลงเหลืออยู่ ดูวิธีติดตั้งโมเดลเสริมที่ [เอกสารระบบเสียง](meeting-audio.md) การแยกผู้พูดปิดไว้จนกว่าจะติดตั้งโมเดลและเปิดใช้งาน
- รอตรวจคุณภาพเสียงไทยปนอังกฤษและลายมือกับตัวอย่างที่อนุญาต รวมถึงการอ่านคำบรรยายผ่านเครือข่ายจริงก่อนเปิดใช้จริง ไม่มีการเปลี่ยน production ในงานนี้

## 2026-12-17 · แก้ช่องพิมพ์แชตมือถือไม่เลื่อนขึ้นตามคีย์บอร์ด (iOS PWA / Safari / Android)

- **ตรวจจับคีย์บอร์ดบน PWA (`web/src/keyboard-viewport.ts`, `web/src/App.tsx`, `web/index.html`):** แยก `computeKeyboardViewport` ที่จดจำ baseline height ก่อนโฟกัส (ทำให้ตรวจจับได้แม้บน iOS Standalone PWA หรือ `interactive-widget=resizes-content` ที่ `window.innerHeight` หดพร้อม `visualViewport`), เพิ่ม `focusin` + post-focus sync (`80ms`, `300ms`) และเลื่อนบทสนทนาลงล่างอัตโนมัติให้อยู่เหนือช่องพิมพ์
- **เลย์เอาต์บนมือถือ (`web/src/styles.css`, `web/src/touch-layout.css`):** เพิ่ม `min-height: 0` บน `.main-pane`, ปรับระยะ `.composer-area` และซ่อน `.mobile-dock` ชั่วคราวระหว่างเปิดคีย์บอร์ดใน `.chat-stage:focus-within` เพื่อให้ช่องพิมพ์ลอยติดขอบบนคีย์บอร์ดพอดีและกลับมามี dock ทันทีเมื่อปิดคีย์บอร์ด
- **การทดสอบ:** เพิ่ม unit test (`test/keyboard-viewport.test.ts`) และ Playwright E2E มือถือใน `test/e2e/dark-zones-mobile-nav.spec.ts`

## 2026-12-17 · ซ่อน Tool JSON ระหว่าง Streaming และแก้ Error เมื่อเปิดจาก Notification บนมือถือ

- **ซ่อน Tool JSON ระหว่าง Streaming (`web/src/visible-stream.ts`, `web/src/Chat.tsx`, `server/src/tool-format.ts`):** เพิ่ม `visibleStream()` (เทียบเท่า Desktop) กรอง `<think>`, `<tool_use>`/`<tool_call>`, `step-tool`/`claim-update` fence และ bare JSON `{"tool":...}` ออกจากคำตอบสดระหว่างกำลังคิดโดยยังคง code block ปกติไว้ พร้อมอัปเดตสถานะกำลังทำงานให้ตรวจจากข้อความที่ผู้ใช้เห็นจริง และรองรับการ normalize bare JSON alias ใน `normalizeToolTagReply`
- **แก้ `SERVER_ERROR` เมื่อแตะ Push Notification บนมือถือ (`web/sw-template.js`, `web/src/gateway.ts`, `web/src/Chat.tsx`, `web/src/App.tsx`, `web/src/components.tsx`, `packages/harness-core/src/index.ts`):** เปลี่ยน `notificationclick` บนหน้าต่างเดิมให้ส่งข้อความ `step-notification-open` แล้ว `focus()` แทนการสั่ง `client.navigate()` ซ้ำ, fallback เป็น `/index.html` เมื่อ navigate เจอ 5xx, เพิ่ม retry ชั่วคราวใน `fetchGatewaySession` และการ poll ของ `Chat` เมื่อมือถือตื่นจากพื้นหลัง พร้อมข้อความไทยและปุ่มลองใหม่สำหรับ `SERVER_ERROR`
- **การทดสอบ:** เพิ่ม `test/visible-stream.test.ts`, `test/notification-resume.test.ts` และเคส bare JSON ใน `server/test/tool-format.test.ts`

## 2026-12-17 · แก้บั๊กค้นหาเอกสาร STeP ช้าและพัง `TOOL_REQUEST_UNREADABLE`

- **สาเหตุและแนวทางแก้ (`server/src/tool-format.ts`, `server/src/workspace-tools.ts`, `server/src/gateway/search.ts`):** `WORKSPACE_INSTRUCTIONS` เคยระบุ `reference` `args.action=search` ทั้งที่ `TOOL_REGISTRY.reference` ใน Harness ยอมรับ `args.action` เฉพาะ `catalog | outline` ทำให้โมเดลถูกปฏิเสธด้วย `INVALID_TOOL_REQUEST` ซ้ำจนหมดโควตาและตกเป็น `TOOL_REQUEST_UNREADABLE` รวมถึงค้นหาเฉพาะ 4,000 อักขระแรกและไม่อ่าน `args.sections`/`args.offset` ตอนนี้:
  - อัปเดตคำแนะนำเครื่องมือใน `WORKSPACE_INSTRUCTIONS` ให้ตรงสคีมา Harness (`args.query` สำหรับค้นหา, ลบ enum ที่ไม่รองรับใน `browser_control` / `plan_update` / `artifact_save`) และเพิ่มการ normalize คำขอ alias ใน `normalizeToolTagReply` ทั้งบล็อก XML และ `step-tool`
  - ค้นหาเอกสาร `reference` ครบทุก section ตลอดทั้งไฟล์ด้วย `splitSections` คืนบรรทัดที่ตรงคำค้นพร้อมหัวข้อ และรองรับ `args.sections` / `args.offset` ในการอ่านเอกสาร
- **การทดสอบ:** เพิ่ม regression tests ใน `server/test/tool-format.test.ts` (รวม `normalizingToolAdapter` + `ToolLoop` กับไฟล์รายชื่อจำลองเกิน 16,000 ตัวอักษร) และ `server/test/gateway-search-and-routing.test.ts`

## 2026-12-17 · แสดงรูปภาพในแชตทั้งฝั่งส่ง-รับ และ Preview ในเอกสาร

- **Shared Helpers & Image Card (`web/src/chat-images.ts`, `web/src/WorkspaceImageCard.tsx`):** รองรับชื่อไฟล์ภาษาไทยและ Unicode (คงการกัน path traversal, dotfile และสคริปต์), แยกไฟล์ภาพที่แนบในข้อความผู้ใช้ (`ไฟล์แนบ: ...`, `![alt](step-file://...)`) จากข้อความธรรมดาอย่างปลอดภัย, และเพิ่มปุ่ม **"ดูในเอกสาร"** / **"ขยายดู"** (Lightbox) / **"ดาวน์โหลดภาพ"**
- **Chat Send, Receive & Draft (`web/src/Chat.tsx`, `web/src/ChatTranscript.tsx`, `web/src/ChatAnswer.tsx`, `web/src/chat-answer-render.tsx`, `web/src/draft-images.ts`):** แสดง thumbnail ภาพในช่องพิมพ์ก่อนส่ง, ส่งเฉพาะไฟล์ภาพได้โดยไม่ต้องพิมพ์ข้อความเพิ่ม, แสดงภาพที่ผู้ใช้ส่งและภาพที่ AI ตอบกลับในแชต (ทั้ง Workspace หลักและ Workspace ย่อย) รวมถึงแปลง `step-file://` เป็น `step-asset:` เมื่อกดเปิดในร่างผลงาน
- **Documents & Preview (`web/src/FilePreviewPane.tsx`, `web/src/WorkspaceFiles.tsx`, `web/src/Documents.tsx`, `web/src/demo.ts`, `web/src/styles.css`):** เปิดดูภาพจากแชตในแท็บ **เอกสาร** ของแผงผลงานได้ทันที รองรับ fallback จากไฟล์ต้นฉบับและ Lightbox เต็มจอ
- **การทดสอบ:** เพิ่ม `test/chat-images.test.ts` และ `test/e2e/chat-document-images.spec.ts` (Desktop และมือถือ)

## 2026-12-17 · เปลี่ยนโมเดลถอดเสียงและสั่งพิมพ์ด้วยเสียงเป็น Paxa PoopeyASR 50M ONNX (int8)

- **Meeting & Dictation ASR Runner (`server/src/meeting-asr/poopey_runner.py`, `server/src/meeting-asr/poopey.ts`, `server/src/meeting-asr/main.ts`, `server/src/meeting-asr/service.ts`):** เพิ่ม worker สำหรับ **Paxa PoopeyASR 50M ONNX (int8)** (`pythainlp/pythaiasr-paxa-poopeyasr-50m-onnx`, revision `59dc57be3c56be657fcafa72cbf0951a9038e3cb`, ตรึงขนาดและ SHA-256 ทุกไฟล์ ~55 MB) รันบน `/opt/visai-venv` เดิม (`onnxruntime`, `numpy`, `soundfile`, `soxr`) โดยตั้ง `paxa-poopeyasr-50m-int8` เป็นค่าเริ่มต้นของ `STEP_ASR_MODEL` และรายงานชื่อโมเดลใน `GET /health` ทั้งยังคงสลับกลับเป็น `visai-openspeech-beam4` หรือ `typhoon-asr-realtime` ได้ทันที
- **Deploy & Notices (`deploy/thai-asr/compose.yml`, `deploy/thai-asr/Dockerfile`, `docs/meeting-audio.md`, `docs/third-party-notices/paxa-poopeyasr.md`):** อัปเดตค่าเริ่มต้นและการให้เครดิต/สัญญาอนุญาต
- **การทดสอบ:** เพิ่ม `server/test/poopey.test.ts` ตรวจความถูกต้องของรายการ SHA-256 รุ่น `int8`, `verifyPoopey`, endpoint `GET /health` ที่คืน `model`, และการตรวจสอบ syntax ของ `poopey_runner.py`

## 2026-12-17 · สร้างภาพด้วย OpenRouter (Google Nano Banana 3 · ZDR) ทั้งในสื่อภายในและในแชต

- **Gateway Image API (`server/src/gateway/http.ts`, `server/src/gateway/main.ts`, `server/src/image-magic.ts`):** เพิ่ม `GET /api/images/models` และ `POST /api/images/generate` เชื่อมกับ STeP AI Gateway (`/v1/images` + OpenRouter Zero Data Retention), ตรวจ Privacy Gate ก่อนส่ง Prompt, ตรวจ magic bytes (`PNG/JPEG/WEBP`), จำกัด concurrency และบันทึกไฟล์ลง Workspace ของผู้เรียกโดยแยกสิทธิ์ตามเจ้าของ
- **Chat Tool (`server/src/workspace-tools.ts`, `server/src/engine.ts`, `server/src/workspace/runtime-main.ts`):** เพิ่มเครื่องมือ `image_generate` (จำกัด 3 ภาพต่อรอบ, สแกน PII, ตรวจ magic bytes, บันทึกแบบ atomic `wx` ลง Workspace) และส่งคืนลิงก์ `step-file://...`
- **Media Studio & Chat UI (`web/src/MediaStudio.tsx`, `web/src/WorkspaceImageCard.tsx`, `web/src/chat-answer-render.tsx`):** เพิ่มตัวเลือกโมเดล โควตา ปุ่ม **"สร้างภาพด้วย AI"** และดาวน์โหลดภาพในหน้าสื่อภายใน รวมถึงการ์ดแสดงภาพและดาวน์โหลดภายในคำตอบแชต
- **การทดสอบ:** เพิ่ม `server/test/gateway-images.test.ts`, เคส `image_generate` ใน `server/test/workspace-tools-parity.test.ts` และ Playwright E2E (`test/e2e/image-generation.spec.ts`)

## 2026-12-17 · ตัวช่วยตั้งค่าเริ่มต้น 4 ขั้นตอนสำหรับผู้ใช้งานครั้งแรก (Setup Wizard)

- **Onboarding API (`server/src/gateway/onboarding.ts`, `server/src/gateway/http.ts`):** เพิ่มสถานะ `setup` แยกจาก `tour` ใน `onboarding.json` ต่อบัญชี พร้อม `GET/PUT /api/onboarding/setup` แบบ monotonic และตรวจสอบ schema เข้มงวด
- **Setup Wizard UI (`web/src/SetupWizard.tsx`, `web/src/setup-wizard.css`, `web/src/App.tsx`, `web/src/SettingsView.tsx`):** เปิดอัตโนมัติในแชตครั้งแรกสำหรับผู้ใช้ใหม่ พาตั้งค่าครบ 4 ขั้นตอน (ยินดีต้อนรับและความเป็นส่วนตัว → ชื่อ/ทีม/รูปแทนตัว → ชื่อผู้ช่วย/สไตล์/สำเนียง → ธีมและการแจ้งเตือนมือถือ) พร้อมตัวเลือกเปิดดูทัวร์แนะนำปุ่มต่อ หรือเปิดซ้ำได้ตลอดในหน้า ตั้งค่า › บัญชีและองค์กร
- **การทดสอบ:** เพิ่ม unit test ใน `server/test/gateway-onboarding.test.ts` และ E2E (`test/e2e/setup-wizard.spec.ts`) ทั้ง Desktop และมือถือ พร้อมตรวจ Axe accessibility

## 2026-12-16 · ส่งต่อ `browserToken` จาก `createEngine` ไปยัง Chromium sidecar จริง

- **สาเหตุและแนวทางแก้ (`server/src/engine.ts`):** `runtime-main.ts` ส่ง `browserToken: () => grant?.browserToken` เข้ามาใน `createEngine({ workspaceTools })` แล้ว แต่ `EngineOptions['workspaceTools']` และตอนเรียก `workspaceToolsHost(...)` ใน `engine.ts` ตกหล่น `browserToken` ทำให้ `browser` / `browser_control` เรียก `http://127.0.0.1:8895/render` แบบไม่มี Bearer token จนโดน `401 UNAUTHENTICATED` แล้ว fallback เป็น HTTP ธรรมดา ตอนนี้รับและส่งต่อ `workspaceTools.browserToken` ครบแล้ว
- **การทดสอบ:** เพิ่ม regression test ใน `server/test/workspace-tools-parity.test.ts` ทดสอบร่วมกับ `createBrowserServer({ authToken })` เพื่อยืนยันว่า `browser` และ `browser_control` ส่ง `Bearer` token ผ่านจริงและได้ `renderedBy: 'chromium'` โดยไม่ตกไป fallback HTTP

## 2026-12-16 · แก้แถบสี่เหลี่ยมเต็มความกว้างหลังข้อความคำถามในธีมมืด

- **สาเหตุและแนวทางแก้ (`web/src/zones-dark.css`):** Selector สำหรับธีมมืด (`[data-theme='dark']` และ `@media (prefers-color-scheme: dark)` `[data-theme='system']`) เคยใส่ `background: #181c25` และ `border` บน `.message.user` (กรอบนอกกว้าง `86%`) แทน `.message.user .message-body` (`width: fit-content`) จึงเกิดแถบยาวด้านหลังกล่องคำถาม ตอนนี้ย้ายสไตล์ไปที่ `.message.user .message-body` ทั้งสองจุดแล้ว
- **การทดสอบ:** เพิ่ม regression check ใน `test/e2e/dark-zones-mobile-nav.spec.ts` เพื่อตรวจว่า `.message.user` ไม่มีพื้นหลัง/เส้นขอบภายนอก และ `.message.user .message-body` แสดงเป็นกล่องข้อความกระชับชิดขวาทั้ง Desktop และมือถือ

## 2026-12-16 · ระบบ Cache สลับหน้าเร็วแบบปลอดภัยใน RAM (ChatViewCache + SWR + Prefetch)

- **App-scoped `ChatViewCache` (`web/src/ram-cache.ts`, `web/src/App.tsx`, `web/src/Chat.tsx`):** แคชผล `session.read` (สูงสุด 25 งานล่าสุด), ข้อความที่พิมพ์ค้าง (`unsent`), และตำแหน่ง scroll (`scrollTop`) ไว้ใน JS heap ระดับ `App` โดยยัง unmount `<Chat>` เมื่อสลับไปหน้าอื่น (ไม่มี hidden DOM กวนโฟกัส/test) พอกลับมาหน้าแชตจะ hydrate ข้อความและสถานะบน Frame 0 ทันทีแล้วรีเฟรชข้อมูลล่าสุดจาก Server เบื้องหลัง (SWR) และล้างแคชทั้งหมดทันทีเมื่อออกจากระบบ เปลี่ยน workspace/tenant หรือพบ `401`
- **Request Coalescing & RAM Read Cache (`web/src/gateway.ts`):** รวมคำขออ่านที่ซ้ำซ้อนขณะกำลังโหลด (`InFlightMap`) สำหรับ `session.read`, `learning.list`, `schedule.list`, `knowledge.list`, `google.state` และแคช `cloud.aiSources` / `feedback.state` อายุสั้น โดยไม่เขียนข้อมูลส่วนตัวลง `localStorage`/`sessionStorage`/Service Worker
- **Idle & Hover Chunk Prefetch (`web/src/page-loaders.ts`, `web/src/Sidebar.tsx`):** พรีโหลด JS chunks ของหน้าหลักช่วง idle (`requestIdleCallback`, ข้ามเมื่อ `saveData`) และเมื่อชี้/โฟกัสเมนูแถบข้าง
- **การทดสอบ:** เพิ่ม unit test (`test/ram-cache.test.ts`) และ Playwright E2E (`test/e2e/fast-navigation-cache.spec.ts`)

## 2026-12-16 · แก้ปัญหาการเลื่อนบนมือถือและหน้าจอค้างครึ่งจอบน iOS

- **สาเหตุ 1 — Sidebar บนมือถือเลื่อนลงไม่ได้ (`web/src/touch-layout.css`):** `.sidebar` มี scroll ซ้อนกับ `.sessions`, ใช้ `100dvh` เกินขอบ iOS PWA, และคง `transform: translateX(0)` ที่ทำให้ iOS WebKit ล็อกการเลื่อนบน `position: fixed` ตอนนี้เปลี่ยน `.shell` และ `.sidebar` บนมือถือเป็น `top: 0; bottom: 0; height: auto`, ยุบรวมการเลื่อนใน `.sidebar` ชุดเดียว (`touch-action: pan-y`, `-webkit-overflow-scrolling: touch`, `overscroll-behavior: contain`, `.sidebar .sessions { flex: 1 0 auto; overflow: visible }`) และตั้ง `.sidebar.mobile-open { transform: none }`
- **สาเหตุ 2 — หน้าจอหดค้างครึ่งจอบน iOS หลังปิดคีย์บอร์ด (`web/src/App.tsx`):** `visualViewport` เคยตั้ง `--keyboard-height` / `data-keyboard="open"` ค้างไว้เมื่อไม่มี `resize` ตามมาหลังปิดคีย์บอร์ด ตอนนี้ตรวจโฟกัสของช่องกรอกข้อความร่วมกับ `focusout`, `window.resize`, `pageshow` และ `visibilitychange` เพื่อคืนค่าขนาดหน้าจอเต็มทันที
- **สาเหตุ 3 — Flex scroll บน WebKit (`web/src/styles.css`):** เพิ่ม `min-height: 0` ให้ `.conversation-col` และ `.conversation` พร้อม `touch-action: pan-y`, `overscroll-behavior-y: contain` และ `-webkit-overflow-scrolling: touch` บน `.page`, `.conversation`, `.chat-stage.home`
- **การทดสอบ:** เพิ่ม regression test ใน `test/e2e/mobile-scroll-and-viewport.spec.ts` ครอบคลุมการเลื่อน Sidebar จนถึงส่วนโปรไฟล์/การตั้งค่าและการคืนขนาดหน้าจอหลังปิดคีย์บอร์ด

## 2026-12-15 · แก้บุคลิกผู้ช่วยและเพิ่มระบบเรียนรู้แบบมีผู้ควบคุมบน Webapp

- แก้ปัญหาตั้งค่าบุคลิกผู้ช่วยแล้วไม่คงอยู่/ไม่เปลี่ยนวิธีตอบจริง:
  - `web/src/ProfileSettings.tsx`: ซิงก์ state จากโปรไฟล์ล่าสุดเมื่อรีเฟรชโดยไม่ทับค่าที่กำลังพิมพ์ พร้อมแสดงสรุปบุคลิกที่ใช้งานจริง
  - `server/src/workspace/persona.ts` + `server/src/workspace/runtime-main.ts`: เพิ่ม `buildRuntimePersonaSection` และแทรก `<assistant_persona>` ที่ท้ายบริบทของแต่ละคำขอ (หลัง `<skill_instructions>`) เพื่อให้ชื่อผู้ช่วย ชื่อเรียก สไตล์ คมคาย/ชวนคิด ภาษา และสำเนียงภาษาเหนือมีผลจริงในแชต โดยยังคงมาตรฐานภาษาไทยทางการสำหรับเอกสารและไม่ละเมิดข้อเท็จจริง/สิทธิ์/การอนุมัติองค์กร
  - `web/src/Chat.tsx`: ปรับคำทักทายหน้าเริ่มงานตามภาษาแชต สำเนียงภาษาเหนือ และชื่อผู้ช่วย
- เพิ่มระบบเรียนรู้แบบมีผู้ควบคุม (`LearningStore` ใน `server/src/gateway/learning.ts`, `/api/learning` ใน `server/src/gateway/http.ts`, `LearningPanel.tsx`, และแท็บ `การเรียนรู้ของผู้ช่วย` ใน `web/src/Memories.tsx`):
  - ข้อเสนอจากการแก้ไขในแชต (`extractLearningCandidate`) จะค้างสถานะ `pending` เสมอ ไม่เปิดใช้เองจนกว่าผู้ใช้จะอนุมัติ
  - คัดกรองรหัสผ่าน/API key, ข้อมูลส่วนบุคคล (PII), และคำสั่งข้ามสิทธิ์/การอนุมัติ (`LEARNING_POLICY_BLOCKED`) พร้อมบันทึกประวัติเวอร์ชันและย้อนกลับได้ (rollback)
- ทดสอบ unit/integration (`persona-and-learning.test.ts`), `npm run check`, `npm run build` และ Playwright E2E บน Chromium ทั้ง Desktop และมือถือแล้ว; ยังไม่ได้ merge หรือ deploy :10000

## 2026-12-15 · ค้นหารายชื่อ เอกสาร ไฟล์ และ Hybrid Skill Routing บน Webapp

- เปิด `hybridSkillSelection` ใน `serverPolicy({ workspaceTools: true })` (`server/src/engine.ts`) เพื่อใช้ Hybrid Skill Routing แบบเดียวกับ Desktop บน Cloud Workspace runtime
- เพิ่ม `SearchService` (`server/src/gateway/search.ts`) และ endpoint `GET /api/search` (`server/src/gateway/http.ts`) พร้อมแคช 30 วินาทีและการตัดคำภาษาไทย (`Intl.Segmenter`) ค้นหาได้ทั้งทำเนียบ 22 ทีมของ STeP (จาก `teams.md`), สมาชิกที่ลงทะเบียน (เฉพาะชื่อและทีม), เอกสารองค์กรที่ลงทะเบียนแล้ว, ไฟล์เฉพาะ Workspace ของผู้เรียก, และ Skills โดยคัดกรองเอกสาร `unregistered` และแยกสิทธิ์ข้ามผู้ใช้โดยสมบูรณ์
- เพิ่ม `action: 'search'` ในเครื่องมือ `reference` (`server/src/workspace-tools.ts`) เพื่อให้ AI ค้นหาทีมและเอกสารองค์กรได้เร็วขึ้นโดยไม่เปิดอ่านเอกสารจำกัดสิทธิ์
- อัปเกรด Command Palette (`web/src/CommandPalette.tsx`, `web/src/App.tsx`, `web/src/gateway.ts`, `web/src/styles.css`) ให้ค้นหาจาก Gateway แบบ debounce 120ms พร้อมแท็บกรองหมวด (`ทั้งหมด`, `รายชื่อ/ทีม`, `เอกสาร`, `ไฟล์`, `Skill`, `งาน`), snippet ตัวอย่าง, และเปิดอ่านเอกสารองค์กรหรือถามต่อในแชตได้ทันที
- ทดสอบ unit/integration (`gateway-search-and-routing.test.ts`, `workspace-engine.test.ts`), `npm run check`, `npm run build` และ Playwright E2E บน Chromium ทั้งจอ Desktop และมือถือแล้ว; ยังไม่ได้ merge หรือ deploy :10000

## 2026-12-15 · การแจ้งเตือนบนมือถือ (PWA Web Push) แบบไม่ส่งเนื้อหาลับ

- เพิ่ม `PushService` (`server/src/gateway/push.ts`) เข้ารหัส RFC 8291 (`aes128gcm`) + VAPID ES256 ด้วย Node `node:crypto` โดยไม่เพิ่ม dependency ภายนอก เก็บ subscription แยกต่อผู้ใช้ใน `push-subscriptions.json` (`0600`) และตรวจ SSRF ของปลายทาง Push (บังคับ `https://` และปฏิเสธ loopback/private IP/metadata)
- ข้อความแจ้งเตือนใช้รูปแบบตายตัวแบบไม่ส่งเนื้อหาแชต ชื่อเอกสาร หรือ PII ออกผ่าน Push relay ภายนอก พร้อมต่อเข้ากับ `RunService` (งานเสร็จ / รอการยืนยัน) และ `ActiveAssistant` (รายการเร่งด่วน)
- เพิ่ม handler `push` และ `notificationclick` ใน `web/sw-template.js` และเพิ่มแผงตั้งค่า **การแจ้งเตือนบนมือถือและเบราว์เซอร์** (`web/src/PushSettings.tsx`) ใน ตั้งค่า › บัญชีและองค์กร พร้อมคำแนะนำ "เพิ่มไปยังหน้าจอโฮม" สำหรับ iPhone/iPad
- ทดสอบแล้วด้วย `server/test/gateway-push.test.ts`, `test/pwa.test.ts` และ `test/e2e/push-settings.spec.ts` ยังไม่ได้ทดลองบน Safari/Chrome บนมือถือจริงและยังไม่ deploy `:10000`

## 2026-12-15 · โหมดวางแผน (Plan Mode) ใน Webapp

- เพิ่มปุ่มสลับ **วางแผน** ในกล่องพิมพ์ (`web/src/Chat.tsx`, รองรับทั้ง Desktop/Mobile และคำสั่ง `/plan`) เพื่อส่ง `workflow: 'plan'` ไปยัง Gateway และ Workspace runtime (`server/src/workspace/contract.ts`, `runs.ts`, `runtime-main.ts`, `workspace-tools.ts`)
- เมื่อรันในโหมดวางแผน ระบบจะบันทึกร่างแผนงาน (`approvedAt` ว่าง) โดยไม่บล็อกที่ `ask_user` และไม่ลงมือทำทันที พร้อมคงการป้องกันไม่ให้เรียก write tools (`googleWrite`) ในขั้นวางแผน
- ปรับปรุง `WorkPlanChecklist.tsx` ให้แสดงสถานะ **รอตรวจและอนุมัติแผน**, เพิ่ม/แก้หมายเหตุรายข้อ (`PATCH .../plan/tasks/:idx`, ตรวจผ่าน privacy gate), ขอปรับแผนตามหมายเหตุ หรือกด **อนุมัติและเริ่มทำตามแผน** (`POST .../plan/approve` + `continuePlan`)
- เพิ่มการทดสอบใน `server/test/web-plan.test.ts` และ `test/e2e/plan-mode.spec.ts` (Desktop & Mobile) ยังไม่ได้ merge หรือ deploy ขึ้น `:10000`

## 2026-12-15 · ธีมมืดแยก Zone แบบ Antigravity และปุ่มย้อนกลับ/ไปข้างหน้าบนมือถือ

- ปรับพื้นหลังโหมดมืด (`web/src/zones-dark.css`) ให้เป็นโทนดำเข้มแบบ Antigravity พร้อมแยก 5 Zone ชัดเจน (แถบบน/แถบสถานะ `#090a0d`, แถบงานซ้าย `#0d0f13`, พื้นที่สนทนาหลัก `#111318`, แผงร่าง/เครื่องมือขวา `#0e1015`, กล่องพิมพ์/การ์ด `#171a22` พร้อมเส้นขอบแยก) โดยไม่แก้ `web/src/theme.css` เพื่อให้ผ่านการเทียบธีมกับ Desktop
- เพิ่มปุ่ม **ย้อนกลับ / ไปข้างหน้า** (`web/src/nav-history.ts`, `TitleBar.tsx`, `mobile-chat.css`) ในแถบบนสำหรับมือถือ รองรับการสลับระหว่างหน้าและบทสนทนาที่เปิดไว้ พร้อม unit test (`test/nav-history.test.ts`) และภาพหน้าจอตรวจรับทั้งจอใหญ่และมือถือ
- ยังไม่ได้ merge หรือ deploy ขึ้น `:10000` (รอเจ้าของตรวจรับ)

## 2026-12-15 · แก้เครื่องมือเปิดเว็บ/ค้นเว็บใน Cloud Workspace (`TOOL_FAILED` และ `PRIVACY_REVIEW_REQUIRED`)

- **สาเหตุ 1 (`server/src/workspace/process-driver.ts`):** `isolatedRuntimeArgs(..., { shareNet: true })` แชร์ network namespace แล้วแต่ไม่ได้ mount `/etc/resolv.conf`, `/etc/hosts`, `/etc/nsswitch.conf` และ `/etc/ssl/certs` เข้าไปใน Bubblewrap sandbox ทำให้ `web_fetch` (และ `browser` fallback / `webEvidence`) ใน runtime ล้มเหลวทันทีด้วย `EAI_AGAIN` (`TOOL_FAILED`) ตอนนี้เพิ่ม read-only bind เฉพาะไฟล์เครือข่ายที่มีอยู่จริงเมื่อ `shareNet: true` เท่านั้น
- **สาเหตุ 2 (`server/src/workspace-tools.ts`):** ผลลัพธ์จากเว็บสาธารณะ (`browser`, `web_extract`, `web_fetch`, `web_search`) ที่มีลิงก์พารามิเตอร์อย่าง `?sig=`, `?code=`, `?token=`, `?key=` (เช่น `google.com/setprefs?sig=...`) ถูกตัวตรวจความเป็นส่วนตัวจัดเป็น `credential` (`block-external`) ทำให้โยน `PRIVACY_REVIEW_REQUIRED` ก่อนส่งเข้าโมเดล ตอนนี้ตัด query parameters ที่อ่อนไหวออกจากลิงก์ในผลลัพธ์เว็บสาธารณะและอนุญาตข้อความที่ redact เรียบร้อยแล้วโดยยังตรวจ rescan fail-closed ส่วนคำขอค้นหา/URL ขาออก (`web_search`, `authorize`, `clickText`) และไฟล์ส่วนตัวใน Workspace ยังเข้มงวดเท่าเดิมทุกประการ
- **การตรวจรับ:** เพิ่ม regression tests ใน `server/test/security-runtime-sessions-dos.test.ts` และ `server/test/workspace-tools-parity.test.ts` ทดสอบผ่านครบทุกชุด รวมถึง `check-types`, `check-server-types`, `check:engine-pin` และ `prettier --check` (ยังไม่ได้ deploy `:10000`)

## 2026-12-15 · Proactive Assistant Phase 3 (Draft Companion Hints, Follow-through Tracker & Closed-Loop Mute Rules)

- **Draft Companion (`web/src/draft-hints.ts`, `web/src/DraftHintBar.tsx`, `web/src/Chat.tsx`):** เพิ่มแถบคำแนะนำเงียบ ๆ 1 บรรทัดเหนือพื้นที่ร่างเอกสารแบบ local/zero-API-call ตรวจจุดรอเติมข้อมูล (`[ระบุ...]` / `TBD` / `____`), ความครบถ้วนของร่าง TOR (เกณฑ์การพิจารณา, ระยะเวลาส่งมอบ, งวดงาน/ตรวจรับ), เตือนลง Log Book ของ GA สำหรับหนังสือออก STeP, เชื่อมโยงหัวข้อร่างกับนัด/อีเมลวันนี้ (ห่อด้วย `<untrusted_external_data>`), และเสนอตรวจทานร่างยาว พร้อมปุ่มเติมคำขอลงช่องแชตโดยไม่ส่งอัตโนมัติ และเคารพช่วงเวลางดรบกวน
- **Cross-Run Waiting-For Follow-up Tracker (`active-assistant.ts`, `http.ts`, `ActiveAssistant.tsx`):** เพิ่ม `POST /api/assistant/followups` และ `POST /api/assistant/followups/:id/resolve` ติดตามงานที่รอคำตอบจากผู้อื่น (24/48/72 ชม. หรือ 1 คลิกจากการ์ดในกล่องงาน) ใช้ได้แม้ไม่เชื่อม Google เมื่อครบกำหนดจะขึ้นการ์ด `followup-due` (`พร้อมตรวจ`, `autoSubmit: false`) พร้อมปุ่มร่างข้อความติดตามและปุ่มปิดงานติดตามแล้ว
- **Closed-Loop Mute Rules (`POST /api/assistant/mutes`, `DELETE /api/assistant/mutes/:id`):** เพิ่มปุ่ม `งดเตือนผู้ส่งนี้` บนการ์ดอีเมล และหน้าจัดการ **กฎการงดเตือน** ในแท็บงานอัตโนมัติให้ดูและกด **เลิกซ่อน** ได้ทุกเมื่อ (แยกสิทธิ์รายคน, audit แบบไม่เก็บเนื้อหา, whitelist Desktop Bearer โดยบังคับตรวจ origin)
- **การตรวจรับ:** `test/draft-hints.test.ts` + `test/assistant-priorities.test.ts` ผ่าน **15/15**, `server/test/proactive-assistant.test.ts` ผ่าน **4/4**, `check-types` / `check-server-types` / `check:engine-pin` / `build` ผ่าน, Playwright E2E `proactive-assistant.spec.ts` + `cloud-workspace.spec.ts` (Active assistant) ผ่าน **6/6** ทั้ง Desktop และ Mobile พร้อมตรวจภาพหน้าจอจริง ยังไม่ได้ทดสอบกับบัญชี Google จริงและยังไม่ได้ deploy

## 2026-12-15 · Proactive Assistant Phase 1 + Phase 2 Hero Flow (Meeting Auto-Prep Pack)

- **Phase 1 (Smart Triggers, Internal Workspace Events & Anti-Fatigue):** ปรับ `ActiveAssistant` (`server/src/gateway/active-assistant.ts`) จากตรวจวันละครั้ง 08:30 น. เป็นอัปเดตระหว่างวันทุก 30 นาทีและเร่งตรวจก่อนประชุม 60 นาที โดยเคารพ **ช่วงเวลางดรบกวน (Quiet Hours)** ค่าเริ่มต้น 18:00–08:00 น. เพิ่ม hook ภายในจาก `MeetingAudioService` (`meeting-transcript`) และ `ReceiptService` (`receipt-review` เฉพาะกรณีข้อมูลไม่ครบ/ไม่แน่ชัด) โดยเก็บเฉพาะ metadata และชื่อช่อง ไม่เก็บเนื้อหาถอดเสียงหรือข้อความ OCR/รูปใบเสร็จ ใช้ได้แม้ไม่ได้เชื่อม Google พร้อมปุ่ม **เลื่อนเตือน (Snooze)** (`POST /api/assistant/suggestions/:id/snooze`: 15 นาที / 1 ชม. / พรุ่งนี้) และตั้งค่า Quiet Hours ในหน้างานอัตโนมัติ
- **Phase 2 Hero Flow (Background Read-Only Meeting Auto-Prep Pack):** เพิ่ม automation แบบ opt-in (`meeting-auto-prep`, ค่าเริ่มต้นปิด) อ่านคำเชิญล่วงหน้า 30–60 นาทีแบบอ่านอย่างเดียว เก็บเฉพาะ excerpt ที่ sanitize แล้ว (ไม่เก็บ `original`, URL, passcode หรืออีเมลผู้จัด) เชื่อมโยงกับอีเมลสำคัญ งานใน Google Tasks และชื่อไฟล์ใน Workspace ที่เกี่ยวข้อง สร้างการ์ด **เตรียมไว้พร้อมตรวจ** พร้อมเช็กลิสต์และปุ่มร่างคำขอในแชตแบบ `<untrusted_external_data>` (`autoSubmit: false`) และหมดอายุอัตโนมัติเมื่อการประชุมจบ
- **การตรวจรับ:** ทดสอบข้อมูลสังเคราะห์ `server/test/proactive-assistant.test.ts` ผ่าน 3/3, `server/test/gateway-google.test.ts` ผ่าน 13/14 (1 ข้อเป็น `0o600` บน Windows NTFS), `test/assistant-priorities.test.ts` ผ่าน 9/9, `check-types` / `check-server-types` / `check:engine-pin` / `build` ผ่าน, Playwright E2E `proactive-assistant.spec.ts` + `cloud-workspace.spec.ts` (Active assistant) ผ่าน 4/4 ทั้ง Desktop และ Mobile ยังไม่ได้ทดสอบกับบัญชี Google จริง ยังไม่ได้ซิงก์ UI ฝั่ง STeP Desktop และยังไม่ได้ deploy

## 2026-12-15 · ผู้ช่วยอ่านคำเชิญจากปฏิทินเมื่อนัดไม่มีคำอธิบายหรือมีการแก้ไขหลังสแกน

- แก้ `ActiveAssistant.meeting()` (`server/src/gateway/active-assistant.ts`) ให้ `description` และ `location` เป็น `.optional()` ตามกฎ Zod 4 (เดิม Google Calendar API ไม่ส่งฟิลด์ที่ว่างมา ทำให้ `safeParse` ตกและขึ้น "อ่านคำเชิญไม่ได้ โปรดตรวจสิทธิ์ปฏิทิน" แทบทุกนัด) ผ่อนปรนการเปรียบเทียบชื่อ/เวลาที่ผู้จัดแก้ไขหลังรอบ 08:30 น. โดยยังตรวจสิทธิ์ บัญชี และ `meetingIds` ทั้งก่อน–หลังดึงข้อมูล พร้อมบันทึก audit `assistant.meeting` เฉพาะรหัสผลเมื่อไม่สำเร็จโดยไม่เก็บเนื้อหานัด
- แก้ `GoogleService.readMeeting()` (`server/src/gateway/google.ts`) ให้รองรับรหัสนัดภายนอกที่มี `.`, `@`, `:`, `=`, `+` และเข้ารหัสด้วย `encodeURIComponent` โดยยังคงกัน path traversal และรักษาขอบเขต `calendars/primary/events/<id>`
- แก้ `Meeting` (`web/src/home-intro.tsx`, `web/src/staff-assistant.css`) แยกข้อความตามรหัสผิดพลาดจริง (สิทธิ์ปฏิทิน vs นัดเปลี่ยน/จบแล้ว vs เชื่อมต่อชั่วคราว) ล้าง promise ที่ล้มเหลว และเพิ่มปุ่ม "ลองอ่านอีกครั้ง"
- เพิ่ม unit test ใน `server/test/gateway-google.test.ts` และ E2E ใน `test/e2e/cloud-workspace.spec.ts` ทดสอบด้วยข้อมูลสังเคราะห์ทั้งเดสก์ท็อปและมือถือ ยังพบข้อจำกัดเดิมของการทดสอบสิทธิ์ POSIX 0700 บน Windows และการ deploy จริงบน `ik-node-01` (ต้อง restart `step-gateway.service` และ build เว็บใหม่) แยกต่างหากและรอเจ้าของอนุมัติ

## 2026-12-14 · ท่าทางมาสคอตในแอป

- นำท่าทางฝั่งขวาของต้นแบบมาใช้ใน SVG ของแอป ทักทาย มองจุดสามจุด อ่านงาน กระโดดพร้อมดาว เตือน และรอคำสั่ง แตะเพื่อทักทายได้แม้พักการตรวจ ปฏิทินใช้เฉพาะสรุปเดิมที่ได้รับอนุญาต โหมดลดการเคลื่อนไหวใช้ภาพนิ่ง
- ทดสอบด้วยข้อมูลสมมติใน Chromium ทั้งจอใหญ่และมือถือ ยังไม่ได้ทดสอบบนโทรศัพท์จริงหรือ deploy การทดสอบสิทธิ์โฟลเดอร์สำรองข้อมูลบน Windows ยังได้ 0666 แทน 0700

## 2026-12-14 · จังหวะผู้ช่วย

- ปรับจังหวะหายใจ กะพริบตา และการขยับหูตามลำตัว ผู้ช่วยย่อตัวก่อนกระโดดเมื่อทำงานสำเร็จ และใช้ท่านิ่งเมื่อเปิดการลดการเคลื่อนไหว

## 2026-12-14 · สรุปสั้นในกล่องผู้ช่วย

- แสดงเรื่องสำคัญหนึ่งเรื่องก่อน แตะดูรายการอื่น ร่าง และข้อเสนอ แยกข้อมูลการเชื่อมต่อกับปุ่มพักไว้ในงานอัตโนมัติ
- ย่อคำเชิญที่ระบุเวลาไทยชัดเจน แสดงคำขอสั้นจากอีเมลที่เข้าถึงได้ เก็บต้นฉบับไว้ให้เปิดดู นัดทั้งวันไม่เรียกอ่านคำเชิญหรือเสนอเตรียมประชุมเอง ไม่ส่งข้อมูลเพิ่มไปที่ AI
- ทดสอบข้อมูลสมมติบน Chromium จอใหญ่และมือถือ ข้อจำกัดสิทธิ์โฟลเดอร์สำรองข้อมูลบน Windows ยังคงเดิม ยังไม่ได้ deploy หรือทดสอบกับบัญชีจริง

## 2026-12-14 · มือถือ: ผู้ช่วยเบิกจ่ายอยู่ในแถบล่าง

- เจ้าของใช้ตรวจใบเสร็จบ่อยบนมือถือ จึงย้ายปุ่ม "ผู้ช่วยเบิกจ่าย" (ไอคอนใบเสร็จ) มาไว้ในแถบใต้กล่องพิมพ์ (`.mobile-dock` ใน `web/src/Chat.tsx`) ถัดจากตัวช่วยเริ่มงาน แสดงทั้งหน้าเริ่มงานและในแชต แตะครั้งเดียวเปิดหน้าถ่ายรูปใบเสร็จ
- ไม่ซ้ำ: จอแคบ (เงื่อนไขเดียวกับ `isNarrow`) เมนู ☰ ไม่แสดงผู้ช่วยเบิกจ่ายแล้ว (`Sidebar` prop `docked`) จอกว้างเหมือนเดิม ทัวร์ครั้งแรกบนมือถือชี้ปุ่มในแถบล่างแทนเมนู
- ตรวจที่ 390/360/320 px ทั้งธีมสว่างและมืด แถบยังไม่ล้น ยังไม่ได้ลองบนมือถือจริง ยังไม่ deploy

## 2026-12-13 · งานตั้งเวลา: สถานะ "กำลังทำ" ไม่ค้างหลังรอบเสร็จ

- `server/src/gateway/schedules.ts` บันทึกผลรอบ (`review`) ก่อนลบเครื่องหมายกำลังทำ หน้า "งานตั้งเวลา" ที่โหลดระหว่างนั้นจึงเห็นรอบเสร็จแต่งานยังขึ้นว่ากำลังทำ (CI ของ #197 ล้มที่ `test/gateway-host.test.ts:579` เพราะจังหวะนี้) ตอนนี้ลบเครื่องหมายก่อนบันทึกผล

## 2026-12-13 · เลื่อน harness pin ไป desktop-v0.6.65

- เจ้าของสั่งให้เว็บใช้การแก้แบบเดียวกับ Desktop จึงเลื่อน pin จาก `desktop-v0.6.62` (2206a2f) ไป `desktop-v0.6.65` (757ded0) ได้ Skill 3 ตัวที่เพิ่มแนวทางอ่านเจตนาแบบไทย (Harness #501), ข้อมูลเวียนองค์กร 13 ธ.ค. 2569 (วันหยุด 16 ธ.ค., STeP MIS ทางเข้าใหม่, Log Book ของ GA) และสีงานเสร็จ `--task-done` จาก Desktop
- คัดลอกสไตล์ใหม่ด้วย `scripts/sync-theme.mjs` และ `scripts/sync-chat-styles.mjs`
- `server/test/workspace-engine.test.ts`: คำถาม "วันหยุดราชการปีนี้" ตอนนี้เจอ `hr-service-channels` ที่มีวันหยุด 16 ธ.ค. จึงมีการตรวจคำตอบตามมา การทดสอบตรวจคำสั่ง "cannot look them up now" ในคำขอที่ตอบ ไม่ใช่คำขอสุดท้าย
- Gateway เปลี่ยนต้อง restart `step-gateway` ตอน deploy ยังไม่ deploy :10000

## 2026-12-13 · กล่องผู้ช่วยของฉัน

- เมื่อมีสรุปของวันนี้ จัดลำดับนัด งาน และอีเมลที่อ่านได้ในเครื่อง แสดงหนึ่งเรื่องต่อแหล่งก่อน รายการที่เหลือยังเปิดได้ เวลาใช้ Asia/Bangkok
- เปิดคำเชิญเป็นรายนัดเพื่อดูวาระ สิ่งที่ต้องตัดสินใจ และเช็กลิสต์ชั่วคราว แยกคำแนะนำจากเนื้อหาในคำเชิญ ปุ่มร่างแผนเติมข้อความในแชตให้ผู้ใช้ตรวจ โดยไม่นำเนื้อหาอีเมลหรือคำเชิญไปด้วย
- เทียบชื่องานส่วนตัวในพื้นที่ที่เลือกกับหัวข้อหรือข้อความตัวอย่างของอีเมลที่อ่านได้วันนี้ และความจำส่วนตัวที่ยืนยันแล้วและยังใช้ได้ แสดงที่มาพร้อมปุ่มเปิดงานเดิม เมื่อพักตรวจ Google ยังเรียกคำแนะนำเฉพาะงานและความจำได้เองในกล่องผู้ช่วย
- ทดสอบด้วยบัญชีจำลอง ยังไม่มีการนำขึ้นระบบหรือทดสอบข้อมูลพนักงานจริง

## 2026-12-12 · หัวข้อหน้าเริ่มงานเปลี่ยนตามการใช้งาน (ต่อจาก #192)

- เหมือน Desktop (`harness desktop/electron/greetings.ts`): วันละครั้ง AI ขององค์กรเขียนหัวข้อสั้น 5 แบบจากโปรไฟล์ (ทีม สไตล์ผู้ช่วย) และความจำของพนักงานเอง ทุกครั้งที่เปิดหน้าเริ่มงานจะเห็นแบบถัดไป หัวข้อที่แสดงอยู่ไม่เปลี่ยนกลางคัน ชุดใหม่ขึ้นครั้งถัดไป
- Gateway: `server/src/gateway/greetings.ts` · `GET /api/greeting` · `PUT /api/greeting {on}` · `GET /api/greeting/consent` ใช้คำสั่ง prompt และตัวตรวจผลของ Desktop จาก submodule (ไม่คัดลอกโค้ด) เก็บใน `users/<id>/greeting.json` (0600) เรียก AI ด้วย token ของคนนั้น สูงสุด 3 ครั้งต่อคนต่อวัน ไม่หักโควตางาน audit มีแค่ผล ไม่มีข้อความ `STEP_GREETING=off` ปิดได้
- ความเป็นส่วนตัว: ไม่ส่งอะไรเลยจนกว่าคนนั้นกด "ตกลง" (บรรทัดเดียวใต้หัวข้อ ขึ้นเฉพาะคนที่มีความจำ) ปิดได้ที่ ตั้งค่า › ความเป็นส่วนตัว ปิดแล้วลบหัวข้อที่เขียนไว้ ความจำแต่ละข้อผ่าน privacy gate (ส่งเฉพาะข้อความที่ปิดบังแล้ว ข้อที่ต้องให้คนตรวจถูกตัดออก) ไม่ส่งชื่อหรืออีเมล ผลทุกบรรทัดต้องผ่านตัวตรวจของ Desktop + privacy gate ครบ 5 บรรทัด ไม่งั้นใช้ "เริ่มจากเรื่องไหนดี" เหมือนเดิม
- ต่างจาก Desktop: Desktop ถามทุกครั้งที่ข้อมูลเปลี่ยน (ยกเว้นโหมด pilot) และแสดงข้อความให้ตรวจเมื่อ privacy gate ต้องให้คนดู เว็บถามครั้งเดียวต่อบัญชี และข้ามความจำที่ต้องให้คนดูแทน
- ยังไม่ได้ลองกับ AI จริง (CI ใช้คำตอบจำลอง) ยังไม่ deploy

## 2026-12-13 · หน้าตรวจใบเสร็จแบบ A

- แสดงข้อมูลสำคัญและจุดที่ต้องตรวจเทียบก่อน เปิดต้นฉบับและแก้ข้อมูลได้บนมือถือและจอใหญ่ ข้อมูลที่อ่านได้ทั้งหมดและคำแนะนำยังเปิดดูได้
- การแก้ไขยกเลิกการยืนยันเดิม และผลบันทึกที่กลับมาช้าไม่ยืนยันข้อมูลฉบับใหม่ ใช้ข้อมูลสมมติทดสอบ ยังรอเกณฑ์ที่ฝ่ายการเงินรับรองและการเชื่อมระบบกลาง จึงแสดง REVIEW โดยไม่ตัดสินสิทธิ์เบิกจ่าย
- Windows ยังพบข้อจำกัดเดิมในการทดสอบสิทธิ์โฟลเดอร์สำรองข้อมูลที่ตรวจค่า POSIX 0700 รอผล CI บน Linux ไม่มีการเปลี่ยนระบบสำรองข้อมูลหรือการนำขึ้นใช้งาน

## 2026-12-12 · ไอคอนผลงานบนรายการงานของ :10000 (ต่อจาก #192)

- รายการงานจาก Gateway (`GET /api/workspaces/<id>/conversations`) มี `hasDraft: true` ให้งานที่มีร่างที่บันทึกแล้ว (นับแบบเดียวกับ `draft`: เอกสารแบบมีโครงสร้าง หรือข้อความร่าง ที่ไม่ว่าง) ไม่ส่งตัวร่างมากับรายการ
- runtime เขียน `conversations.json` ใหม่หลังบันทึกร่าง Workspace ที่หยุดอยู่จึงยังแสดงไอคอนได้ และ `readConversationIndex` เก็บ `hasDraft` กับ `claimPacketId` ไว้ด้วย (ก่อนหน้านี้ตัดทิ้ง ทำให้ Workspace ที่หยุดอยู่แสดงแชตเรื่องเบิกจ่ายปนในรายการงาน)
- เว็บ: `Conversation.has_draft` + `hasDraft()` ใน `web/src/drafts.ts` ที่แถบงานใช้แทน `s.draft.trim()` (Supabase/demo ยังอ่านจากตัวร่างเหมือนเดิม)
- ไม่เปลี่ยน harness pin ต้อง deploy Gateway และเว็บพร้อมกัน (เว็บเก่ากับ Gateway ใหม่ หรือกลับกัน ไม่พัง แค่ไม่มีไอคอน) รอเจ้าของตรวจ ยังไม่ deploy

## 2026-12-12 · หน้าเริ่มงานเรียบขึ้น (คู่กับ Harness #513)

- เจ้าของเห็นว่าหน้าแรกรก: mascot 3 ตัว (แถบซ้าย ข้างหัวข้อ และแถบสรุปผู้ช่วยใต้ช่องแชต) และ "รอคุณดำเนินการ 7" ซ้ำกับรายการงานด้านซ้าย (นับงานที่เสร็จแล้วทุกงาน)
- ตอนนี้: หน้าแรกไม่มี mascot (จอกว้างเหลือตัวเดียวที่แถบซ้าย มือถือเหลือตัวเดียวที่ปุ่มถามวิธีใช้ข้างช่องแชต) นัดถัดไปเป็นบรรทัดเดียวใต้หัวข้อ ตัดแถบสรุปผู้ช่วยบนจอกว้าง (เปิดจากแถบซ้ายแทน มือถือคงปุ่มกล่องงาน) "ถามวิธีใช้" อยู่แถบบนทุกหน้าบนจอกว้าง และ "รอคุณดำเนินการ" แสดงเฉพาะงานที่รอข้อมูลจากพนักงาน
- แถบงานตาม Claude Desktop: เครื่องมือย้ายขึ้นด้านบนใต้ "เริ่มงานใหม่" (งานตั้งเวลาอยู่ท้ายกลุ่ม) งานเหลือชื่อแถวเดียว (สถานะอยู่ใน tooltip) ตัดแท็บ "มีผลงาน" เป็นไอคอนเอกสารท้ายชื่องานที่มีร่าง ข้อจำกัด: บน :10000 รายการงานจาก Gateway ยังไม่บอกว่างานไหนมีร่าง (`draft` ว่างเสมอใน gateway.ts) ไอคอนจึงยังไม่ขึ้นจนกว่า Gateway จะส่งข้อมูลนี้ (แท็บ "มีผลงาน" เดิมก็ว่างบน :10000 ด้วยเหตุเดียวกัน)
- ไม่เปลี่ยน Gateway หรือ harness pin รอเจ้าของตรวจ ยังไม่ deploy

## 2026-12-12 · หน้าเริ่มงานและผู้ช่วยพนักงาน

- มือถือวางช่องแชตไว้ล่างจอ แตะไอคอนรูปบล็อกเพื่อเริ่มงาน และแตะเมนูจุดสามจุดเพื่อสลับพื้นที่ทำงาน หน้ารอใช้โลโก้ STeP แล้วเคลื่อนเข้าหน้าแชตเมื่อพร้อม รองรับโหมดลดการเคลื่อนไหวและโปรแกรมอ่านหน้าจอ
- คงแถบประวัติ แยกข้อความค้างตามงาน เพิ่มรายการรอตรวจและรอข้อมูลบนจอใหญ่ คู่มือในแอปมี 12 หัวข้อและชี้ปุ่มส่งออก Word ผู้ใช้เป็นคนกดเอง
- เมื่อเปิดผู้ช่วยและสรุปเช้า พนักงานเลือกนัดวันนี้เพื่ออ่านคำเชิญเฉพาะนัดได้ Gateway ตรวจบัญชี สิทธิ์ และนัดก่อนและหลังอ่าน แยกข้อความต้นฉบับจากข้อเสนอ ไม่เก็บคำอธิบายนัดหรือส่งให้โมเดล
- รองรับ Desktop ผ่าน Gateway เดียวกัน คง pin ที่ 0.6.62 ตรวจด้วยข้อมูลจำลอง รอ CI บน Linux และตรวจบัญชีจริงหลังเจ้าของอนุมัติการนำขึ้นระบบ

## 2026-12-12 · Load test และความพร้อมก่อนเปิดใช้ทั้งองค์กร

- ชุดทดสอบใหม่ `tests/load/` (`npm run load`, `tests/load/suite.sh`): Gateway แยกบน loopback + บัญชีสังเคราะห์ + AI จำลองที่ฉีด 429/5xx/ตัด/ค้างได้ + ฆ่า runtime, journey พนักงาน (แชต, refresh, ยกเลิก, ส่งซ้ำ, 2 แท็บ, ไฟล์, history, cookie หมดอายุ, ลองอ่านงานคนอื่น), profile baseline…soak, หยุดเองเมื่อ RAM น้อย/error สูง/production ช้า, รายงาน + กราฟ SVG
- `tests/e2e/web-vitals.spec.ts` (`npm run test:perf`): LCP/CLS/INP/long task บน desktop และมือถือจำลอง (CPU ช้า 4 เท่า, 4G)
- ผลบน ik-node-01 (instance แยก ไม่แตะ production): 1–50 คนผ่านทุกเกณฑ์, 100 คนไม่มีงานหาย/ล้ม/รั่วข้ามคน แต่ API P95 958 ms เพราะ runtime churn เมื่อคนเกินเพดาน 50 รายละเอียด [docs/performance/](performance/LOAD_TEST_REPORT.md)
- แก้: React แยก chunk (หน้าแรก −31% gzip), รูปจองขนาด, แชตยาวแสดงทีละชุด (มือถือเปิด 300 ข้อความ 4.8→2.2 s, CLS 0.58→0.02), โหลดตัว render markdown ล่วงหน้า, คำถามแรกขึ้นทันที, top bar มือถือสูงคงที่, ใช้สถานะ run ซ้ำขณะ SSE ต่ออยู่ (API ต่อคำถาม −23%), sign-in ที่ถูกต้องไม่โดนล็อกเพราะคนอื่นใส่ token ผิด + อ่าน `X-Forwarded-For` หลัง proxy loopback, `stats()` นับ `starts`/`evictions`, template nginx (`deploy/production/nginx.conf`: gzip, limit ต่อ session)
- แก้คอขวดในโค้ดต่อ (เจ้าของขอ 06:39 UTC): runtime บันทึกประวัติแชตเป็นไฟล์ (`conversation-history/`, 0600) และ Gateway อ่านไฟล์นั้นเมื่อ Workspace หยุดอยู่ จึงเปิดแชตเก่าโดยไม่ปลุก runtime (cloud เพดาน 3: `GET messages` P95 4,711→4 ms, API P95 911→29 ms), เปิดแอปแล้วเริ่ม Workspace แรกไว้ก่อนเมื่อ runtime ยังไม่ถึง 80% ของเพดาน (`STEP_RUNTIME_PREWARM_PERCENT`, 0 = ปิด, ไม่ไล่ใครออก), log `runtimes running=… starts= evictions= history-reads= prewarms=` นาทีละครั้งเมื่อค่าเปลี่ยน, คำตอบยาวระหว่าง stream วาดห่างขึ้นตามความยาว (มือถือ long task รวม 1.32→0.89–1.05 s) การสร้างแชตใหม่เมื่อเกินเพดานยังรอ cold start จึงยังต้องตั้งเพดาน ≥ คนที่ใช้งาน
- ร่างเอกสารและแผนของแชตเก่าก็อ่านจากไฟล์เดียวกัน (`{messages, draft, plan}`) เพราะการเปิดแชตอ่าน draft ด้วย client ทดสอบส่ง GET ที่โดนตัดบน connection ใหม่แบบ browser ผล ik-node-01 100 คน: เพดาน 50 → 8/8, API P95 958→11 ms; เพดาน 100 → 8/8, ไม่มีการไล่ออก, TTFT P95 2.0 s เจ้าของพิมพ์อนุมัติให้ production ใช้เพดาน 100 (2026-12-12 08:54 UTC, backup `gateway-host.env.bak-20261212-cap100`)
- Deploy แล้ว 2026-12-12 09:53 UTC (`491bfcb`, เจ้าของพิมพ์อนุมัติ) nginx จริงยังไม่มี gzip การเปลี่ยน production ต้องให้เจ้าของอนุมัติ ไม่ได้ทดสอบ AI จริง/Funnel/OCR/ASR ภายใต้โหลด

## 2026-12-11 · Load test ของ Gateway โดยไม่ใช้เครดิต AI

- `server/src/load-test.ts` (`npm run gateway:load-test`): Gateway แยกบน loopback + ข้อมูลชั่วคราว + บัญชีสังเคราะห์ + AI จำลองที่ stream ตามความเร็วที่ตั้ง, ผู้ใช้เพิ่มทีละขั้น, รายงานต่อขั้น (error ตาม code, เวลาตอบ p50/p95, runtime, RAM, CPU), หยุดด้วยไฟล์/Ctrl+C/RAM เหลือน้อย วิธีใช้ใน [load-test.md](load-test.md)
- ทดลองในเครื่อง cloud (bwrap, เพดาน 4): 2 คนผ่านหมด, 6 คนได้ `RUNTIME_CAPACITY` ตามเพดาน

## 2026-12-11 · ทัวร์แนะนำครั้งแรกสำหรับคนใหม่ (draft)

- เจ้าของขอ first-time tour บนเว็บ เพราะพนักงาน @step.cmu.ac.th เข้าได้เองแล้ว `web/src/Tour.tsx` ใช้รูปแบบ spotlight เดียวกับทัวร์ของ Desktop (`harness/desktop/src/tour.tsx`) และ CSS ของ Desktop ผ่าน `scripts/sync-chat-styles.mjs` (เพิ่ม `onboarding.css` + `.tour*` ใน `desktop-ui.css`) 6 ขั้น: ต้อนรับ + ความเป็นส่วนตัว, กล่องพิมพ์, แนบไฟล์, Skill, ผู้ช่วยเบิกจ่าย (เฉพาะคนที่เปิดหน้านี้ได้), เมนู STeP บนมือถือขั้นที่ชี้เครื่องมือในแถบข้างจะชี้ปุ่มเมนูแทน คำแนะนำคีย์บอร์ดแสดงเฉพาะเครื่องที่มีคีย์บอร์ด
- เปิดเองครั้งเดียวต่อบัญชี: Gateway เก็บ `users/<id>/onboarding.json` (0600) ผ่าน `GET/PUT /api/onboarding` (`server/src/gateway/onboarding.ts`) ข้ามหรือดูจบนับว่าเห็นแล้ว เวอร์ชันเก่าไม่ทับเวอร์ชันใหม่ (`TOUR_VERSION`) Gateway ที่ไม่มี store ตอบ `tour: null` แล้วเว็บไม่เปิดเอง โหมด Supabase/ตัวอย่างไม่เปิดเอง ดูอีกครั้งได้ที่ การตั้งค่า › บัญชีและองค์กร และ Ctrl+K
- คีย์บอร์ด ← → Esc, Tab วนในการ์ด, focus กลับที่เดิมเมื่อปิด, `role=dialog` + `aria-live` อ่านขั้นที่เปลี่ยน, axe ไม่พบปัญหา ทดสอบ `server/test/gateway-onboarding.test.ts` และ `test/e2e/first-time-tour.spec.ts` (คอม + มือถือ) บัญชีทดสอบเดิมใน e2e Gateway ถูกตั้งว่าเห็นทัวร์แล้ว ยังไม่ deploy ยังไม่ได้ลองบนมือถือจริง

## 2026-12-11 · เข้าเว็บได้ทั้งโดเมนโดยไม่ต้องเชิญ

- เจ้าของขอให้บัญชี @step.ac.th ใช้เว็บได้โดยไม่ต้องเชิญ เพิ่ม `STEP_JOIN_DOMAINS` ใน Gateway (`server/src/gateway/domain-join.ts`): ตรวจเฉพาะ claim ที่ Google ลงชื่อ (`email_verified` จริง, โดเมนอีเมล = `hd` = โดเมนในรายการ ตรงตัว) แล้วเพิ่มอีเมลในรายชื่อเชิญครั้งแรกที่เข้า ได้สิทธิ์เท่าคนที่ถูกเชิญ ไม่ใช่ผู้ดูแล บันทึก audit `invite.auto_join` คนที่ผู้ดูแลเอาออกไปอยู่ใน `invites-removed.txt` และเข้าเองไม่ได้อีกจนกว่าจะเชิญใหม่
- ไม่ตั้งค่า = เหมือนเดิม (ต้องเชิญ) ค่าที่ไม่ใช่โดเมน หรือไม่อยู่ใน `STEP_ALLOWED_DOMAINS` ทำให้ Gateway ไม่ start ทดสอบกรณีขอบใน `server/test/domain-join.test.ts` (evil-step, step.x.evil.com, subdomain, ตัวพิมพ์ใหญ่, ไม่มี hd, อีเมลไม่ยืนยัน) ยังไม่ deploy ยังไม่ได้ลองกับบัญชี Google จริง เจ้าของเลือกเปิด `step.cmu.ac.th` (โดเมนที่เว็บรับอยู่แล้ว) และอนุมัติ deploy 15:17 UTC

## 2026-12-11 · อัปเดต submodule `harness` เป็นรุ่น `desktop-v0.6.62`

- ปักหมุด `harness` ไปยัง release `desktop-v0.6.62` (`2206a2fe`) เพื่อให้ Cloud Workspace ได้ตัวอ่านคำขอ tool แบบ JSON เปล่าหลายบรรทัด (Harness #508), ตัวดาวน์โหลดโมเดลถอดเสียงที่ขอไฟล์แบบไม่บีบอัด (#507) และมาสคอต Pure Motion V.05 (#503) ตัวเลือกระยะเวลางานตามแผน (#504) ฝั่งเว็บยังไม่มี UI

## 2026-12-11 · พิมพ์ด้วยเสียงขึ้น NETWORK_ERROR

- 06:16 UTC เจ้าของกดไมค์บนเว็บแล้วขึ้น `NETWORK_ERROR` บน ik-node-01 ไม่มีงานถอดเสียงถูกสร้าง ASR/socket/nginx/Funnel ปกติ (route ตอบ 401 เมื่อไม่ login) จึงเป็นฝั่งส่งไฟล์จากเบราว์เซอร์ ซึ่ง client ตัดที่ 30 วินาทีแบบตายตัว และเซิร์ฟเวอร์ไม่บันทึกอะไรเมื่อ upload ถูกปฏิเสธหรือขาด
- เจ้าของ (คอม Chrome Wi-Fi) บอกว่า error เด้งทันทีที่กดไมค์ จึงเป็น `getUserMedia` ปฏิเสธ (ไม่ได้อนุญาตไมค์ ไม่มีไมค์ หรือไมค์ถูกโปรแกรมอื่นใช้) แต่ `ErrorNotice` แสดง error ที่ไม่ใช่รหัสทุกตัวเป็น `NETWORK_ERROR` แม้แต่ข้อความไทยที่ `DictationButton` ตั้งไว้ แก้: `micError()` แปลงเป็น `AUDIO_MIC_DENIED` / `AUDIO_MIC_UNAVAILABLE` / `AUDIO_MIC_BUSY` / `AUDIO_RECORD_FAILED` พร้อมคำอธิบายไทยใน `errorView`
- `web/src/gateway.ts`: เวลารอส่งคลิปเสียงเพิ่มตามขนาด (30 วินาที + 1 วินาทีต่อ 50 KB สูงสุด 120 วินาที) `server/src/gateway/http.ts`: log `meeting audio upload failed <code> dictation|meeting declared=<bytes> aborted=<bool>` (ไม่มีเสียงหรือชื่อผู้ใช้) ยังไม่รู้สาเหตุแน่ชัด log นี้จะบอกครั้งหน้า

## 2026-12-11 · AI gateway ถามซ้ำเมื่อผู้ให้บริการพังกลาง stream

- เว็บ :10000 ขึ้น `PROVIDER_REQUEST_FAILED` 06:09 UTC: log บน ik-node-01 แสดงว่า step-chat (DeepSeek V4.1 Flash) ตอบ 200 แล้วส่ง event error กลาง stream หลัง ~46 วินาที ไม่ใช่ key เครดิต sandbox หรือ deploy วันนี้ เดิม gateway ส่ง error ต่อเฉย ๆ บันทึกเป็น `ok` และไม่มี log
- `server/src/ai-proxy/proxy.ts`: error ที่มาก่อนข้อความคำตอบถูกเก็บไว้แล้วถามซ้ำหลัง response เดิม (โมเดลเดิม 1 รอบ แล้ว `fallback`/`emptyAnswerFallback`) บันทึก `error` และ log `ai stream error …` ทดสอบด้วย OpenRouter ปลอมใน `server/test/ai-proxy.test.ts` deploy ต้องให้เจ้าของอนุมัติ (checkout + restart step-ai-gateway ไม่ต้องแก้ config)

## 2026-12-11 · Browser sidecar pids limit

- ตัวเปิดหน้าเว็บ (browser sidecar) ตอบ 502 "Target crashed" ทุกหน้า เพราะ `pids_limit: 128` น้อยกว่าที่ Chromium ใช้จริง (~120 process/thread แล้วล่ม) วัดบน ik-node-01: 128 → 502, 512 → 200 จึงตั้งเป็น 512 (ยังเป็นเพดานกัน fork bomb) ต้องสร้าง container ใหม่ถึงจะมีผล บน ik-node-01 ใช้ `docker compose --env-file ~/step-gateway-trial/browser-sidecar.env up -d --force-recreate` ใน `deploy/browser`

## 2026-12-10 · Pure Motion mascot V.05 (draft)

- เปลี่ยนภาพสลับเฟรมเป็น SVG สีเหลืองทึบตามต้นแบบที่เจ้าของเลือก มีแววตา สะบัดหู ยืดหด และเปลี่ยนท่าต่อเนื่อง ไม่มีอุปกรณ์ตกแต่ง คงการเชื่อมสถานะผู้ช่วยและ UI เดิม
- หยุด animation เมื่อซ่อนหน้า/offscreen และรองรับ reduced motion; ปรับ E2E ให้ตรวจ single SVG และท่านิ่ง ยังไม่ได้รัน build, CI หรือ Playwright ใน checkout จริง และยังไม่ deploy

## 2026-12-10 · B3 workbook artifact readback gate (draft)

- Before publishing an Excel created by the Webapp tool, reopen its bytes using the existing bounded sheet worker and verify the ordered sheet names/count against the validated spec. Failure/cancellation refuses publication. Success returns narrow structural verification evidence, not a claim about formula calculation, cell values or factual accuracy. Added structure-negative tests and updated synthetic Excel creation test to require verification evidence. Extra worker latency must be benchmarked. Full CI pending; no deployment.

## 2026-12-10 · A1 managed runtime guard and network migration design (draft)

- Managed systemd service opts into strict runtime startup requiring systemd/Bubblewrap; malformed flags and plain/unbounded runtime modes fail closed. Existing development defaults unchanged. Added configuration regression and a migration/acceptance contract for a fixed-service IPC/stream broker, isolated real runtime and staging network checks. Shared networking remains in the existing launcher; MIS stays blocked. No firewall/server changes. CI and staging pending.

## 2026-12-10 · B2 safe manual plan continuation (draft)

- Existing manual continuePlan resumes persisted checklist/history; restrict Google writes at Gateway and runtime for this continuation (including normal manual continuation, not only crashes). Read grants remain scoped and the model sees only read operations; external write tasks must stay blocked until a fresh explicit request. New interactive requests retain normal per-action confirmation. This is a conservative behavior change, not automatic task resume, complete checkpointing, or verification of all tool effects. Added synthetic host and capability tests; CI pending. No deployment.

## 2026-12-10 · B8/A5 revoke queued runtime admission (draft)

- Runtime queue entries now carry owner identity. Revocation invalidates the owner's in-flight admission epoch and rejects queued work before waiting for run cancellation, including requests woken but not dispatched. Shutdown refuses new admission. Other users keep their slots and queue entries. Added synthetic queue/revocation regression. Fresh requests after re-invitation still rely on Gateway authentication. Durable queue, full FIFO fairness, and cancellation of a single queued run remain separate. Full CI/integration pending; no deploy.

## 2026-12-10 · A4/B2 external-action journal (draft)

- Persist Google write reservations in the existing Gateway RunStore before dispatch and record confirmed/uncertain outcomes. Exact invocation digest is scoped by owner/workspace/conversation; repeated payloads in that conversation are refused even after restart, without storing body, tokens or provider results. Pending writes become uncertain on restart; ambiguous errors (timeouts, 5xx/400 from Google) stop for human review, while refusals that provably wrote nothing (not connected, paused, re-login, missing scope, 401/403/429, invalid input) release the reservation and keep their own error so the same action can be retried after the fix. The journal is checked before the confirmation card: an exact action already done (or of unknown outcome) in this conversation gets a card that says so ("ทำสำเร็จไปแล้วในแชตนี้" / "ไม่แน่ใจผล ตรวจใน Google ก่อน") with "ทำซ้ำอีกครั้ง" / "ยกเลิก", so the employee can deliberately repeat it; one still in flight is refused (`EXTERNAL_ACTION_IN_PROGRESS`). The runtime turns both hold codes into a Thai note for the AI to pass on. Production Gateway wires the journal; legacy synthetic fixtures without it retain their existing behavior. Same-session suppression is intentionally conservative (including intentional repeats); cross-session/changed payloads and manual reconciliation are not covered. Added synthetic SQLite restart, duplicate, owner isolation and failure tests. CI, end-to-end and operator reconciliation UI pending. No automatic restart or replay, no deploy.

## 2026-12-10 · A3 interactive HTML trusted-wrapper messaging (draft)

- Correct the opaque outer iframe origin mismatch without wildcard artifact messages. Only the dedicated trusted wrapper retains its origin; the untrusted inner document stays opaque, with scripts only. Parent sends on iframe load and content changes; wrapper checks parent WindowProxy and configured origin. Added real Chromium regression fixture for exact-origin delivery and inner isolation. Static preview unchanged. CSP is not a complete egress barrier (including self-navigation); deployment and browser egress acceptance remain blockers. CI pending; no deploy.

## 2026-12-10 · B4 provider recovery compatibility (draft)

- Retry the new Harness `PROVIDER_EMPTY_RESPONSE` and legacy `PROVIDER_STREAM_INCOMPLETE` only when no text was ever emitted. Do not silently replay partial streams even when a discard hook exists. Preserve cancellation, attempt limit and cumulative usage reporting. Tests cover both error codes, cancellation and partial output with/without discard. This is provider-call recovery only, not durable task resume or external action reconciliation. CI and end-to-end acceptance pending; no pin or deployment change.

## 2026-12-10 · B3 follow-up: truthful approved-plan outcome (draft)

- Gateway previously mapped every engine `review` outcome to a successful run even if the plan still had open/blocked tasks or exhausted its continuation budget. The runtime now gates review outcomes only for plans actually executed in this request, preserves partial answers and stored checklist, and reports `PLAN_INCOMPLETE`, `PLAN_BLOCKED` or `LONG_TASK_BUDGET` through existing failure status. Unrelated chat and clarification retain their existing contract.
- The web shows a Thai reason for each of the three codes and points to "ทำต่อตามแผน" on the checklist; it no longer offers "ลองอีกครั้ง" for them, since resending the request would start over instead of continuing. A plan whose remaining tasks are only `blocked` (waiting for the employee or an approver) still shows "ทำต่อตามแผน", and the runtime accepts that continuation, so the employee can answer in chat or do their part and carry on, as on Desktop; these three outcomes show in the neutral style, not as a red failure.
- Added focused checklist tests. Full engine/HTTP/UI integration and CI pending. This is a status accounting gate, not proof of artifact correctness, automatic resume, expanded budget, or full Definition of Done. No release/deploy.

## 2026-12-10 · A2 follow-up: fail-closed browser/search sidecar startup (draft)

- Enforce token presence/format in production entrypoints and all non-loopback listeners, require tokens for configured services in the strict Gateway profile, and require Compose token configuration. Keep local loopback dev compatible. Do not log token values. Update production checklist with configuration and matching-token smoke requirements.
- Added focused pure config tests. Source inspection only so far; full repo check/build/engine CI, deployed token matching and production acceptance pending. This does not remove `--share-net`, isolate the OS network or cover OCR/ASR/local model services.

## 2026-12-10 · ตรวจใบเสร็จช้า: คำตอบ Haiku ถูกตัดที่ 4,096 token และ OCR ตายที่ 5 นาที

- ประวัติการตรวจบน ik-node-01 (5 ธ.ค.): ใบที่ Haiku 5.5 อ่านจบใช้ราว 20 วินาที แต่ใบหนึ่งใช้ output ครบ 4,096/4,096 token ผล JSON
  ขาดกลางคันจึงตกไป Typhoon OCR และคำขอ OCR ถูกตัดที่ 300 วินาทีพอดี (`fetch` ของ Node เลิกรอ header หลัง 5 นาที) ผลคือรอ 5 นาทีแล้วล้มเหลว
- `server/src/gateway/receipts.ts`: คำขออ่านภาพใช้ `RECEIPT_IMAGE_MAX_TOKENS` = 12,000, คำตอบที่ `finish_reason: length` บันทึกเหตุผล
  `image-answer-cut-off` ก่อนไป OCR, OCR เรียกผ่าน `postWithoutHeaderLimit()` (`node:http`) ที่จบด้วย `ocrTimeoutMs` เท่านั้น
- หน้าเว็บแสดงเหตุผล "ผลอ่านภาพยาวเกินจึงถูกตัด" เพิ่มเทสต์สองข้อใน `server/test/gateway-receipts.test.ts`
- AI gateway ตัด `max_tokens` ลงเหลือ `maxOutputTokens` ของโมเดลอ่านภาพ (`routes.images`) ค่าเริ่มต้น 8,192 ถ้าไม่ตั้ง: ก่อน deploy ต้องตรวจว่า
  `step-read` ใน `~/step-ai-gateway/ai-gateway.json` ตั้งไว้ไม่ต่ำกว่า 12,000 (บันทึกเมื่อ 4 ธ.ค. ว่า 32,000 ยังไม่ได้ตรวจซ้ำ) คำสั่งตรวจอยู่ใน `docs/receipts.md` และตัวอย่าง config มี `step-read` + `routes.images` แล้ว

## 2026-12-09 · Long Task Performance P1 & Benchmark Deliverables (PR 2): Prompt/Memory/Cost Efficiency, Audit Docs & Reproducible Evals

- **Prompt & context efficiency (`PERF-004`)**: กรอง Skill ที่ใช้ไม่ได้บนเว็บ (`browser-form-assistant`, `ai-admin`, `developer`) ออกจาก `harness.catalog` ใน `server/src/engine.ts` และตั้งค่า default `STEP_AI_CONTEXT_WINDOW` เป็น `128,000` เมื่อเปิดใช้งาน organization AI Gateway (`server/src/gateway/main.ts`) ป้องกันงานเอกสาร/TOR ชนเพดาน 48k ตั้งแต่ Turn 1
- **Memory & cost telemetry fixes (`PERF-005`, `PERF-007`)**: แก้ ternary operator precedence bug ใน `selectMemories()` (`packages/harness-core/src/index.ts`) ให้ `preference` รวมคะแนน term hits และ `feedback` ได้ base score 1 เท่า Desktop พร้อมรองรับส่วนลด `cachedInput` ใน `costOf()` (`server/src/ai-proxy/config.ts`, `proxy.ts`)
- **Performance Audit Docs & Reproducible Benchmark Suite**: เพิ่มรายงานฉบับสมบูรณ์ `docs/performance-audit/README.md`, พิมพ์เขียวสถาปัตยกรรม `docs/long-task-architecture/README.md` และชุดทดสอบจำลองทำซ้ำได้ 3 ชุดใน `evals/real-world-workloads/`
- เพิ่มชุดทดสอบ `test/perf-p1-memory-prompt-cost.test.ts`

## 2026-12-09 · Long Task Reliability & Performance P0 (PR 1): Runtime FIFO Queue, Durable RunStore, Workspace Tools & Browser Crash Recovery

- **Fair FIFO runtime admission queue & write coalescing (`PERF-003`)**: เพิ่ม FIFO waiting queue (`STEP_RUNTIME_QUEUE_TIMEOUT_MS` default 30s, `STEP_RUNTIME_QUEUE_MAX` default 64, แสดง `queued` ใน `RuntimeStats`) ใน `server/src/workspace/manager.ts` แทนการปฏิเสธ `503 RUNTIME_CAPACITY` ทันทีเมื่อครบ `STEP_MAX_RUNNING` พร้อม coalesce การเขียน `workspace.json` (`touchFlushMs`)
- **Workspace tool concurrency & document size fixes (`PERF-003`)**: แก้ `readOnly` ใน `server/src/workspace-tools.ts` ให้จำกัดเฉพาะ read-only tools จริง (ป้องกัน `artifact_save`, `plan`, `plan_update`, `ask_user`, `google_workspace` writes ถูกรันขนานผ่าน `Promise.all`) และขยายเพดานไฟล์ `doc_outline`/`doc_section` จาก 1 MB เป็น 8 MB ให้สอดคล้องกับ `MAX_SHEET_FILE` และ Desktop
- **Durable run metadata across restart (`PERF-001`)**: เพิ่ม `server/src/gateway/run-store.ts` (`gateway-runs.sqlite`, เก็บเฉพาะ metadata ไม่มีข้อความหรือความลับ) เชื่อมเข้า `RunService` และ `gateway/main.ts` ให้บันทึกสถานะ run และทำเครื่องหมายงานที่ค้างตอน restart เป็น `RUN_INTERRUPTED` แทนการหายจากหน่วยความจำ
- **Browser sidecar crash recovery (`PERF-006`)**: เพิ่ม `browser.once('disconnected')` และ `isConnected()` guard ใน `server/src/browser/service.ts` เพื่อ relaunch Chromium อัตโนมัติหลัง crash
- เพิ่มชุดทดสอบ `server/test/perf-p0-runtime-tools-recovery.test.ts`

## 2026-12-09 · Security Hardening P1/P2 (PR 4): Supply Chain, Production Infra Templates, Encrypted Backups & Security Docs

- **Supply chain & CI hardening (`SEC-009`)**: เพิ่ม `overrides` (`unzipper@0.12.5`, `katex@0.19.1`) ใน `package.json` และอัปเดต `package-lock.json` ลดช่องโหว่ระดับ High/Critical ใน production dependencies เป็น 0 (`npm audit --omit=dev --audit-level=high` ผ่าน), ปักหมุด `node:24-alpine@sha256:c20202e3...` ใน Docker และปักหมุด GitHub Actions ทุกตัวด้วย commit SHA พร้อมเพิ่มขั้น `npm audit` ใน `.github/workflows/ci.yml`
- **Production infrastructure templates (`SEC-008`, `SEC-012`)**: เพิ่ม `deploy/production/nginx.conf` (HTTPS, HSTS, CSP, rate limit, ปิด `/html-sandbox.html` บน origin หลัก) และ `deploy/production/sandbox-nginx.conf` (origin แยกสำหรับ Interactive HTML Sandbox), แทนที่ `network_mode: host` ใน `deploy/web-search/compose.yml` ด้วย `network_mode: 'service:searxng'` (ไม่เปิด `:8888` สู่ host), เพิ่ม `pids_limit`/`cpus` ให้ sidecars และเพิ่มคำสั่ง systemd sandboxing ใน `deploy/gateway-host/step-gateway.service`
- **Encrypted backups (`SEC-013`)**: เพิ่มการเข้ารหัส AES-256-GCM (`--encrypt-key-file`) และตัดไฟล์ความลับ (`.env`, `*.key`/`*.pem`, `gateway-sessions.sqlite`) ออกจาก `scripts/backup-workspace-data.mjs` พร้อมชุดทดสอบใน `test/backup-workspace-data.test.ts`
- **Phase 5 Security Deliverables**: จัดทำรายงานและคู่มือสำหรับทีม IT ของ STeP ครบ 3 ฉบับ (`docs/security-audit.md`, `docs/production-security-architecture.md`, `docs/production-hardening-checklist.md`) รวมข้อเสนอแก้ไขแยกสำหรับ `STeP-AI-Harness`

## 2026-12-09 · Security Hardening P1 (PR 3): Sidecar Auth, Session Bounds, Rate Limiting, FFmpeg & OAuth/Input Validation

- **Sidecar authentication (`SEC-002`)**: เพิ่มการตรวจ Bearer token แบบ constant-time (`STEP_BROWSER_TOKEN`, `STEP_WEB_SEARCH_TOKEN`) ให้ browser sidecar (`server/src/browser/service.ts`) และ web-search front (`server/src/web-search/service.ts`) พร้อมส่ง token ผ่าน memory-only `ProviderGrant` (ไม่วางใน `process.env` ของ runtime) และเปลี่ยนค่า bind เริ่มต้นของ browser sidecar เป็น `127.0.0.1`
- **Session bounds, rate limiting & security headers (`SEC-011`)**: จำกัด absolute max lifetime (30 วัน) และจำนวน session พร้อมกันต่อผู้ใช้ (10) ใน `SessionStore`, หมุนเวียน session เดิมเมื่อ login ซ้ำ, เพิ่ม rate limit ให้ `/api/auth/session`, จำกัด SSE streams ต่อผู้ใช้ (สูงสุด 6) และ export พร้อมกัน (สูงสุด 2), เพิ่ม `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Cross-Origin-Resource-Policy: same-origin` และลดอายุ `recentGoogleToken` ในหน่วยความจำเบราว์เซอร์เหลือ 10 นาที + ล้างเมื่อ `pagehide`
- **Medium/Low hardening (`SEC-014`, `SEC-015`)**: เพิ่ม `-protocol_whitelist file` ใน `ffmpegConvert` (`meeting-asr/service.ts`), เพิ่ม Zod validation + ป้องกัน prototype pollution บน `PUT /api/receipt-packets/:id`, sanitize ชื่อไฟล์ใน `Content-Disposition`, ตรวจ `iss`/`sub`/`exp` ใน `GoogleService.callback` และปิดช่องทาง `..` ใน `EDITABLE_PATH` ของ `knowledge-editor.ts`
- เพิ่มชุดทดสอบความปลอดภัย `server/test/security-runtime-sessions-dos.test.ts`

## 2026-12-09 · Security Hardening P0 (PR 2): File Upload Magic Bytes, ZIP-Bomb Isolated Preview Worker & Separated HTML/SVG Sandbox

- **Upload validation & TOCTOU defense (`SEC-010`)**: เพิ่ม `validateUploadBytes` ตรวจ magic bytes ของ `.pdf`/`.png`/`.jpg`/`.webp`/`.docx`/`.xlsx`/`.pptx` และปฏิเสธไฟล์ PHP/HTML/SVG/executable ปลอมแปลงใน `server/src/gateway/files.ts`, ปิดช่องโหว่ concurrent-upload storage quota race ด้วย `inFlightBytes` + per-user lock และเปิดไฟล์อ่านด้วย `O_NOFOLLOW` + `fstat()`
- **ZIP-bomb defense & isolated preview worker (`SEC-003`)**: แทนที่การเรียก `ExcelJS`/`JSZip` ใน main process ของ Gateway ด้วย `office-preview-safe.mjs` + `preview-worker.mjs` (ตรวจ ZIP Central Directory ก่อนแตกไฟล์, นับไบต์แตกไฟล์แบบ streaming, ปฏิเสธ Zip Slip / `<!DOCTYPE`/`<!ENTITY`, รันใน child process แยกจำกัด `--max-old-space-size=256`, timeout 10 วินาที, สูงสุด 2 งานพร้อมกัน)
- **Separated Static & Interactive HTML/SVG Preview (`SEC-006`)**: เพิ่ม `web/src/html-sandbox.ts`, `web/src/HtmlPreviewFrame.tsx` และ `web/public/html-sandbox.html` แยก Static Preview (`sandbox=""`, ตัด comment/script/event/external URL และวาง CSP ที่ราก `<head>` จริง ป้องกัน `<!-- <head> -->` bypass) จาก Interactive Preview (เปิดได้เฉพาะเมื่อตั้งค่า `VITE_HTML_SANDBOX_ORIGIN` เป็นโดเมนแยก พร้อม `sandbox="allow-scripts"` ไม่มี `allow-same-origin` และ `connect-src 'none'`) พร้อมโหมด `untrusted` สำหรับ `.md` ใน `FilePreviewPane`
- เพิ่มชุดทดสอบความปลอดภัย `server/test/security-upload-preview.test.ts` และ `test/security-html-sandbox.test.ts`

## 2026-12-09 · Security Hardening P0 (PR 1): Gateway Human Approval, Immediate Revocation, Policy Wiring & Indirect Prompt Injection Defense

- **Gateway-enforced human approval (`SEC-001`)**: ย้ายการยืนยัน `googleWrite` จาก runtime มาบังคับที่ Gateway (`RunService.confirmHostAction` + `http.ts`) ผูกแบบ single-use กับ `(ownerId, workspaceId, sessionId, runId, canonical digest)` และขยายรายละเอียดกล่องยืนยัน (`cc`, `bcc`, target IDs, batch count, truncation indicator)
- **Live `receiptVision` policy (`SEC-004`)**: เชื่อม `allowVision: () => adminPolicy.readSync().tools.receiptVision` และ per-email daily quota เข้าสู่ `ReceiptService` ใน `server/src/gateway/main.ts`
- **Cascading revocation (`SEC-005`)**: เมื่อถอนสิทธิ์ผ่าน `DELETE /api/admin/invites/:email` (หรือตรวจพบใน session) ระบบจะเพิกถอน session, ปิด SSE streams ที่เปิดอยู่, ยกเลิกรันและ pending approvals, หยุด Workspace runtimes, ยกเลิกงาน Meeting ASR และล้างแคช Google token ทันที พร้อมลด default TTL ของ internal AI token จาก 7 วันเป็น 4 ชั่วโมง (max 12 ชั่วโมง)
- **Active Assistant prompt injection defense (`SEC-007`)**: แก้บั๊ก regex `/\s+/gu`, ล้าง control chars, ครอบข้อมูลภายนอก (Gmail/Calendar/Tasks) ด้วย `<untrusted_external_data>` พร้อมปิด `autoSubmit` สำหรับรายการจากแหล่งภายนอก
- เพิ่มชุดทดสอบความปลอดภัย `server/test/security-authz-approval-revocation.test.ts`

## 2026-12-09 · อัปเดต submodule `harness` เป็นรุ่น `desktop-v0.6.61`

- ปักหมุด `harness` ไปยัง release tag `desktop-v0.6.61` (`0306ab49`) เพื่อนำ STeP Desktop Stop-Motion Mascot parity และ Skill `underdog-creative-ops` v4.3 เข้าสู่ Cloud Workspace บนเครื่องจริง

## 2026-12-08 · เปลี่ยนมาสคอตเป็นแอนิเมชันสไตล์ Stop Motion จากภาพขนนุ่ม 6 ท่าจริง

- ถอด rig 3 ชิ้นแยกหูและตา SVG ออกทั้งหมด (`head`/`ear-left`/`ear-right`) แล้วใช้ภาพขนนุ่มจริง 6 ท่า (`greeting`, `thinking`, `working`, `success`, `sleep`, `alert`) สลับเฟรมสไตล์ Stop Motion ทีละภาพแบบไร้รอยต่อและไม่มีภาพซ้อนทั้ง Light และ Dark theme

## 2026-12-08 · แก้บั๊กมาสคอตซ้อนสองตัวในแถบข้าง และเพิ่มอริยาบถตามสถานะจริง 6 แบบ

- ถอดกฎ CSS `.assistant-shortcut img { display: block; }` ที่ชนกับ `.assistant-mascot-still { display: none; }` ทำให้ไม่มีมาสคอตซ้อนกันสองตัวในแถบงาน (พร้อมเพิ่ม E2E regression guard ตรวจ `getComputedStyle(.assistant-mascot-still).display === 'none'`)
- เพิ่มสไปรท์มาสคอตไร้ขอบขาวสำหรับ Dark/Light 6 อริยาบถตามสถานะจริง (`greeting`, `thinking`, `working`, `success`, `sleep`, `alert`) ผ่าน `useMascotActivityMood` โดยแสดงทีละหนึ่งชั้นเสมอไม่ซ้อนกับ rig ปกติ และยังเคารพ `prefers-reduced-motion`

## 2026-12-08 · ปรับมาสคอต 3 ชิ้นไร้รอยต่อทุกอริยาบถ และถอดปุ่มมาสคอตมุมขวาบน

- แยก sprite มาสคอตจริง 3 ชิ้น (`step-assistant-head.webp`, `step-assistant-ear-left.webp`, `step-assistant-ear-right.webp`) ด้วยการเติมพื้นขนรอบดวงตาและโคนหูแบบ feather ซ้อนหลังศีรษะ แทนการตัด `clip-path` ทำให้ยกหู เอียงหัว และกะพริบตาได้เนียนไร้รอยขาดทั้ง Light และ Dark theme
- ถอดปุ่มมาสคอตมุมขวาบน (`AssistantHeaderButton` ใน `TitleBar`) ตามคำแนะนำผู้ใช้ คงทางเข้า `ผู้ช่วยของฉัน` ไว้ในแถบงาน (รวมถึงเมนูด้านข้างบนมือถือ) และแถบหน้าหลัก พร้อมอัปเดต E2E verification (`cloud-workspace.spec.ts`)

## 2026-12-08 · มาสคอตผู้ช่วยขยับเป็นธรรมชาติและโต้ตอบตลอดเวลา (Live Animated Mascot)

- เพิ่ม `LiveMascotStage` และ `useMascotLife` ใน `web/src/ActiveAssistant.tsx` + `web/src/assistant-mascot.css` สำหรับจุดแสดงมาสคอตทุกตำแหน่ง (`AssistantMascot`, `AssistantHeaderButton`, `AssistantShortcut`, `AssistantHomeStrip`)
- รองรับการขยับสายตาตามเมาส์และกวาดสายตาอัตโนมัติ, กระพริบตา/กระพริบซ้ำ, ยกหูข้างเดียว, เอียงคอ, กระดิกหู, และการหายใจต่อเนื่อง โดยยังคง `earWiggle` และเคารพ `prefers-reduced-motion: reduce`

## 2026-12-08 · ปรับหมุด `harness` เป็น `desktop-v0.6.59` และเปิดใช้งาน Skill `underdog-creative-ops` บน Webapp

- ปรับหมุด `harness` เป็นแท็ก `desktop-v0.6.59` (`83324e66`) ซึ่งเพิ่ม Skill `underdog-creative-ops` (Standard v3, v4.2 Complete Edition) พร้อมชุดวิธีคิดแคมเปญ Underdog Unlock SME, ปาด–ชง–ตบ, แตกข่าว PR 3 มุม, ล้างกลิ่น AI ภาษาไทย, ตรวจร่าง 2 โทน, แม่แบบใบส่งงานกราฟิกใน `templates/` และสคริปต์ `audit_output.py`
- เปิด `underdog-creative-ops` ใน `WEB_DRAFT_SKILLS` (`server/src/gateway/skills.ts`) และเพิ่มชื่อแสดงผลภาษาไทยใน `packages/harness-core/src/skill-labels.ts` พร้อมทดสอบบน `skillLibrary`

## 2026-12-08 · ปรับหมุด `harness` เป็น `desktop-v0.6.58` และเปิดใช้งาน Skill `creative-unit-lead` บน Webapp

- ปรับหมุด `harness` เป็นแท็ก `desktop-v0.6.58` (`e97fd69`) ซึ่งเพิ่มการสแกนไฟล์อ้างอิงซ้อนชั้น `references/leadership/*.md` (9 วิธีภาวะผู้นำ + คลังบริหารหน่วยสร้างสรรค์), ชื่อภาษาไทย และ trigger `creative operation` / `designops` / `ภาวะผู้นำงานสร้างสรรค์`
- เปิด `creative-unit-lead` ใน `WEB_DRAFT_SKILLS` (`server/src/gateway/skills.ts`) และเพิ่มชื่อแสดงผลภาษาไทยใน `packages/harness-core/src/skill-labels.ts` พร้อมทดสอบบน `skillLibrary`

## 2026-12-08 · ยกระดับผู้ช่วยของฉัน (Active Assistant v2 — มาสคอตขยับเอง, กล่องงาน Codex & หลายแหล่งข้อมูล)

- **UI และมาสคอต**: ถอดปุ่ม "กระดิกหู" ออก แล้วให้ตัวมาสคอตขยับหูอัตโนมัติตามบริบท (ตอนเปิดดู, เมื่อตรวจพบข้อมูลใหม่, เป็นระยะระหว่างทำงาน และเมื่อแตะที่ตัวมาสคอต โดยยังเคารพ `prefers-reduced-motion`); ถอดแถบล่างมือถือ 2 ปุ่มออก แล้วย้ายทางเข้าพร้อมตัวเลขแจ้งเตือนขึ้น `TitleBar` รวมถึงเพิ่มแถบสรุป `AssistantHomeStrip` บนหน้าหลัก
- **หลายแหล่งข้อมูลและกล่องงานแบบ Codex**: `ActiveAssistant` อ่าน Calendar + Gmail + Google Tasks (ตามสิทธิ์ที่ผู้ใช้เชื่อมต่อแบบอ่านอย่างเดียว) สร้าง `brief` ประจำวัน, การ์ดเตรียมประชุม (`meeting-prep`), คัดกรองอีเมลรอตอบ (`email-reply`), และติดตามงานใกล้ครบกำหนด (`task-due`) พร้อมโครงร่างที่เตรียมไว้, ปุ่ม **ตรวจตอนนี้เลย** (`POST /api/assistant/run`), และแท็บ **งานอัตโนมัติ** สำหรับเปิด/ปิดงานรายตัว

## 2026-12-08 · อัปเดต submodule `harness` เป็น `desktop-v0.6.57`

- ปรับหมุด `harness` จาก `109f169` เป็นแท็ก `desktop-v0.6.57` (`7009dcf`) เพื่อรวมความสามารถผู้ช่วยงานส่วนตัว (Active Assistant) บน Desktop และ Skill ใหม่ `creative-unit-lead` (พร้อมทะเบียน 59 Skills และเกณฑ์ routing benchmark ล่าสุด)

## 2026-12-08 · ปรับหมุด engine (`harness`) เป็น `desktop-v0.6.56`

- เลื่อน submodule `harness` จาก `desktop-v0.6.55` (`558f614`) เป็น `desktop-v0.6.56` (`109f169`) เพื่อรวมงานใน Harness PR #475 (สารบัญคลังความรู้และค้นหาภาษาไทย), #492 (Shared Creative Methods 11 Skills), #493 (ข้อเสนอ Creative Unit Lead), และ #476/#477/#488/#489
- ตรวจ `check:engine-pin`, type checks (`web` + `server`), `harness:reference` และ `build` ผ่านครบ

## 2026-12-07 · แผงผู้ดูแลระบบ ระยะที่ 1 (System Health, Usage/Quotas, Routing/Policy, Audit CSV)

- **ภาพรวมและสถานะเครื่อง (`overview`)**: เพิ่มการตรวจ SearXNG Web Search, Chromium Browser sidecar (พร้อมจำนวนหน้าที่เปิดอยู่) และสถานะคลังความรู้องค์กร (แหล่งที่มา รุ่น และจำนวนเอกสาร)
- **การใช้จ่ายและโควตา (`usage`)**: ดูยอดใช้องค์กร/หน่วยงาน/รายบุคคล (USD, บาท, คำขอ) พร้อมปรับโควตาพิเศษรายบุคคล (`runsPerDay`, `maxWorkspaces`) ใน `admin-policy.json` (`0o600`) มีผลทันทีโดยไม่เห็นเนื้อหาแชท
- **Model Routing และ Tool Policy (`ai`)**: เพิ่มการตั้งค่า `step-chat`, `step-long`, `routes.images` (`ai-routing.json`) และการเปิด/ปิด `webBrowser`, `googleWrite`, `receiptVision` สดพร้อมกล่องยืนยันก่อนบันทึกและลง Audit
- **Audit Log (`audit`)**: ค้นหาเมตาดาตาย้อนหลัง กรองวันที่/actor/action/ความล้มเหลว และส่งออก CSV UTF-8 BOM พร้อมป้องกัน formula injection
- ทดสอบครบทั้ง unit + HTTP integration ใน `server/test/admin-panel-phase1.test.ts`, ชุดทดสอบเดิมทั้งหมด และ build

## 2026-12-11 · VISAI OpenSpeech และพิมพ์ด้วยเสียงในแชต

- เจ้าของเปลี่ยนจาก OpenThai เป็น VISAI OpenSpeech (beam 4): ตัวถอดเสียงขององค์กรใช้ VISAI เป็นค่าเริ่มต้น Typhoon เลือกได้ใน `STEP_ASR_MODEL`
- วัดบน FLEURS ไทย 100 ประโยค: CER 7.6% เทียบ Typhoon 13.6% ความเร็วใกล้กัน ใช้ RAM ราว 4 GB (รายละเอียดใน `docs/meeting-audio.md`)
- โมเดลโหลดค้างไว้ระหว่างมีงาน ชิ้นที่ decoder วนซ้ำอ่านใหม่ด้วยหัว CTC
- ปุ่มไมค์อยู่ข้างปุ่มส่ง คืนข้อความให้แก้ในร่างก่อนส่ง ใช้คิวและสิทธิ์เจ้าของงานเดิม
- รอ: วัดความเร็วบน ik-node-01 และเจ้าของพิมพ์อนุมัติก่อน deploy (`docker compose build` + `run --rm install` + `up -d asr`)

## 2026-12-07 · แถบบน iPad และรายชื่อคนออนไลน์

- ใช้พื้นทึบของแถบบนต่อเนื่องถึงพื้นที่สถานะของอุปกรณ์ และเผื่อพื้นที่ safe area ทั้ง iPad แนวตั้งและแนวนอน
- สมาชิก Cloud Workspace ดูจำนวนและชื่อคนออนไลน์จากปุ่มข้าง **แจ้งปัญหา / เสนอแนะ**
  รายชื่อแสดงสถานะในช่วง 3 นาทีล่าสุดและรีเฟรชทุกนาทีในแท็บที่เปิดใช้งาน
- Gateway ส่งเฉพาะชื่อที่ใช้แสดงและเครื่องหมายบัญชีของตัวเอง สมาชิกที่ถอนสิทธิ์จะหายจากรายชื่อเมื่อรีเฟรช
- ทดสอบสิทธิ์และหมดอายุด้วยบัญชีสังเคราะห์ ทดสอบปุ่มข้าง Feedback ทั้ง Chromium และ WebKit จำลอง iPad

## 2026-12-06 · ผู้ช่วยตรวจปฏิทินแบบ Active

- Gateway ตรวจ Google Calendar หลักด้วยความยินยอมของเจ้าของบัญชีวันละครั้งหลัง 08:30 เวลาไทย
  และเสนอรายการนัดซ้อนกับคำเชิญที่ยังไม่ได้ตอบใน 7 วันข้างหน้า
- ผู้ช่วยหูตูบสีเหลืองอยู่ใต้ปุ่มเริ่มงานใหม่บนจอใหญ่และในแถบนำทางด้านล่างบนมือถือ เปิดดูสถานะ พักหรือซ่อนข้อเสนอ และเตรียมร่างแชตให้ตรวจแก้ก่อนส่ง
- รอเปิดใช้กับบัญชีทดสอบบนเครื่ององค์กรและยืนยันผลทั้ง Webapp และ Desktop

## 2026-12-06 · ทดลอง OpenRouter รุ่นฟรีโดยผู้ดูแล

- AI Gateway เปิดการทดลองเมื่อผู้ดูแลระบบอนุมัติโมเดลและข้อความสังเคราะห์ในไฟล์ตั้งค่า
  ตั้ง key ทดลองแยก และผู้ดูแลผู้เรียก API ยืนยันความยินยอมในแต่ละครั้ง
- คำขอทดลองส่งเฉพาะข้อความที่อนุมัติ รองรับโมเดลข้อความราคาเป็นศูนย์
  การทดลองแยกจากแชต Desktop และ Cloud Workspace ซึ่งใช้เส้นทาง OpenRouter แบบ ZDR
- ตรวจด้วย OpenRouter จำลอง การเปิดให้ทดลองบนเครื่ององค์กรต้องผ่านการอนุมัติในไฟล์ตั้งค่า

## 2026-12-06 · อ่าน Google Calendar ล่วงหน้า 3 เดือน

- Webapp ตามหน้าถัดไปเอง และใช้ผลแบบย่อเพื่อให้วันที่ท้ายช่วงยังอยู่ในผลที่ AI อ่านได้
- ช่วงกว้างมีจำนวนรายการรายวันตามเวลาไทย เปิดดูหัวข้อและเวลาเป็นช่วงย่อยหรือค้นชื่อรายการได้
  ถ้า Google ยังมีหน้าเหลือ ผลจะบอกว่าครอบคลุมแค่ไหนและส่งตัวชี้หน้าถัดไปกลับมา
- ผ่าน `check`, `check:engine-pin`, `test` (147), `test:db` (29), `test:engine` (225), `build`
  และ Playwright บนจอคอมกับมือถือจำลอง ทดสอบหน้าถัดไปทั้งในตัวรวบรวมและ Workspace runtime
- อัปเดต Webapp และ Gateway บน ik-node-01 เป็น `6053420` หน้าเว็บและ Gateway health ตอบ 200
  ทดสอบ Webapp ด้วยบัญชีสังเคราะห์

## 2026-12-06 · Skill ส่วนตัวใน Webapp

- เพิ่มจากไฟล์ Markdown/TXT หรือวางคำแนะนำในศูนย์รวม Skill แต่ละบัญชีเก็บไฟล์ของตนเอง
- ผู้ใช้ต้องเลือก Skill จากเมนู / ในแชต คำแนะนำไปกับคำขอที่เลือกเท่านั้น
  ใช้การตรวจข้อมูลส่วนบุคคลและความลับของ Desktop และคงขั้นตอนขออนุมัติเครื่องมือของ Webapp
- ผ่าน `check`, `check:engine-pin`, `test` (147), `test:db` (29), `test:engine` (220) และ `build`
  Playwright ตรวจการบันทึกรูป โปรไฟล์และหน้าผู้ดูแล รวมถึงการนำเข้าและเลือก Skill จากแชต
  การทดสอบ Bubblewrap ยืนยันว่าเฉพาะคำขอที่เลือก Skill ได้รับคำแนะนำ
- อัปเดต Webapp และ Workspace Gateway เป็น `daf271a` บน ik-node-01 และอัปเดต AI Gateway เฉพาะรายงาน Token เป็น `78f2782`
  หน้าเว็บและ health check ตอบ 200 ทดสอบขั้นตอนใช้งานด้วยบัญชีสังเคราะห์และมือถือจำลอง

## 2026-12-06 · เมนูผู้ดูแลและการค้นหาสมาชิก

- แยกภาพรวม สมาชิก AI และเครดิต และข้อเสนอแนะเป็นแท็บ
- ค้นหาจากชื่อหรืออีเมล และเรียงชื่อ ใช้งานล่าสุด พื้นที่ไฟล์ Token หรือค่าใช้จ่าย
  Token และค่าใช้จ่ายใช้ข้อมูลรายเดือนจาก AI องค์กรในสกุล USD

## 2026-12-06 · รูปโปรไฟล์ของผู้ใช้ Webapp

- ผู้ใช้เลือก JPG, PNG หรือ WebP จากเครื่อง ตัดภาพตรงกลางและบันทึกรูปย่อกับบัญชี
  รูปแสดงในโปรไฟล์และแถบข้าง ใช้ภาพวาดหรือตัวอักษรแทนได้

## 2026-12-06 · ดูและลบไฟล์จากแผงเอกสารในแชต

- เปิดตัวอย่าง PDF, Word, Excel, PowerPoint, PNG/JPG/WebP, TXT, Markdown และ CSV ในแท็บ **เอกสาร**
  โดยใช้ตัวแสดงเดียวกับหน้าเอกสาร ดาวน์โหลดไฟล์ต้นฉบับได้จากตัวอย่าง
- แสดงชื่อไฟล์ที่จะลบและขอให้ยืนยัน ใช้สิทธิ์ Workspace และการลบเดิมของ Gateway
- ผ่าน `check`, `test` (147), `test:db` (29), `build` และ Playwright บน Linux
  ทดสอบตัวอย่าง PDF หลายหน้า, Word, PowerPoint, PNG, CSV และ Markdown บนจอคอม
  พร้อมเปิดดู ดาวน์โหลด ยกเลิกการลบ และยืนยันการลบ Excel บนมือถือจำลอง
- อัปเดตหน้าเว็บบน ik-node-01 ด้วย commit `c78b6a8` หน้าเว็บตรงกับบิลด์
  PDF worker ส่งเป็น JavaScript และ Gateway health ตอบ 200 ยังไม่ได้ตรวจบนมือถือจริงของผู้แจ้ง

## 2026-12-06 · เปิดไฟล์ Workspace จากแผงผลงานในแชต

- เพิ่มแท็บ **เอกสาร** คู่กับ **ร่างผลงาน** ในแผงขวา แสดงไฟล์ตาม Workspace ของงานที่เปิด
  ใช้ทางดาวน์โหลดเดิมของ Gateway และเก็บร่างที่กำลังแก้เมื่อสลับแท็บ
- Playwright บน Linux ผ่านการสลับแท็บโดยเก็บร่างที่ยังไม่บันทึกบนจอคอม และดาวน์โหลด Excel
  ที่มีเนื้อหาตรงกับต้นฉบับบนมือถือจำลอง โดยแสดงเฉพาะไฟล์ใน Workspace ของงาน
- ผ่าน `check`, `check:engine-pin`, `test` (147), `test:db` (29), `test:engine` (219) และ `build`
- อัปเดตหน้าเว็บบน ik-node-01 ด้วย commit `3d3ecf6` ตรวจ hash ของหน้าเว็บและ service worker ตรงกับบิลด์
  ไฟล์ JavaScript และ Gateway health ตอบ 200 ยังไม่ได้ตรวจบนมือถือจริงของผู้แจ้ง

## 2026-12-06 · สร้าง Excel ใน Webapp และดึงงานเมื่อกลับมาเปิดบนมือถือ

- Cloud Workspace เพิ่ม `sheet_create` ด้วยตัวสร้าง .xlsx ของ Desktop เก็บไฟล์ใน Workspace ที่ทำงานอยู่
  รักษารหัสที่มีศูนย์นำหน้า รองรับสูตรที่ตัวสร้างตรวจแล้ว และใช้ชื่อใหม่เมื่อพบไฟล์เดิม
- หน้าเอกสารเปิดได้ทั้งไฟล์ในพื้นที่ส่วนตัวและ Workspace ที่เลือก เมื่อกลับมาเปิด Webapp จะดึงรายการงานและข้อความในแชตที่เปิดไว้
  โดยเก็บข้อความที่กำลังพิมพ์และร่างที่ยังแก้ค้างไว้
- PWA ตรวจหาเวอร์ชันเมื่อกลับมาเปิด และใช้ปุ่มอัปเดตเดิมเพื่อให้ผู้ใช้บันทึกร่างก่อนเปิดเวอร์ชันใหม่
- บน ik-node-01 ทดสอบสร้าง .xlsx ผ่าน systemd + Bubblewrap ดาวน์โหลดผ่าน Gateway ได้ 200 และผู้ใช้อื่นได้ 404
  เปิดไฟล์ด้วย ExcelJS แล้วยืนยันรหัสและสูตร Playwright บน Linux ผ่านการกลับมาเปิดมือถือหลังสร้างข้อความ งาน และไฟล์จากอีกเซสชัน
- ผ่าน `check`, `check:engine-pin`, `test` (147), `test:db` (29), `test:engine` (219) และ `build`
- Deploy โค้ด `7977d28` บน ik-node-01 แล้ว หน้าเว็บ ไฟล์ service worker และ health check บน `:10000` ตรวจผ่าน
  การตรวจบนมือถือจริงของผู้แจ้งยังเหลือ

## 2026-12-06 · ย้าย Gateway ไป systemd และทดสอบกู้คืนบน ik-node-01

- ย้าย Gateway จาก Docker ไปเป็น `step-gateway.service` แบบ systemd user และเปิด Bubblewrap ต่อ Workspace
  Gateway และ ASR ใช้ commit `364a360` จาก PR แก้ไข เว็บใช้บิลด์ main `3c4d2a5` หน้าเว็บและ `:10000/gateway/healthz`
  ตอบ 200 ผ่าน Tailscale
- กู้สำเนาก่อนสลับลงโฟลเดอร์ชั่วคราว ตรวจ SHA-256 ผ่าน 166 ไฟล์ รวม SQLite 10 ฐาน ตรวจ manifest เดิม 18 ชุด
  ไม่พบไฟล์จากโฟลเดอร์พักเสียง อัปเดตสคริปต์ในงานสำรองรายวันให้ข้ามโฟลเดอร์ดังกล่าว
- คิวถอดเสียงจองช่องตั้งแต่เริ่มอัปโหลดและรอให้ ASR รับงานก่อนส่งเสียง เมื่อช่อง runtime เต็ม Gateway คืนช่องจากตัวที่ว่าง
  Typhoon ASR บนเครื่องจริงถอดเสียงภาษาไทยที่สังเคราะห์ด้วย eSpeak NG ความยาว 10 วินาทีได้
- โหลดสังเคราะห์ในโฟลเดอร์แยก 181 วินาที ผู้ใช้ 6 บัญชี สลับผ่าน 3 runtime สูงสุด
  สำเร็จ 405 งานแชตและ 405 บทถอดเสียงโดยใช้ AI และ ASR จำลอง RSS ของโปรเซสทดสอบ 140.6 MiB ตอนเริ่ม
  สูงสุด 155.7 MiB ระหว่างโหลด และ 156.1 MiB หลังปิด runtime หน่วยความจำรวมของ runtime สูงสุด 658.6 MiB
  ส่ง SIGKILL ให้ runtime หนึ่งตัวแล้วต่อแชตเดิมได้ กู้สำเนาไปยังโฟลเดอร์แยกแล้วเปิดประวัติแชตและบทถอดเสียงได้
- ผ่าน `check`, `check:engine-pin`, `test` (147), `test:db` (29), `test:engine` (218), `build` และ Playwright
  บน Linux สองกรณี คืออัดเสียงแล้วเปิดบทถอดเสียง และเปิดแชตเดิมหลังรีโหลด
- ยังต้องตรวจด้วยบัญชีและไมค์ของพนักงานจริง

## 2026-12-06 · ตรวจเส้นทางอ่านใบเสร็จและอัดเสียงหลังรวม Gateway sandbox

- PR #135 รวมเข้า main ที่ `5a33e07` รายละเอียดการสลับจาก Docker ไปใช้ systemd + Bubblewrap อยู่ในบันทึกด้านบน
- ใบเสร็จกลับไปตรวจความสามารถของโมเดลในงานถัดไปเมื่อ `/models` ขัดข้อง แทนการจำว่าอ่านภาพไม่ได้ 10 นาที
  ผลตรวจและประวัติแสดง AI อ่านภาพหรือ Typhoon OCR ชื่อโมเดลที่ได้รับ เหตุผลที่ใช้ OCR และเวลารวม โดยไม่เพิ่มเนื้อหาใบเสร็จลงข้อมูลวินิจฉัย
- เพิ่ม Playwright ส่งเสียงสังเคราะห์จาก Web Audio เข้า MediaRecorder ด้วยบัญชีทดสอบ แล้วเปิดไฟล์บทถอดเสียงจาก Workspace
  การยืนยันไมค์และ Typhoon จริงผ่าน `:10000` ต้องเข้าเครื่ององค์กร

## 2026-12-05 · หน้าตรวจใบเสร็จใช้บนมือถือได้ง่าย: ปุ่มถ่ายรูป ถ่ายต่อกันหลายใบ ปุ่มหลักติดล่างจอ

- เจ้าของขอ: หน้าตรวจใบเสร็จใช้ผ่านมือถือแล้ว ออกแบบ UI/UX ให้ใช้ง่าย มีปุ่มถ่ายรูป และ layout สำหรับมือถือ
- `web/src/ReceiptView.tsx` เปลี่ยนจากใบเดียวต่อครั้งเป็นรายการใบเสร็จของหน้า: จอสัมผัสมีปุ่มหลัก "ถ่ายรูปใบเสร็จ" (`capture="environment"` เปิดกล้องหลังตรง) และ "เลือกรูปหรือ PDF" (เลือกได้หลายไฟล์) จอเมาส์ยังเป็น "เลือกใบเสร็จ"
- แถบรูปย่อแสดงใบที่เพิ่มไว้ สถานะเป็นจุดที่มุม (กำลังอ่าน/รอตรวจผล/บันทึกแล้ว/อ่านไม่สำเร็จ) ไม่มีข้อความ ปุ่มกล้องและคลังรูปอยู่ท้ายแถบเพื่อถ่ายใบถัดไป
- กด "ตรวจใบเสร็จ N ใบ" ขออนุญาตครั้งเดียว (บอกจำนวนงานที่นับ) แล้วอ่านทีละใบตามคิว เพราะ Gateway อ่านได้ทีละใบต่อคน; ผลใบแรกเปิดให้ตรวจทันทีขณะใบอื่นยังอ่าน; หยุดทั้งชุดเมื่อเริ่มงานไม่ได้หรือถูกปฏิเสธสิทธิ์ ใบที่เหลือรอให้กดใหม่ ไม่ส่งซ้ำเอง
- ปุ่มหลักหนึ่งปุ่มติดล่างจอ (`.receipt-actionbar`, sticky): ตรวจ N ใบ → กำลังอ่านใบที่ x จาก y → ช่องยืนยัน + บันทึกผลตรวจ → ใบถัดไป; ซ่อนเมื่อแป้นพิมพ์เปิด; ดาวน์โหลด หมุน เอาออก เป็นไอคอนบนภาพ
- มือถือ (≤720px): ซ่อนคำอธิบายใต้หัวหน้า รายการ 3 ข้อ และชื่อไฟล์; ช่องกรอก 16px (iOS ไม่ซูม) ปุ่มสูง 44–48px; ประวัติแสดง 8 รายการแรก
- iOS: `accept` ระบุ jpeg/png/webp (ไม่ใช้ image/*) ให้ Safari แปลง HEIC เป็น JPEG; กล้อง iPhone ตั้งชื่อทุกรูป `image.jpg` จึงตั้งชื่อใหม่ `ใบเสร็จ-YYYYMMDD-HHMMSS.jpg`; ภาพตัวอย่างและลายนิ้วมือ (sha256) อ่านจากไฟล์ในเครื่อง ไม่ดาวน์โหลดซ้ำผ่านเน็ตมือถือ
- ข้อความขออนุญาตเดิมบอกว่า "ภาพไม่ถูกส่งให้ AI" แต่ Gateway ส่งภาพให้ AI อ่านเมื่อโมเดลรับภาพ (`STEP_RECEIPT_VISION`): `GET /api/receipts/status` เพิ่ม `pictures` (`ReceiptService.readsPicturesFor`) และหน้าเว็บบอกตามจริง ("ส่งภาพ … ให้ AI ขององค์กรอ่าน")
- ทดสอบ: `server/test/gateway-receipts.test.ts` (status บอก pictures), e2e `test/e2e/employee.spec.ts` "on a phone, receipts are photographed one after another…" (mobile), ปรับ e2e เดิมให้ตรงปุ่มใหม่
- ข้อจำกัด: ยังไม่ได้ลองบน iPhone/Android จริงและในเบราว์เซอร์ของ LINE (ลองใน Chromium จำลอง iPhone 13 เท่านั้น); LINE ในแอปล็อกอิน Google ไม่ได้ (Google บล็อก webview) ต้องเปิดใน Safari/Chrome
- ยังไม่ deploy

## 2026-12-05 · ถอดเสียงประชุมบนเว็บแบบ Desktop (Typhoon ASR บน ik-node-01)

- เจ้าของถาม "Typhoon ASR Real time ใน Desktop นำมาใช้ถอดประชุมได้ไหม แบบ Desktop" แล้วเลือก "แบบ Desktop" (อัดแล้วถอดหลังจบ ไม่ใช่ข้อความสด)
- ตัวถอดเสียง `server/src/meeting-asr` + `deploy/thai-asr`: container ไม่มีเครือข่าย รับงานผ่าน unix socket, ffmpeg → 16 kHz, ตัดตามช่วงเงียบ ≤ 25 วิ, Typhoon ASR ผ่าน sherpa-onnx ด้วยไฟล์/pin/ตัวติดตั้งของ Desktop รายละเอียดใน `docs/meeting-audio.md`
- Gateway `server/src/gateway/meeting-audio.ts`: รับเสียง คิวทีละไฟล์ บันทึกบทถอดความเป็น `.md` ใน Workspace ลบเสียงทันที โควตา 240 นาที/คน/วัน
- เว็บใช้ตัวอัดเสียงและแถบอัดเสียงของ Desktop (`harness/desktop/src/meeting-recorder.tsx`) ผ่าน `web/src/meeting-audio.ts`; สไตล์แถบซิงก์จาก Desktop (`scripts/sync-chat-styles.mjs`); ปุ่มไมค์ขึ้นเมื่อเลือก Skill สรุปประชุม/รายงานการประชุม และแนบไฟล์เสียงได้; มีปุ่มด่วน "สรุปมติและ Action Items" / "ร่างรายงานการประชุม" แบบ Desktop
- วัดบน ik-node-01 (FLEURS ไทย, `~/asr-bench`): ป้อนรวด 230 วิ CER 13.6% จึงตัดตามช่วงเงียบ; ผ่าน container จริงของ PR นี้ CER 8.04% (WAV) / 8.28% (WebM) เร็วราว 26 เท่าของเวลาจริง RAM 1.64 GiB
- sherpa-onnx-offline พิมพ์ path ไฟล์ทาง stderr และผล JSON ทาง stdout: อ่านผลจาก stdout ตามลำดับไฟล์เท่านั้น
- ทดสอบ: `server/test/meeting-audio.test.ts` (ตัดท่อน, WAV, รูปแบบบทถอดความ, เจ้าของเท่านั้น, คิว, ยกเลิก, โควตา, ไฟล์ไม่ใช่เสียง/เงียบ, ไม่ทิ้งไฟล์เสียง), `test/meeting-audio-web.test.ts`
- ยังไม่ deploy: ต้องติดตั้ง container, mount socket เข้า Gateway, ตั้ง `STEP_ASR_SOCKET`, nginx `client_max_body_size` (ตอนนี้ 30m) และ `Permissions-Policy` ต้องเป็น `microphone=(self)` (เจ้าของต้องพิมพ์อนุมัติ)

## 2026-12-05 · AI gateway: โมเดลทดลองบนเซิร์ฟเวอร์ของเราเอง (Qwen 3.5 9B บน Colab) เฉพาะบางคน

- เจ้าของรัน Qwen 3.5 9B ด้วย Ollama บน Colab ผ่าน Cloudflare Tunnel + API key ทดสอบผ่านแล้ว อยากลองใช้ผ่าน "AI ขององค์กร" โดยไม่ใส่ key ลง Desktop หรือเว็บ
- `server/src/ai-proxy/config.ts`: โมเดลมี `endpoint` (`baseUrlFile`, `keyFile`, `connectTimeoutSeconds`, `reasoningEffort`) และ `allowUsers`; โมเดลที่จำกัดคนเป็น default หรือ `routes.images` ไม่ได้
- `server/src/ai-proxy/proxy.ts`: อ่านที่อยู่และ key จากไฟล์ทุกคำขอ (https เท่านั้น ยกเว้น loopback, key ต้อง chmod 600) ส่งเฉพาะฟิลด์ OpenAI ไม่ถาม OpenRouter เรื่องค่าใช้จ่าย เซิร์ฟเวอร์ไม่พร้อม/ไม่ตอบ/ไม่มีที่อยู่ → `fallback` 1 ครั้ง; `/v1/models` และ chat ซ่อนโมเดลจากคนที่ไม่อยู่ใน `allowUsers` (รวมโมเดล Workspace ที่ผู้ดูแลเลือก)
- `deploy/ai-gateway/set-own-server.sh`: เจ้าของวาง BASE_URL / พิมพ์ key บน server เอง แล้วตรวจ `/models` ให้
- ทดสอบ: `server/test/ai-proxy-own-server.test.ts` (8 เคส)
- ยังไม่ deploy: ต้อง checkout ใน `~/step-ai-gateway/app` + restart `step-ai-gateway` และเพิ่ม `step-colab` ใน `ai-gateway.json` (เจ้าของอนุมัติ)

## 2026-12-05 · แชตยาวบนเว็บ: สมุดงานของแชต + อ่านข้อความเก่าตรงตัว (เฟส 3 ของแผนแชตยาว)

- `harness` → `desktop-v0.6.55`: engine ส่ง `<chat_notes>` ทุกรอบของแชต (ไม่ถูกย่อ) และเมื่อแชตถูกย่อจะบอก AI ว่ารอบ 1–N ถูกสรุปไว้ ให้เปิดอ่านตรงตัวด้วย `session_search` `chat_read` แทนการเดา
- `server/src/workspace-tools.ts`: `session_search` รับ `args.action=chat` (ค้นรอบของแชตนี้) และ `chat_read` (อ่านรอบเดียวตรงตัว, `args.offset`) จาก `session-history.ts` ของ Desktop
- สมุดงาน: `server/src/workspace/chat-notebook.ts` (สูงสุด 20 บันทึก × 500 ตัวอักษร ไม่ซ้ำ บันทึกเดิมคงเวลาเดิม, รายการเอกสาร STeP ที่คำตอบใช้), runtime `chatNotes` / `chatNotesSave` (ปฏิเสธระหว่างงานกำลังรัน), Gateway `GET`/`PUT .../conversations/:id/notes`
- เว็บ: ปุ่ม "สมุดงาน" ข้างตัวเลือก AI ใต้ช่องพิมพ์ (`web/src/ChatNotes.tsx`) สไตล์คัดจาก Desktop `chat.css` (`.chat-notes`)
- ทดสอบ: `server/test/web-chat-notebook.test.ts`, `server/test/workspace-engine.test.ts` (บันทึกถึง AI ในรอบถัดไป), e2e "the chat notebook keeps notes…"

## 2026-12-05 · หน้าผู้ดูแลเห็นว่าใครออนไลน์อยู่ พร้อมรูปโปรไฟล์ Google

- เจ้าของขอ "ทำให้เห็นสถานะว่าใครออนไลน์อยู่พร้อมรูปโปรไฟล์ของเขา" รอบนี้ทำในแท็บผู้ดูแลระบบก่อน (พนักงานทั่วไปยังไม่เห็น)
- ออนไลน์ = มีคำขอที่ลงชื่อแล้วภายใน 3 นาที (`server/src/gateway/presence.ts` เก็บในหน่วยความจำเท่านั้น รีสตาร์ตแล้วเริ่มว่าง) เว็บเรียก `GET /api/presence` ทุก 1 นาทีขณะเปิดแอป และทันทีเมื่อกลับมาที่แท็บ ไม่ส่งว่ากำลังทำอะไร
- ชื่อและรูป: ID token ของ Google มี `name` / `picture` ตอนล็อกอิน Gateway เก็บลง `accounts` ใน `gateway-quotas.sqlite` (เพิ่มคอลัมน์ `name`, `picture` ให้ไฟล์เดิมเอง) รับเฉพาะ URL `https://lh3-6.googleusercontent.com/...`
- รูปส่งให้หน้าเว็บผ่าน `GET /api/admin/photos/:id` เป็น data: URL ขนาด 96px (`server/src/gateway/photos.ts`, cache 6 ชม., ไม่เกิน 256 KB, เฉพาะ jpeg/png/webp/gif) จึงไม่ต้องแก้ CSP ของ nginx และ browser ของพนักงานไม่ติดต่อ Google เอง
- `GET /api/admin/online` (ผู้ดูแลเท่านั้น) ตอบ id, อีเมล, ชื่อ, มีรูปไหม หรือรูปวาดที่พนักงานเลือกในโปรไฟล์ ไม่มีชื่องาน/แชต; `GET /api/admin/members` เพิ่มฟิลด์เดียวกัน
- เว็บ (`web/src/CloudUsage.tsx`): ช่องแรกของ "วันนี้" เป็น "ออนไลน์ตอนนี้" รูปซ้อนกัน (เกิน 6 คนเป็น +N) + จำนวน และ "เข้าใช้วันนี้ x / y คน" อัปเดตทุก 30 วินาที; รายชื่อสมาชิกมีรูปและจุดเขียวสำหรับคนที่ออนไลน์ แสดงชื่อ Google แทนอีเมลเมื่อมี
- ข้อจำกัด: คนที่ล็อกอินค้างไว้ก่อน deploy (cookie 15 วัน) จะยังไม่มีรูป Google จนกว่าจะล็อกอินใหม่ ระหว่างนั้นแสดงรูปวาดในโปรไฟล์หรืออักษรแรกของชื่อ
- ทดสอบ: `server/test/gateway-members.test.ts` (ออนไลน์/หมดเวลา 3 นาที, เฉพาะผู้ดูแล, URL รูปไม่หลุดถึงหน้าเว็บ, cache รูป, ปฏิเสธ host อื่น), `server/test/gateway-auth.test.ts` (ชื่อ/รูปจาก token), e2e `test/e2e/cloud-workspace.spec.ts` "the administrator sees who is online now"
- ยังไม่ deploy

## 2026-12-05 · Sandbox แยก runtime ของแต่ละ Workspace (systemd scope + Bubblewrap)

- ก่อนหน้า: Gateway บน ik-node-01 เปิด runtime เป็น process ลูกธรรมดา (uid เดียวกัน) runtime เห็นข้อมูลทุกคนใน `/data` และ `/proc/<gateway>/environ` ที่มี secret ส่วน `isolated` เดิมใช้ได้เฉพาะ provider จำลอง
- `STEP_RUNTIME_SANDBOX=bwrap|systemd` (`process-driver.ts`): runtime จริงรันใน Bubblewrap ที่ใช้ network ของ host, เห็นเฉพาะโฟลเดอร์ Workspace ของตัวเอง, PID namespace ของตัวเอง; `systemd` ครอบด้วย `systemd-run --user --scope` จำกัด RAM (`1G`, ปิด swap), CPU (`200%`), task (`256`) ต่อ runtime
- Gateway probe sandbox ตอนเริ่ม ถ้าเปิดไม่ได้หรือยังเห็นไฟล์นอก Workspace/process ของ host จะไม่เริ่ม ไม่มี fallback
- Docker บล็อก user namespace จึงต้องรัน Gateway เป็น `systemd --user` บน host: `deploy/gateway-host/step-gateway.service` และขั้นตอนย้าย/ย้อนกลับใน [runtime-sandbox.md](runtime-sandbox.md)
- ทดสอบ: `server/test/workspace-runtime.test.ts` (ค่าตั้งผิดถูกปฏิเสธ, argument ของ scope, sandbox ต่อ loopback ได้แต่อ่าน Workspace อื่น/symlink/environ ของ Gateway ไม่ได้, runtime จริงตอบผ่าน AI จำลองบน loopback ใน sandbox) โหมด systemd ข้ามบนเครื่องที่ไม่มี systemd --user
- ยังไม่ได้ deploy: ต้องย้าย Gateway ของ ik-node-01 ออกจาก Docker ตาม runtime-sandbox.md หลังเจ้าของอนุมัติ network ของ runtime ยังเป็นของ host (ขั้นต่อไป)

## 2026-12-05 · ย้าย engine ไป Desktop 0.6.54

- `harness` → `desktop-v0.6.54` (830abb6): คำขอ "นัดประชุม…" ทั่วไปเลือก Skill `step-calendar-scheduler` (ลงปฏิทินองค์กร calendar@) ให้เอง ยกเว้นบอก "ปฏิทินส่วนตัว" / ดูนัด / สรุปประชุม (Harness #483, เจ้าของเลือก 2026-12-05) ไม่มีไฟล์ web หรือ CSS ต้องซิงก์

## 2026-12-05 · ย้าย engine ไป Desktop 0.6.53

- `harness` → `desktop-v0.6.53` (52a0c00): แชตยาวย่อเฉพาะเมื่อจำเป็นและใช้สรุปเดิมซ้ำ, เก็บคำขอของพนักงานตรงตัวได้ถึง 40 ข้อ, สรุปยาวขึ้น (4,000 token), เรียง prompt ให้ส่วนที่ไม่เปลี่ยนอยู่หน้าเพื่อให้ cache ได้ (เฟส 2 ของแผนแชตยาว) และ Skill ฉบับร่าง `step-calendar-scheduler` (เปิดบนเว็บผ่าน `WEB_DRAFT_SKILLS` แล้ว)

## 2026-12-05 · เว็บลง Google Calendar ไม่ได้: Gateway ไม่รับคำขอเขียน Google จาก runtime

- อาการ (เจ้าของ, :10000, 2026-12-05): สร้างนัดได้ `INVALID_GOOGLE_INPUT` ครั้งแรก แล้ว `TOOL_UNAVAILABLE` ทุกครั้งต่อมา
- สาเหตุหลัก: runtime ส่ง `googleWrite` หลังพนักงานกดยืนยันในแชต แต่ `manager.host` ใน `server/src/gateway/http.ts` รับแค่ `googleRead` จึงตอบ `TOOL_UNAVAILABLE` การเขียน Google จากแชตบนเว็บ (นัด งาน Gmail Docs/Sheets) ใช้ไม่ได้เลยตั้งแต่เพิ่มการเขียนใน ADR 0002
- แก้: Gateway รับ `googleWrite` เฉพาะ run ที่กำลังทำงานของเจ้าของที่อนุญาต Google และไม่ใช่งานตั้งเวลา (`RunService.googleWriteRun`) เขียนด้วย token ของเจ้าของผ่าน `GoogleService.write` และบันทึก audit `google.write` โดยไม่เก็บรายละเอียดนัด
- ครั้งแรกล้มเพราะโมเดลส่ง `description` แต่เครื่องมือรับ `text`: `calendarBodyAlias` ใน `server/src/workspace-tools.ts` เปลี่ยนชื่อให้สำหรับ `calendar.createEvent` / `calendar.updateEvent`
- ทดสอบ: `server/test/gateway-google.test.ts` (เขียนสำเร็จ, operation อ่านถูกปฏิเสธ, run จบแล้ว/งานตั้งเวลาเขียนไม่ได้), `server/test/org-email-and-google-writes.test.ts`
- บัญชีต้องเชื่อมบริการ Calendar แบบเขียน (`calendar`) ไม่ใช่แค่ `calendar-read` ไม่อย่างนั้นจะได้ `GOOGLE_SCOPE_MISSING`

## 2026-12-05 · งานยาวบนเว็บ: อนุมัติแผนแล้ว AI ทำต่อเอง พร้อม checklist (เฟส 4 ของแผนแชตยาว)

- ก่อนหน้า: เครื่องมือ `plan` บนเว็บไม่ถามพนักงานก่อน และไม่มีอะไรทำต่อหลังคำตอบจบ งานหลายขั้นจึงค้างครึ่งทางจนพนักงานพิมพ์สั่งต่อเอง
- `server/src/workspace-tools.ts`: `plan` ถามอนุมัติผ่านการ์ดคำถาม (`อนุมัติแผน ทำต่อได้เลย` / `ขอแก้แผนก่อน`) แผนที่อนุมัติเก็บใน `session.workPlan` เหมือน Desktop และ `plan_update` ติ๊กขั้นในแผนเดียวกัน
- `server/src/workspace/runtime-main.ts`: เมื่อแผนเพิ่งได้รับอนุมัติใน run นี้และยังมีขั้นค้าง runtime ทำต่อเองด้วย workflow `execute` ของ engine (ไม่เกิน 3 รอบ / 50k token / 10 นาที, ไม่เพิ่มข้อความผู้ใช้) งานเดินต่อบน server แม้ปิดเบราว์เซอร์ ส่ง event `plan` ทุกครั้งที่แผนเปลี่ยน
- Gateway: `GET .../conversations/:id/plan` และ `continuePlan` ใน `POST .../runs` (ปฏิเสธ `PLAN_REQUIRED` ถ้าไม่มีแผนที่อนุมัติหรือไม่มีขั้นค้าง)
- เว็บ: `web/src/WorkPlanChecklist.tsx` แสดง "แผนงาน เสร็จ x/y" เหนือช่องพิมพ์ อัปเดตสด พับเมื่อเสร็จครบ ปุ่ม "ทำต่อตามแผน" เมื่อหยุดเพราะครบรอบ สไตล์คัดจาก Desktop `draft.css` (`.work-plan`) ผ่าน `scripts/sync-chat-styles.mjs`
- ทดสอบ: `server/test/web-plan.test.ts`, `server/test/workspace-engine.test.ts` (AI จำลองวางแผน → อนุมัติ → ทำ 2 รอบเอง → completed, ข้อความผู้ใช้ 1 ข้อความ), e2e `test/e2e/cloud-workspace.spec.ts` "an approved plan shows as a checklist…"
- ความจำข้ามแชต: เว็บมีความจำของ Gateway + `session_search` อยู่แล้ว ยังไม่เพิ่มในรอบนี้
- ยังไม่ deploy

## 2026-12-05 · แชตยาวบนเว็บ: บอกขนาดหน้าต่าง context ของโมเดลองค์กร (เฟส 1 ของแผนแชตยาว)

- ปัญหา: engine ไม่รู้ขนาดหน้าต่างของ `step-chat` (AI gateway ไม่ส่ง `context_length`, runtime ไม่มี `contextWindow`) จึงย่อแชตตั้งแต่ 48,000 token ทั้งที่ DeepSeek V4.1 Flash รับได้ 1M ย่อแล้วเหลือสรุปสั้นและข้อความล่าสุดไม่กี่รอบ
- `server/src/ai-proxy/config.ts` + `proxy.ts`: โมเดลมี `contextWindow` (ไม่บังคับ) และ `/v1/models` ส่งเป็น `context_length` / `top_provider.context_length` ให้ Desktop
- `server/src/gateway/main.ts` + `workspace/contract.ts` + `runtime-main.ts`: `STEP_AI_CONTEXT_WINDOW` ส่งไปกับสิทธิ์ใช้ AI ของ runtime เป็น `contextWindow` ของ connection (engine ใช้ 60% ของหน้าต่าง, 128k → ราว 76,800 token)
- ทดสอบ: `server/test/ai-proxy.test.ts` (context_length), `server/test/workspace-engine.test.ts` (ไฟล์แนบสองฉบับรวม ~54k ตัวอักษรไทยถึง AI ครบเมื่อมีหน้าต่าง 128k และถูกย่อเมื่อไม่มี)
- deploy (รอเจ้าของอนุมัติ): ใส่ `"contextWindow": 128000` ที่ step-chat และ step-long ใน `~/step-ai-gateway/ai-gateway.json` และ `STEP_AI_CONTEXT_WINDOW=128000` ใน gateway.env แล้ว restart ทั้งสอง ไม่ตั้ง = พฤติกรรมเดิม
- เฟส 2 (Harness): ย่อแชตไม่ทุกรอบ, สรุปยาวขึ้น, เก็บข้อความผู้ใช้ตรงตัว, เรียง prompt ให้ cache ได้ — เว็บได้ผลเมื่อเลื่อน pin ไป Desktop release ถัดไป

## 2026-12-05 · AI gateway ถามซ้ำแบบปิด reasoning เมื่อคำตอบว่าง แล้วส่งต่อโมเดลสำรอง

- หลัง deploy #127 แชตเดิมยังพัง: log ใหม่แสดง `ai stream empty answer step-chat stop reasoning=3863` และรอบถามซ้ำของเว็บก็ว่างเหมือนกัน (คำขอเดิมเป๊ะจึงได้ผลเดิม) 4 ครั้งติดใน 2 run
- `server/src/ai-proxy/proxy.ts`: stream ส่งต่อทีละ event เมื่อเห็นว่าจบปกติแต่ไม่มีคำตอบและไม่มี tool call จะเก็บท้าย (finish + `[DONE]`) ไว้ แล้วถามโมเดลเดิมซ้ำแบบ `reasoning: { enabled: false }` ถ้ายังว่างส่งให้ `emptyAnswerFallback` (ค่าใหม่ใน `config.ts` ต่อโมเดล) ช่วยทั้งเว็บและ Desktop ที่ใช้ "AI ขององค์กร"
- ทดสอบ: 5 เคสใหม่ใน `server/test/ai-proxy.test.ts` รวมเคสที่ engine (`compatibleRun`) อ่าน stream ที่กู้แล้วได้คำตอบเดียว
- deploy: ต้องตั้ง `"emptyAnswerFallback": "step-read"` ที่ step-chat และ step-long ใน `~/step-ai-gateway/ai-gateway.json` (ต้องให้เจ้าของอนุมัติ) ไม่ตั้งก็ยังได้รอบปิด reasoning

## 2026-12-05 · AI ตอบกลับมาว่าง ถามซ้ำ 1 ครั้งก่อนขึ้น PROVIDER_STREAM_INCOMPLETE

- อาการ (2026-12-04 17:26 UTC, :10000): แชตเบิกค่าเดินทางถามต่อ "จาก step ไปหอประชุม มช" แล้วขึ้น "ทำรายการไม่สำเร็จ" `PROVIDER_STREAM_INCOMPLETE` หลังเครื่องมือ 4 ครั้ง ledger ของ AI gateway บันทึกรอบสุดท้ายว่า `ok` (out 422 token) แต่ไม่มีข้อความคำตอบเลย คือ DeepSeek (step-chat) ส่งความคิด (reasoning) อย่างเดียวแล้วปิด stream ปกติ engine (`compatible.js`) จึงโยน error ทันที แชตเดียวกันเคยเป็นแบบเดียวกันตอน 16:06 UTC และกดลองใหม่แล้วผ่าน
- `server/src/empty-answer-retry.ts` (`emptyAnswerRetryAdapter`) ครอบ adapter ใน `server/src/workspace/runtime-main.ts`: ถ้าได้ `PROVIDER_STREAM_INCOMPLETE` ถามคำขอเดิมซ้ำ 1 ครั้ง ข้อความที่แสดงไปแล้ว (stream ขาดกลางทาง) ถูกถอนก่อน ถ้าถอนไม่ได้จะไม่ถามซ้ำ token ของรอบที่ล้มยังนับรวม ยกเลิกแล้วไม่ถามซ้ำ ล้มซ้ำ 2 ครั้งยังขึ้น error เดิม
- AI gateway (`server/src/ai-proxy/proxy.ts`) log บรรทัด `ai stream empty answer <model> <finish_reason> reasoning=<chars>` เมื่อ stream จบปกติแต่ไม่มีคำตอบและไม่มี tool call (นับขนาดอย่างเดียว ไม่เก็บข้อความ)
- ทดสอบ: `server/test/empty-answer-retry.test.ts`
- ยังไม่ทำ: Desktop ใช้ engine เดียวกันและอาจเจอแบบเดียวกันบน "AI ขององค์กร" ถ้าจะแก้ต้องเป็น Harness PR

## 2026-12-04 · แก้จุดที่พบจากการตรวจ #124/#125

- เปิดเว็บ: เจ้าของเลือก (2026-12-04) ให้บล็อกเว็บภายใน มช. `server/src/web-scope.ts` บล็อกโดเมน `cmu.ac.th` และช่วง IP ของ AS17479 ยกเว้น `www.step.cmu.ac.th` ทั้งเครื่องมือ `web_fetch`/`browser`/`web_extract` (ตรวจชื่อ, redirect และที่อยู่ที่ต่อจริงผ่าน resolver ของ `fetchPublic`) และการอ่านหน้าผลค้นแบบ web-first ปรับได้ด้วย `STEP_WEB_BLOCK_DOMAINS`, `STEP_WEB_BLOCK_RANGES`, `STEP_WEB_ALLOW_HOSTS` (ค่าว่าง = ปิดรายการนั้น)
- browser sidecar: Chromium ต่อออกผ่าน `server/src/browser/egress-proxy.ts` เท่านั้น (loopback ไม่ข้าม proxy, WebRTC ห้าม UDP นอก proxy) proxy resolve ชื่อครั้งเดียวแล้วต่อที่อยู่นั้น จึงกัน WebSocket, worker และ DNS rebinding ไปหา host/Docker/intranet ได้ ทดสอบกับ Chromium จริงแล้ว: เปิดหน้า, fetch และ WebSocket ไป 127.0.0.1 ถูกปฏิเสธทั้งหมด คลิกได้เฉพาะลิงก์และปุ่มที่ไม่อยู่ในฟอร์ม และนับคำขอพร้อมกันก่อน await
- `artifact_save`: บันทึกเป็นไฟล์ชั้นบนสุดชื่อปลอดภัยแบบเดียวกับอัปโหลด (`server/src/file-names.ts`) จึงขึ้นในรายการไฟล์บนเว็บ ไม่เขียนทับไฟล์เดิม (ชื่อซ้ำได้ " (2)" ผ่าน hard link) และจำกัด 10 ไฟล์ต่อรอบ
- แท็กเครื่องมือ: รับ `{"name","arguments"}` (Qwen/OpenAI) และ `{"name","input"}` ด้วย แท็กที่อ่านไม่ได้กลายเป็น step-tool ที่ ToolLoop ขอให้ส่งใหม่ แท็กดิบจึงไม่ค้างในคำตอบ
- ข้อความสถานะสั้นลง: "กำลังอ่านเว็บ", "กำลังค้นไฟล์", "กำลังอ่านตาราง", "กำลังค้นงานเก่า", "กำลังวางแผน", "กำลังบันทึกไฟล์"
- ยังไม่ได้ deploy และยังไม่ได้ลองเปิดเว็บจริงผ่าน sidecar (container ทดสอบไม่มี DNS ภายนอก)

## 2026-12-04 · เปิด Skill ฉบับร่าง "นัดประชุมลงปฏิทินองค์กร" บนเว็บ

- เพิ่ม `step-calendar-scheduler` ใน `WEB_DRAFT_SKILLS` (`server/src/gateway/skills.ts`) และชื่อไทยใน `packages/harness-core/src/skill-labels.ts` ตามที่เจ้าของขอเพิ่ม Skill นัดหมายลง Google Calendar ยังคงสถานะ draft ไม่ได้อนุมัติแทนผู้มีอำนาจ
- Skill อยู่ใน Harness PR #478 (merge แล้ว 2026-12-05) จะขึ้นบนหน้า Skills ของเว็บเมื่อเลื่อน harness pin ไป Desktop release ที่มี Skill นี้ ก่อนหน้านั้นรายการนี้ไม่มีผล
- ทดสอบ: `server/test/gateway.test.ts`

## 2026-12-04 · แปลงคำสั่งเครื่องมือ <tool_use> / <tool_call> เป็น step-tool ก่อนเข้า ToolLoop

- เพิ่ม `server/src/tool-format.ts` (`normalizingToolAdapter`, `normalizeToolTagReply`, `stripStreamingToolTags`) และต่อเข้า `server/src/workspace/runtime-main.ts` เพื่อแปลงแท็ก `<tool_use>` / `<tool_call>` ที่โมเดลบางรุ่นส่งออกมา (เช่นระหว่างเปิด `reference` หรือ `browser`) ให้เป็น `step-tool` JSON ให้ ToolLoop ทำงานจริงและไม่หลุดแท็กดิบออกแชท
- ทดสอบ: `server/test/tool-format.test.ts` (รวมเคส `afp-category-a` outline -> ตอบภาษาไทยจริง)

## 2026-12-04 · เพิ่มเครื่องมือ AI tool loop บน Cloud Workspace เทียบเท่า Desktop

- ขยาย `workspaceToolsHost` (`server/src/workspace-tools.ts`, `server/src/engine.ts`, `server/src/workspace/runtime-main.ts`) ให้รองรับ `web_search`, `web_fetch`, `browser`, `web_extract` (ใช้ `publicUrl` + `fetchPublic` DNS-pinned + `extractWeb` ของ Desktop ป้องกัน SSRF และตรวจ PII ในคำค้นและ URL), `search_files`, `sheet_read`, `session_search`, `plan`/`plan_update` และ `artifact_save`/`artifact_read` ในโฟลเดอร์ของ Workspace นั้น
- คงขอบเขตความปลอดภัยเดิม: ปิดการค้นและดึงเว็บเมื่อใช้ `local` AI หรือเมื่อไม่มีสิทธิ์ค้นเว็บ, จำกัดขอบเขต `filesDir` ห้าม `..` และ symlink, และปิด `terminal`/`repl_eval`/`browser_vault` บน Cloud
- เพิ่ม isolated headless Chromium sidecar (`server/src/browser/`, `deploy/browser/`) + `browser_control` (คลิก/รอผลแบบอ่านอย่างเดียว ปฏิเสธ action กรอกรหัส/คุกกี้/eval และตรวจ SSRF ทั้งระดับ DNS และ Chromium routing) + `smartExtractWeb` (ดึงเนื้อหาเต็มหน้าเมื่อ `<main>` มีแค่วิดเจ็ตสั้น) และส่งต่อ `STEP_BROWSER_URL` ผ่าน `engine.ts`/`runtime-main.ts` ให้คำขอเปิดเว็บใช้ tool loop จริง
- เพิ่มชุดทดสอบ `server/test/workspace-tools-parity.test.ts` และรัน `check`, `check:engine-pin`, `harness:reference`, `test`, `test:db`, `test:engine` และ `build` บน Linux (`ik-node-01`)

## 2026-12-04 · AI gateway ส่งคลังความรู้ที่แก้จากเว็บให้ Desktop

- `server/src/ai-proxy/knowledge-feed.ts`: เมื่อตั้ง `STEP_KNOWLEDGE_DATA_ROOT` แล้ว `GET /v1/knowledge/manifest.json` และไฟล์ที่ manifest ระบุจะใช้ได้กับผู้ที่ล็อกอิน Google ขององค์กรและได้รับเชิญ (ตรวจแบบเดียวกับคำขอ AI) ไฟล์ที่เลิกใช้แล้วจะไม่ถูกส่งออกไป ถ้ายังไม่มีคลังที่แก้จากเว็บจะตอบ 404 `knowledge_not_managed`
- ทดสอบด้วย `KnowledgePackManager` ของ Desktop จริงใน `server/test/ai-proxy-knowledge.test.ts`: ติดตั้งได้และตรวจ SHA-256 ครบ ถ้าไม่มีการล็อกอินจะถูกปฏิเสธ
- ยังต้องทำฝั่ง Desktop (Harness PR) ให้ส่งการล็อกอินองค์กรและเลือกแหล่งนี้เมื่อใช้ "AI ขององค์กร"

## 2026-12-04 · ผู้ดูแลแก้คลังความรู้ STeP จากหน้าเว็บ เก็บบนเครื่ององค์กร (ไม่ผ่าน GitHub)

- หน้า การตั้งค่า → คลังความรู้ STeP: ผู้ดูแลกด **เพิ่มเอกสาร** / **แก้ไข** / **เลิกใช้เอกสารนี้** ได้ เขียนเป็น Markdown หรือนำเข้าข้อความจากไฟล์ .md/.txt/.pdf/.docx มีแท็บดูตัวอย่าง และ **ประวัติรุ่น** สำหรับย้อนกลับ
- ทุกการเผยแพร่เป็นรุ่นใหม่ใน `<dataRoot>/knowledge-org/versions/<n>/` (documents.yaml + docs/knowledge/*.md + `knowledge-pack-manifest.json` รูปแบบเดียวกับ Knowledge Pack ของ Desktop) แล้วติดตั้งเป็น `<dataRoot>/knowledge-pack/current` ที่ Gateway และ runtime ทุกตัวอ่านอยู่แล้ว จึงใช้ได้ทันทีโดยไม่ต้อง restart การแก้ครั้งแรกเก็บความรู้เดิมเป็นรุ่น 1 ไว้ก่อน รุ่นเก่าไม่ถูกแก้ การย้อนคือเผยแพร่รุ่นเก่าซ้ำเป็นรุ่นใหม่
- แก้ได้เฉพาะเอกสารใน `docs/knowledge/` เลิกใช้ = `status: withdrawn` (ไฟล์ยังอยู่ ย้อนกลับได้) เอกสารใหม่ได้รหัส `org-YYYYMMDD-xxxxxx`
- ผ่านตัวตรวจข้อมูลส่วนบุคคลของ Desktop ก่อนเผยแพร่ ถ้าพบเบอร์โทร อีเมล ชื่อบุคคล ฯลฯ ต้องติ๊ก "ตรวจแล้ว เผยแพร่ได้" ก่อน (บันทึกใน audit ว่า `PRIVACY_CONFIRMED`)
- เมื่อแก้จากเว็บแล้ว ปุ่มดึงชุดจาก GitHub และกลับไปใช้ชุดติดมากับแอปจะถูกปิด (`KNOWLEDGE_MANAGED_HERE`) เพื่อไม่ให้ทับรุ่นที่แก้ไว้
- API (ผู้ดูแลเท่านั้น): `GET /api/admin/knowledge/history`, `GET|PUT|DELETE /api/admin/knowledge/documents/:id`, `POST /api/admin/knowledge/documents`, `POST /api/admin/knowledge/restore`
- ยังไม่ทำ: Desktop ดึงคลังความรู้จากเครื่ององค์กร (ต้องแก้ Desktop ให้ส่งการล็อกอิน Google องค์กร) และสำรองข้อมูลนอกเครื่อง `knowledge-org/` อยู่ใต้ dataRoot จึงรวมในไฟล์สำรองรายวันแล้ว
- ทดสอบ: `server/test/gateway-knowledge.test.ts` และ e2e "an administrator adds, edits and restores organization knowledge from the web"

## 2026-12-04 · หน้าตรวจใบเสร็จให้ AI อ่านภาพเอง Typhoon OCR เป็นตัวสำรอง

- เจ้าของเลือก (2026-12-04) ให้หน้าตรวจใบเสร็จของ Cloud Workspace ส่งภาพให้ AI ขององค์กรอ่านตรง (Claude Haiku 5.5 ผ่าน `routes.images` ของ AI gateway) แทนการให้ Typhoon OCR อ่านก่อนทุกใบ (~1 นาทีต่อหน้า ทีละใบทั้งเครื่อง)
- `server/src/gateway/receipts.ts`: ถาม `/models` ว่าโมเดลของ Gateway รับภาพไหม (จำ 10 นาที) ถ้ารับและไฟล์ไม่เกิน 15 MB ส่งภาพ (PDF ส่งทั้งไฟล์เป็น `file` ชื่อ `receipt.pdf`) พร้อม prompt ตัวเดียวกับ worker ของเว็บ Supabase (`RECEIPT_IMAGE_PROMPT` ย้ายไป `_shared/receipt.ts`) AI ล้มหรือตอบผิดรูปแล้วมี OCR อยู่ อ่านด้วย OCR ต่อ โควตา AI หมดจบที่นั่น
- อ่านจากภาพ ลายเซ็นรายงานตามที่เห็นได้ (`normalizeReceipt` ยังเตือนว่าไม่ยืนยันตัวบุคคล) อ่านจาก OCR ยังเป็น "ยังระบุไม่ได้" เหมือนเดิม
- ปิดทางภาพด้วย `STEP_RECEIPT_VISION=off` เพิ่ม 3 การทดสอบใน `server/test/gateway-receipts.test.ts`
- รอ: deploy บน ik-node-01 (ต้องให้เจ้าของพิมพ์อนุมัติ) และฝั่ง Desktop ทำใน STeP-AI-Harness

## 2026-12-04 · เว็บส่งภาพและหน้า PDF สแกนให้ AI อ่าน (เหมือน Desktop)

- เดิมบน Cloud Workspace ไฟล์ภาพแนบได้แต่ AI ไม่เห็นเนื้อหา (`files` อ่านแค่ไฟล์ข้อความ) และ PDF สแกนไม่มีข้อความให้อ่าน
- ตอนกดส่ง เบราว์เซอร์วาดภาพที่แนบ (PNG/JPG/WebP) และหน้า PDF ที่ไม่มีชั้นข้อความ เป็น JPEG ด้านยาวไม่เกิน 1,600 px (1,280 px เมื่อเกิน 20 หน้า) ไม่เกิน 30 ภาพและ 15 MB ต่อครั้ง ตามเกณฑ์ `pdf-pages.ts` ของ Desktop (`web/src/vision-images.ts`) PDF ที่มีข้อความยังอ่านผ่าน `doc_outline`/`doc_section` เหมือนเดิม ไฟล์ต้นฉบับไม่เปลี่ยน
- `AskInput.images` ส่งภาพไปกับรอบนั้นรอบเดียว runtime ส่งเป็น image part ให้ engine (`options.images` แบบ Desktop) แล้ว AI gateway ส่งต่อให้โมเดลอ่านภาพ (`routes.images`) ภาพไม่ถูกส่งซ้ำในรอบถัดไป
- Local LLM อ่านภาพไม่ได้: Gateway ตอบ `VISION_LOCAL_UNSUPPORTED` และงานตั้งเวลาไม่รับภาพ
- ข้อจำกัด: ข้อมูลส่วนบุคคลในภาพปิดบังไม่ได้ (ข้อความยังผ่านการตรวจเหมือนเดิม) ภาพไปที่ OpenRouter แบบ ZDR ตามที่ AI gateway บังคับ ต้องตั้งโมเดลอ่านภาพใน `ai-gateway.json` ก่อนใช้งานจริง
- เพิ่มการทดสอบใน `server/test/workspace-engine.test.ts` และ `server/test/gateway.test.ts` ตรวจในเบราว์เซอร์จริงด้วยไฟล์สังเคราะห์ (ภาพ 2400×1800 → 1600×1200, PDF สแกน 3 หน้า → 3 ภาพ, PDF ข้อความ → ไม่มีภาพ, 31 ภาพ → `ATTACH_IMAGES_LIMIT`)

## 2026-12-04 · ย้าย engine (`harness/`) ไป Desktop 0.6.51

- อัปเดต submodule `harness/` เป็น `desktop-v0.6.51` (`778902d`) เว็บได้หนึ่งขั้นของ AI รอได้ 20 นาที (เดิม 10 นาที) และตัวส่งคำขอแบบ OpenAI-compatible รอได้ 20 นาที เหมือน Desktop รวมถึงหมวด A (A1–A19) ในชุดเอกสารเบิกจ่ายที่ใช้โค้ดร่วมกับ Desktop
- ไม่มี dependency ใหม่ (ใน harness เปลี่ยนแค่เลขรุ่นใน `desktop/package.json` และรายการไฟล์ใน `package.json`) ต้อง build เว็บใหม่ตอน deploy เพราะหน้าชุดเอกสารเบิกจ่ายเปลี่ยน

## 2026-12-04 · งานเอกสารทางการบนเว็บใช้ step-long เหมือน Desktop

- ทดสอบร่างเอกสาร 12 โจทย์ด้วย AI เดียวกับ :10000 (`step-chat`) เว็บได้ร่าง 4 งาน Desktop 8 งาน เว็บไม่ได้ร่าง 7 งานเพราะชนเพดานคำตอบ 8,192 token ของ `step-chat`
- Desktop ส่งงานเอกสารทางการไป `step-long` อยู่แล้ว (`organizationDocumentModel`) เว็บใช้กฎเดียวกันแล้ว: Gateway ส่ง `documentModel: step-long` ให้ Workspace เมื่อใช้ AI Gateway ขององค์กร และ runtime ใช้โมเดลนี้เฉพาะรอบที่เป็นงานร่างเอกสารหรือ Skill เอกสารทางการ แชตปกติยังใช้ `STEP_AI_MODEL`
- `serverPolicy` ให้ `step-long` ขอคำตอบได้ 32,000 token เพราะ engine ขอแค่ 8,192 เมื่อไม่รู้เพดานของโมเดล (การรันซ้ำด้วย step-long ยังโดนตัดที่ 8,192 ด้วยเหตุนี้) Desktop บน AI ขององค์กรก็ติดเรื่องเดียวกัน ต้องแก้ใน Harness แยกต่างหาก
- AI Gateway คงโมเดลที่ขอมาโดยตรง (ไม่ใช่โมเดลหลัก) ไว้ แม้ผู้ดูแลเลือกโมเดล Cloud Workspace ไว้ ปิดได้ด้วย `STEP_AI_DOCUMENT_MODEL=none`
- เพิ่ม `server/test/document-model.test.ts` และกรณีทดสอบใน `workspace-engine.test.ts` กับ `ai-proxy.test.ts`
- ยังไม่ได้ deploy บน ik-node-01 และต้องรันทดสอบ 12 โจทย์ซ้ำหลัง deploy ค่าใช้จ่ายต่องานขึ้นกับโมเดลจริงของ `step-long`

## 2026-12-04 · ร่างยาว (TOR) ไม่ถูกตัดที่ 8,192 token และรอได้นานขึ้น

- ทดสอบร่างเอกสาร 12 เคสผ่าน AI gateway จริง (step-chat และ step-long) คำตอบ 12 ครั้งถูกตัดที่ 8,192 token พอดี เพราะ engine ขอแค่นั้นเมื่อไม่รู้ความยาวที่โมเดลรับได้
- AI gateway: `/v1/models` บอก `max_completion_tokens` ของแต่ละโมเดล (Desktop ใช้ค่านี้ผ่าน Harness PR คู่กัน) และหนึ่งคำขอไปยังผู้ให้บริการรอได้ 30 นาที (เดิม 15 นาที)
- Cloud Workspace: ตั้ง `STEP_AI_MAX_OUTPUT_TOKENS` ให้ gateway ส่งความยาวคำตอบนี้ไปกับสิทธิ์ใช้ AI ของ runtime (ไม่ตั้งก็ยังเป็น 8,192 เหมือนเดิม)
- เพิ่มการทดสอบใน `server/test/ai-proxy.test.ts` และ `server/test/workspace-engine.test.ts`
- เวลา 20 นาทีต่อขั้นของ AI มาจาก Harness: ต้องเลื่อน submodule `harness/` ไปที่ release ถัดไปหลังรวม PR ของ Harness

## 2026-12-04 · เปิดอีเมลองค์กร (@step.cmu.ac.th) และเพิ่มสิทธิ์เขียน/แก้ไข Google Workspace (ADR 0002)

- เพิ่ม `org-email-privacy.ts` (`STEP_ORG_EMAIL_DOMAINS` ค่าเริ่มต้น `step.cmu.ac.th`) ครอบ `scanText` ใน Workspace runtime เพื่อไม่ให้ปิดบังอีเมลทางการของบุคลากรองค์กร ขณะที่ยังปิดบังอีเมลส่วนตัว เบอร์โทรไทย เลขบัตรประชาชน และคีย์/โทเคนตามเดิม
- ขยายการเชื่อมต่อและเครื่องมือ `google_workspace` ให้รองรับการเขียนและแก้ไขบน Google Calendar (สร้าง/แก้ไข/ลบนัดหมาย), Tasks (สร้าง/แก้ไข/ทำเสร็จ/ลบ), Gmail (ร่าง/แก้ไข/ลบฉบับร่าง และส่งอีเมล) และ Drive/Docs/Sheets/Slides (สร้าง/แก้ไข/อัปโหลด)
- บังคับยืนยันทีละคำสั่งผ่านการ์ดถามผู้ใช้ในแชตทุกครั้งก่อนเขียน/แก้ไขข้อมูลภายนอกตาม ADR 0002 (ไม่จำข้ามคำสั่ง และปิดการเขียนในงานตั้งเวลา)
- อัปเดตหน้า `การตั้งค่า → Google` ให้เลือกสิทธิ์อ่านและเขียน/แก้ไขแยกตามบริการพร้อมปุ่ม `อัปเดตสิทธิ์ Google`
- เพิ่มการทดสอบ `server/test/org-email-and-google-writes.test.ts` และรัน `check`, `check:engine-pin`, `harness:reference`, `test`, `test:db`, `test:engine` และ `build` บน Linux (`ik-node-01`)

## 2026-12-03 · อีเมลเชิญเข้า Cloud Workspace

- หลังเพิ่มสิทธิ์ หน้า **การตั้งค่า → ผู้ดูแลระบบ → สมาชิก** แสดงตัวอย่างอีเมลภาษาไทยพร้อมบัญชี Google และลิงก์เข้า Cloud Workspace
- ผู้ดูแลเปิดร่างในแอปอีเมล คัดลอกเนื้อหาแบบจัดรูปแบบ หรือดาวน์โหลดไฟล์ `.eml` ไปส่งจากบัญชีของตนได้ กด “อีเมลเชิญ” จากรายชื่อเพื่อเปิดอีกครั้ง
- การเปิดตัวอย่างและส่งออกไฟล์ทำในเบราว์เซอร์ การส่งเกิดขึ้นเมื่อผู้ดูแลกดส่งในแอปอีเมล

## 2026-12-03 · Desktop Parity 7 รายการ (ชุดเอกสารเบิกจ่าย, โลโก้/ธีม/ฟอนต์ PWA, คลังความรู้ STeP, ดูไฟล์ workspace, Mermaid/KaTeX/Callout/QuestionCard)

- อัปเดต submodule `harness/` เป็น `desktop-v0.6.50` (`2422c0f`) พร้อมซิงก์ `web/src/theme.css`, `web/src/chat-rich.css` และ `web/src/desktop-ui.css` (รวมสไตล์ `work.css` สำหรับตัวอย่างไฟล์และการ์ดคำถาม)
- ปรับ PWA: ใช้ไอคอนโลโก้ STeP อย่างเป็นทางการบนพื้นขาวทึบ (`icon.svg`, `icon-180.png`, `icon-192.png`, `icon-512.png`), เปลี่ยน `theme-color` แทบบนเป็นสีขาว `#ffffff` (ปรับเป็น `#1b1819` ตาม Dark mode), และตั้งฟอนต์หลักเป็น `Noto Sans Thai Looped` (มีตัวเลือกสลับ `มีหัว / ไม่มีหัว` ในการตั้งค่า)
- เพิ่ม **ชุดเอกสารเบิกจ่าย** (`ReceiptPacketService` + `ReceiptPacketBridge` ครอบ `ReceiptPacketApp` และ `ClaimCaseChat`) รองรับสร้างชุดเรื่อง แนบ/คัดแยกหลักฐานใบเสร็จ/PDF ตรวจความสอดคล้อง ร่าง FM-AF-014 และใบสำคัญจ่าย AFP ส่งออก Word (`.docx`) และ PDF รวมชุด (ฟอนต์ไทย Sarabun) โดยแยก chunk ออกจาก service worker shell
- เพิ่ม **คลังความรู้องค์กร STeP** (`KnowledgeService` + แท็บ `คลังความรู้ STeP`) ให้พนักงานค้นหาและเปิดอ่านเอกสารระเบียบที่ลงทะเบียน และให้ผู้ดูแลระบบสั่งอัปเดต Knowledge Pack ที่ตรวจ SHA-256 หรือย้อนกลับเป็นชุดติดมากับแอปได้
- เพิ่ม **ดูตัวอย่างไฟล์ใน Workspace** (`FileStore.preview` + `FilePreviewPane`) รองรับ Word/Excel/PowerPoint (โครงสร้าง+ตาราง), รูปภาพ, Markdown (พร้อมสลับดูข้อความดิบ), ข้อความ/CSV และ PDF (เรนเดอร์ทีละหน้าด้วย `pdfjs-dist`) พร้อมปุ่มใช้เนื้อหาต่อในแชต
- เชื่อมต่อเครื่องมือ `ask_user` (`Questions` → SSE `question`/`question-close` → `QuestionCard`) และปรับคำแนะนำผลลัพธ์สำหรับ Mermaid, KaTeX math และ callout alerts ให้แสดงผลแบบเดียวกับ Desktop
- เพิ่มการทดสอบ `server/test/desktop-parity.test.ts` (4/4), อัปเดต `test/pwa.test.ts` และเพิ่ม E2E flow ใน `test/e2e/cloud-workspace.spec.ts`; ตรวจรันชุดคำสั่ง `check`, `check:engine-pin`, `harness:reference`, `test`, `test:db`, `test:engine` และ `build` บน Linux (`ik-node-01`)

## 2026-12-03 · ลดจังหวะหน่วงในแชตและตัวแก้ไขร่าง

- แยกการแสดงข้อความที่บันทึกแล้วจากการพิมพ์ในแชตและการแก้ร่าง และคำนวณเวลาตอบครั้งเดียวต่อข้อความเมื่อประวัติเปลี่ยน
- ส่วนบนของแอปอัปเดตเมื่อสถานะร่างที่ยังไม่บันทึกเปลี่ยน ตัวแก้ไขยังรับการเปลี่ยนร่างทุกครั้ง
- เปิดร่างโดยโหลดตัวแก้ไขและปุ่มส่งออก ชุดจัดหน้ากระดาษและสร้างไฟล์จะโหลดเมื่อดูตัวอย่างหรือส่งออก
- วัดสองรอบต่อชุดด้วย production build และ Chromium ขนาด iPhone ในงานสังเคราะห์ 90 ข้อความ ค่า p90 จากพิมพ์ถึงเฟรมถัดไปลดจาก 78 เป็น 35 ms ในแชต และ 105 เป็น 45 ms ในร่าง เวลาเปิดร่างเฉลี่ยลดจาก 1.84 เป็น 1.34 วินาที

## 2026-12-03 · ตัวแก้ไขร่าง Cloud Workspace แบบ Desktop

- ใช้ตัวแก้ไขและแถบจัดรูปแบบของ Desktop ทำหัวข้อ ตัวหนา ตัวเอียง รายการซ้อน ข้อความอ้างอิง ขึ้นหน้าใหม่ และแทรกภาพกับคำบรรยาย
- แก้ตารางในเอกสาร เลิกทำและทำซ้ำ สลับไปดู Markdown หรือหน้ากระดาษ A4 และส่งออก Word/PDF ด้วยโครงสร้างที่แก้แล้ว
- Gateway เก็บโครงเอกสารพร้อมเวอร์ชัน ภาพเป็นของงานที่อัปโหลด เปิดประวัติเพื่อเทียบและนำฉบับเก่ากลับมาแก้ต่อได้ ร่าง Markdown เดิมยังเปิดได้
- ปรับแผงและขนาดปุ่มสัมผัสสำหรับ iPhone การยืนยันบนอุปกรณ์จริงและการนำขึ้นเครื่องใช้งานเป็นขั้นตอนแยก

## 2026-12-03 · แสดงและจัดการความเห็น (Feedback) ในหน้าผู้ดูแลระบบ Cloud Workspace

- เพิ่ม `FeedbackStore` (`<STEP_DATA_ROOT>/gateway-feedback.sqlite` โหมด 0600) ใน Workspace Gateway เพื่อเก็บสำเนาเรื่องจาก **แจ้งปัญหา / เสนอแนะ** ที่ผ่าน Privacy Gate และถูก Apps Script ตอบรับแล้ว (ส่งเข้า Google Sheet กลางควบคู่กันตามเดิม) พร้อมนับยอดรวมคะแนนคำตอบ **ดี / ต้องแก้**
- รักษาความเป็นส่วนตัวตามกติกา: เรื่องที่พนักงานเลือกไม่ใส่ชื่อ (หรือยังไม่มีชื่อแสดง) บันทึก `senderName`/`senderTeam`/`senderEmail` เป็นค่าว่างและไม่มีคอลัมน์ `user_id`; ส่วนตารางคะแนนคำตอบเก็บเฉพาะ SHA-256 ของตำแหน่งข้อความ และ audit log `feedback.update` ไม่เก็บเนื้อหาข้อความหรือหมายเหตุ
- เปิด route เฉพาะผู้ดูแล `GET /api/admin/feedback` (กรองสถานะ/ประเภท + ยอดรวมคะแนนคำตอบ) และ `PATCH /api/admin/feedback/:id` (เปลี่ยนสถานะ `ใหม่ / กำลังดู / แก้แล้ว / ปิดเรื่อง` และบันทึกหมายเหตุ) พร้อมส่วน **ความเห็นและข้อเสนอแนะ** ใน `การตั้งค่า → ผู้ดูแลระบบ`
- ตรวจแล้ว (บน Windows ก่อน CI Linux): `tsc --noEmit`, `check-server-types`, `check:engine-pin` (`70662ba`), Prettier บนไฟล์ที่แก้ 13 ไฟล์, `npm run build`, `gateway-feedback.test.ts` (2/2), `npm run test:db` (29/29) และ Playwright Feedback E2E บน Chromium (2/2, `--workers=1`); ส่วนข้อจำกัดบน Windows คือ `gateway-members.test.ts:179`, `gateway.test.ts:871` (โหมด `0o600` บน POSIX), `gateway-sessions.test.ts` (`EBUSY` ไฟล์ temp) และรัน `cloud-workspace.spec.ts` เต็มไฟล์ (พบ 502 จาก `e2e-gateway` บน Windows) ให้ใช้ผล CI บน Linux เป็นเกณฑ์ตรวจรวม
- การนำไปใช้งานจริงบน `ik-node-01` แยกจากการทดสอบบนเครื่องนี้

## 2026-12-03 · เพิ่มตัวอย่างการกรอกในช่องแชตและฟอร์มต่าง ๆ

- ยกตัวอย่างการกรอกฟอร์มเอกสารรายช่องจาก Desktop (`c7f9c34f`, `fieldExample`) มาใช้ใน `เครื่องมือร่างเอกสาร` ทั้ง 5 ชนิด
  (TOR, บันทึกข้อความ, หนังสือราชการ รวม `หนังสือเชิญ`, โครงการ และรายงานการประชุม) แสดงเป็น `เช่น … (เว้นไว้ได้)`
  พร้อมข้อความ `AI ช่วยเสนอร่างให้พิจารณา` ในช่องที่ช่วยขึ้นร่าง และตัดคำซ้ำในคำอธิบายใต้ช่อง; ตัวอย่างแสดงบนหน้าจอเท่านั้น ไม่ส่งให้ AI
- เพิ่มตัวอย่างการกรอกในหน้า `สื่อภายใน` ตาม Desktop (`desktop/src/internal-media-app.tsx`), ช่องแชตหลัก (โหมดทั่วไป,
  โหมดเลือก Skill และโหมดแก้ร่างเอกสาร), โมดอลแก้คำตอบ/บันทึกความจำ, หน้า `ความจำ`, `งานตั้งเวลา`, `แจ้งปัญหา / เสนอแนะ`,
  `ตั้งค่าส่งออก` (หัว/ท้ายกระดาษ) และช่องเชิญสมาชิก/สร้าง workspace
- ตรวจแล้ว (บน Windows ก่อนเปิด PR): `tsc --noEmit` ผ่าน, `check-server-types` ok, `check:engine-pin` (`70662ba`),
  Prettier บนไฟล์ที่แก้ 15 ไฟล์ผ่าน, `npm run build` ผ่าน, unit tests (`desktop-workflows` 8, `document-export` 8,
  `document` 19, `drafts` 4 รวม 39 ข้อ), `npm run test:db` 29/29, `desktop-workflows.spec.ts` (`--workers=1`) 20/20
  (รวม axe WCAG AA ทั้งโหมดสว่างและมืด) และ `employee.spec.ts:25` 2/2
- ข้อจำกัดบน Windows ก่อน CI Linux: `prettier --check .` และ `chat-answer.test.ts` ติดเรื่อง CRLF จาก git autocrlf บนไฟล์ที่ไม่ได้แก้,
  และ `gateway-host.test.ts` / `cloud-workspace.spec.ts` มีความล้มจากสภาพแวดล้อมเกตเวย์บน Windows ที่ไม่เกี่ยวกับโค้ดที่แก้
  ให้ใช้ผล CI บน Linux เป็นเกณฑ์ตรวจรวมทั้ง repo

## 2026-12-03 · ลากไฟล์และวางจากคลิปบอร์ดใน Cloud Workspace

- ลากไฟล์จากเครื่องมาวางในหน้าแชต หรือวางไฟล์และภาพจากคลิปบอร์ดในช่องพิมพ์ รายการไฟล์แสดงก่อนกดส่ง
- ทั้งสองวิธีใช้การแนบแบบเดียวกับปุ่ม + และเก็บไฟล์ใน Workspace ของงาน การวางข้อความธรรมดายังใส่ข้อความลงช่องพิมพ์

## 2026-12-03 · สลับแหล่ง AI และค้นโมเดล OpenRouter

- ช่องพิมพ์ใน Cloud Workspace มีตัวเลือก “AI ขององค์กร” กับ “Local LLM” เลือกต่อคำขอได้ในบทสนทนาเดิม
- Local LLM ใช้บริการ OpenAI-compatible บนเครื่อง Workspace Gateway ผู้ดูแลเปิดด้วย `STEP_LOCAL_AI_BASE_URL` และ `STEP_LOCAL_AI_MODEL`
- ผู้ดูแลค้นและเลือกโมเดลแชตจากแคตตาล็อก OpenRouter ได้ พร้อมราคา token โมเดลที่เลือกผ่านกฎปลายทางและวงเงินขององค์กร
- ทดสอบด้วยเซิร์ฟเวอร์โมเดลและบัญชีสังเคราะห์ การเชื่อมต่อ Local LLM และ OpenRouter ของระบบใช้งานจริงขึ้นกับค่าของเซิร์ฟเวอร์ ดู [คู่มือ AI Gateway](ai-gateway.md)

## 2026-12-03 · Cloud Workspace บน iPhone และงานต่อเนื่องแบบ Desktop

- เมนูงานเพิ่ม “ทำสำเนาเป็นงานใหม่” ใช้การทำสำเนาของ Desktop engine และบันทึกร่างที่กำลังแก้ก่อนสร้างสำเนาในพื้นที่เดิม
  เจ้าของแก้ร่างหรือคุยต่อจากสำเนาได้ งานที่กำลังรันต้องเสร็จหรือหยุดก่อน
- แชตและเครื่องมือร่างเริ่มงานใน Cloud Workspace ที่เลือกไว้ หน้าตั้งค่าค้นด้วยชื่อหรือคำที่เกี่ยวข้อง เช่น “เครดิต” และ “ธีม” แล้วกลับไปที่งานเดิมได้
- iPhone รองรับพื้นที่ขอบจอและแป้นพิมพ์ผ่าน Visual Viewport ปุ่มแนบและส่งอยู่ในแถวเดียวกัน ปักหมุด เปลี่ยนชื่อ และลบงานได้จากปุ่มจัดการข้างชื่องาน
- แสดงคำตอบจาก event stream ระหว่างรัน โหลดดัชนีงานของแต่ละพื้นที่พร้อมกัน และอัปเดตเฉพาะตัวจับเวลาเมื่อเวลาผ่านไปแต่ละวินาที
- ไฟล์เครื่องมืออ่าน PDF และส่งออก Word โหลดตามการใช้งาน ขนาดไฟล์สาธารณะที่เตรียมใน production PWA ตอนติดตั้งลดจาก 2.85 MB เหลือ 1.66 MB
  (เทียบ Cloud build ด้วย config เดียวกัน ขนาดก่อนบีบอัด) ทดสอบใน Chromium ด้วยข้อมูลสังเคราะห์ทั้งจอคอมและขนาด iPhone การตรวจบนอุปกรณ์จริงและการนำขึ้นเครื่องใช้งานยังแยกต่างหาก

## 2026-12-02 · อ่าน Google Workspace ตามคำถามในแชต

- เชื่อมบริการแบบอ่านอย่างเดียวในหน้าตั้งค่าครั้งเดียว แล้วถามใน Cloud Workspace เช่น “วันนี้มีประชุมไหม” ได้ทั้งจากหน้าแรกและในบทสนทนา
- Gateway ใช้สิทธิ์ของเจ้าของบัญชีในงานที่กำลังทำ และตรวจสถานะกับขอบเขตสิทธิ์อีกครั้งเมื่อขออ่าน ข้อมูล Google ถูกอ่านเมื่อใช้เครื่องมือเท่านั้น

## 2026-12-02 · ขยายอายุการเข้าสู่ระบบ Cloud Workspace เป็น 15 วัน (sliding session)

- เดิมเว็บ Cloud Workspace เก็บ Google ID token ไว้ใน `sessionStorage` ของแท็บ ทำให้หลุดทุก ~59 นาทีหรือเมื่อปิดแท็บ/สลับแอปบนมือถือ
- เปลี่ยนเป็น session cookie แบบ `HttpOnly; SameSite=Lax` (`step_session`, `Secure` บน HTTPS) ที่ Gateway แลกให้ตอนลงชื่อเข้าใช้
  (`POST /api/auth/session`, ออกระบบที่ `DELETE /api/auth/session`) เก็บเฉพาะแฮช SHA-256 ลง `gateway-sessions.sqlite` (0600)
  อายุเริ่มต้น **15 วัน** (`STEP_SESSION_TTL_DAYS=15`, ตั้งได้ 1–90 วัน) และต่ออายุให้อัตโนมัติแบบ sliding เมื่อใช้งานห่างกันเกิน 1 ชั่วโมง
- ยังตรวจรายชื่อเชิญ (`invites.txt`) และสิทธิ์ผู้ดูแล (`STEP_ADMINS`) ใหม่ทุกคำขอ และลบ session ของอีเมลที่ถูกเอาออกจากหน้าผู้ดูแลทันที
  คำขอเปลี่ยนแปลงข้อมูลที่ยืนยันด้วย cookie ต้องมี `Origin` ตรงกับ `STEP_APP_ORIGIN` และ `X-Step-Request: 1` เพื่อกัน CSRF
- หน้า **ผู้ดูแลระบบ → OpenRouter** ใช้ token ภายในเฉพาะสิทธิ์ผู้ดูแล (`scope: admin`, อายุสั้น ≤ 5 นาที) ส่งต่อจาก Gateway ไป AI Gateway
  ส่วน **แจ้งปัญหา / เสนอแนะ** ใช้ Google ID token ในหน่วยความจำของแท็บช่วง 1 ชั่วโมงแรก หรือให้กดยืนยันบัญชี Google ในหน้าต่างเดิมโดยไม่หลุดจากระบบ
- ข้อจำกัดที่เหลือ: การตรวจอัตโนมัติใช้บัญชีสังเคราะห์ การเปิดใช้บน `ik-node-01` ต้องอัปเดตทั้งเว็บ, Workspace Gateway และ AI Gateway

## 2026-12-02 · ส่งแชตทันทีและดู OpenRouter ใน Cloud Workspace

- กดส่ง เริ่มงานจากหน้าแรก ลองอีกครั้ง หรือแก้คำตอบได้โดยตรง ตัวเลือกอ่าน Google อยู่ข้างช่องพิมพ์และใช้เฉพาะคำขอนั้น
- การตั้งค่า → ผู้ดูแลระบบ → OpenRouter แสดงยอดใช้ วงเงิน และวงเงินคงเหลือของ API key พร้อมเครดิตคงเหลือของบัญชี (USD)
  ผู้ดูแลเลือกโมเดลสำหรับ Cloud Workspace จากรายการที่องค์กรเปิดได้ ตัวเลือกมีผลกับคำขอ AI ถัดไปและเก็บไว้หลังรีสตาร์ต
- ดูวิธีตั้ง Management Key ใน [คู่มือ AI gateway](ai-gateway.md) การทดสอบใช้ผู้ให้บริการจำลอง การเปิดบนเครื่องนำร่องและตรวจยอดบัญชีจริงยังรอดำเนินการ

## 2026-11-30 · ปริมาณการใช้และหน้าผู้ดูแลระบบใน Cloud Workspace

- เจ้าของถามหาหน้าดูพื้นที่และการใช้ของพนักงาน: แท็บ "ปริมาณการใช้" ให้ทุกคนเห็นของตัวเอง (พื้นที่ไฟล์เทียบ 1 GB,
  ใช้ AI วันนี้เทียบ 300 ครั้ง, พื้นที่ทำงานเทียบ 10) และแท็บ "จัดการสมาชิก" เฉพาะผู้ดูแล (`STEP_ADMINS`) แสดงรายคนตามอีเมล
  พร้อมการใช้ 30 วันและเวลาใช้ล่าสุด เชิญและเอาออกได้จากหน้าเว็บ ผู้ดูแลเอาออกจากหน้าไม่ได้
- Gateway: `GET /api/usage`, `GET /api/admin/members`, `POST /api/admin/invites`, `DELETE /api/admin/invites/:email`
  ตัวเลขและขนาดเท่านั้น ไม่มีชื่อไฟล์หรือเนื้อหางาน ตาราง `accounts` ใน `gateway-quotas.sqlite` เก็บอีเมลกับเวลาใช้ล่าสุด
  (บันทึกไม่เกินทุก 5 นาที) รายชื่อเชิญยังเป็นไฟล์ `STEP_INVITES_FILE` เดิม เขียนแบบแทนที่ทั้งไฟล์ โหมด 0600
- เจ้าของขอ "หน้า admin": แท็บของผู้ดูแลเปลี่ยนชื่อเป็น "ผู้ดูแลระบบ" มีวันนี้ (คนที่เข้าใช้/คนที่เชิญ, ใช้ AI สำเร็จ/ไม่สำเร็จ,
  พื้นที่ทำงานที่เปิดอยู่) สถานะเครื่อง (AI และ OCR ตอบหรือไม่ ดิสก์ว่าง เวลาทำงานต่อเนื่อง) ปัญหาวันนี้ตามรหัส แล้วตามด้วยสมาชิก
  `GET /api/admin/health` เพิ่ม `people` และ `system` ตรวจเฉพาะตอนเปิดหน้า (timeout 3 วินาที ไม่ส่ง key ใด ๆ)

## 2026-11-30 · ปักหมุด/เปลี่ยนชื่อ/ลบงาน, 👍/👎 และแผงความคิดแบบ Desktop (Gateway + runtime)

- ต่อจากงานปุ่มเล็ก ๆ แบบ Desktop: ส่วนที่ต้องมีที่ Gateway ด้วย
- แถบงาน: ชี้ที่งานแล้วมี ปักหมุด · เปลี่ยนชื่อ · ลบงาน แบบ Desktop งานที่ปักหมุดอยู่บนสุดใต้หัว "ปักหมุด"
  ลบถามก่อน ("ลบงานนี้?") และ "ลบงานนี้" ในเมนูงานใช้ได้บน :8444 แล้ว (เดิมขึ้น CLOUD_NOT_AVAILABLE)
- ใต้คำตอบ: 👍 ดี / 👎 ต้องแก้ เก็บไว้กับคำตอบใน Workspace "ต้องแก้" ใส่หมายเหตุแล้วกด "แก้คำตอบ" จะเตรียมคำขอ
  "แก้คำตอบก่อนหน้าตามนี้: …" แบบ Desktop และเปิดหน้าต่างยืนยันก่อนส่งตามปกติ (ไม่บันทึกเป็นความจำจากตรงนี้ ใช้ 🔖 แทน)
- "แสดงความคิด" พับอยู่เหนือคำตอบ ใช้ `thinking-panel.tsx` ของ Desktop เอง (โหลดเมื่อมีคำตอบที่เก็บความคิดไว้)
  และ "ใช้เวลา" มาจากเวลาที่ engine บันทึก (`ms`)
- Gateway: `PATCH`/`DELETE /api/workspaces/:ws/conversations/:id`, `PUT …/messages/:index/feedback` บันทึก audit
  แค่ใครทำอะไร ไม่มีชื่องานหรือข้อความ runtime: `editConversation`, `deleteConversation` (ไม่ลบงานที่กำลังทำ), `feedback`
  และ `messages` ส่ง `index`, `feedback`, `ms`, `thinking` ดัชนีงาน (conversations.json) เก็บ `pinned` ด้วย
- CORS ของ Gateway เพิ่ม `PATCH` (nginx ใน `deploy/` ไม่ได้กรอง method)
- "แจ้งปัญหา / เสนอแนะ" ส่งไปปลายทางเดียวกับ Desktop (Apps Script intake, `DEFAULT_SKILL_SUBMIT_URL` ของ harness)
  เปิดได้จากไอคอนบนแถบหัว เมนู STeP › ช่วยเหลือ และลิงก์ "คำตอบผิดหรือแอปมีปัญหา? แจ้งผู้ดูแลแอปแทน" ในหน้าต่าง
  "ต้องแก้" หน้าต่างเหมือน Desktop (ประเภท 3 แบบ · แนบคำตอบของ AI · ใส่ชื่อ) และถามยืนยันพร้อมบอกปลายทางก่อนส่ง
  - Gateway เป็นผู้ส่ง: `GET /api/feedback` (มีปลายทางไหม) และ `POST /api/feedback` ตรวจข้อมูลส่วนบุคคลด้วย
    privacy gate ตัวเดียวกับ Desktop ก่อนส่ง แนบได้เฉพาะคำตอบในงานของผู้ส่งเอง (Gateway อ่านเองจาก Workspace)
    payload เดียวกับ Desktop (`os: web`) ส่ง Google ID token ที่ผู้ใช้เข้าสู่ระบบอยู่เพื่อยืนยันว่าเป็นพนักงาน
    audit เก็บแค่ว่าส่ง/ไม่สำเร็จ ไม่มีข้อความ ปิดได้ด้วย `STEP_FEEDBACK=off` เปลี่ยนปลายทางด้วย `STEP_FEEDBACK_URL`
  - ต้องทำที่ Apps Script ก่อนใช้จริง: Script Property `ALLOWED_CLIENT_IDS` = client ID ของ Desktop และของเว็บ
    คั่นด้วยจุลภาค (ค่านี้แทนค่าเริ่มต้น จึงต้องใส่ของ Desktop ด้วย) ถ้าไม่ใส่ intake ตอบ IDENTITY และเว็บขึ้น
    "ช่องทางนี้ยังไม่รับบัญชีที่เข้าสู่ระบบอยู่" ไม่ต้อง deploy Apps Script ใหม่
- ยังไม่ทำ: "ทำสำเนาเป็นงานใหม่" (fork)

## 2026-11-30 · ปุ่มเล็ก ๆ และรายละเอียดแบบ Desktop (ส่วนหน้าเว็บ)

- เจ้าของขอให้ประสบการณ์ใกล้ Desktop ที่สุด: เปิด Desktop 0.6.49 กับเว็บ Cloud Workspace คู่กัน ไล่ทุกปุ่ม เมนู และคีย์ลัด
  ได้ 19 จุดต่าง (ภาพก่อนแก้และรายการอยู่ในไฟล์โปรเจกต์ `webapp-parity/`)
- แชต: ปุ่มใต้คำตอบเก่าซ่อนจนกว่าจะชี้ (คำตอบล่าสุดโชว์ตลอด), 🔖 "จำสิ่งนี้" แทนไอคอนสมอง, "ใช้เวลา 0:04" ใต้คำตอบ,
  ระหว่างทำงานเห็นข้อความที่ AI กำลังเขียน + บรรทัดกิจกรรมพร้อมลายเส้นและเวลานับ (นาฬิกาที่แถบล่างด้วย), ปุ่ม "หยุดงาน" แบบป้าย,
  งานที่ไม่สำเร็จมี "ลองอีกครั้ง" และ "แก้คำขอ"
- ช่องพิมพ์: พิมพ์ `/` เลือก Skill (ลูกศร/Tab/Enter, Backspace ลบป้าย), ป้าย Skill แบบ Desktop, ปุ่ม + แนบไฟล์ (เก็บใน Workspace
  แล้วบอกชื่อไฟล์ในคำขอ), ข้อความชวนแบบ Desktop
- แถบงาน: ใน Cloud Workspace แสดงเครื่องมือ 4 รายการแบบ Desktop (เอกสาร ความจำ ค้นงานเก่า ย้ายไปเมนู STeP/Ctrl+K),
  งาน "เริ่มงานใหม่" ที่ยังไม่ได้ใช้ไม่ขึ้นรายการ, จุดสีกำลังทำ/เสร็จแล้วยังไม่เปิดดู (`harness/desktop/src/task-alerts.ts`),
  บรรทัดล่างเป็น "ทีม · สถานะ"
- Ctrl+K เป็นแถบค้นหาบนจอแบบ Desktop: งานล่าสุด 5 งาน, คำสั่งพร้อมคีย์ลัด, ธีม, Skill, งานเก่า และ "ค้นในบทสนทนาทั้งหมด"
- เมนู STeP: ขยาย/ย่อ/ขนาดปกติตัวอักษร (Ctrl+= / Ctrl+- / Ctrl+0 จำไว้ในเบราว์เซอร์), งานตั้งเวลา Ctrl+Shift+B
  เมนูงานเพิ่ม "บันทึกบทสนทนาเป็นไฟล์", "ความจำ", "งานตั้งเวลา"
- สไตล์ของปุ่มเหล่านี้คัดลอกจาก Desktop ด้วย `scripts/sync-chat-styles.mjs` ไป `web/src/desktop-ui.css` (เทสต์เทียบทุกไบต์)
- รอ PR ถัดไป (Gateway/runtime): ปักหมุด/เปลี่ยนชื่อ/ลบงานจากแถบงาน (ตอนนี้ "ลบงานนี้" ใช้ไม่ได้บน :8444), 👍/👎 และ
  "แก้คำตอบ", แผง "แสดงความคิด", เวลาตอบที่เก็บถาวร
- เจ้าของเลือกเอาสวิตช์ "ใช้ความจำของฉัน" ออกแบบ Desktop: ความจำที่เกี่ยวข้องแสดงในหน้าต่างยืนยันก่อนส่งทุกครั้ง
- รอ PR ย้าย :8443→:8444: ช่องค้นหาการตั้งค่า + "กลับไปทำงาน"

## 2026-11-29 · Excel และ CSV ใน Cloud Workspace นับยอดแบบ Desktop 0.6.48

- เครื่องมือ `files` ของ AI อ่าน `.xlsx` ได้แล้ว (ไม่เกิน 8 MB) ด้วย `sheet-worker.cjs` ของ Desktop เอง: หัวเรื่องชีต,
  ตัวอย่าง 120 แถว และผลรวม/ค่าเฉลี่ย/ต่ำสุด/สูงสุดต่อคอลัมน์ที่ host คำนวณ ไม่นับแถว "รวม" หรือสูตร SUM ซ้ำ ไม่บวกคอลัมน์รหัส
  ทุกแถวที่อ่าน (รวมแถวที่ไม่ได้แสดง) ผ่านการตรวจความเป็นส่วนตัว CSV/TSV ได้ตารางผลรวมต่อท้าย
- เพิ่ม `exceljs` 4.4.0 และ `jszip` 3.10.2 ใน `server/` (รุ่นเดียวกับ Desktop) deploy ต้อง `npm ci`

## 2026-11-29 · หน้าตา ปุ่ม และแท็บแบบ Desktop

- เจ้าของขอ "ทำหน้าตา ปุ่ม tab ต่างๆ ให้เหมือน desktop ที่สุด": เทียบกับ Desktop 0.6.48 ทีละส่วนด้วยภาพและค่าที่วัดจากหน้าจอจริง
- แถบข้าง: ขนาดและระยะเท่า Desktop, งานตั้งเวลาอยู่ใต้แท็บกรองงาน, เครื่องมือเรียงแบบ Desktop และเปลี่ยนชื่อ "ตรวจใบเสร็จ AFP"
  เป็น "ผู้ช่วยเบิกจ่าย" (หน้าเว็บที่ Desktop ไม่มี เช่น เอกสาร ความจำ ค้นงานเก่า ต่อท้าย)
- ทุกหน้ามีแถบหัว 78px แบบ Desktop (ชื่อหน้า + บรรทัดอธิบาย) เนื้อหาชิดซ้ายกว้างไม่เกิน 1100px แถบบนแสดง "ค้นหางานหรือเนื้อหา"
- หน้าแรกและแชต: ช่องพิมพ์ ปุ่ม "ส่งคำขอ" ปุ่มลัด 3 ปุ่ม และ "ตัวช่วยเริ่มงาน" (สรุปเช้านี้และงานแรกของทีมอยู่ข้างใน)
  ข้อความของพนักงานเป็นฟองชิดขวา ใต้คำตอบมี "เปิดในผลงาน" (แทน "ใช้เป็นร่าง") คัดลอกและบันทึกความจำเป็นไอคอน
- การตั้งค่าเป็นแท็บไอคอนแนวนอนขีดเหลือง ส่วนต่าง ๆ แบนแบ่งด้วยเส้น การ์ด Skill เป็นแบบ Desktop (ลูกศรใช้ Skill ทั้งใบ, ไอคอนรายละเอียด)
- ยังไม่ทำ: ช่องค้นหาในหน้าตั้งค่า, ปุ่ม "กลับไปทำงาน", รูปประกอบข้างช่องค้นหา Skill, เลขรุ่นใต้ชื่อ (เว็บไม่มีรุ่นของตัวเอง)

## 2026-11-29 · คำตอบในแชตแสดงแบบ Desktop

- เจ้าของเลือก "แชตแบบ Desktop + Excel": คำตอบของ AI ในแชตใช้ตัวแสดงผลของ Desktop เอง (`harness/desktop/src/chat-markdown.tsx`
  ผ่าน `web/src/ChatAnswer.tsx`) ได้ Markdown, ตาราง, โค้ดมีสี, กล่องหมายเหตุ, สมการ KaTeX, แผนภาพ Mermaid และกราฟจากบล็อก
  ` ```chart ` ที่ engine 0.6.48 สั่งให้ AI เขียน ข้อความของพนักงานยังเป็นข้อความล้วน
- สไตล์คัดลอกจาก Desktop ด้วย `scripts/sync-chat-styles.mjs` ไป `web/src/chat-rich.css` เทสต์ `test/chat-answer.test.ts`
  ตรวจว่าตรงกับ pin ทุกครั้งที่เลื่อน engine
- ตัวแสดงผลโหลดเมื่อมีคำตอบแรก ไม่อยู่ใน offline shell ของ service worker (หลาย MB จาก Mermaid) ออฟไลน์จะเห็นข้อความล้วน
- ตัวอย่าง SVG/HTML ในคำตอบใช้ iframe `data:` แบบ sandbox ถ้า CSP ของ nginx ไม่มี `frame-src data:` จะเห็นเป็นโค้ดอย่างเดียว

## 2026-11-29 · Cloud Workspace ใช้ engine ของ Desktop v0.6.48

- ย้าย pin ของ `harness/` จาก `desktop-v0.6.47` เป็น `desktop-v0.6.48` ได้ของใหม่ฝั่ง engine: เลือก Skill แยกคำถามหาข้อมูลตรง ๆ
  ออกจากคำขอกำกวม, คำถามสั้นภาษาอังกฤษข้ามการตรวจร่างซ้ำ, ค้นหาเส้นทาง/ข้อมูลติดต่อ STeP ภาษาไทยดีขึ้น และเอกสารความรู้ STeP ฉบับใหม่
  และคัดลอก `theme.css` ของ Desktop (เพิ่มสี `--warn`)
- ยังไม่ทำตาม 0.6.48: กราฟในแชต (หน้าแชตของ Cloud Workspace ยังแสดงข้อความล้วน ไม่มี Markdown/Mermaid ตั้งแต่ 0.6.47),
  สถิติตาราง Excel ในไฟล์แนบ (เว็บแยกข้อความ Excel เองในเบราว์เซอร์), อัดเสียง/ถอดเสียงประชุม (ข้ามตามที่ตกลงไว้)
  และการอัปเดตเอกสารความรู้ระหว่างรุ่น (server ได้ฉบับใหม่ทุกครั้งที่เลื่อน pin อยู่แล้ว)

## 2026-11-29 · เชื่อม Google และสรุปเช้านี้ใน Cloud Workspace

- เจ้าของเลือก "ทำ Google บน :8444": หน้าตั้งค่ามีหมวด Google Workspace (อ่าน Calendar และ Tasks อย่างเดียว) และหน้าแชตมีการ์ด
  "สรุปเช้านี้" แบบ Desktop v0.6.47 token อยู่บน Gateway เข้ารหัส ไม่ถึงเบราว์เซอร์หรือ AI วิธีตั้งค่าใน `docs/google.md`
- ต้องให้ผู้ดูแลตั้ง OAuth client ใน Google Cloud และ environment บน ik-node-01 ก่อน ไม่ตั้ง = ไม่แสดงอะไร
- อ่าน Google ในแชต (Calendar, Tasks, Gmail, Drive อ่านอย่างเดียว): คนติ๊กอนุญาตในหน้าต่างก่อนเริ่มงานทีละคำขอ แบบ Desktop
  Gateway อ่านแทน AI ด้วย token ของคนนั้น ต้องเปิด Gmail/Drive API และ scope เพิ่มใน Google Cloud ก่อน (ดู `docs/google.md`)

## 2026-11-29 · งานตั้งเวลาใน Cloud Workspace

- ส่วนหนึ่งของ "ให้ :8444 เหมือน Desktop ล่าสุด": Gateway เก็บงานตั้งเวลาของแต่ละคนและเริ่มงานเองตามเวลา แม้ปิดเบราว์เซอร์
  ผลเป็นร่างรอตรวจในบทสนทนาชื่อเดียวกับงาน หน้า "งานตั้งเวลา" ทำตามหน้าเดียวกันของ Desktop v0.6.47 (แม่แบบ, ทำตอนนี้, พักงาน,
  หยุดรอบนี้, ประวัติรอบ) รายละเอียดใน `server/README.md` เว็บ Supabase หลัก (:8443) ไม่ได้แตะ
- ต่างจาก Desktop: ไม่มีตัวเลือกบัญชี AI (ใช้ AI ขององค์กร) ไม่มีงานสร้างรูป และไม่แจ้งเตือนเมื่อร่างเสร็จ (ดูในหน้างานตั้งเวลา)
- ยังไม่มีบน :8444: ถอดเสียงประชุม (ต้องมีโมเดลเสียง)

## 2026-11-29 · Cloud Workspace ใช้ engine ของ Desktop v0.6.47

- เจ้าของขอให้ :8444 เหมือน Desktop ล่าสุด: ย้าย pin ของ `harness/` จาก `desktop-v0.6.20` (2026-10-22) เป็น `desktop-v0.6.47`
  (2026-11-28) ได้ router, Skill, การร่างเอกสารและการตรวจคำตอบรุ่นล่าสุด และคัดลอก `theme.css` ของ Desktop มาด้วย (`scripts/sync-theme.mjs`)
- ค่าเริ่มต้นใหม่ของ Desktop ที่ server ใช้ตาม: ถามกลับในแชตเมื่อคำขอกำกวม (`chatClarification`), แบ่งงานร่างให้หลาย agent
  (`coordinator`) และตรวจคำตอบตามเกณฑ์ Skill (`skillReview`) คำถามกลับของ router นับเป็นคำตอบ ไม่ใช่งานล้มเหลว
  (`server/src/workspace/ask-outcome.ts`)
- รอ: deploy แล้วถามชุดเดิมบน :8444 กับ Qwen เพราะ `coordinator` และ `skillReview` เรียก AI เพิ่ม อาจตอบช้าลงบน CPU

## 2026-11-29 · ตรวจใบเสร็จใน Cloud Workspace ด้วย Typhoon OCR

- เจ้าของเลือกให้ :8444 อ่านใบเสร็จด้วย Typhoon OCR บน ik-node-01: Gateway ส่งใบเสร็จให้ OCR (`deploy/thai-ocr/`, 127.0.0.1:8766)
  แล้วให้ AI ขององค์กรจัดกลุ่มข้อความเป็นผลตรวจแบบเดียวกับเว็บ Supabase ไม่ส่งภาพให้ AI ลายเซ็นจึงต้องตรวจจากต้นฉบับเอง
  รายละเอียดใน [`docs/receipts.md`](receipts.md) เว็บ Supabase หลัก (:8443) ไม่ได้แตะ
- รอ: ติดตั้ง OCR บน ik-node-01 และตั้ง `STEP_OCR_URL` หลัง merge แล้วลองกับใบเสร็จจริงหนึ่งใบ

## 2026-11-23 · ค้นเว็บด้วย SearXNG ขององค์กรใน Cloud Workspace

- เจ้าของขอให้ติดตั้ง SearXNG บน ik-node-01 และต่อเข้าเว็บทดลอง :8444: `server/src/web-search/` มีตัวกลางที่ทุก runtime ใช้ร่วมกัน
  (cache, เว้นช่วง, เว็บทางการขึ้นก่อน) และ adapter ที่ตอบคำขอค้นเว็บของ engine แทน provider รายละเอียดใน
  [`docs/web-search.md`](web-search.md) และ `server/README.md`
- คำถามข้อเท็จจริงปัจจุบัน (วันหยุดราชการ, อัตราแลกเปลี่ยน, อากาศ) ค้นก่อนแล้วตอบจาก `<web_evidence>` โดยไม่เปิด tool loop
  คำถามอื่นใช้ tool loop เหมือนเดิม ไม่ตั้ง `STEP_WEB_SEARCH_URL` = ไม่ค้นเว็บเหมือนเดิม เว็บ Supabase หลัก (:8443) ไม่ได้แตะ
- ต่อจาก PR tool loop (`claude/workspace-tool-loop`) ที่ยังไม่ merge ใช้ engine ที่ pin เดิม (`desktop-v0.6.20`)

## 2026-11-22 · Cloud Workspace มี tool loop ฝั่ง server

- เจ้าของขอให้ Webapp มี tool loop และแยก server กับ client: Cloud Workspace แยกอยู่แล้วตาม ADR 0001 (Web เป็น client,
  Gateway + runtime เป็น server) งานนี้เปิด tool loop ของ Desktop ใน runtime ด้วย host อ่านอย่างเดียว
  `server/src/workspace-tools.ts`: `skill`, `reference`, `files` (เฉพาะ `<ws>/files/`), `doc_outline`, `doc_section`
  ไม่มี terminal, browser, web, การเขียนไฟล์ หรือ MCP ปิดได้ด้วย `STEP_WORKSPACE_TOOLS=0` รายละเอียดใน `server/README.md`
- ใช้ engine ที่ pin เดิม (`desktop-v0.6.20`) เว็บ Supabase หลัก (:8443) ไม่ได้แตะ
- 2026-11-22 ทดลองจริงบน :8444 กับ Qwen 3.5 4B แล้ว rollback กลับโค้ดเดิม: Ollama context 4096 ไม่พอ (ต้อง 16K),
  Qwen ไม่เคยเรียกเครื่องมือเอง และตอบว่า "ไม่มีไฟล์แนบ" สวิตช์ `STEP_WORKSPACE_TOOLS=0` ไม่ถึง runtime
  แก้แล้ว: Gateway ส่งสวิตช์ต่อ, คำสั่งบอกชื่อไฟล์ใน Workspace และห้ามตอบว่าไม่มีไฟล์ก่อนเรียก `files`
- รอเจ้าของ: deploy ใหม่บน :8444 ด้วยโมเดล `qwen3.5-4b-ctx16k` แล้วถามชุดเดิมซ้ำ ยังไม่ได้ทดสอบกับ Gemini/OpenRouter
  (ik-node-01 ไม่มี key)

## 2026-11-21 · AI ขององค์กร: สร้างรูปผ่าน gateway

- เจ้าของขอให้รองรับการสร้างรูป (เช่น GPT Image) รวมถึงงานตั้งเวลาใน Desktop: gateway เพิ่ม `GET /v1/images/models` และ
  `POST /v1/images` ส่งต่อไป Images API ของ OpenRouter ครั้งละ 1 รูป บังคับ ZDR นับเงินและจำนวนรูปต่อคน (`budget.userMonthlyImages`)
  ค่าเริ่มต้น `imageModels` ว่าง = ปิดอยู่ ฝั่ง Desktop อยู่ใน PR ของ STeP-AI-Harness ที่ต่อจาก "AI ขององค์กร"
- รอเจ้าของ: ยืนยันว่ารุ่น GPT Image ที่จะใช้มีผู้ให้บริการแบบ ZDR บน OpenRouter และราคาจริง แล้วเพิ่ม `imageModels` ในไฟล์ตั้งค่า
  ทดสอบกับ OpenRouter ปลอมเท่านั้น

## 2026-11-20 · Typhoon OCR สำหรับใบเสร็จใน Supabase pilot

- เพิ่มบริการ OCR เสริมหลังผู้ใช้ยืนยันอ่านใบเสร็จ nginx ตรวจ token กับ Supabase ก่อนส่งไฟล์
  Worker ใช้ข้อความจาก OCR ช่วยเทียบภาพ ส่วน Cloud Workspace ใช้เส้นทางตรวจใบเสร็จของ Gateway
- ต้นแบบบน ik-node-01 ใช้ข้อมูลสังเคราะห์และแยกจากบริการจริง การเปิดใช้กับ Supabase pilot ต้องใช้ Edge Functions
  และบิลด์ homelab ที่รองรับ พร้อมตรวจด้วยบัญชีจริง

## 2026-11-18 · AI ขององค์กร: gateway กลางสำหรับ OpenRouter

- ที่ประชุมอนุมัติซื้อเครดิต OpenRouter งบเริ่มต้น 4,000 บาท เพิ่ม `server/src/ai-proxy/` (`npm run ai-gateway`) เป็นทางเดียวที่
  Desktop และ Cloud Workspace เรียก AI ด้วย key ขององค์กร key อยู่บน server เท่านั้น รายละเอียดและค่าใช้จ่ายใน
  [`docs/ai-gateway.md`](ai-gateway.md)
- login Google องค์กร + ไฟล์รายชื่อเชิญเดิม (`auth.ts` รับ client id ได้หลายตัว เพื่อรับ token ของ Desktop), ชื่อโมเดลขององค์กร
  แทนชื่อจริง, บังคับ ZDR และรายชื่อผู้ให้บริการ, เพดานรายเดือนต่อคน/หน่วยงาน/องค์กร, รายงานการใช้ไม่มีข้อความคำถามหรือคำตอบ
- Gateway ของเว็บให้ runtime ใช้ token ในชื่อเจ้าของเมื่อตั้ง `STEP_AI_INTERNAL_SECRET` (ไม่ตั้งก็ทำงานแบบเดิมด้วย `STEP_AI_KEY`)
- เจ้าของเลือกเปิดให้เครื่องพนักงานเข้าถึงด้วย Tailscale Funnel เฉพาะ `/ai`
- แยกงานตามประเภทตามแบบที่เจ้าของเสนอ: ผู้ให้บริการและ FP8 แยกต่อโมเดล, รูป/PDF ไปโมเดลอ่านภาพเอง, โมเดลสำรองเมื่อตัวหลักล่ม
  เจ้าของเห็นชอบให้นำร่องด้วย Haiku 5.5 (งานทั่วไป + ใบเสร็จ) และ Sonnet 5.5 (เอกสารทางการ, Desktop เลือกให้เองตาม Skill)
  DeepSeek/Gemini เป็นตัวทดลองใน `ai-gateway.trial-routing.example.json` หลังตรวจ ZDR และคุณภาพ การสร้างภาพเลื่อนไปหลังนำร่อง
- 2026-11-19 เจ้าของให้ติดตั้งระบบรอไว้ก่อนได้ key: gateway เปิดได้โดยไม่มี key (ตอบ 503 `ai_not_ready`) และรับ key เองเมื่อวางไฟล์
- รอเจ้าของ: ซื้อเครดิตและตั้ง OpenRouter (ZDR, guardrail, key มีวงเงิน), ใส่ key บน ik-node-01, อนุมัติ deploy
  และวัดคุณภาพโมเดลผ่าน gateway ก่อนเปิดให้พนักงาน ยังไม่ได้ทดสอบกับ OpenRouter จริง (ทดสอบกับ OpenRouter ปลอมเท่านั้น)
- ตรวจแล้ว: `npm run check`, `npm test` 121, `server/test/ai-proxy.test.ts` 17 + `gateway-auth.test.ts` 4
  (`npm run test:engine` ทั้งชุดรันในคลาวด์ไม่จบเพราะ engine ยังไม่ได้ติดตั้ง dependencies ให้ CI ตรวจ)

## 2026-11-18 · ขั้นเลือกเอกสารที่ช้าไม่ทำให้ทั้งงานหยุด (RUN_INTERRUPTED)

- อาการจากการใช้งานจริงหลังย้ายเว็บ: ถามในแชตแล้วได้ "งานหยุดก่อนเสร็จ … RUN_INTERRUPTED" ทั้งที่งานยังไม่ถึงเวลาหมด
  (งานเริ่ม 02:30:55Z ล้ม 02:31:24Z ใช้ไป 29 วินาที จากเพดาน 95 วินาที) สาเหตุ: worker ตัดสินว่างานหมดเวลาจาก
  `signal.aborted` ซึ่งรวมเวลาจำกัด 25 วินาทีของขั้นเลือกเอกสารอ้างอิงด้วย เมื่อขั้นนั้นช้า ทั้งงานจึงหยุด
- แก้ใน `supabase/functions/_shared/worker.ts`: ดูเฉพาะเพดานเวลาของทั้งงาน ขั้นเลือกเอกสารที่เกินเวลาของตัวเองจะล้มเฉพาะขั้นนั้น
  แล้วตอบต่อโดยไม่แนบบทของเอกสาร เพิ่มเทสต์ใน `test/worker-revocation.test.ts` (ล้มก่อนแก้ ผ่านหลังแก้)
- ต้อง deploy Edge Function `worker` หลังรวม PR งานที่ทำอยู่บนเครื่องจริงยังใช้ตัวเดิมจนกว่าจะ deploy
- บันทึกการย้ายเว็บวันเดียวกัน: หน้าเว็บย้ายจาก homelab ไป `ik-node-01` (tailnet เท่านั้น,
  `https://ik-node-01.tail17add1.ts.net:8443`) และเปลี่ยน `APP_ORIGIN` ของ Supabase แล้ว ทางถอยกลับคือตั้ง `APP_ORIGIN`
  เป็น origin ของ homelab เดิม
- ตรวจแล้ว: `npm run check`, `npm test` 121, `npm run test:db` 29, `npm run build`

## 2026-11-17 · ตัวส่งออก Word/PDF ตรงกับ Desktop รุ่นล่าสุด (สารบรรณ)

- ยกตัวส่งออกเอกสารจาก Harness `00c61e4` มาทั้งชุดด้วย three-way merge (ไม่ใช่แก้ทีละจุด): บันทึกข้อความชื่อ 29 pt
  หัวข้อ 20 pt ย่อหน้า 2.5 ซม., หนังสือภายนอกให้ "ที่" กับส่วนราชการเจ้าของหนังสืออยู่แถวเดียวกัน, เลขหน้า "- ๒ -"
  ตั้งแต่หน้า 2, รายงานการประชุมเรียงตามระเบียบ และรูปแบบ TOR (ตราสัญลักษณ์ STeP ที่หัวกระดาษ Word, เนื้อหาจัดเต็มบรรทัด)
  รายการไฟล์และสิ่งที่ไม่ได้ยกมาอยู่ใน `packages/harness-core/vendor/UPSTREAM.md`
- ต้องรวมหลัง Harness PR ของงานสารบรรณ (#358, #359) เข้า main เพราะยกมาจาก branch นั้น
- เทสต์ TOR สามตัวเปลี่ยนตามพฤติกรรมของ Desktop (มีตราที่หัวกระดาษ, เนื้อหาจัดเต็มบรรทัด, ย่อหน้า 1.25 ซม.)
  และเพิ่มเทสต์แถว "ที่" กับเลขหน้าแบบสารบรรณ ช่อง "รูปแบบเลขหน้า" มีตัวเลือก "- ๒ - หัวกระดาษ ตั้งแต่หน้า ๒" แบบ Desktop
  (เดิมค่าเริ่มต้นใหม่จะแสดงเป็น "ไม่ใส่เลขหน้า") และค่าเริ่มต้นตามประเภทเอกสาร (TOR ใช้ 1 / 10 ท้ายกระดาษ)
- ตรวจแล้ว: `npm run check`, `npm test` 120, `npm run test:db` 29, `npm run build`, `npm run harness:reference`
  e2e ของ desktop-workflows, draft-regressions และ employee ผ่าน 44 ตัว ล้ม 2 (employee "create a private conversation"
  ×2 ชุดเดิมที่ล้มบน main ในคลาวด์) และ draft-async:177 ล้มแบบเดิม

## 2026-11-16 · ปุ่ม "เริ่มงานใหม่" เป็นปุ่มเรียบแบบเดียวกับ Desktop

- เจ้าของเลือกให้ Webapp ใช้กติกาเดียวกับ Desktop: สีเหลืองเป็นของปุ่มหลักของหน้าที่เปิดอยู่ (ส่ง, บันทึก, ร่าง)
  ปุ่ม "เริ่มงานใหม่" ที่อยู่ทุกหน้าจึงเป็นปุ่มขอบเรียบ ทั้งในแถบข้างเต็มและแถบไอคอน แก้เฉพาะ CSS กับ class ของปุ่ม
  และปรับ `web/DESIGN.md` ให้ตรงกัน
- ตรวจแล้ว: `npm run check`, `npm test` 119, `npm run build`, ดูภาพ light และ dark ทั้งแถบข้างเต็มและแถบไอคอน
  e2e ผ่าน 82 ตัว ล้ม 6 ตัว: 5 ตัวเป็นชุดเดิมที่ล้มบน main ในคลาวด์ (draft-async:177 จอใหญ่, employee "create a private
  conversation" ×2, identity-trial ×2) และ draft-async:177 จอมือถือซึ่งล้มบ้างผ่านบ้างบน main ที่ยังไม่แก้ด้วย (รันซ้ำ 2 ครั้ง ล้ม 1)

## 2026-11-15 · ช่องพิมพ์กลางหน้าแรก และค้นหาที่เดียว

- หน้าแรกเรียงแบบ Desktop: คำทัก ช่องพิมพ์ แล้วตัวอย่างงานแรก อยู่กลางจอด้วยกัน (เดิมช่องพิมพ์อยู่ขอบล่าง)
  ลำดับปุ่ม Tab ตรงกับที่ตาเห็น และหน้าแรกไม่มีแถบหัว "เริ่มต้นงานที่อยากทำ" ซ้ำกับหัวข้อแล้ว
- ค้นหาเหลือที่เดียวคือแถบชื่อเรื่อง (Ctrl/⌘K): ตัดช่องค้นหาในแถบข้างและปุ่ม "คำสั่ง" ในแถบสถานะ
  แถบคำสั่งค้นงานจากชื่อและเนื้อหาร่างได้เหมือนช่องเดิม และมีรายการ "ค้นในบทสนทนาและร่างทั้งหมด" ไปหน้าค้นงานเก่า
- หน้าเครื่องมือทุกหน้าไม่มีแถบหัวที่ซ้ำชื่อและคำอธิบายกับหัวข้อของหน้าเองแล้ว
- หน้าเข้าสู่ระบบ: สัญลักษณ์ STeP ไม่ทับวรรณยุกต์ของบรรทัดหัวข้อ
- ตรวจแล้ว: `npm run check`, `npm test` 119, `npm run test:db` 29, `npm run build`, axe 0 ปัญหาที่ 1440 และมือถือ 390
  e2e ผ่าน 83 ตัว (รวมเทสต์ใหม่ของงานนี้ทั้งจอใหญ่และมือถือ) อีก 5 ตัวที่ล้มเป็นชุดเดิมที่ล้มบน main ก่อนแก้ในคลาวด์
  (draft-async:177, employee "create a private conversation" ×2, identity-trial ×2)

## 2026-11-14 · หน้าแรกและแถบข้างแบบเดียวกับ Desktop

- หน้าแรกเปิดด้วยคำทักกับหัวข้อกลางจอแบบ Desktop ไม่มีภาพประกอบด้านข้าง ส่วนตัวอย่างงานตามทีมยังอยู่ครบ
- เครื่องมือในแถบข้างเป็นรายการมีชื่อเสมอ (เอาปุ่มย่อเป็นไอคอนออก) และการตั้งค่าเป็นเฟืองข้างโปรไฟล์
- e2e ผ่าน 81 ตัว อีก 5 ตัวที่ล้มเป็นชุดเดิมที่ล้มบน main ก่อนแก้ (draft-async:177, employee:25, identity-trial); axe ไม่พบปัญหาที่ 1440 สว่าง/มืด และมือถือ 390

## 2026-11-14 · Webapp ใช้สเกลและสีชุดเดียวกับ Desktop

- `web/src/theme.css` คัดลอกจาก Harness `desktop/src/theme.css` (สี STeP, สเกลตัวอักษร ระยะห่าง มุมโค้ง);
  ซิงก์ด้วย `node scripts/sync-theme.mjs <path ของ Harness>` และ `test/theme-sync.test.ts` กันการแก้มือ
- `styles.css` ใช้ token ทั้งหมดแทนตัวเลขตรง ไม่มีตัวอักษรเล็กกว่า 12px; ตัดคำขวัญใต้โลโก้ ประโยครองใต้หัว
  และบรรทัดเชิญชวนที่ซ้ำกับหน้าจอ หัวหน้าแรกเป็น h1 "เริ่มจากเรื่องไหนดี" และชื่องานบนแถบบนเป็น h1 เมื่อมีข้อความ
- จอสัมผัสซ่อนคำใบ้คีย์ลัด; axe 0 ปัญหาที่ 1440 สว่าง/มืด และมือถือ 390 (`?demo=1`)
- e2e ที่ล้มอยู่แล้วบน main ก่อนแก้ (draft-async:177, employee:25, owner-trial, identity-trial) ยังไม่ได้แก้ในงานนี้

## 2026-10-29 · Homelab rollout of main `344e185`

- Fast-forwarded the local `main` to `344e185f37793735923c9aed62f313a3f9a55517`.
  The exact commit's [Verify PWA job](https://github.com/iisara555/STeP-AI-Webapp/actions/runs/40807181838/job/123228813079)
  passed all required checks, including Linux engine isolation and the complete Playwright suite.
- Built the existing Supabase pilot frontend on the homelab from `git -c core.autocrlf=false archive`.
  Archive SHA-256: `3a7b41f78afd1e75286a7e654c31b461040c8879772d525b7c678fb62c0c8fa1`.
  Confirmed the deployed `Chat.tsx`, `App.tsx` and `package.json` hashes match Git blobs at that commit.
- Tested the candidate image on loopback port 18080 before replacing the service. The running image is
  `step-ai-webapp:pilot` (also tagged `pilot-344e185`), digest
  `sha256:dd2cf02331bc2405e7ddb60dd626d0106a546e317e439e1b39fae6fb3f66cf13`.
  `step-ai-pilot-web-1` is healthy, non-root and read-only, listening only on loopback port 8080.
  Preserved the existing environment and tailnet-only HTTPS origin; the temporary candidate was removed.
- Hosting smoke passed on the candidate, localhost and the existing HTTPS origin, including a second
  HTTPS check from the client. Chromium verified the deployed Google login screen on desktop/mobile
  with no JavaScript errors or anonymous private-API requests. The served bundle is `index-srT-Qyei.js`.
- Local synthetic validation: 117 unit tests, 29 database tests, build, release-pin check and 22 relevant
  Playwright tests passed (two Cloud Workspace mobile cases are intentionally skipped by their tests).
  Windows checkout formatting initially failed because `core.autocrlf=true`; the full `npm run check`
  passed on the LF archive without modifying tracked source. Linux engine isolation is evidenced by CI.
- Rollback: retag `step-ai-webapp:pilot-pre344e185-45ad12e-20261029` as `step-ai-webapp:pilot`, then run
  `sudo env STEP_IMAGE_TAG=pilot docker compose --env-file .local/homelab.env -f deploy/homelab/compose.yml up -d --no-build --wait`
  from `~/STeP-AI-Webapp`. The previous source remains at `~/STeP-AI-Webapp.prev-45ad12e-20261029`.
- No Supabase function, migration, provider configuration or experimental Gateway was deployed.
  Real Google sign-in, account switching and live AI acceptance still require a real-account check.

## 2026-10-29 · ทดลอง runtime หลายผู้ใช้ (#48)

- Gateway ตรวจและหยุด runtime ที่ว่างอัตโนมัติ และ resume จาก SQLite เดิมเมื่อมีคำขอใหม่; กันการหยุด
  ระหว่างคำขอและรอ process เก่าหยุดก่อนเริ่มใหม่ แก้ metadata ชนกันเมื่อมีการอัปเดตพร้อมกัน
- ทดสอบ browser สองบัญชีพร้อมกัน, process/SQLite แยก, สิทธิ์ไฟล์ใหม่, idle/resume และ process ล้ม
- Gateway ใช้ Bubblewrap แยก mount, user, PID, IPC และ network namespace; ทดสอบว่าอ่านไฟล์ข้าม
  workspace ผ่าน path และ symlink ไม่ได้ และต่อ host loopback ไม่ได้ หาก sandbox เปิดไม่ได้จะปฏิเสธคำขอ
- ยังไม่ได้ทดสอบบน host องค์กรหรือบัญชี Google จริง และยังไม่มี cgroup quota หรือ disk encryption;
  ใช้ข้อมูลสังเคราะห์เท่านั้น ดูข้อจำกัดใน `server/README.md`

## 2026-10-29 · เปลี่ยนบัญชี Google จากหน้าไม่ได้รับเชิญ

- ปุ่มเปลี่ยนบัญชีเคยออกจากระบบแล้วกลับหน้า login โดยไม่เปิดตัวเลือกบัญชี และ Google อาจเลือกบัญชีเดิมอัตโนมัติ
- ปุ่มล้าง session เดิมแล้วเริ่ม Google login ใหม่พร้อม `prompt=select_account`; login ปกติก็ขอให้เลือกบัญชี
  และแสดงสถานะระหว่างเปลี่ยนบัญชี หาก login ล้มเหลวกลับหน้า login พร้อมข้อความข้อผิดพลาด
- ทดสอบด้วย Auth จำลอง: บัญชีไม่ได้รับเชิญเปลี่ยนเป็นบัญชีที่ได้รับเชิญ, ยกเลิกการเลือกบัญชี,
  PKCE, การออกจากระบบข้ามแท็บ และขอบเขตข้อมูลส่วนตัว ยังไม่ได้ตรวจ Google หรือ deploy ด้วยบัญชีจริง

## 2026-10-28 · ทดลองยืนยันตัวตน gateway (#47)

- เพิ่ม gateway ทดลองแยกที่ตรวจ Google ID token, hosted domain และคำเชิญที่ยังใช้งานได้;
  แยก workspace ตาม Google subject และตรวจคำเชิญซ้ำก่อนเริ่มงานและก่อนส่งผลลัพธ์
- ทดสอบสองบัญชีสังเคราะห์, ผู้ไม่มีสิทธิ์, การอ้าง session ข้ามบัญชี และถอนสิทธิ์ระหว่างงาน
- provider เป็นตัวจำลองและ gateway เปิดเฉพาะ loopback; ยังไม่ทดสอบ Google บัญชีจริงหรือ deploy
  และยังไม่เหมาะให้พนักงานใช้ ดูวิธีตั้งค่าและข้อจำกัดใน `server/README.md`

## 2026-10-28 · ทดลองหน้าเว็บผ่าน gateway ไป Desktop engine (#46)

- เพิ่มหน้าเว็บสำหรับเจ้าของผ่าน loopback gateway, token ชั่วคราว และ Workspace runtime ของ Desktop;
  provider เป็นตัวจำลองในเครื่องเท่านั้น ไม่ส่งข้อมูลไป provider จริง แยกจาก Supabase pilot
- ตรวจเส้นทาง browser → gateway → engine → provider จำลอง และการปฏิเสธคำขอที่ไม่มีสิทธิ์
  ด้วย Playwright ทั้ง desktop และ mobile ดูวิธี SSH forwarding และข้อจำกัดใน `server/README.md`
- ยังไม่ได้ deploy หรือทดลองบน homelab จริง; ไม่ใช่ระบบ login หรือ process isolation สำหรับพนักงาน

## 2026-10-28 · Cloud Workspace ระยะ 3b: หน้าจอเดิมของ Webapp ทำงานผ่าน Gateway

- ใช้หน้าจอเดิมทั้งหมด เพิ่ม `Host` แบบที่สาม (`web/src/gateway.ts`) ที่ส่งคำสั่งเดิมของหน้าจอไป Gateway เลือกโหมดตอน build ด้วย
  `VITE_GATEWAY_URL` + `VITE_GOOGLE_CLIENT_ID` ถ้าไม่ตั้ง แอปเป็นโหมด Supabase เหมือนเดิม
- โหมดนี้ login ด้วยปุ่ม Google Identity Services (ID token อยู่ใน `sessionStorage` ของแท็บ) แสดงเฉพาะแชต ค้นงานเก่า และคู่มือ
  ซ่อนความจำ เอกสาร ใบเสร็จ Skill แบบฟอร์ม สื่อ การตั้งค่า และปุ่มแชร์/เลือกเอกสาร/ความจำ/ใช้เป็นร่าง ที่ Gateway ยังไม่มี
- Server: runtime เขียนดัชนีบทสนทนาในโฟลเดอร์ Workspace ของตัวเอง Manager อ่านดัชนีนี้เมื่อ runtime หยุดอยู่ การเปิดหน้าเว็บจึงไม่ปลุก
  runtime ทุกตัว และเพิ่ม `POST …/conversations` สร้างบทสนทนาเปล่า
- Bug ที่เจอและแก้ (มี test ที่ล้มเมื่อเอาการแก้ออก):
  - `workspace.json` เขียนผ่านไฟล์ `.tmp` ชื่อเดียว คำขอที่ทับกันใน Workspace เดียว (งานจบระหว่างแชตอ่านข้อความ) ทำให้ `rename` ล้มด้วย
    `ENOENT` ตอนนี้แต่ละครั้งใช้ไฟล์ชั่วคราวของตัวเอง
  - หน้าเว็บโหมด Cloud Workspace แสดงหน้า login ชั่วครู่ก่อนอ่าน credential จึงโหลด script ของ Google แม้แท็บ login อยู่แล้ว
  - ปุ่มหยุดงานกดไม่ได้ เพราะงานจาก Gateway ไม่มี `actor_id` ของผู้ใช้ (หน้าแชตให้เฉพาะเจ้าของงานกดหยุด) Playwright จับได้
- Validation (cloud container, Node 22.22.0, ข้อมูลสังเคราะห์, ไม่เรียก AI หรือ Google จริง): `check`, `check:engine-pin`, `npm test` (รวม
  `gateway-host` 4 ข้อ), `test:db`, `test:engine`, `build` และ Playwright ทั้งชุด ผ่าน ยกเว้น test ดาวน์โหลด Word 2 ข้อ (desktop/mobile) ที่ล้ม
  แบบเดียวกันบน main ที่ไม่ได้แก้ใน container นี้ (Chromium ตั้งชื่อไฟล์ `download`) ใหม่: `cloud-workspace.spec.ts` 2 ข้อ ส่งคำถามจากหน้าแรก
  ดูคำตอบ stream, reload กลางทาง, เปิดงานเดิมแล้วได้คำตอบที่จบ, กดหยุดงานถัดไประหว่าง stream แล้วไม่มีคำตอบตามมา และไม่มีคำขอออกนอกเครื่อง
- ยังไม่ทำ: ลองกับบัญชี Google จริงและ Gateway บน homelab, CSP ของ nginx สำหรับโหมดนี้, ร่างเอกสาร/ความจำ/ไฟล์ใน Cloud Workspace (ระยะ 4) ไม่มี deploy migration หรือ secret ใหม่

## 2026-10-28 · Cloud Workspace ระยะ 3a: Gateway, งานที่รันต่อหลังปิด Browser, event stream และยกเลิกงาน

- เพิ่ม `server/src/gateway/` เป็นทางเข้าเดียวของ Browser สู่ Workspace (ADR 0001 §3): login ด้วย Google ID token
  (โดเมนองค์กร + ไฟล์รายชื่อคนที่ได้รับเชิญที่อ่านใหม่ทุกคำขอ), HTTP API ของ Workspace/บทสนทนา/งาน, SSE ต่อ Workspace
  ที่ต่อกลับด้วย `Last-Event-ID` แล้วได้เฉพาะส่วนที่พลาด, ยกเลิกงาน, quota ต่อผู้ใช้, audit log แบบไม่มีเนื้อหา และ
  `/api/admin/health` ที่มีแต่ตัวเลข รายละเอียดใน `server/README.md`
- runtime ส่ง event ระหว่างตอบ (`delta`/`discard`/`activity`) ให้ Manager และเพิ่มคำสั่ง `newConversation`, `cancel`, `messages`
  ใน contract โดยไม่แก้ engine
- เจอระหว่างทำและแก้แล้ว: cancel ที่กดทันทีหลังเริ่มงานแซงคำขอ ask ใน IPC ได้ แล้วงานรันจนจบ ตอนนี้ cancel รอให้ ask ถูกส่งก่อน
  และ `GET …/runs` ของ Workspace คนอื่นตอบ 200 รายการว่างแทน 404 ทั้งสองข้อมี test และลองเอาการแก้ออกแล้ว test ล้ม
- เกณฑ์ผ่านของระยะ 3 ทดสอบกับของจริงทั้งเส้น (Gateway HTTP + runtime process + engine ของ Desktop + AI endpoint สังเคราะห์บน
  loopback): ปิดการเชื่อมต่อระหว่าง AI ยังคิด งานทำต่อจนจบ ต่อกลับแล้วได้คำตอบที่ stream มาระหว่างนั้นพร้อมผลและเอกสารอ้างอิง
  และยกเลิกงานถัดไปในบทสนทนาเดียวกันได้ ไม่มีการเรียก AI จริงหรือบัญชีจริง
- Test ใหม่ 11 ข้อ: Gateway 7 (สิทธิ์และ origin, ปิด Browser/กลับมา, ยกเลิก, แยกผู้ใช้, quota, admin/audit, ตรวจ input),
  Google ID token 3, end-to-end 1
- ยังไม่ทำ: หน้าเว็บ (3b), ช่องอนุมัติ (มาพร้อมเครื่องมือเขียนภายนอกในระยะ 4), เก็บสถานะงานข้าม restart ของ Gateway, ทดสอบกับบัญชี
  Google จริง และ container driver ไม่มี deploy migration หรือ secret ใหม่

## 2026-10-28 · Rollout #42 (และหน้าเว็บของ #34/#35)

- Webapp #42 merge เป็น `45ad12e` หลัง Verify PWA ผ่านครบ (รวม engine isolation บน Linux)
- Supabase: ก่อน deploy ดาวน์โหลด `worker` v27 มาเทียบ พบว่า `_shared/worker.ts` และ `worker/index.ts` ตรงกับ `3c6b358`
  (main ก่อน #42) เจ้าของโครงการรัน deploy `worker` จาก main `45ad12e` ด้วย CLI 2.122.0,
  `--no-verify-jwt --use-api --import-map` ได้ v28 ACTIVE และสองไฟล์นั้นตรงกับ `45ad12e`
  (CLI ปฏิเสธการแตกไฟล์นอก `supabase/functions` จึงเทียบไฟล์ใน `packages/` ไม่ได้)
  `api` ยัง v24 เพราะไฟล์ของ api ไม่เปลี่ยนตั้งแต่ `4844e2a` และใช้เพียง `literalSearch` จากโค้ดกลาง
  `google-callback` ยัง v14 ไม่มี migration/secret
- Homelab: หน้าเว็บเดิมรัน image `pr32-e5a816c` (hash ของ `Chat.tsx`, `App.tsx`, `package.json` ตรงกับ `e5a816c`)
  การแก้หน้าเว็บของ #34/#35 จึงขึ้นพร้อมรอบนี้ tag image เดิมเป็น `step-ai-webapp:pilot-pre42-e5a816c`
  เก็บ source เดิมไว้ที่ `~/STeP-AI-Webapp.prev-pre42-e5a816c` แล้ว build จาก `git archive` ของ `45ad12e`
  โดยคง `.local/homelab.env` container `step-ai-pilot-web-1` healthy และ `/healthz` ตอบ ok
- Smoke: `verify-homelab.mjs` ผ่าน HTTPS origin เดิมใน tailnet (shell, OAuth callback, PWA cache, CSP, missing asset)
  bundle ที่ให้บริการมี organization reference ของ #34 และตัวแยกคำถามของ #42
- ย้อนกลับ: tag `pilot-pre42-e5a816c` กลับเป็น `pilot` แล้ว `compose up -d --no-build --wait` และ deploy `worker`
  จาก `3c6b358`
- ยังไม่ทำ: ทดสอบด้วยบัญชีจริงหลัง rollout (ร่าง TOR แล้วถามต่อ, คำถามที่เคยถูกหยุด เช่น "ขั้นตอนลงนามสัญญาจ้าง
  มีอะไรบ้าง", ไฟล์ Word ที่มีชื่อและที่อยู่ของอุทยานฯ) และการเพิ่มตัวเลือก "แก้เอกสารนี้ / แชต" แบบ Desktop

## 2026-10-28 · แชตไม่หยุดด้วย authority preflight และข้อความถัดไปไม่ติดโหมดร่าง

- ผู้ใช้ทดสอบ TOR จ้างจัดสัมมนา (ข้อมูลสังเคราะห์) แล้วได้ข้อความ "งานนี้ต้องให้ผู้มีอำนาจของ STeP ตรวจ..." แทนร่าง
  และคำถามถัดไปใน task เดียวกัน (ตรวจใบเสร็จ, วันลาสะสม) ยังขึ้นป้าย "ร่างเอกสารอยู่ในแผงผลงาน" พร้อมแหล่งอ้างอิงของ TOR
- สาเหตุ 1: worker ตรวจ authority preflight กับคำขอที่ host สร้างจากฟอร์มทั้งก้อน ช่อง "60 วันนับจากลงนามสัญญา"
  ชน trigger `ลงนามสัญญา` ของ `official-signing` (ทำซ้ำได้กับข้อความจริง) Desktop ปิด `checks.authority` เป็นค่าเริ่มต้น
- แชตทั่วไปก็ชนแบบเดียวกัน: ทดสอบข้อความพนักงานสังเคราะห์ 23 ข้อกับ `authority.yaml` ของ pack คำขอให้ลงมือจริง 6/6
  ถูกหยุด แต่คำถามข้อมูล 10/17 ถูกหยุดผิด เช่น "ขั้นตอนลงนามสัญญาจ้างมีอะไรบ้าง", "ใครมีอำนาจอนุมัติงบประมาณเกิน
  500,000 บาท", "ออกเลขหนังสือภายนอกต้องทำที่ระบบไหน" เพราะ trigger จับคำ ไม่แยกคำถามจากคำสั่ง
- แก้ 1 (เจ้าของโครงการตัดสิน 2026-10-28): เลิกหยุดแชตด้วย preflight ทั้งหมด เหมือนค่าเริ่มต้นของ Desktop เหตุผล:
  STeP ลงนามและอนุมัติบนเอกสาร physical อยู่แล้ว และแชตเว็บไม่มีเครื่องมืออนุมัติ ลงนาม ออกเลข หรือส่งออกภายนอก
  (ตรวจแล้ว: Google ใช้ POST เฉพาะขอ OAuth token) `SYSTEM_RULES` ยังห้ามอนุมัติแทนผู้มีอำนาจ และ Skill/drafting
  contract ยังคงขอบเขต Human Authority ยังต้องนำเข้า `__authority`/`__organization` เหมือนเดิม การยินยอมก่อนส่ง AI
  และก่อนอ่าน Google ไม่เปลี่ยน ถ้าภายหลังเพิ่มเครื่องมือเขียนภายนอก ต้องมี approval ของตัวเองก่อนใช้
- สาเหตุ 2: หน้าแชตส่ง `documentTool` ของ task ไปกับทุกข้อความ ทุกคำถามจึงเป็นงานร่าง TOR โหลดแม่แบบ/คู่มือ TOR
  และไม่เข้าการเลือกเอกสารด้วย AI ของ #39 (ซึ่งทำเฉพาะเมื่อไม่มีเครื่องมือร่าง) คำถามวันลาจึงตอบว่าไม่พบข้อมูล
- แก้ 2: `turnDocumentTool` ทำตาม draft mode ของ Desktop หลังมีคำตอบแรกแล้ว คำถามเกี่ยวกับร่าง (`isDocumentQuestion`
  จาก upstream ไม่แก้) หรือข้อความที่ขึ้นต้นด้วย `/` ส่งเป็นแชตปกติ ข้อความอื่นยังเป็นการแก้ร่าง คำขอแรกจากฟอร์มร่างเสมอ
- สำเนียงภาษาเหนือในคำตอบมาจากสไตล์การพูดในโปรไฟล์ผู้ใช้ ทำงานเหมือน Desktop ไม่ใช่ข้อผิดพลาด
- ต้อง deploy `worker` และ rebuild หน้าเว็บ ไม่มี migration หรือ secret ใหม่ ยังต้องทดสอบซ้ำกับบัญชีจริงหลัง deploy

## 2026-10-27 · ระยะ 2: engine ตอบด้วย provider จริงครั้งแรก (local LLM)

- รัน `npm run engine:ask` กับ Ollama 0.40.11 บนเครื่องของเจ้าของโครงการ (RTX 4070 SUPER 12 GB, Node 25.2.1)
  ผ่าน endpoint ที่เข้ากับ OpenAI ได้ (`http://127.0.0.1:11434/v1`) รุ่น `gemma4:12b` (Q4_K_M)
  ไม่ต้องใช้คีย์ ข้อมูลไม่ออกนอก tailnet
  และใช้เฉพาะเอกสารสาธารณะใน submodule `harness/` (`desktop-v0.6.20`) ไม่มีข้อมูลพนักงาน
- ครั้งแรกล้มด้วย `PROVIDER_STREAM_INCOMPLETE`: Ollama เปิดรุ่นนี้ที่ context 4,096 token แต่ prompt ของ engine
  พร้อมเอกสารยาวกว่า จึงไม่ได้ `content` กลับมา แก้ฝั่ง Ollama โดยสร้างรุ่น `gemma4:12b-32k`
  (`PARAMETER num_ctx 32768` เท่าเพดานบริบทที่ engine ออกแบบไว้) ไม่แก้โค้ด engine หรือ server
- ผล 3 ข้อ (engine เลือกเอกสาร, AI ตอบ, ตรวจกับต้นฉบับด้วยมือ):
  - "ติดต่อฝ่ายบุคคลช่องทางไหน" (24 วินาที รวมโหลดรุ่น): ได้ `hr-service-channels` ตอบตรงตาราง 5 จาก 6 แถว ไม่มีข้อมูลแต่งเพิ่ม
  - "เบิกค่าน้ำมันรถส่วนตัวย้อนหลังได้กี่เดือน" (8 วินาที): ได้ประกาศสวัสดิการ 2569 ข้อ 3.13 ตอบ "ไม่เกิน 3 เดือน" ถูก
  - "ร้านกาแฟแถวออฟฟิศร้านไหนอร่อย" (10 วินาที): engine ไม่ส่งเอกสาร AI ตอบว่าไม่มีข้อมูล แต่แนะนำ "ฝ่ายอาคาร
    (Facilities)" ซึ่งไม่มีในเอกสาร
- รันซ้ำบน homelab (Ubuntu x86_64, Node 22.23.3 ต่ำกว่า `>=24` ที่ `package.json` ระบุ npm เตือนแต่ทำงานได้):
  homelab ไม่มี GPU จึงให้ engine บน homelab เรียก Ollama บนเครื่องที่มี GPU ผ่าน SSH reverse tunnel
  (`127.0.0.1:11435` บน homelab) ที่เปิดเฉพาะระหว่างคำสั่ง ไม่เปิด Ollama ออกเครือข่าย ติดตั้งแยกที่
  `~/step-ai-engine-trial` (source จาก `git archive` ของ `6234113` + `harness` `90ee71c` บันทึกใน `SOURCE.txt`)
  ไม่แตะ `~/STeP-AI-Webapp` และ container ของหน้าเว็บ
  - `test:engine` บน homelab ผ่าน 3/3 รวมข้อแยก SQLite รายคน (โฟลเดอร์ผู้ใช้จริงเป็น `drwx------`)
  - คำถามชุดเดิม: ฝ่ายบุคคลตอบครบ 7/7 แถวตรงต้นฉบับ (24 วินาที), ค่าน้ำมัน "ไม่เกิน 3 เดือน" อ้างข้อ 3.13.3 (7 วินาที),
    ร้านกาแฟไม่มีเอกสาร AI ถามกลับเรื่องที่ตั้งและเสนอช่วยหาร้าน ซึ่ง engine ทำไม่ได้เพราะไม่มีค้นเว็บ (4 วินาที)
- เพิ่ม `npm run engine:bench`: คำถามพนักงาน 61 ข้อผ่าน engine ทั้งเส้นกับ provider จริง ใช้โฟลเดอร์ผู้ใช้ใหม่ทุกรอบ
  ตรวจอัตโนมัติว่าส่งเอกสารถูก ได้คำตอบ และอ้างเอกสารที่ควรอ้าง พร้อมเวลาและ token รายงานเต็มเก็บใน `.data/bench/`
  ชุดคำถามไม่มีคำตอบอ้างอิง ความถูกต้องของเนื้อหาจึงยังต้องให้คนอ่าน
- ผลรอบแรกของระยะ 2′ บน RTX 4070 SUPER กับ `gemma4:12b-32k`:
  - ส่งเอกสารถูก 60/61 ได้คำตอบ 56/61 อ้างเอกสารที่ควรอ้าง 55/56 ของข้อที่ตอบ (คิดใหม่หลังให้นับ id ใน backtick
    ด้วย เพราะ 3 ข้อแรกที่ไม่ผ่านอ้าง id จริงแต่ไม่ได้ใส่วงเล็บเหลี่ยม)
  - ไม่ได้คำตอบ 5 ข้อเป็นคำถามที่ engine ส่งไปค้นเว็บ (ราคาทอง ค่าเงิน วันหยุดราชการ บิทคอยน์ อากาศ) ได้
    `PROVIDER_CAPABILITY_UNSUPPORTED` ตั้งแต่ก่อนถึงโมเดล เพราะ endpoint แบบ compatible ค้นเว็บไม่ได้ ข้อวันหยุดราชการ
    จึงตรวจการส่งเอกสารไม่ได้ (เป็นข้อเดียวที่ส่งเอกสารไม่ผ่าน)
  - เวลาต่อข้อ p50 12.6 วินาที p95 39.8 วินาที ข้อความแรก p50 7.5 วินาที (รวมช่วงที่รุ่นคิดก่อนตอบ) output 54,620 token
    เฉลี่ยรวมทั้งงาน 61 token/วินาที ข้อที่ช้าที่สุดคือทะเบียนเอกสาร ISO และรหัสโครงการ (31–43 วินาที)
  - สุ่มตรวจกับต้นฉบับ: วันลาพักผ่อน 10 วัน สะสม 20 วัน, เบอร์ 0 5394 8678 และรหัสฟอร์ม FM-CC ตรง
    "ระเบียบการเงินฉบับไหนใช้ก่อน" ไม่แต่งชื่อระเบียบและมีคำเตือนตรวจฉบับจริงตามเอกสาร แต่ไม่ได้เรียงลำดับชั้น
    4 ระดับที่เอกสารให้ไว้ ข้อทั่วไป (ร้านกาแฟในเชียงใหม่) ตอบจากความรู้ของรุ่นโดยไม่มีแหล่ง ผลบอลตอบว่าไม่มีข้อมูลสด
- ข้อสรุป: engine ของ Desktop ทำงานครบเส้นกับ provider จริงแบบ headless ได้ทั้งบน Windows และ homelab
  ระยะ 2′ ยังต้องรันชุดเดียวกันกับ provider แบบ API (OpenRouter/Gemini/Claude ซึ่งต้องให้เจ้าของโครงการตั้งคีย์เอง)
  และอาจลองรุ่น local อื่นก่อนทำข้อเสนอ hardware A/B
- ไม่มี deploy หรือ secret

## 2026-10-27 · ทดลองค้นและอ่านเว็บสาธารณะจาก engine CLI

- เพิ่ม tool host แบบจำกัดใน `server/src/public-web.ts` เชื่อม ToolLoop ของ Harness สำหรับ `engine:ask` และ
  `engine:bench` เฉพาะเมื่อผู้รันเลือก `--public-web` รายคำสั่ง ปกติยังปิด; Cloud Workspace ยังไม่เปิด tool host
  เพราะยังไม่มี gateway/consent สำหรับการส่งคำถามและผลเว็บออกนอกเครื่อง
- เครื่องมือมีเฉพาะ `web_search` และ `web_fetch`: ส่งเฉพาะคำถามปัจจุบันที่ตรงข้อความผู้ใช้ไป Bing, อ่านเฉพาะ
  URL จากผลค้นในรอบเดียวกัน และปฏิเสธเครื่องมืออื่น; จำกัด 2 ครั้งค้น/5 ครั้งอ่าน ใช้ public URL, DNS และ
  redirect checks ของ Desktop พร้อม privacy scan ก่อนส่ง query, URL, ผลค้น และเนื้อหาหน้าเว็บ
- Benchmark รับ `--question` เพื่อเลือกคำถามและบันทึกจำนวนค้น/อ่านสำเร็จ, error code, URL จากผลค้น และการอ้าง URL
  แยกจากคะแนนเอกสาร ตัวนับไม่ยืนยันคุณภาพของแหล่งข้อมูลหรือความถูกต้องของคำตอบ; ต้องให้คนตรวจ
- ตรวจด้วย provider, ผลค้นและเว็บสังเคราะห์ ไม่เรียก AI จริง: ค้นแล้วอ่านผ่าน engine ทั้งเส้น, ปฏิเสธปลายทาง
  และเครื่องมือที่ไม่อนุญาต, ต้องเลือกเปิดทั้ง policy และ consent, ปฏิเสธข้อมูลอ่อนไหวก่อนบันทึก/ส่งให้ provider
- Validation บน Linux: `check`, `check:engine-pin`, `test:engine` 18/18, unit 110/110, database 29/29,
  `build` และ Playwright Chromium desktop/mobile 76/76 ผ่าน
- ข้อจำกัด: สภาพแวดล้อมพัฒนานี้ไม่มี Ollama ที่พอร์ต 11434/11435 และ DNS สำหรับค้น Bing ใช้ไม่ได้
  จึงยังไม่ได้ทดสอบ `gemma4:12b-32k` หรือเว็บจริง และยังไม่ได้ rerun benchmark 61 ข้อบน homelab;
  ไม่มีการ deploy การเปิดค้นเว็บส่งคำถามไป Bing และส่งผลเว็บไป AI endpoint ตามที่ผู้รันเลือก

## 2026-10-27 · Webapp เลือกเอกสารองค์กรและ Skill ด้วย AI เมื่อการค้นคำไม่เจอ (แบบเดียวกับ Desktop)

- ปัญหา: "ปีหน้าลางานได้กี่วัน" Desktop ตอบได้ แต่ Webapp ตอบว่ายังไม่พบข้อมูล การค้นคำ (`OrganizationKnowledge.search`)
  ของทั้งสองตัวไม่เจอเอกสารเหมือนกัน และตัวเลือก Skill แบบคำค้นก็ไม่เลือก `hr-policy-lookup` แต่ Desktop มี tool loop
  ที่ให้ AI เห็นทะเบียนเอกสารและเปิดหัวข้อเองได้ Webapp ตอบรอบเดียว AI จึงไม่เคยเห็นเอกสาร
- แก้ใน worker (bug fix ภายใต้ feature freeze): ถ้าไม่ได้เลือก Skill หรือเครื่องมือร่างเอง และการค้นคำไม่เจอเอกสารหรือ Skill
  จะถาม AI หนึ่งครั้งให้เลือกจากทะเบียนเอกสาร (ชื่อ สาระ และหัวข้อ) และรายการ Skill ไม่เกิน 2 เอกสาร 3 หัวข้อ และ 1 Skill
  โดยใช้บทสนทนาก่อนหน้า 4 ข้อความเพื่อตีความคำถามต่อเนื่อง แล้วอ่านเฉพาะหัวข้อที่เลือก (รวมหัวข้อย่อย) ไม่เกิน 10,000 ตัวอักษร
  รหัสที่ไม่อยู่ในทะเบียนถูกทิ้ง คำตอบที่อ่านไม่ได้ถือว่าไม่ได้เลือก ส่วน ACCESS_DENIED/RUN_INTERRUPTED ยังหยุดงานเหมือนเดิม
- โค้ดอยู่ใน `packages/harness-core/src/reference-selection.ts` ทะเบียนเอกสารใช้ `OrganizationKnowledge.registry()` เดิมของ Desktop
- ค่าใช้จ่าย: งานที่เข้าเงื่อนไขมีการเรียก AI เพิ่ม 1 ครั้ง ทะเบียนจาก pack ปัจจุบัน (38 เอกสาร, 43 Skill) ประมาณ 24,000 ตัวอักษร
  นับรวมใน input/output token ของงาน และยังอยู่ในวงเงินที่จองไว้ต่องาน (64,000 input token)
- Test: worker 6 test ใหม่ (เลือกหัวข้อและ Skill, คำถามต่อเนื่อง, AI เลือกไม่ได้แล้วตอบแบบผู้ช่วยทั่วไป, ถูกถอนสิทธิ์ระหว่างเลือก)
  และ unit test ของการเลือกหัวข้อ/การอ่านคำตอบ ไม่เรียก AI จริง ยังไม่ได้วัดความแม่นยำการเลือกด้วยโมเดลจริง
- ซ้อนบน PR #38 ต้อง deploy `worker` จึงจะมีผล ไม่มี migration หรือ secret ใหม่ งาน Cloud Workspace (server/) ยังปิด tool loop อยู่

## 2026-10-26 · คำขอที่มีคำว่า STeP แต่ไม่มีเอกสาร ได้คำตอบแบบผู้ช่วยทั่วไปแทนการปฏิเสธ

- ปัญหา: คำขอเชิงสร้างสรรค์ เช่น "คิด Big idea สำหรับงาน STeP Innovation Day…" ได้ข้อความ "ยังไม่พบเอกสารองค์กรที่ยืนยันเรื่องนี้ครับ…"
  ทันที เพราะ worker ถือว่าทุกคำขอที่มีคำว่า STeP เป็นคำถามองค์กร และปฏิเสธเมื่อค้นเอกสารไม่เจอ แม้ระบบจะจับคู่ Skill ได้เอง
  (Skill ที่ auto-match ไม่ทำให้ข้ามกฎ มีแต่ Skill ที่ผู้ใช้เลือกเอง) และแม้ผู้ใช้จะแนบเอกสารมาแล้ว
- แก้ (bug fix ภายใต้ feature freeze): worker ไม่ตอบข้อความปฏิเสธสำเร็จรูปอีก แต่ส่งงานให้ AI พร้อม Skill ที่ auto-match ความจำ
  และบทสนทนา ถ้าไม่มีเอกสารองค์กร เอกสารแนบ ข้อมูลปฏิทิน เครื่องมือร่างเอกสาร หรือ Skill ที่เลือกเอง จะเพิ่มกฎ
  `NO_ORGANIZATION_SOURCE_RULE` ใน system prompt: ช่วยเต็มที่แบบผู้ช่วยทั่วไป บอกหนึ่งประโยคว่าไม่ได้อ้างอิงเอกสาร STeP
  ห้ามแต่งนโยบาย ขั้นตอน ระเบียบ ตัวเลข หรือบุคลากรของ STeP และถ้าเป็นคำถามข้อเท็จจริงขององค์กรให้บอกว่ายังไม่พบเอกสารยืนยัน
- การตรวจสิทธิ์ผู้มีอำนาจ (authority preflight) ยังทำงานก่อนเหมือนเดิม คำถามที่ต้องให้ผู้มีอำนาจตัดสินยังได้ข้อความเดิม
- ต้อง deploy `worker` จึงจะมีผลบน homelab ยังไม่ได้ deploy ไม่มี migration

## 2026-10-26 · Cloud Workspace ระยะ 2: engine ของ Desktop รันใน runtime ของแต่ละ Workspace

- `runtime-main.ts` เปิด engine headless (`server/src/engine.ts`) บน `<ws>/workspace.sqlite` ของ Workspace นั้น และตอบ Manager
  ผ่าน IPC แบบ request/reply (`connect`, `ask`, `conversations`, `health`) ส่งออกเฉพาะ error code ไม่ส่งข้อความที่อาจมีเนื้อหาผู้ใช้
- `RuntimeManager` เพิ่ม `ask`/`conversations` (resume Workspace ที่หยุดให้เอง), `grant()` ที่ออก endpoint/token ทุกครั้งที่ start
  และไม่หยุด runtime ที่มีงานค้างแม้เกินเวลา idle (ปิด Browser แล้วงานยังทำต่อ)
- test ใหม่ 4 ตัว ใช้ endpoint สังเคราะห์บน loopback (ไม่เรียก AI จริง): คำถามพนักงานผ่าน process จริง 60/60 ข้อที่ไม่ต้องค้นเว็บ,
  stop แล้ว resume บทสนทนาเดิมต่อได้และ token ไม่อยู่ใน SQLite, ใช้ session ของอีกคนไม่ได้, งานค้างไม่ถูกหยุดเป็น idle
- ช่องว่าง: คำถาม "วันหยุดราชการปีนี้" ต้องใช้ web search ของ provider ซึ่ง endpoint แบบ compatible ไม่มี และ AI skill selection
  ยังปิดเพราะผูกกับ tool loop (ดู server/README.md) ยังไม่มี Gateway/HTTP/event stream (ระยะ 3), ไม่มี deploy หรือ secret ใหม่

## 2026-10-26 · Cloud Workspace ระยะ 1: Workspace contract และ Runtime Manager

- เพิ่ม `server/src/workspace/`: contract ของ Workspace (id, เจ้าของ, สถานะ runtime, error code), โฟลเดอร์ตาม ADR 0001 §2
  (`users/<user>/workspaces/<ws>/{workspace.json,files,snapshots}` สิทธิ์ 0700) และ `RuntimeManager` ที่สั่ง
  create/list/get/start/stop/resume/health/touch ได้เฉพาะเจ้าของ Workspace; id ของคนอื่นตอบเหมือนไม่มีอยู่ (`WORKSPACE_NOT_FOUND`)
- Runtime ผ่าน `RuntimeDriver` contract: ตอนนี้มี process driver (หนึ่ง Workspace = หนึ่ง Node process, cwd อยู่ใน `files/`,
  environment มีแค่ 5 ค่า ไม่สืบทอด key ของ provider/Supabase) ส่วน Docker/Podman/systemd sandbox ยังรอตัดสินตาม ADR
- มี admission control (`maxRunning`), หยุด runtime ที่ idle (`sweepIdle`), runtime ล้มแล้วสถานะเป็น `failed` และ start ใหม่ได้
- `npm run test:engine` เพิ่ม 6 test: ผู้ใช้สองคนแยกกันและเรียก Workspace ของอีกคนไม่ได้, id ที่พยายามออกนอก data root ถูกปฏิเสธ,
  process แยกและไม่รับ secret, stop/resume แล้วไฟล์อยู่ครบ, crash แล้วกู้ได้, capacity และ idle
- ข้อจำกัด: process driver ไม่ใช่ security boundary ระดับ host (ไม่มี namespace/cgroup/network policy); runtime ยังไม่เปิด engine
  (ระยะ 2) และยังไม่มี Gateway/login/HTTP (ระยะ 3) ไม่มีการ deploy, migration หรือ secret ใหม่

## 2026-10-26 · ปรับ ADR 0001 เป็น STeP Cloud Workspace

- เปลี่ยนปลายทางจากการคิดเป็น engine เดียวต่อผู้ใช้ ไปเป็น Cloud Workspace แบบ Codex/Claude Cloud:
  Web เป็น client/gateway, Linux Server ใช้ทรัพยากรร่วมกัน และแต่ละ Workspace มี Runtime, filesystem,
  SQLite และสิทธิ์แยกกัน ผู้ใช้หนึ่งคนสร้างได้หลาย Workspace และกลับมา Resume หลังปิด Browser ได้
- ระบุขอบเขตว่าเป็น headless cloud workbench ไม่ใช่ Windows/Linux VDI: รุ่นแรกไม่ส่งภาพ Desktop และไม่เปิด
  Host filesystem, privileged Docker, raw VNC/CDP หรือสิทธิ์ข้าม Workspace
- เพิ่ม Runtime Manager, queue/quota, persistent volume, backup, event stream, approval, audit metadata,
  Local LLM router และลำดับพัฒนา ตั้งแต่ headless isolation จนถึง optional Browser/MCP runner
- งานนี้แก้เอกสาร ADR/progress เท่านั้น ยังไม่มีการเปลี่ยน runtime, migration, deployment หรือ secret

## 2026-10-26 · Web App ปรับการส่งออก TOR และเอกสารราชการให้ตรงกับ Desktop

- แก้ browser DOCX/PDF exporter ให้ชื่อเรื่องอยู่กึ่งกลาง แต่บล็อกหน่วยงาน/ข้อมูลต้นเรื่องและเนื้อหา TOR ชิดซ้ายอย่างชัดเจน
  ตารางข้อความกำหนดชิดซ้ายและตัวเลขชิดขวาเหมือนกันทั้ง Word และหน้า PDF
- เพิ่ม `th-TH` ทั้ง language และ East Asian line-breaking metadata ใน DOCX เพื่อให้ Word ตัดบรรทัดภาษาไทยถูกต้องขึ้น
  โดยยังคงใส่ zero-width break เฉพาะสำเนาส่งออก ไม่แก้ร่างต้นฉบับ
- เพิ่ม source-backed organization reference สำหรับการร่าง: ใช้ชื่อเต็ม
  `อุทยานวิทยาศาสตร์และเทคโนโลยี มหาวิทยาลัยเชียงใหม่` และที่อยู่ของอุทยานเมื่อเอกสารมีช่องหน่วยงานที่รับผิดชอบ/ผู้ส่ง
  พร้อมคงหน่วยงานอื่นที่ผู้ใช้ระบุและแจ้งความขัดแย้ง ไม่เติมช่องหน่วยงานขึ้นมาเอง
- Validation: `check`, `build`, unit/API/PWA 91/91, PostgreSQL 29/29, engine 3/3 และ engine pin `desktop-v0.6.20`
  ผ่าน; targeted document tests 25/25 ผ่าน
- หลัง merge main รันซ้ำบน Windows: check, build, unit/API/PWA 96/96, PostgreSQL 29/29, engine pin และ
  Playwright desktop/mobile 76/76 ผ่าน; engine isolation ล้มเฉพาะ POSIX mode 0700 ที่ Windows ไม่รองรับ
  (ข้อจำกัดเดิม) และผ่าน 3/3 ใน Linux CI ของ PR
- ต้อง rebuild/deploy frontend และ deploy `worker` (และ `api`) ด้วย เพราะ `document-contract.ts` และ
  `documentRequest` ที่เพิ่ม organization reference อยู่ในเส้นทางร่างของ worker ไม่มี migration
- Merge main หลัง #32/#33 เข้ามาแล้ว (คู่มือ TOR content-by-type และ saraban guide) ขัดแย้งเฉพาะ progress นี้

## 2026-10-25 · Rollout คู่มือ TOR/หนังสือราชการและปิด PR ที่ค้าง

- Harness #235 merge เป็น `2874bf1` หลัง CI ผ่านทุกระบบ (รวม Windows และ macOS Electron)
  และ Webapp #32 merge เป็น `4844e2a` หลัง Verify PWA ผ่านครบ รวม engine isolation บน Linux 3/3,
  unit/API/PWA 94/94, PostgreSQL 29/29, engine pin, reference, check, build และ Playwright 76/76
  ทดสอบหน้าเครื่องมือเอกสารซ้ำหลังจัดลำดับไฟล์รอบสุดท้ายบน Windows ผ่าน 18/18
- Deploy `api` v24 และ `worker` v25 จาก main `4844e2a` ด้วย CLI 2.122.0, `--no-verify-jwt --use-api`
  และ shared import map ทั้งสอง ACTIVE เทียบ source ที่ deploy กับ main แล้วตรงทุกไฟล์ runtime
  (API 25 ไฟล์, worker 26 ไฟล์; ยกเว้น type-only `contracts.ts`) callback ยัง v14 ไม่มี migration/secret เปลี่ยน
- นำเข้า Harness pack `2874bf1` ให้ STeP แบบ atomic: 108 sources / 48 Skills ตรวจ body/instructions
  และ source version ทุกรายการกับ pack แล้วตรงกัน ก่อนนำเข้ามีสำรองข้อมูลเดิมจริง 106 sources / 48 Skills
  ไว้เฉพาะ `.exports/production-before.json` ที่ Git ignore คีย์ operator อยู่เฉพาะใน process และล้างหลังใช้
- หน้าเว็บ build บน homelab จาก tree ของ `e5a816c` (ตรงกับ PR #32 ที่ merge แล้ว) และสลับ container ใหม่
  `step-ai-pilot-web-1` healthy โดยคง `.local/homelab.env` และ origin HTTPS ของ tailnet เดิม
  image เก่าเก็บเป็น `step-ai-webapp:pilot-pre32-1a857b7` และ source เดิมอยู่ที่
  `~/STeP-AI-Webapp.prev-pre32-1a857b7` ไม่ลบของเดิม
- Smoke หลัง rollout: hosting/CSP/PWA/cache/callback/missing assets ผ่าน, API origin ที่อนุญาตได้ 401
  เมื่อไม่มี identity, origin อื่นได้ 403 และ worker ไม่มี dispatch secret ได้ 403
  Chromium ผ่าน HTTPS จริงทั้ง desktop/mobile: anonymous protected route ไป login, แบบฟอร์มเตรียมร่างส่วนตัว,
  Word มีฟอนต์ฝังครบสี่ไฟล์และตราครุฑ 1.5 ซม., consent ก่อนส่ง AI, ไม่มี page error และไม่มี external request
  ใช้เฉพาะข้อมูลสังเคราะห์ใน demo ไม่เรียก Google/Gemini จริง
- ย้อนกลับ: tag image ข้างต้นกลับเป็น `pilot` แล้ว compose up แบบ `--no-build --wait`, deploy API/worker
  จาก `1a857b7` และ import private backup ด้วย operator หากต้องย้อน pack ไม่มี schema เปลี่ยน
- ข้อจำกัดที่ยังอยู่: ยังไม่ได้ทำ real-account acceptance หลัง rollout, ตรวจคุณภาพร่างด้วย Gemini หรือไฟล์ใน Word จริง
  `docs/thai-data-formatting.md` ยังไม่ถูก export และ TOR ยาวอาจข้ามแหล่งอ้างอิงทั่วไปโดยแจ้งในผลตรวจ
  การเปิดให้พนักงาน pilot ยังต้องทำตามเงื่อนไขใน ADR 0001

## 2026-10-25 · เชื่อมคู่มือ TOR และหนังสือราชการจาก Harness ที่ merge แล้ว

- Harness #233/#234 รวมแล้ว และ #235 merge เป็น `2874bf1` หลัง CI ทุกระบบผ่าน ไม่มี PR เปิดค้างในทั้งสอง repo
  ก่อนเปิด PR ของชุดแก้นี้ ไม่แก้ checkout Desktop และไม่เลื่อน engine pin จาก `desktop-v0.6.20`
- แก้งานค้างที่อ้าง `WORKING_FILE_CHARS` โดยยังไม่ประกาศค่า (ทำให้ document tests ล้ม 6 ข้อ) และให้เส้นทาง
  Skill กับเครื่องมือร่างอ่านไฟล์ประกอบได้ถึง 16,000 ตัวอักษร ส่วนแชตทั่วไปยัง 6,000 ไฟล์ที่ยาวกว่ายังแจ้งว่าบางส่วน
- เพิ่มเฉพาะ path ของ `tor-content-by-type.md` ให้ TOR และ `saraban-writing-guide.md` ให้บันทึก/หนังสือ
  ตาม upstream พร้อม provenance ไม่มีเนื้อหาคู่มือหรือเอกสารองค์กรเข้า Git คู่มือ TOR ได้ลำดับก่อนแหล่งอ้างอิงทั่วไป
  ภายในงบบริบทเดิม ไฟล์ที่ไม่พอยังต้องแจ้งใน `document_review` เพดานจริง 32,000 token ยังตรวจด้วย `countTokens`
- ตรวจ pack ใหม่แบบ private: 108 sources / 48 Skills ที่ `2874bf1`, retrieval 61/61 และ buyer identity 3/3
  ผ่าน worker จริงด้วย provider จำลองพบว่าคู่มือใหม่ของ TOR/บันทึก/หนังสือเข้าครบและครั้งเดียว TOR คอมพิวเตอร์ AI
  ยังข้าม `tor-drafting-guide.md` และ `procurement-source-map.md` เมื่อบริบทเต็ม ส่วนบันทึก/หนังสือไม่ข้าม
- แก้ `check-server-types.mjs` ให้เรียก compiler ด้วย Node โดยตรงแทน `npx` ที่ spawn ไม่ได้บน Windows
  และรายงานข้อผิดพลาดการเริ่ม process แทนการล้มตอนอ่าน stdout
- Validation: check, build, unit/API/PWA 94/94, PostgreSQL 29/29 และ Playwright desktop/mobile 76/76
  ใช้ข้อมูลสังเคราะห์ ไม่เรียก AI/Google จริง engine pin ผ่าน แต่ engine isolation test บน Windows ยังล้มที่
  POSIX directory mode (Windows ไม่รองรับ 0700 แบบ Linux) จึงต้องผ่าน Linux CI ก่อน merge ห้ามข้าม isolation test
- ยังต้อง rollout: deploy API/worker, rebuild หน้าเว็บ homelab และ import pack ใหม่ ก่อนหน้านี้ตรวจ source ของ
  worker v24 แล้วตรง main `1a857b7` ทุกไฟล์ที่ใช้งาน (ยกเว้น type-only contracts) มี pack เดิมสำหรับย้อนกลับ
  `docs/thai-data-formatting.md` ยังไม่ถูก export และยังต้องทดสอบคุณภาพร่างกับบัญชีจริงหลัง deploy

## 2026-10-25 · หน่วยงานเจ้าของเรื่องเริ่มเป็นองค์กรของผู้ใช้

- เจ้าของโครงการรายงาน: หน่วยงานรับผิดชอบเป็น STeP อยู่แล้ว ไม่ควรถูกปล่อยเป็น `[รอยืนยัน: หน่วยงานเจ้าของเรื่อง]`
- Desktop เองให้พิมพ์ช่องนี้เอง (agent ของ Desktop เห็นชื่อหน่วยงานจากตัวอย่าง) เว็บจึงเติมช่อง "หน่วยงานเจ้าของเรื่อง"
  / "ส่วนราชการ" / "หน่วยงาน / ที่อยู่ผู้ส่ง" ด้วยชื่อองค์กรของผู้ใช้ (`tenants.name` ตอนนี้คือ "STeP") ตั้งแต่เปิดแบบฟอร์ม
  ผู้ใช้เห็นและแก้หรือเติมชื่อฝ่ายได้ มีข้อความกำกับว่าเป็นค่าเริ่มต้นจากองค์กร
- ชื่อองค์กรอย่างเดียวไม่ทำให้ปุ่มเตรียมร่างกดได้ ต้องกรอกเรื่องของงานอย่างน้อยหนึ่งช่องเหมือนเดิม
- Validation (Node 25.2.1, demo สังเคราะห์): TypeScript, build, unit/API/PWA 89/89, PostgreSQL 29/29,
  Playwright 76/76 (ใหม่: ช่องหน่วยงานเริ่มเป็นองค์กร แก้ได้ และค่าที่แก้ไปถึงข้อความที่ส่งให้ AI)
- ต้อง rebuild หน้าเว็บ homelab เท่านั้น ไม่มี API, worker หรือ migration ยังไม่ได้ทำ

## 2026-10-25 · ร่าง TOR อ่านตัวอย่างที่ตรงงานทั้งไฟล์

- อาการ: ร่าง TOR สำเร็จแล้ว (worker v23 แยกร่างกับผลตรวจ ไม่ถูกตัด) แต่โครง ขนาด ย่อหน้า รายละเอียด และชื่อหน่วยงาน
  ไม่เหมือนตัวอย่างของ Harness metadata ของ run แสดงว่าตัวอย่าง `tor-goods-ai-computer-master-example.md` ไม่ได้ถูกโหลด
- สาเหตุ:
  - Skill มีตัวอย่างนี้เป็นไฟล์ตัวชี้ 438 ตัวอักษร การจัดอันดับนับคำที่ตรงในไฟล์ จึงได้คะแนนต่ำกว่าคู่มือยาว ๆ เสมอ
  - ถ้าได้ ก็ถูกตัดที่ 6,000 จาก 14,811 ตัวอักษร
  - engine ของ Desktop เปิดไฟล์ที่ Skill อ้างถึงทั้งไฟล์เองได้ แต่เว็บต้องเลือกไฟล์ให้ล่วงหน้าในรอบเดียว
  - ตัวส่งออกเป็นตัวเดียวกับ Desktop บทบาทของบรรทัด (บล็อกหัวเรื่องกึ่งกลาง, หัวข้อ, ย่อหน้า) จึงขึ้นกับว่าร่างวางโครงตามตัวอย่างหรือไม่
- แก้:
  - ไฟล์ตัวชี้ถูกจัดอันดับด้วยเนื้อหาของไฟล์ปลายทาง
  - งานร่างเอกสารอ่านตัวอย่างที่เลือกได้ถึง 16,000 ตัวอักษร (แชตทั่วไปยังตัดที่ 6,000)
  - งบประมาณของงานร่างเป็น 48,000 token ประมาณ (ราว 27,000 token จริงตามสัดส่วนที่วัดจาก run จริง 2 ครั้ง)
    เพดานจริง 32,000 ยังตรวจด้วย `countTokens` ก่อนทุกครั้ง
- Validation (Node 25.2.1, ข้อมูลสังเคราะห์, ไม่เรียก AI จริง): TypeScript, build, unit/API/PWA 89/89 (ใหม่: คำขอ TOR
  คอมพิวเตอร์ AI ได้ตัวอย่างเต็มไฟล์ครั้งเดียว ซึ่งล้มกับโค้ดเดิม, นอกงานร่างยังตัดที่ 6,000), PostgreSQL 29/29
  ไม่ได้รัน Playwright เพราะไม่เปลี่ยน UI
- ยังไม่ได้ทำ: แม่แบบ DOCX ของหน่วยงาน (`document-template.ts` ของ Desktop) ซึ่ง Desktop ใช้รักษารูปแบบของหน่วยงานทั้งฉบับ
- ต้อง deploy `worker` (และ `api`) ยังไม่ได้ทำ

## 2026-10-25 · เก็บเหตุผลที่ Gemini ปฏิเสธ เพื่อแยก overload กับคำขอใหญ่

- อาการบน pilot หลัง #28: ร่าง TOR ล้มด้วย `AI_BUSY` 2 ครั้งติดกัน (worker v22) โดยผ่านด่านบริบทและ countTokens แล้ว
  แต่ generate ได้ 503 ทั้งสองครั้ง ครั้งหนึ่งใช้ 64 วินาทีก่อนล้ม ส่วนแชตสั้นช่วงเดียวกันผ่านปกติ จึงน่าจะล้มเฉพาะคำขอใหญ่
  ที่ใช้เวลานาน แต่ log เก็บแค่รหัส 503 จึงยืนยันไม่ได้
- ตอนนี้ log ของ Gemini เก็บ step, HTTP status, `status` และ `message` จาก error body ของ Google (ตัดที่ 200 ตัวอักษร
  และแทนสิ่งที่หน้าตาเหมือน key ด้วย `[key]`), เวลาที่ใช้ต่อครั้ง และว่าเป็นครั้งที่ลองซ้ำหรือไม่ ครั้งแรกที่ได้ 503 ก็ถูกบันทึก
  ไม่มี prompt คำตอบ หรือ key
- Validation (Node 25.2.1, ไม่เรียก AI จริง): TypeScript, build, unit/API/PWA 87/87, PostgreSQL 29/29 ไม่ได้รัน
  Playwright เพราะไม่เปลี่ยน UI
- ต้อง deploy `worker` (และ `api`) ยังไม่ได้ทำ

## 2026-10-25 · ร่าง TOR ล้มด้วย CONTEXT_LIMIT หลัง rollout #26

- อาการบน pilot: ร่าง TOR ได้ "แหล่งข้อมูลบังคับใหญ่เกินบริบทที่รองรับ" ระบบไม่ส่งงานให้ AI
- สาเหตุ (วัดจากขนาดไฟล์ใน production ไม่ได้เปิดเนื้อหา): #26 ใส่ Skill หลัก, Skill ร่วม
  `thai-official-documents` (11,141 ตัวอักษร), แม่แบบ และเอกสารอ้างอิงทั้งหมด รวมได้ราว 37,000 token ประมาณ
  เกินเพดาน 27,000 ของ worker และมีไฟล์ซ้ำ 4 ไฟล์ที่ทั้ง Skill หลักและเครื่องมือโหลด (แม่แบบ ๑๖ หัวข้อ, คู่มือร่าง,
  แผนที่แหล่งจัดซื้อ, task-adaptations)
- ตัวประมาณนับอักษรไทย 1.1 ตัวต่อ token ซึ่งสูงกว่าที่ Gemini นับจริงราว 2 เท่า (run จริง: ประมาณ ~15,000
  นับจริง 8,211)
- แก้:
  - ไม่โหลดไฟล์ที่ Skill หลักโหลดแล้วซ้ำ
  - งานร่างเอกสารใช้เพดานประมาณ 40,000 (แชตทั่วไปยัง 27,000) เพดานจริง 32,000 token ยังตรวจด้วย `countTokens`
    ก่อนทุกครั้ง 40,000 จะเกินเพดานจริงก็ต่อเมื่อเอกสารนับจริงเกิน 0.8 token ต่อ token ประมาณ
  - Skill ร่วมและแม่แบบเป็นของบังคับ เอกสารอ้างอิงเติมตามลำดับจนเต็มงบ โดยกันที่ไว้ 3,000 สำหรับคำตอบจาก
    เอกสารองค์กร ความจำ ประวัติ และร่างปัจจุบัน (ตอนแก้ร่าง) ไฟล์ที่ไม่พอจะถูกระบุว่า "ข้ามเพราะบริบทเต็ม"
    ให้บันทึกใน `document_review` ไม่หยุดทั้งงาน
- TOR ขนาดเท่า production (ข้อความสังเคราะห์) ตอนนี้ได้ไฟล์ครบทุกไฟล์ ไฟล์ละครั้ง ใช้ราว 31,000 token ประมาณ
- Validation (Node 25.2.1, ข้อมูลสังเคราะห์, ไม่เรียก AI จริง): TypeScript, build, unit/API/PWA 87/87 (ใหม่:
  TOR ขนาดจริงผ่าน worker, งบไม่พอยังคงแม่แบบและระบุไฟล์ที่ข้าม, ไม่โหลดซ้ำ), PostgreSQL 29/29,
  Playwright 74/74
- Rollout: merge #28 (`5cb5970`) หลัง CI ผ่าน แล้ว deploy จาก main ด้วย `--no-verify-jwt --use-api --import-map`
  `worker` เป็น v22 (bundle ใหม่) `api` เป็น v21 (bundle hash เท่า v20 เพราะโค้ด api ไม่เปลี่ยน) ไม่มี migration
  หน้าเว็บ homelab ไม่ต้อง rebuild ตรวจเฉพาะรายการฟังก์ชัน/เวอร์ชัน/สถานะ ยังไม่ได้ลองร่างจริงด้วย Gemini
- ย้อนกลับ: deploy `worker` จาก `b1fe31a` (กลับไปเป็นอาการ CONTEXT_LIMIT) หรือจาก `203cff8` (ก่อน #26)

## 2026-10-25 · Rollout ของ #26 และ #16 (คุณภาพร่าง ตราครุฑ การจัดหน้า)

- Merge #26 (`40231f7`) แล้ว #16 (`b1fe31a`) หลัง CI ผ่าน ทั้งสองเป็นข้อยกเว้นของ feature freeze ใน ADR 0001
  ข้อ 11 ที่เจ้าของโครงการอนุมัติ #16 ถูก rebase ซ้อนบน #26 เพื่อให้ diff มีเฉพาะส่วนการจัดหน้า/ส่งออก
- Supabase (ผู้ดูแลสั่งผ่าน CLI จาก main `b1fe31a` ด้วย `--no-verify-jwt --use-api --import-map`):
  `worker` เป็น v21 และ `api` เป็น v20 ACTIVE `google-callback` ยัง v14 ไม่มี migration ตรวจเฉพาะรายการ
  ฟังก์ชัน/เวอร์ชัน/สถานะ ไม่ได้เทียบ source ที่ deploy และไม่ได้เรียก API จริง
- Homelab: ก่อนแทนที่ ตรวจว่าโค้ดที่รันอยู่ตรงกับ `b9d5f6b` (เทียบ hash ของ `Chat.tsx`, `App.tsx`,
  `package.json` หลังตัด CR) แล้ว tag image เดิมเป็น `step-ai-webapp:pilot-b9d5f6b` เก็บแหล่งเดิมไว้ที่
  `~/STeP-AI-Webapp.prev-b9d5f6b` แล้ว build จาก `git archive` ของ `b1fe31a` โดยคง `.local/homelab.env`
  container `step-ai-pilot-web-1` healthy
- Smoke ผ่าน HTTPS บน tailnet origin เดิม: shell 200, `/healthz` 200, asset ที่ไม่มี 404, CSP คงอยู่,
  ไฟล์ฟอนต์ TH Sarabun ให้บริการจากเว็บเอง และ `manifest.json` ของฟอนต์ตรงกับ hash ที่ตรึงไว้ (`8bafe458…`)
- ย้อนกลับ: แท็ก image `pilot-b9d5f6b` กลับเป็น `pilot` แล้ว `compose up -d --wait` และ deploy `api`/`worker`
  จาก commit `203cff8` (v19/v20 ก่อนหน้าเทียบเท่ากับโค้ดของ `e381eb8`/`203cff8`)
- ยังไม่ทำ: ทดสอบร่างจริงด้วยบัญชีจริงและ Gemini (TOR และบันทึกข้อความ) real-account acceptance และ
  การแก้ `docs/thai-data-formatting.md` ที่ยังไม่ได้นำเข้า (ร่างจะแจ้งเป็นช่องว่าง)

## 2026-10-25 · Garuda, page layout and Desktop's Word/PDF export

- The draft pane now exports with Desktop's exporter instead of the web's simple Markdown-to-Word:
  layout roles for every document tool (title, front matter, sender, date, ที่/วันที่ on one line,
  signature block, first-line indents), the สารบรรณ A4 page (top 2.5, bottom 2, left 3, right 2 cm),
  Thai page numbers, header/footer text, a table of contents, Thai word breaks, and tables sized for
  Thai headers and right-aligned figures.
- ตราครุฑ as Desktop places it: 1.5 cm beside "บันทึกข้อความ" on a memo, 3 cm centred on an external
  letter, first page only; none on TOR, proposals and minutes; "ไม่ใส่ตราครุฑ" for other agency forms.
  The image is Desktop's pinned 800 × 800 PNG with its provenance notice; it carries no authority to
  issue letters, and the pane says the layout must be checked against the agency's form.
- Fonts: TH Sarabun New (memo) or TH SarabunPSK (other official drafts), selectable. The pinned font
  files are served by the site and embedded in the Word file, so it opens the same on computers without
  them. The export result states the font, Garuda height and whether embedding succeeded.
- PDF goes through the browser's print dialog using Desktop's A4 page HTML with the same fonts. A
  "หน้ากระดาษ" view shows that page beside the editor before exporting. Markdown export replaces .txt.
- The export code (including the Garuda) loads only when a draft pane opens; startup JavaScript is
  unchanged (about 740 kB before and after, split differently). Small IBM Plex font subsets are no longer
  inlined as `data:` URIs, which the production CSP (`font-src 'self'`) had been blocking.
- Stacked on the drafting-quality change (#26). Validation under Node 25.2.1: TypeScript, build, 84
  unit/API/PWA tests (new: Garuda bytes, memo, letter and no-Garuda layouts, margins, fonts, PDF page
  escaping), 29 PostgreSQL tests and 74 desktop/mobile Playwright tests (Word with embedded fonts and the
  Garuda header, page preview, PDF print, axe on the pane in both themes). A one-off run of a production build with the homelab nginx
  headers showed the preview, fonts, print and Word export work with no CSP violation.
- Not carried over yet: agency DOCX templates (Desktop's `document-template.ts`), Excel/PowerPoint
  export, images in drafts, and saving export settings with the task. Requires only a homelab frontend
  rebuild; no API, worker or migration change.

## 2026-10-25 · Document drafts follow the Skill, template and drafting contract

- Observed after #25 fixed the canned reply: a TOR run with Skill `tor-government-writing` reached the model
  but the draft was below standard. Run metadata only (no message text) showed it received just the Skill's
  own three support files. The Skill's template is a 349-character pointer to the central 16-section
  template (5,523 characters, present in production) that was never followed; the supporting Skill
  `thai-official-documents` (layout and drafting checks) and the 14.8k-character TOR master example it
  points to were not loaded; the answer used 4,092 of 4,096 output tokens, so it was probably cut short;
  and the answer was not split into draft and review.
- A run now records its document tool (`input.documentTool`, validated against Desktop's five tools).
  The worker loads Desktop's `<document_tool_contract>` (copied verbatim) between organization rules
  and personal preferences, the supporting Skill `thai-official-documents`, the tool's working template
  and drafting references by imported path, and follows short pointer files one hop to the central
  copy. Files the Harness pack lacks are named as gaps the review must record, never filled from
  general knowledge. A revision sends the current draft as untrusted content.
- Document runs may answer with up to 8,192 tokens, only as far as the existing reservation covers:
  the reservation assumes 64k input tokens while context stays capped at 32k. No budget rule changed.
- The answer uses Desktop's `<document_draft>`/`<document_review>` envelope: the draft opens in the
  ผลงาน pane, and the conversation shows only the review and what still needs confirmation. The
  document tool page shows which Skills and template it uses.
- Validation under Node 25.2.1: TypeScript, build, 48 unit/API/PWA tests (new: context assembly,
  pointer files, contract order, output cost bound, and a mocked worker run proving a TOR reaches the
  model with its contract), 29 PostgreSQL tests and 38 desktop/mobile Playwright tests (new: draft goes
  to the pane, review stays in the chat). No live AI call was made.
- Known gap in the imported Harness pack: `docs/thai-data-formatting.md` (date guide) is not imported, so
  drafts list it as missing. Every other template and reference the five tools name is in production.
- Scope: drafting quality only. Garuda, page layout and Word/PDF export stay in #16, held under the
  ADR 0001 feature freeze.
- Requires redeploying the worker and the API and rebuilding the homelab frontend (the web sends the
  document tool). No migration. Not yet done.

## 2026-10-25 · แบบฟอร์มร่างเอกสารได้ข้อความ "ไม่พบเอกสาร" แทนร่าง

- ทำซ้ำได้บน main ด้วย worker จริงและข้อมูลสังเคราะห์: ข้อความจากแบบฟอร์ม TOR (ทั้ง 2 แบบ), บันทึกข้อความ และข้อเสนอโครงการ
  มีคำอย่าง "งบประมาณ" หรือ "พัสดุ" ซึ่งตรงกับเงื่อนไขคำถามเกี่ยวกับ STeP เมื่อค้นเอกสารองค์กรไม่เจอ worker จึงตอบ
  "ยังไม่พบเอกสารองค์กรที่ยืนยันเรื่องนี้ครับ…" ทันที ไม่ส่งงานให้ AI เลย หนังสือภายนอกกับรายงานการประชุมไม่โดน
- แก้: ถ้างานมี Skill ที่เลือกและลงทะเบียนในองค์กรจริง (ทุกแบบฟอร์มส่ง Skill ของตัวเองมา) ถือเป็นการร่างตาม Skill
  ไม่ใช่คำถามที่ต้องตอบจากเอกสาร ส่วนชื่อ Skill ที่ไม่มีในองค์กรไม่ทำให้ข้ามกฎนี้ คำถามเรื่อง STeP ที่ไม่มีเอกสาร
  และไม่มี Skill ยังได้ข้อความเดิม เงื่อนไขเดียวกับส่วนที่ 1 ของ #16 แต่ไม่รวมตราครุฑ การจัดหน้า และ document contract
  ซึ่งเป็น feature (feature freeze ตาม ADR 0001)
- Validation (cloud container, Node 22.22.0, ข้อมูลสังเคราะห์, ไม่เรียก AI จริง): test ใหม่ 8 ข้อใน `worker-revocation.test.ts`
  ไม่มีการแก้ 4 ข้อล้ม มีการแก้ผ่านทั้งหมด; `npm run check`, `npm test`, `npm run test:db`, `npm run build`
- ต้อง deploy `worker` (และ `api` ถ้าต้องการให้ตรงกัน) จึงจะมีผลบน homelab ยังไม่ได้ deploy

## 2026-10-25 · รวมบันทึกจาก PR ที่ค้าง

- นำบันทึก rollout จาก #9 (#7/#8, 2026-10-23), #13 (#12, 2026-10-24) และ #15 (Gemini free tier, 2026-10-24)
  มาใส่ตามลำดับวันที่ เนื้อหาเดิมไม่แก้ PR เหล่านั้น conflict กับ main เพราะเพิ่มบันทึกไว้บนสุดของไฟล์เดียวกัน
- แก้คู่มือ deploy ตาม #9: คำสั่ง deploy ต้องมี `--use-api --import-map supabase/functions/deno.json`
  และชื่อ secret ของ Picker คือ `GOOGLE_PROJECT_NUMBER` ตามที่ `supabase/functions/_shared/api.ts` อ่านจริง
  (คู่มือเดิมเขียน `GOOGLE_PICKER_APP_ID`) ถ้าเคยตั้ง secret ด้วยชื่อเดิม ต้องตั้ง `GOOGLE_PROJECT_NUMBER` เพิ่ม
- ย้ายกติกา "ยืนยันการเขียนข้อมูลภายนอกเป็นรายครั้ง" จาก #19 มาเป็น [ADR 0002](adr/0002-confirm-each-external-write.md)
  ส่วนแผน web-only parity ใน #19 ถูกแทนด้วย ADR 0001 แล้ว
- เปลี่ยนเฉพาะเอกสาร ไม่มี deploy หรือ secret

## 2026-10-25 · Protected routes reconciled with the Desktop-parity shell and draft protection

- Merged main `7aaa7d6` (through #23) into the protected-route branch. The shell keeps its lazy-loaded
  tool pages; its `replaceState` page state is replaced by `web/src/routes.ts`, so pages follow
  browser history and anonymous visitors go to `/login?next=…`.
- Main's unsaved-draft protection is kept: an account change clears drafts and the discard prompt
  inside the verified-identity handler, and sign-out still asks before discarding a draft, then
  clears the return path and opens `/login`.
- The Auth browser tests use the new shell: the Skill page opens from the sidebar's เครื่องมือ
  navigation, sign-out runs from เมนู STeP, and "no private view" checks look for that navigation in
  the DOM. The old เมนูหลัก label no longer exists, so those checks would otherwise pass vacuously; the
  sign-in test first asserts the navigation is present.
- Validation (cloud container, Node 22.22.0): TypeScript/Prettier, 65 unit/API/PWA tests, 29 PostgreSQL
  tests, 3 engine tests, production build and 70 of 72 desktop/mobile Chromium checks, including all
  16 Auth checks and the draft regression suites. The two Word download checks fail the same way on
  unchanged main in this container (Chromium 141 names the file `download`); GitHub CI remains
  authoritative.
- The Supabase system is under feature freeze (ADR 0001); this is pilot sign-in hardening, for the owner
  to accept or close. Left: human review, then rebuilding the homelab frontend after merge and
  repeating real-account sign-in, reload and sign-out there.

## 2026-10-25 · ระยะ 2: engine ของ Desktop รันแบบ headless

- เพิ่ม submodule `harness/` ที่ `desktop-v0.6.20` (`90ee71c`) และ `server/` ที่สร้าง `WorkService` ของ Desktop
  โดยไม่มี Electron ไม่ได้ copy หรือแก้โค้ด engine เลย ผู้ใช้แต่ละคนมี SQLite ของตัวเองในโฟลเดอร์ 0700
- เกณฑ์ผ่านของ spike: คำถามพนักงานชุดเดิม **61/61** ผ่าน engine ทั้งเส้น (router → ความรู้องค์กร → prompt)
  โดยเอกสารอันดับแรกที่จะส่งให้ AI ตรงกับคำตอบที่คาดไว้ ส่วนข้อที่ไม่ควรมีเอกสารก็ไม่มี ใช้ adapter สังเคราะห์
  ไม่เรียก AI จริง ทดสอบแล้วว่าตัวตรวจจับความผิดพลาดได้จริง (ตัวตรวจที่ผิดได้ 11/61)
- server profile: เปิด privacy check ส่วน authority check ใช้ค่าเดียวกับ Desktop (ปิด) ถ้าเปิด authority
  คำถาม "เอกสาร WI ฉบับไหนถูกยกเลิกแล้ว" จะติด `AUTHORITY_REVIEW_REQUIRED` ต้องตัดสินว่าจะเปิดหรือไม่ก่อนระยะ 3
- `@github/copilot-sdk` ถูกแทนด้วย module ที่ไม่ยอมเริ่มทำงาน (Copilot ปิดบน server) dependencies เพิ่มแค่
  `mdast-util-from-markdown` 2.0.2 และ `@xmldom/xmldom` 0.8.15 เวอร์ชันเดียวกับ Desktop
- `npm run engine:ask` ให้เจ้าของโครงการลองบน homelab กับ endpoint ที่เข้ากับ OpenAI ได้ ทดสอบกับ endpoint ปลอม
  ในเครื่องแล้วว่าใช้ `CompatibleAdapter` ของ Desktop ได้ทั้งเส้น ยังไม่ได้ลองกับ provider จริง
- CI: checkout submodule, `check:engine-pin` (ต้องเป็น tag `desktop-v*`), `test:engine` และ type check ของ `server/`
  (diagnostics ในไฟล์ engine ปล่อยให้ CI ของ Desktop ที่มี dependencies ครบเป็นคนตรวจ)
- Validation (cloud container, Node 22.22.0): `npm run check`, `npm test` 62/62, `npm run test:db` 29/29, `npm run build`,
  `npm run test:engine` 3/3, `check:engine-pin` ผ่าน และลองให้ pin ผิดแล้วตรวจจับได้ Playwright ไม่ได้รัน (ไม่มี UI เปลี่ยน)
- ยังไม่ทำ: gateway, process แยกต่อผู้ใช้, tool host ของ server, router proxy, ลองกับ provider จริงบน homelab

## 2026-10-25 · ทิศทางใหม่: engine ของ Desktop บน server องค์กร

- บันทึกการตัดสินใจใน [ADR 0001](adr/0001-server-engine-direction.md): เว็บเป็นตัวกลาง งานจริงรันบน engine ของ Desktop
  (git submodule ของ Harness ที่ release tag) บน hardware ที่องค์กรจะซื้อ 1 ผู้ใช้ = 1 engine process + SQLite
  มี gateway ทำ login/เพดาน/admin/audit และ router proxy เลือกระหว่าง API กับ local LLM
- ระบบ Supabase ปัจจุบัน **feature freeze**: แก้เฉพาะ bug และสิ่งที่ pilot ต้องใช้
- เจ้าของโครงการรายงานว่าใช้งานจริงด้วยบัญชีจริงได้แล้ว: Google login, เชื่อม Drive/เลือกไฟล์, แชต Gemini กับเอกสาร STeP,
  ร่างและ export Word, OCR ใบเสร็จจริง agent ไม่ได้ตรวจซ้ำและไม่ได้เห็นหลักฐาน (log/ภาพหน้าจอ) ด้วยตัวเอง
  ยังไม่ได้ทดสอบ: ถอนสิทธิ์หรือยกเลิกระหว่างงานด้วยบัญชีจริง
- รอเจ้าของโครงการก่อนเปิด pilot 3–5 คน: ทดสอบการถอนสิทธิ์ด้วยบัญชีที่สอง (งานต้องจบด้วย `ACCESS_DENIED`
  และไม่มีคำตอบ), ให้กลุ่มผู้ดูแลองค์กรเป็น Owner ของ Google Cloud project, หนังสืออนุมัติใช้ Gemini free tier
  กับเอกสารที่ไม่ลับ และเชิญผู้ใช้ pilot
- ถัดไป (agent): headless spike ของ engine และ benchmark local LLM คู่ขนาน ตามลำดับงานใน ADR
- เปลี่ยนเฉพาะเอกสาร ไม่มีการเปลี่ยนโค้ด, deploy หรือ secret

## 2026-10-25 · แก้ findings จาก audit runtime

- P1 worker: ก่อนส่งบริบทไป AI ทุกครั้ง (หลังรอ Drive/Storage, หลัง countTokens และระหว่าง backoff 503
  ของ countTokens/generateContent/embedContent) worker ตรวจสิทธิ์และ lease ซ้ำ ถ้า revoke หรือ cancel
  จะไม่ส่งบริบทและไม่ retry; ปิดงานด้วย `answer: null` และโค้ด `ACCESS_DENIED`/`RUN_INTERRUPTED`
- P2 ร่าง: ร่างแยกตามงาน คงอยู่เมื่อเปลี่ยนหน้าโดยไม่ใช้ browser storage, response ที่บันทึกช้าหรืออ่านช้า
  ไม่ย้อนข้อความที่พิมพ์ใหม่, มี dialog เตือนก่อนออกจากระบบและ `beforeunload` เมื่อมีร่างที่ยังไม่บันทึก
- P2 ความจำ: แก้ความจำที่หมดอายุหรือเหลือบางส่วนไม่เปลี่ยนวันหมดอายุเดิม เปลี่ยนอายุได้เมื่อผู้ใช้เลือกเอง
- P2 OCR: polling ใบเสร็จลองอ่านงานเดิมซ้ำหลัง network/server error โดยไม่เริ่ม OCR ใหม่ และหยุดเมื่อถูกปฏิเสธสิทธิ์
- Validation (Windows, ข้อมูลสังเคราะห์, ไม่มีการเรียก AI/Google จริง): `tsc --noEmit` ผ่าน, build ผ่าน,
  unit/API/PWA 62/62 (ใหม่ 17 รวม worker-revocation), PostgreSQL/PGlite 29/29, Playwright desktop/mobile 56/56
  `prettier --check` ยังรายงาน 57 ไฟล์จาก CRLF ใน checkout นี้ (ไฟล์ที่ไม่ได้แตะก็ติด) ไม่ใช่ปัญหาเนื้อหา
- Deploy 2026-10-25: operator deploy `api` และ `worker` จาก main `e381eb8` ด้วย
  `supabase functions deploy … --no-verify-jwt --use-api --import-map supabase/functions/deno.json`
  ตอนนี้ทั้งสองเป็น v19 ACTIVE (`verify_jwt=false` ตามเดิม) `google-callback` ยัง v14 เพราะไม่ได้แก้
  ครั้งแรกที่ไม่ใส่ `--import-map` bundle ล้มเหลวที่ `zod` และไม่มีการเปลี่ยนเวอร์ชัน
  v19 รวม Gemini busy retry/`AI_BUSY` จากรอบก่อนด้วย ตรวจเฉพาะรายการฟังก์ชัน/เวอร์ชัน/สถานะ
  ไม่ได้เทียบ source ที่ deploy และไม่ได้เรียก API จริง
- ยังไม่ทำ: real-account acceptance (Google, Gemini, การ revoke ระหว่างงานจริง) และเทียบ source ที่ deploy

## 2026-10-24 · Audit เทียบ Desktop 0.6.20

- ตรวจ Webapp `a5a99d2` เทียบ Desktop `90ee71c` (main/tag `desktop-v0.6.20` ที่ตรวจจาก GitHub)
  หน้าตา โปรไฟล์ แบบฟอร์ม Skill และการเตรียม Prompt ใกล้เคียง แต่ editor/Office/history,
  tool loop, personal Skills, learning และ recurring schedules ยังไม่เทียบเท่า
  ดู [รายงาน audit](desktop-parity-audit-2026-10-24.md) สำหรับหลักฐานและข้อจำกัด
- ทำซ้ำได้ด้วยข้อมูลสังเคราะห์: P1 worker ส่งบริบทหลัง revoke/cancel ระหว่างรอ Drive;
  P2 ร่างหายเมื่อเปลี่ยนหน้า, response บันทึกช้าดึงกลับงานเก่า, แก้ความจำหมดอายุเป็นไม่หมดอายุ
  และ OCR เลิก polling หลัง network error ครั้งเดียว รายงานนี้ยังไม่ได้แก้ runtime findings เหล่านี้
- แก้ข้อความ reference ที่ยังบอกว่าไม่มี TTL UI/โปรไฟล์ และค่า sandbox output limit เป็น 2048
  ไม่เปลี่ยนพฤติกรรมแอปหรือ checkout Desktop
- ตรวจ hosted แบบอ่านอย่างเดียว: migration ครบ 13 รุ่นรวม member_profiles; API/worker ACTIVE v18
  และ callback v14; deployed source โปรไฟล์ตรงกับ checkout แต่ Gemini busy retry/AI_BUSY ยังไม่ deployed
  ไม่อ่านข้อมูลพนักงาน/เอกสาร/grants ไม่ deploy และไม่เรียก AI/Google จริง
- Validation: build ผ่าน, unit/API/PWA 45/45, PostgreSQL/PGlite 29/29 และ Chromium desktop/mobile
  36/36 ผ่าน TypeScript ผ่าน แต่ `npm run check` ติด CRLF และ ignored local settings;
  reference check ติด CRLF เช่นกัน ตรวจ Git-blob SHA-256 แล้วตรงกับ inventory ครบ 91/91
  ตรวจ `npm run check` และ reference แบบไม่ระบุ source ใน clean LF worktree แล้วผ่าน
  ผลเหล่านี้ไม่ยืนยัน real-account/deployment acceptance หรือการแก้ findings

## 2026-10-24 · Gemini busy responses

- Observed on the hosted pilot: two chat runs (13:46 and 13:56 UTC) failed with `AI_SERVICE_ERROR` within
  four seconds, with no document attached; the same short request succeeded a minute later. The worker
  did not record Google's status, so the cause could not be confirmed; a temporary overload (503) of the
  free-tier model fits the pattern.
- Gemini failures now log only the step and HTTP status (never prompt, answer or key). 503 UNAVAILABLE,
  which Google returns when it did not process the request, is retried once after 1.5 s; other failures
  are not retried. 5xx responses that remain are reported as `AI_BUSY` (บริการ AI ไม่ว่างชั่วคราว,
  send again later) instead of the admin-facing service error; countTokens 401/403 now report
  `AI_NOT_CONFIGURED` like generation does.
- A failed run still keeps its reservation in the monthly budget, as before (7 cents at 75/375).
- Validation under Node 25.2.1: TypeScript, build, 45 unit/API/PWA tests (new: retry, busy, logging and
  status mapping), 29 PostgreSQL tests and 36 Playwright tests. Requires redeploying the worker (and the
  API for the shared code); not yet done.

## 2026-10-24 · Gemini free-tier trial enabled

- Merged #14 and deployed API/worker from main `b9d5f6b` (CLI 2.122.0, `--use-api`, shared import map,
  `verify_jwt` false); rebuilt the homelab frontend from the same commit. Rollback image:
  `step-ai-webapp:pilot-408604d`.
- The operator created a Google AI Studio key in a project without billing and set `GEMINI_API_KEY` from
  their own terminal; the key never passed through the agent session. Server settings now select
  `AI_PROVIDER=gemini`, `GEMINI_TIER=free` and `GEMINI_MODEL=gemini-3.6-flash` (a stable model the
  pricing page lists as free of charge). Values were checked by their SHA-256 digests only.
- Settings were switched only after the disclosure build was live, so every consent screen names the
  free AI Studio tier and says Google may use what is sent; use synthetic or non-confidential material.
- Smoke: API 401 for the homelab origin, 403 for a foreign origin, worker 403 without its secret; hosting
  smoke passed and the served bundle contains the free-tier notice.
- Not yet accepted: the tenant budget/rates (set by the owner in Settings), a real chat answer, receipt
  OCR and document indexing. Embedding free-tier availability for `gemini-embedding-2` is unconfirmed.

## 2026-10-24 · Production rollout of #12 (profile, assistant and answer style)

- Merged #12 after CI passed. Before changing anything, hosted migrations matched the 12 in the repo and
  the deployed API source matched main file-for-file (only the type-only `contracts.ts` differs).
- Applied `20261023120000_member_profiles` through the Supabase connector because the CLI had no
  database password in this session; the history row was then renamed from the connector's timestamp
  to `20261023120000` so `supabase migration list` matches the repo. Verified on the hosted database:
  RLS on with read/insert/update policies, no `anon` grants, authenticated updates limited to the
  data columns (not `tenant_id`/`user_id`), memory kinds include `project`, 0 profile rows. The
  security advisor raised nothing for the new table.
- Deployed API and worker version 14 from main `408604d` with Supabase CLI 2.122.0 (`--use-api`,
  shared import map, `verify_jwt` false). google-callback was unchanged and not redeployed. Smoke: API
  401 for the homelab origin, 403 for a foreign origin, worker 403 without its secret.
- Rebuilt the homelab frontend from the same commit; it is healthy and hosting smoke passed over HTTPS.
  The previous image is tagged `step-ai-webapp:pilot-a78b769` for rollback. The synthetic demo saves a
  profile and shows it in the sidebar on the live origin.
- Not yet accepted: saving a profile with a real Google account and a real AI answer using the chosen
  style.

## 2026-10-24 · Profile, assistant, answer style and memory types from Desktop

- Settings opens on โปรไฟล์และผู้ช่วย, as Desktop's ทั่วไป: the 56 Desktop avatar drawings (53 offered),
  the name to be called, main team, assistant name, chat language, the four personality presets,
  คมคาย (Witty) and ชวนคิด (Ob-Oon), and the ภาษาเหนือ language style, with Desktop's prepared
  examples (no AI call). The sidebar shows the avatar, name and "ผู้ช่วย … · ทีม …"; the greeting,
  starters and answer labels use the chosen name, team and assistant.
- Preferences are stored per employee and tenant in `member_profiles` (migration
  `20261023120000`). RLS lets only the employee read or change their own row; tenant admins cannot,
  ownership columns are not updatable, and values are bounded in SQL and the API. Names and the custom
  tone pass the same credential checks as messages.
- The worker appends the run owner's preferences after `SYSTEM_RULES`, opening with a line that ranks
  them below organization rules, sources, authority, approvals and privacy. Speaking-style text is
  Desktop's verbatim. The consent preview lists "ชื่อเรียก ทีม และสไตล์การตอบที่คุณตั้งไว้" when a
  profile exists; nothing else about the employee is added to the request.
- Memories gain Desktop's types (adds บริบทโครงการ), a lifetime in days, their origin (พิมพ์เอง/จากแชต)
  and Desktop's guidance. The consent preview now leaves out expired memories, matching the worker.
- Validation under Node 25.2.1: TypeScript, build, 41 unit/API/PWA tests, 29 PostgreSQL tests (new
  owner-only profile and memory-type checks) and 36 desktop/mobile Playwright tests passed; axe is clean
  on 40 page/theme/viewport combinations. No live AI or Google call was made.
- Requires before it works on the homelab: applying the migration to the hosted project and redeploying
  the API and worker (the frontend alone shows Settings but cannot save). Not yet done.
- Not carried over: Desktop's installed output styles, importance, AI-proposed memories, the lessons box,
  English UI and voice.

## 2026-10-23 · Homelab rollout of #10 (Desktop-parity interface)

- Merged #10 after CI passed. The second CI run followed a fix for a theme-switch contrast flicker
  (button backgrounds no longer animate between themes); CI's first run had caught it at 3.67:1.
- The homelab frontend was rebuilt from main `a78b769` (source copied with `git archive`) and is
  healthy behind Tailscale Serve at the same tailnet origin. The previous image is tagged
  `step-ai-webapp:pilot-8cd4a23` for rollback; earlier source trees were kept, not deleted.
- Hosting smoke passed over HTTPS (static shell, OAuth callback, PWA cache headers, CSP, missing
  assets). The served bundle contains the new interface, and the synthetic demo renders without page
  errors. No Supabase function, migration or secret changed; the contract edit is type-only.
- Not yet accepted: the new interface with a real Google account, Gemini, receipt OCR and the
  OpenRouter sandbox after this rollout.

## 2026-10-23 · Desktop-parity interface and audit fixes

- The web shell now follows Desktop 0.6.20 (`90ee71c`) DESIGN.md: Desktop's theme tokens verbatim,
  a 40px title bar (STeP menu with theme, sidebar toggle, workspace switcher, command bar), a 246px
  sidebar (symbol and MAKE INNOVATION SIMPLE, เริ่มงานใหม่, search, งานทั้งหมด/มีผลงาน, tasks grouped
  by date, folding เครื่องมือ, การตั้งค่า, profile), a folded icon rail, page headers and a status bar.
- Chat matches Desktop: greeting and two-line promise with illustration, team starters that fill the
  composer, and a composer on the home screen. Sending there creates a private task and opens the
  existing consent preview; no AI call happens before consent. Workspace-shared tasks still start from
  เริ่มงานใหม่. The draft opens as a right-hand ผลงาน pane with save and Word/text export.
- Receipt review uses Desktop's layout (original on the left, review sections on the right) and keeps
  the ทดลอง status. Pages lose their eyebrow labels; the command palette also searches tasks.
- Desktop's hand-drawn illustrations are reused in empty and waiting states, cropped to WebP with the
  source and licence note in `web/src/assets/illustrations/README.md`. Sidebar rail icons use Desktop's
  lucide-animated set (MIT, `motion` 14.1.0) plus brain, folder-open and history from upstream; every
  other icon plays Desktop's short hover/focus movement. Both stop under reduced motion.
- Audit fixes: dark-mode contrast for selected tasks, avatars, success/found/missing states, notices and
  the sign-in screen (lowest measured 5.6:1); `aria-current` on navigation and tab semantics on filters;
  44px touch targets on coarse pointers; a 12px floor for Thai text; an in-app update dialog instead of
  `window.confirm`; a keyboard-reachable receipt preview; tool pages load on first open (main bundle
  188 → 147 KB gzip).
- Validation under Node 25.2.1: TypeScript, build, 38 unit/API/PWA and 27 PostgreSQL tests, and 32
  desktop/mobile Playwright tests passed, including a new dark-theme state check. axe (WCAG 2.2 AA and
  best practice) is clean on 40 page/theme/viewport combinations. `prettier --check` reports only CRLF
  line endings in this Windows checkout; content formatting passes with `--end-of-line auto`.
- An independent design review against the Desktop screenshots ran two rounds; its fixes (draft-pane
  sources, Desktop's grey disabled send, drawer scroll, touch hints, menu and Skill copy) are applied.
  `web/PRODUCT.md` and `web/DESIGN.md` record the product and the inherited Desktop design.
- Not done here: no deployment, no real-account check. Desktop-only surfaces (tabs for เว็บ/งานเบื้องหลัง,
  model picker, งานตั้งเวลา, avatar pictures) are not imitated because the web has no such capability.

## 2026-10-23 · Function and homelab rollout of #7/#8

- Merged #7 and #8. API and worker were deployed from main `8cd4a23` with Supabase
  CLI 2.122.0 (`--use-api`, shared import map); both are ACTIVE with `verify_jwt`
  false. Deployed source matches main file-for-file except the type-only
  `contracts.ts`. google-callback was unchanged and not redeployed.
- The first CLI attempt without `--import-map` failed server-side bundling on `zod`
  and changed nothing; the deployment guide now passes the import map.
- The deployment guide named the Picker project-number secret `GOOGLE_PICKER_APP_ID`, but the API
  reads `GOOGLE_PROJECT_NUMBER`; the guide now uses the code's name. If the secret was set under the
  old name, the operator must add it as `GOOGLE_PROJECT_NUMBER` before Picker can work.
- Runtime smoke: API 401 for the homelab origin, 403 for a foreign origin, worker 403
  without its secret; function logs show clean boots.
- The homelab frontend was rebuilt from the same commit and is healthy; hosting smoke
  passed and the served bundle contains `AI_EMPTY_REPLY`. The previous image is kept as
  `step-ai-webapp:pilot-5f7d059` for rollback.
- Not yet accepted: a successful OpenRouter sandbox/chat reply after this deployment,
  Workspace connection, Gemini, worker dispatch through Vault and member denial.

## 2026-10-23 · Homelab origin, first owner and OpenRouter empty replies

- The frontend from main `5f7d059` runs on the homelab (Ubuntu 24.04) as a healthy,
  loopback-only container. Tailscale Serve publishes it inside the tailnet at
  `https://homelab.tail17add1.ts.net:8443`; hosting smoke passed over that origin.
  No public ingress or Funnel was created. Docker requires sudo on that host.
- Auth Site URL/redirect, Google login, disabled email/anonymous sign-in and the
  `APP_ORIGIN` secret were configured by the operator. The API returned 401 for the
  homelab origin and 403 `ORIGIN_DENIED` for a foreign origin. The first verified
  Google sign-in claimed the reserved owner membership; Auth holds only that account.
- Workspace OAuth, Picker and credential-encryption secrets were set by the operator;
  Workspace connection, Gemini, worker dispatch and a member denial test are not yet
  accepted. AI budget remains zero.
- The administrator OpenRouter sandbox reached the provider. One attempt received an
  upstream 429; another spent its 512-token output budget on reasoning and returned no
  text (522 tokens, $0 in OpenRouter Activity), surfacing as `OPENROUTER_RESPONSE_INVALID`.
  The sandbox now requests low, unreturned reasoning with 2048 output tokens, and both
  the sandbox and worker report empty text as `AI_EMPTY_REPLY`. The worker keeps
  `require_parameters` and does not send reasoning options, so non-reasoning pinned
  upstreams remain eligible. Requires API/worker redeployment.
- Validation: TypeScript, formatting, build, 38 unit/API/PWA and 27 PostgreSQL tests
  passed with synthetic provider responses under Node 25.2.1. No live AI call was made
  by tests; Playwright was not rerun because only an error catalogue entry changed.

## 2026-10-23 · Expanded Harness pack import

- Hosted migrations match all 12 local versions. API/worker version 5 are ACTIVE and
  their deployed source matches main after PR #6 (only the type-only `contracts.ts`
  is stripped by bundling); google-callback version 4 is unchanged since that rollout.
- Exported the reviewed baseline from a clean clone at
  `90ee71ca667c63284afe4996eddc7e8095b9a059`: 106 sources / 48 Skills. The upstream
  verifier passed original retrieval 61/61 and buyer identity 3/3. The operator imported
  it into the STeP tenant; hosted SQL confirmed 106 sources and 48 Skills at that version.
  The pack stayed in ignored `.exports/`; no source bodies entered Git.
- The import secret check rejected the pack because `sk` without a separator matched
  `skill-authoring-standard`. Key prefixes now require `sk-`/`sk_`, `ghp_` or
  `github_pat_`, matching the exporter. Synthetic tests keep real key shapes rejected.
  The deployed API/worker still use the earlier pattern for memory/prompt checks and
  need redeployment after merge.
- Export now normalizes Windows path separators, so `.exports/` output works there.
- Validation: TypeScript, formatting (line endings normalized for a CRLF checkout),
  production build, 38 unit/API/PWA and 27 PostgreSQL (PGlite) tests passed under
  Node 25.2.1, outside the declared engine range. Playwright was not run; no UI changed.
  No live AI, Google call, homelab installation or function deployment was performed.

## 2026-10-23 · Protected routes reconciled with Desktop workflows

- Merged the Desktop workflow pages into the protected-route branch. `web/src/routes.ts` is the
  single page list; `/document-tools`, `/media`, `/history` and `/help` now reload, follow browser
  history, redirect anonymous visitors to login and survive the Google sign-in return allowlist.
- Validation: TypeScript/Prettier, 41 unit/API/PWA tests, 27 PostgreSQL (PGlite) tests, production
  build and 44 of 46 desktop/mobile Chromium checks passed, including all 16 Auth checks covering
  the ten page URLs. The two Word download checks also fail on unchanged `main` in the cloud
  container (Chromium 141 reports the file name as `download`); GitHub CI remains authoritative.
- Hosted Auth settings, Google OAuth credentials and real-account acceptance remain pending, as below.

## 2026-10-23 · Desktop workflows and complete product reference

- Audited Desktop 0.6.20 at `90ee71ca667c63284afe4996eddc7e8095b9a059`.
  Added a searchable Thai reference covering 32 feature groups and all 91 top-level
  renderer modules, with pinned source links and a SHA-256 inventory. Statuses
  distinguish web support, partial support and capabilities still requiring Desktop.
- Added the original five document profiles/variants, team starters, internal-media
  Prompt compiler, Thai dates and Word presentation presets. Forms prepare private
  drafts/conversations and still require the existing per-request AI consent.
  Media preparation is local; no image-generation API or external publication is added.
- Added Skill search/team filters/details, source gaps and command search, title/body/draft
  history search under user RLS, theme selection before first paint, original symbol
  artwork, CI colours and a collapsible desktop rail. Word supports Markdown headings,
  bullets/tables, three A4 presets and page numbers; native rich editing/font embedding
  and institutional-template acceptance remain separate.
- Extended private Harness export with 66 non-executable Skill-local references,
  templates and examples: 106 sources / 48 Skills in the reviewed baseline pack.
  Paths/symlinks, restricted registry entries, size and credential checks remain enforced.
  Worker retrieval and the upstream verifier exclude working references from organization
  knowledge. Mandatory sources remain complete or stop on context limits; missing
  originals remain explicit gaps. No source bodies or staff records enter public Git.
- Validation: type/format and production build passed; 38 synthetic unit/API/PWA,
  27 PostgreSQL (PGlite) and 30 desktop/mobile browser tests passed. Browser checks
  include Word XML/layout, local media preparation, consent, history, Skill details,
  responsive layout and WCAG A/AA in both themes. Original private retrieval 61/61
  and buyer identity 3/3 passed; all 91 upstream module hashes were verified.
- The production Docker image built with TLS verification and the environment proxy/CA.
  Its dedicated local container is healthy, non-root (`101:101`) and read-only;
  static hosting/CSP/PWA/OAuth callback smoke passed. GitHub Actions run 39875584009
  passed on the reviewed implementation head. These are local/CI checks, not homelab
  or live provider acceptance.
- A later CI accessibility check caught an intermediate theme frame with yellow
  text over a transitioning light background. Button ink/background now switch
  together; only the border transition remains. Immediate theme checks are retained
  without sleeps, disabled contrast rules or automatic test retries.
- Main's existing homelab/backend changes (#4/#5) are integrated. Matching API/worker
  deployment and operator import of the expanded private pack are still required for
  the new routes/context. The hosted project remains on the previously recorded
  function/pack versions; no live inference, Google write, paid usage, source import
  or real homelab installation was performed for this change.
- The complete capability reference records remaining work: personal Skill approval,
  recurring user schedules, Tasks/Gmail writes, learning/maintenance, rich/native Office,
  browser/Vault/MCP/process tools, voice and image generation. No placeholder action
  claims these have been ported. See [Desktop details](desktop-reference.md).

## 2026-10-22 · Homelab pilot preparation

- Added a reproducible multi-stage Docker build and Compose service for the static
  frontend, with pinned Node/nginx image digests. Only a hosted Supabase URL and
  modern publishable key are accepted as browser configuration. Operator files,
  source credentials and local environment files are excluded from the build context.
- Runtime is a non-root nginx process on a read-only filesystem, with a loopback-only
  host port, bounded resources, PWA cache headers, security headers, SPA/OAuth callback
  routing and a health check. Supabase remains the backend; no database is self-hosted.
- Added Thai setup/rollback instructions for Tailscale Serve over a dedicated HTTPS
  port, plus a hosting smoke checker. The current pilot uses Tailscale; no Cloudflare
  DNS, Tunnel, Access policies or public ingress were created.
- Validation: type/format checks, 24 unit/API/PWA tests, 21 PostgreSQL tests, the
  production build and 16 desktop/mobile browser checks passed. The Docker image
  built and ran healthy; hosting checks verified callback fallback, cache/CSP headers
  and missing-asset handling. Its runtime contains no server credentials or build CA.
- The target homelab is not installed yet: this execution environment has
  `vpn_configured: false` and no TCP grants. SSH installation and testing from an
  actual tailnet device require that network connection first. No live AI was called.
- After combining the frontend consent update from PR #5, the production Docker
  image was rebuilt and ran healthy. Hosting smoke plus four desktop/mobile admin
  trial/accessibility checks passed. The download bundle contains the combined
  source and public Supabase configuration; the real homelab is still not installed.
- Supabase backend reconciliation is tracked in PR #5. The sandbox/shared-quota
  migrations are installed and API/worker/callback are now version 4. SQL verified
  service-only configuration/reservation RPCs, sandbox RLS, zero paid budget and
  disabled worker trial. Merge that frontend consent update before installing this
  checkout; the prepared bundle combines both PRs. The actual HTTPS origin,
  replacement trial credentials and live Google/AI acceptance are still pending.

## 2026-10-22 · Administrator OpenRouter free trial

- Added Settings → เชื่อมต่อ AI → ทดลอง OpenRouter Free for active tenant owners/admins.
  The separate channel accepts only explicitly consented synthetic text, without
  organization documents, memory, chat history or Google Workspace context.
- Server-only credentials and a single configured tenant gate access. Every call
  checks the live catalog for a zero-priced `:free` text model and sets zero price
  ceilings with provider fallbacks disabled. No paid AI budget or purchase is enabled.
- Service-only SQL reservations enforce idempotency and shared limits of 5 attempts
  per minute / 40 per UTC day, including failed attempts. Prompts/replies are temporary
  UI state; only reservation IDs/timestamps are persisted. Provider errors are sanitized.
- Validation: type/format checks and production build passed; 24 synthetic unit/API/PWA
  tests, 21 PostgreSQL isolation/accounting tests and 16 desktop/mobile Playwright tests
  passed, including consent reset, temporary result clearing and accessibility.
- Not activated in production: this environment has no Supabase credentials and its
  outbound policy does not permit OpenRouter. No transcript key was installed or
  committed and no live inference was attempted. Activation requires applying the new
  migration, deploying the API/frontend, setting a replacement `OPENROUTER_API_KEY`
  with `OPENROUTER_TRIAL_TENANT_ID`, then real-account authorization and $0 billing
  acceptance. Existing hosting/Google rollout requirements below remain applicable.

## 2026-10-22 · Supabase Auth and protected routes

- Added a public `/login`, PKCE callback handling, and stable URLs for all six workspace screens.
  Anonymous deep links preserve an allowlisted destination through Google sign-in; reload and
  browser back/forward follow the URL. The synthetic preview remains a separate Host.
- Auth.getUser validates restored and refreshed identities before loading workspace data.
  Account changes and sign-out clear private state; API 401 returns to login. Existing Google
  identity, invitation, tenant, resource and Storage authorization remain enforced server-side.
- A single-use callback exchange is shared across React StrictMode initialization effects.
  Failed/missing callback codes produce sanitized login errors without exposing provider details.
- Added configured-Auth browser checks with synthetic responses alongside the existing preview
  checks, plus unit coverage for redirect allowlists, token verification and callback replay.
- Local verification against main including OpenRouter: TypeScript/Prettier, 27 unit/API/PWA tests,
  21 PostgreSQL isolation tests, production build, and all 32 Chromium desktop/mobile checks passed.
  Chromium was installed
  after an initial missing-browser failure. No real Google identity was used in these checks.
- Read-only query of the existing hosted project confirmed all 16 public tables have RLS enabled.
  No hosted Auth settings, database schema, staff records or production deployment changed.
- Google OAuth credentials, a real Pages origin and real-account acceptance remain required.
  The Supabase connector has no Auth configuration update tool; the browser Dashboard requires
  sign-in. Follow [auth-setup.md](auth-setup.md) to complete the controlled setup in the Dashboard.

## 2026-10-22 · Supabase backend reconciliation

- Recovered the existing provider/Vault migrations and version-3 function behavior
  into source while retaining the administrator-only, temporary Settings sandbox.
  Worker chat remains a separate opt-in channel; paid budgets are unchanged.
- Added shared account admission for both OpenRouter paths: 40 attempts/day UTC
  and 15/minute, including failed/cancelled/purged jobs. The sandbox also retains
  its 5/minute tenant limit. Admission locks precede tenant locks for free jobs.
- Added the sandbox tenant restriction to the service-only Vault allowlist.
  Environment values take precedence; configuration failures return a sanitized 503.
  Browser confirmations bind provider/model/upstream consent, and the API/worker
  reject stale consent before sending context. Text-only mode disables OCR/indexing.
- Validation: type/format and production build passed; 31 unit/API/PWA, 26 real
  PostgreSQL (PGlite) and 16 desktop/mobile browser/accessibility checks passed.
  Vault tests use synthetic rows; multi-connection contention, actual OAuth and
  provider billing still require live acceptance. No live AI was called.
- The combined PR #4/#5 frontend built and ran as a healthy non-root, read-only
  Docker container. Hosting smoke and four desktop/mobile sandbox/accessibility
  checks passed against that production image. The operator bundle was refreshed
  with matching frontend source and public configuration only.
- Applied the sandbox and shared-quota migrations in the hosted project as
  `20261022164853` and `20261022164909`; local filenames match all 12 remote versions.
  The earlier sandbox migration had not been deployed and was renamed to its
  assigned version without rewriting remote history. API/worker/callback version 4
  are ACTIVE, with the sandbox route and provider consent verified in deployed source.
- Hosted SQL confirmed the service-only RPC ACLs, sandbox RLS, shared quota/Vault
  allowlist definitions, no public table without RLS, zero paid budget and disabled
  worker trial. Security advisors show only the documented 12 intentional RPC WARNs
  and four policy-free private-table INFOs. No server key was printed or installed.
- Direct HTTP smoke could not reach the hosted function URLs with the available
  network tools; deployment/source checks do not establish runtime or login acceptance.
  Homelab SSH, the real HTTPS origin, replacement trial credentials and real-account
  trial acceptance remain pending. The sandbox tenant restriction is unset in Vault.

## 2026-10-22 · Centralized PWA implementation

- Source baseline: STeP-AI-Harness `90ee71ca667c63284afe4996eddc7e8095b9a059`, Desktop 0.6.20.
- Separate repository: `iisara555/STeP-AI-Webapp`. Original Desktop repository is unchanged.
- Target: invited Google accounts, STeP tenant first, private workspaces with explicit sharing,
  owner-only memory/documents, centrally managed Gemini, Google Workspace and cloud receipt OCR.
- Public code includes no organization documents, employee records or API secrets.

### Implemented

- Invited, verified Google identities; service-only first-owner reservation and tenant bootstrap.
- SQL-enforced tenant/resource/Storage isolation; private workspaces and editor/viewer sharing.
- Personal and shared memory with confirmation, deletion, expiry and context limits.
- Authorized chat, source preview, consent, durable jobs, cancellation, drafts and Word/text export.
- Original Thai knowledge retrieval and authority factory adapted to per-tenant inputs.
- Central server-only Gemini, selected Drive text and read-only Calendar in private conversations.
- Private uploads, Office/PDF text extraction, bounded embedding indexing and explicit OCR.
- Receipt originals plus image derivatives, signature/buyer checks and separate human reviews.
- Installable shell, public-assets-only service-worker cache, mobile layout and accessible controls.
- Budget reservations/idempotency/leases, aggregate usage and deletion-safe accounting.
- Operator export/import/bootstrap tools, CI and a manually configured Pages deployment workflow.

### Verification

- TypeScript, formatting and production build passed; production dependency audit found no vulnerabilities.
- Unit/API/PWA checks: 19/19 passed, using synthetic provider responses and no live model calls.
- Real PostgreSQL (PGlite + pgvector) checks: 18/18 passed. Tests emulate permissive Supabase
  function defaults and synthetic Auth/Storage tables, including cross-tenant/private/admin isolation,
  worker RPC denial, shared-context scope, reservation accounting, cancellation/revocation, draft
  conflicts, owner bootstrap, receipt review and deletion. Full local Supabase stack was unavailable
  because its container registry was blocked; these do not replace real Auth/Storage acceptance.
- Chromium desktop/mobile checks: 14/14 passed, including consent, memory/document flows,
  receipt image preparation and saved edits, Word ZIP/content validation and WCAG A/AA checks.
  Browser tests use the explicitly labeled synthetic preview, not live Google or Gemini.
- Private upstream corpus: original retrieval/abstention 61/61 plus buyer identity 3/3 passed.
  Corpus/source files stayed outside Git; this does not measure generated-answer accuracy.

### Cloud state

- Dedicated Supabase project `zwwchjshmxdzhhotacte`, Singapore, provisioned after a $0/month quote.
  Existing Jorde project and Desktop repository were not changed.
- Eight schema migrations applied; local versions aligned with remote history. Vector, pg_net,
  Vault and cron verified installed; scheduler jobs registered but dispatch remains inert until
  its worker URL/secret are configured in Vault.
- STeP tenant created, requested owner reserved until verified Google login, AI budget zero.
- Baseline pack imported privately: 38 registered documents, two governance registries and 48 Skills.
  Staff titles reuse Desktop labels; developer-only/native-browser Skills are hidden from the web hub.
- API, worker and Google callback functions deployed. Live unauthenticated API smoke returned 401;
  worker returned 503 without configured credentials, before claiming work or calling AI.
- No public data table lacks RLS. Service worker/grant/import/bootstrap RPCs deny anonymous and
  ordinary authenticated execution. The intentional SECURITY DEFINER and private-table advisories
  are documented in operations.md. Permissive hosted function defaults were found and corrected.

### Required before staff rollout

- Create/connect the STeP Cloudflare Pages account/project and obtain its actual default URL.
- Configure Supabase Google login and Workspace web OAuth, real callback origins and Picker.
- Set server Gemini/worker/encryption credentials, Vault dispatch entries and reviewed token rates.
  No Gemini key from the conversation is embedded or enabled by this implementation.
- Verify real Google accounts and selected-file permissions; measure OCR on permitted labeled receipts;
  confirm generated Word files in the organization's editor; complete offsite backup/restore acceptance.
- Automated capacity alarms/database-size admission, binary Drive export and automated Desktop
  personal-history migration remain follow-up work; native execution stays in Desktop.
