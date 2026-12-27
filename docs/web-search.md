# ค้นเว็บด้วย SearXNG ขององค์กร

สำหรับ Cloud Workspace (เว็บทดลอง :8444) ที่ใช้โมเดลซึ่งค้นเว็บเองไม่ได้ เช่น Qwen บน ik-node-01 โค้ดอยู่ใน
`server/src/web-search/` (ดู `server/README.md`)

```
runtime ของ Workspace ──► ตัวกลาง 127.0.0.1:8890 ──► SearXNG 127.0.0.1:8888 ──► Google / DuckDuckGo / …
        └──────────── อ่านหน้าเว็บผลค้นผ่าน fetchPublic ของ Desktop (เฉพาะที่อยู่สาธารณะ)
```

- ทั้งสองบริการฟังเฉพาะ 127.0.0.1 ห้ามเปิดผ่าน `tailscale serve`/Funnel
- ค้นเฉพาะคำถามปัจจุบันของพนักงานที่ผ่าน privacy check ไม่ส่งไฟล์ ประวัติแชต หรือเอกสาร STeP ไปค้น
- ตัวกลางเว้นช่วงและ cache ไว้กันเว็บค้นหาบล็อกเครื่อง (DuckDuckGo ขึ้น CAPTCHA เมื่อค้นถี่ ส่วน SearXNG พักเครื่องมือที่ถูกบล็อกเอง)

## เครื่องมือค้นฟรีทีละตัว (2026-12-27)

server ออกเน็ตผ่าน IP ร่วมของ มช. (AS17479) เว็บค้นหาจึงเห็นทั้งมหาวิทยาลัยเป็นเครื่องเดียว ถ้า SearXNG ยิงทุกเครื่องมือพร้อมกัน
ทุกตัวจะโดนบล็อกพร้อมกัน (2026-12-27: Google CSE โดน "Suspended: too many requests" หลัง restart ไม่กี่นาที DuckDuckGo timeout/CAPTCHA)

- `STEP_WEB_SEARCH_ENGINES` (ใน `.env` ของ `~/step-web-search`) คือรายชื่อเครื่องมือของ SearXNG คั่นด้วยจุลภาค ตัวกลางถาม **ทีละตัวตามรอบ**
  (พารามิเตอร์ `engines=`) แต่ละตัวจึงรับงานแค่ส่วนหนึ่ง ตัวที่ตอบว่าง + อยู่ใน `unresponsive_engines` ถือว่าโดนบล็อก พัก 10 นาที
  (เท่าตัวทุกครั้งที่โดนติดกัน สูงสุด 6 ชั่วโมง) แล้วถามตัวถัดไป ไม่เกิน 3 ตัวต่อคำค้น
- ชื่อที่ `disabled: true` ใน settings ก็ใช้ผ่าน `engines=` ได้ ไม่ต้องแก้ `settings.yml` ส่วนตัวที่ `inactive: true` (เช่น startpage,
  mojeek) SearXNG ไม่โหลด และจะเงียบไปใช้ชุดเริ่มต้นแทน ต้องตั้ง `inactive: false` ก่อน
- ค่าที่ใช้บน ik-node-01: `bing,yandex,yahoo,google cse,duckduckgo` (ลองจาก IP มช. 2026-12-27: bing/yahoo/yandex ได้ผลไทย เช่น tmd.go.th
  มาก่อน; google, brave, qwant โดนบล็อกทันที)
- ทุกตัวโดนบล็อกพร้อมกัน → ตัวกลางตอบ 502 `WEB_SEARCH_UNAVAILABLE` (ไม่ใช่ผลว่าง และไม่ cache) AI จึงบอกได้ว่าตรวจไม่ได้
- คำค้นรอบสอง `site:go.th` ทำเฉพาะคำถามภาษาไทยที่ไม่มีเว็บทางการในผลแรก
- `GET /stats` (ต้องมี token เดียวกับ `/search`) บอกยอดวันนี้ (UTC): จำนวนค้น, จาก cache, ล้มเหลว, ผลต่อเครื่องมือ และตัวที่กำลังพัก
  ไม่มีข้อความคำค้น พอขึ้นวันใหม่ ยอดของเมื่อวานลง log ของ container `front` หนึ่งบรรทัด
- `STEP_WEB_SEARCH_CACHE_HOURS` (ค่าเริ่มต้น 6) อายุ cache ต่อคำค้น
- ทดสอบ (eval) ให้ไม่เกินราว 20 คำค้นต่อชั่วโมง เพราะใช้ IP เดียวกับพนักงาน

## ขอบเขตเว็บที่ AI เปิดได้

server อยู่ในเครือข่าย มช. ระบบภายในหลายระบบใช้ IP สาธารณะ จึงบล็อกเพิ่มจาก IP ภายใน (`server/src/web-scope.ts`):

| env                      | ค่าเริ่มต้น                          |
| ------------------------ | ------------------------------------ |
| `STEP_WEB_BLOCK_DOMAINS` | `cmu.ac.th` (รวมโดเมนย่อย)           |
| `STEP_WEB_BLOCK_RANGES`  | prefix ของ AS17479 (ตรวจ 2026-12-04) |
| `STEP_WEB_ALLOW_HOSTS`   | `www.step.cmu.ac.th,step.cmu.ac.th`  |

คั่นด้วยจุลภาค ใส่ค่าว่างเพื่อปิดรายการนั้น ตั้งใน `gateway.env` (runtime) และ environment ของ `deploy/browser/compose.yml` (sidecar)

## ติดตั้ง

1. คัดลอก `deploy/web-search/` ไปที่ server (เช่น `~/step-web-search`)
2. `cp searxng/settings.example.yml searxng/settings.yml` และคัดลอก `searxng/limiter.toml` ไปคู่กัน จากนั้นใส่ `secret_key` จาก `openssl rand -hex 32` ใน `settings.yml` แล้ว `chmod 600 searxng/settings.yml` (แม่แบบตั้ง `general.contact_url` ให้ Wikipedia/Wikidata/OpenStreetMap และลบ Tor engines `ahmia`, `torch` ผ่าน `use_default_settings.engines.remove` แล้ว; เจ้าของไฟล์ต้องตรงกับ `user:` ใน `compose.yml`)
3. `.env` ใส่ `STEP_REPO=<checkout ของ Webapp ที่ติดตั้ง dependencies แล้ว>` และ `STEP_WEB_SEARCH_ENGINES=bing,yandex,yahoo,google cse,duckduckgo` แล้ว `docker compose up -d`
4. ตรวจ: `curl -s 'http://127.0.0.1:8890/search?q=test'` ต้องได้ JSON และ `ss -ltnp | grep -E ':88(88|90)'` ต้องเห็น 127.0.0.1 เท่านั้น
5. ใน `gateway.env` ของ Gateway ใส่ `STEP_WEB_SEARCH_URL=http://127.0.0.1:8890` แล้ว restart Gateway

## ปิด

ลบ `STEP_WEB_SEARCH_URL` ออกจาก `gateway.env` แล้ว restart Gateway (กลับไปตอบแบบเดิม) จากนั้น `docker compose down` ใน `~/step-web-search`
