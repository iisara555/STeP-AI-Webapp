# หน้าเว็บและแอปเล็ก ๆ ที่ AI เขียน เปิดลองในแชต

พนักงานขอให้ AI ทำหน้าเว็บ เครื่องคิดเลข แบบทดสอบ แดชบอร์ด กราฟโต้ตอบ เกม หรือฉาก 3 มิติ แล้วกดเปิดลองข้างแชตได้ทันที
เหมือน Artifacts ของ Claude หรือ Canvas ของ ChatGPT

## ทำงานอย่างไร

1. AI เขียนหน้าเว็บทั้งหน้าเป็นไฟล์ `.html` ไฟล์เดียว แล้วบันทึกด้วยเครื่องมือ `artifact_save` (`args.kind=html`) ซึ่งมีใน
   Harness ทุก pin อยู่แล้ว จึงไม่ต้องแก้ engine หรือขยับ pin ไฟล์อยู่ใน "เอกสาร" ของ Workspace นั้น ชื่อซ้ำได้ "ชื่อ (2).html"
   ไม่ทับของเดิม คำสั่งที่บอก AI อยู่ใน `server/src/workspace/web-app-instructions.ts` ใส่เฉพาะเมื่อเปิด `STEP_WEB_APPS`
2. คำตอบลิงก์ไฟล์เป็น `[ชื่อ.html](step-file://ชื่อ.html)` แชตแสดงเป็นการ์ด "หน้าเว็บ" ปุ่ม ▶ เปิดลองในแผงเอกสารข้างแชต
   (`web/src/WorkspaceFileCard.tsx`, `web/src/FilePreviewPane.tsx`, `web/src/WebAppFrame.tsx`) หน้า "ผลงาน" ก็เปิดได้
3. แผงโหลดหน้าเว็บใน iframe จาก `GET <gateway>/apps/<workspace>/<ชื่อไฟล์>` (`server/src/gateway/web-apps.ts`) Gateway
   ตรวจว่าเป็นไฟล์ของคนนั้นเอง เป็น `.html` และขอมาจาก iframe ของแอป (`Sec-Fetch-Dest: iframe`) เปิดเป็นแท็บตรง ๆ = 403
4. มีปุ่มเริ่มใหม่ เต็มจอ (เบราว์เซอร์ที่รองรับ) ดูโค้ด และดาวน์โหลด ถ้าหน้าเว็บมีข้อผิดพลาด แผงขึ้นหนึ่งบรรทัดพร้อมปุ่ม
   "ให้ AI แก้" ที่ใส่คำขอแก้ลงช่องพิมพ์ของแชตเดิม

## กันอะไรบ้าง

โค้ดเป็นของ AI (และอาจได้แนวคิดจากหน้าเว็บภายนอกที่ AI อ่าน) จึงห้ามรันเป็นเว็บขององค์กร เว็บใช้ origin เดียว
Gateway จึงส่งหน้าพร้อม `Content-Security-Policy: sandbox …` ทำให้หน้ามี origin ทึบของตัวเอง (`null`) เสมอ
ไม่ว่าจะเปิดที่ไหน และ iframe ใส่ `sandbox` ซ้ำอีกชั้น

| เรื่อง         | เป็นอย่างไร                                                                                      |
| -------------- | ------------------------------------------------------------------------------------------------ |
| การล็อกอิน     | อ่านคุกกี้ไม่ได้ (`document.cookie` = SecurityError) คำขอจากหน้าไม่ส่งคุกกี้ SameSite=Lax        |
| ข้อมูลของแอป   | แตะ DOM, storage หรือหน้าต่างของแอปไม่ได้ (origin ต่างกัน ไม่มี `allow-same-origin`)             |
| เครือข่าย      | `connect-src 'none'` fetch/XHR/WebSocket ถูกบล็อก รูป ฟอนต์ สคริปต์จากนอกเซิร์ฟเวอร์โหลดไม่ได้   |
| ฟอร์ม/หน้าต่าง | `form-action 'none'` ไม่มี `allow-popups`, `allow-top-navigation`, `allow-forms`, `allow-modals` |
| อุปกรณ์        | Permissions-Policy ปิดกล้อง ไมค์ ตำแหน่ง การจ่ายเงิน USB และอื่น ๆ                               |
| ใครฝังได้      | `frame-ancestors 'self' <STEP_APP_ORIGIN>` เท่านั้น                                              |

ที่เปิดให้: สคริปต์ inline และ `'unsafe-eval'` (เครื่องคิดเลขมักใช้), รูป `data:`/`blob:`, worker จาก `blob:`, pointer lock
(เกม 3D) และดาวน์โหลดไฟล์ที่หน้าสร้างเอง (ต้องกดเอง) ข้อจำกัดที่รู้: หน้าเปลี่ยนที่อยู่ของ iframe ตัวเองได้
(CSP ไม่มีกฎห้าม) จึงส่งได้แค่สิ่งที่อยู่ในหน้าหรือที่คนพิมพ์ลงหน้านั้น ไม่ถึงข้อมูลขององค์กร คำสั่ง AI ห้ามใส่ข้อมูลส่วนบุคคลในหน้า

ก่อนโค้ดของหน้า Gateway ใส่สคริปต์สั้น ๆ: storage ในหน่วยความจำ (sandbox ไม่มี localStorage ถ้าไม่มีหน้าจะหยุดทำงาน),
`alert()` แสดงในหน้า (sandbox บล็อกกล่องโต้ตอบ) และส่งข้อความข้อผิดพลาดให้แชต (แชตรับเฉพาะจาก iframe นั้น origin `null`
และแสดงเป็นข้อความ ไม่รัน)

## ไลบรารี

three.js 0.188.0 และ Chart.js 4.6.4 (MIT ทั้งคู่ ดู `docs/third-party-notices/web-app-libraries.md`) ติดตั้งเป็น dependency
ของ `server` Gateway ส่งไฟล์จาก `node_modules` ที่ `/apps/lib/three/{build,examples/jsm}/…`, `/apps/lib/chart.js/{dist,auto}/…`
และ `/apps/lib/kurkle-color/dist/…` เท่านั้น (เฉพาะ `.js`/`.mjs`, ไม่ต้องล็อกอิน, `Access-Control-Allow-Origin: *`
เพราะ module จาก origin ทึบเป็นคำขอข้าม origin) หน้าที่ไม่มี import map ได้ของเซิร์ฟเวอร์ (`three`, `three/addons/`,
`chart.js`, `chart.js/auto`) ลิงก์ CDN ที่ AI ชอบเขียน (jsDelivr, unpkg, esm.sh, Skypack, cdnjs ของ Chart.js) ถูกเปลี่ยนเป็น
ของเซิร์ฟเวอร์ก่อนส่ง ไลบรารีอื่นโหลดไม่ได้

## เปิดใช้ (ik-node-01)

ต้องทำครบสามอย่าง มิฉะนั้น iframe ถูก CSP ของหน้าหลักบล็อก (nginx ใส่ header ของหน้าหลักให้ทุก location ที่ไม่มี
`add_header` ของตัวเอง รวม `/gateway/`):

1. `~/step-gateway-trial/nginx.conf` เพิ่ม `'self'` ใน `frame-src` ของ CSP หน้าหลัก และเพิ่ม block นี้ก่อน `location /gateway/`
   (มี `add_header` หนึ่งบรรทัดเพื่อหยุดการสืบทอด header ของหน้าหลัก)

   ```nginx
   location /gateway/apps/ {
       proxy_pass http://127.0.0.1:8787/apps/;
       proxy_http_version 1.1;
       proxy_set_header Connection "";
       proxy_read_timeout 60s;
       add_header X-Content-Type-Options nosniff always;
   }
   ```

   แล้ว `docker exec step-gateway-trial-web-1 nginx -t && docker exec step-gateway-trial-web-1 nginx -s reload`

2. `STEP_WEB_APPS=on` ใน `gateway-host.env` (และ `gateway.env` ของ docker rollback) แล้ว restart `step-gateway`
   log ต้องมี `Web pages: on`
3. deploy commit นี้ (lockfile เปลี่ยน `step-deploy.sh` จะ `npm ci` เอง)

ตรวจ: `curl -sI` ไม่ได้ (HEAD = 401) ใช้ `curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8090/gateway/apps/lib/three/build/three.module.js`
ต้องได้ 200 แล้วลองขอ AI ทำหน้าเว็บในแชต

ปิด: `STEP_WEB_APPS=off` (หรือลบบรรทัด) แล้ว restart การ์ดยังแสดง แต่กดแล้วเห็นโค้ด ไม่รัน; ย้อน nginx ด้วยไฟล์ `.bak`
