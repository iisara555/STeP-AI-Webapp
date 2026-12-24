# Python ของ AI ในกล่องปิด

AI บนเว็บรันโค้ด Python ได้เหมือนเครื่องมือรันโค้ดของ ChatGPT และ Claude ใช้คำนวณให้ตัวเลขตรง (ยอดรวม ค่าเฉลี่ย
ร้อยละ VAT วันที่) วิเคราะห์ Excel/CSV ไฟล์ใหญ่ และทำกราฟ ไฟล์ที่โค้ดบันทึกไว้ (กราฟ, Excel, CSV ฯลฯ)
เข้าไปอยู่ใน "เอกสาร" ของ Workspace นั้น กราฟขึ้นในแชตทันที

## ทำงานอย่างไร

1. AI ใน runtime ของ Workspace ขอเครื่องมือ `sandbox` (ชื่อเดียวกับเครื่องมือกล่องปิดของ Desktop ซึ่งอยู่ใน
   รายชื่อเครื่องมือของ Harness แล้ว เว็บจึงไม่ต้องแก้ engine) โค้ดอยู่ใน `content` ไฟล์ที่ต้องใช้อยู่ใน
   `args.files` (ไม่เกิน 10 ไฟล์ รวม 20 MB)
2. runtime อ่านไฟล์เหล่านั้นจากโฟลเดอร์ของ Workspace ตัวเอง (ตรวจแบบเดียวกับเครื่องมือ `files`: ไม่รับ symlink,
   hard link หรือที่อยู่นอกโฟลเดอร์) แล้วส่งให้ Gateway ทาง host call `python`
3. Gateway (`server/src/gateway/python-sandbox.ts`) ตรวจว่าบทสนทนานั้นมีงานกำลังรันอยู่จริง ผู้ดูแลเปิดสวิตช์อยู่
   และคนนั้นยังไม่เกินโควตาของวัน แล้วเปิดกล่องใหม่หนึ่งกล่องต่อการเรียกหนึ่งครั้ง
4. ในกล่อง `runner.py` คัดลอกไฟล์จาก `/in` (อ่านอย่างเดียว) มาไว้ที่ `/work` รันโค้ด แล้วส่งไฟล์ที่โค้ดทิ้งไว้ใน
   `/work` กลับทาง fd 3 Gateway ตรวจชื่อ ชนิด และขนาดอีกรอบ runtime บันทึกลง Workspace โดยไม่ทับไฟล์เดิม
   (ชื่อซ้ำได้ "ชื่อ (2)") กราฟที่วาดแล้วไม่ได้บันทึกถูกบันทึกเป็น `figure-N.png` ให้
5. สิ่งที่ AI ได้กลับคือข้อความที่โค้ด print (ไม่เกิน 24,000 ตัวอักษร) stderr (8,000 ตัวท้าย) exit code
   และรายชื่อไฟล์ ผลทุกอย่างผ่านตัวกันข้อมูลส่วนบุคคลก่อนถึง AI เหมือนผลของเครื่องมืออื่น

## กล่องกันอะไรบ้าง

กล่องคือ Bubblewrap ใหม่ทุกครั้ง (โหมด `systemd` ครอบด้วย `systemd-run --user --scope`):

| เรื่อง      | เป็นอย่างไร                                                                                     |
| ----------- | ----------------------------------------------------------------------------------------------- |
| เครือข่าย   | ไม่มีเลย (ไม่มี `--share-net`) ต่อ AI gateway, SearXNG หรืออินเทอร์เน็ตไม่ได้                   |
| ไฟล์        | เห็นแค่ `/usr`, `/lib*`, `/bin`, ฟอนต์, โฟลเดอร์ Python ที่ติดตั้ง และ runner แบบอ่านอย่างเดียว |
| Workspace   | ไม่เห็นโฟลเดอร์ของใครเลย รวมถึงของตัวเอง เห็นเฉพาะไฟล์ที่ AI เลือกส่งมา (สำเนาอ่านอย่างเดียว)   |
| process     | PID namespace ของตัวเอง มองไม่เห็น Gateway หรือ runtime อื่น สร้าง user namespace ซ้อนไม่ได้    |
| ตัวแปร env  | ล้างหมด (`--clearenv`) ไม่มี token หรือ secret ของ Gateway                                      |
| เวลา        | `STEP_PYTHON_TIMEOUT_SECONDS` (ค่าเริ่ม 60) เกินแล้ว kill ทั้ง scope                            |
| หน่วยความจำ | `STEP_PYTHON_MEMORY_MAX` (ค่าเริ่ม `1G`, ปิด swap) รวม `/work` ซึ่งเป็น tmpfs 256 MB            |
| CPU/task    | `STEP_PYTHON_CPU_QUOTA` (`100%` = 1 core), `STEP_PYTHON_TASKS_MAX` (`64`) กัน fork bomb         |
| ไฟล์ขาออก   | ไม่เกิน 10 ไฟล์ ไฟล์ละ 10 MB รวม 20 MB เฉพาะ png jpg svg webp pdf csv tsv xlsx json txt md html |

โหมด `bwrap` ไม่มีเพดานหน่วยความจำ/CPU ใช้ทดสอบเท่านั้น ถ้าตั้ง `STEP_REQUIRE_RUNTIME_SANDBOX=1` Gateway ไม่ยอม
เริ่มด้วย `bwrap` ก่อนเปิดเครื่องมือ Gateway ลองรันกล่องหนึ่งครั้ง ต้องไม่มีเครือข่าย ไม่เห็นไฟล์นอกกล่อง
ไม่เห็น process ของ host และ import ไลบรารีได้ ถ้าไม่ผ่าน Gateway ยังเริ่มตามปกติแต่ปิดเครื่องมือ Python และพิมพ์เหตุผลใน log

จำนวนที่รันพร้อมกันทั้งเครื่อง `STEP_PYTHON_MAX_RUNNING` (ค่าเริ่ม 3, คนเดียวไม่เกิน 2) ที่เหลือรอได้ 30 วินาที
แล้วได้ `PYTHON_BUSY` โควตาต่อคนต่อวัน `STEP_PYTHON_RUNS_PER_DAY` (ค่าเริ่ม 200, นับตามวันไทย, เริ่มใหม่เมื่อรีสตาร์ต)
งานหนึ่งรอบเรียกได้ 8 ครั้ง และบันทึกไฟล์ลง Workspace ได้รวม 40 MB งานตั้งเวลาใช้ได้ด้วย เพราะกล่องแตะได้แค่ไฟล์ที่ส่งเข้าไป

Audit log บันทึกแค่ว่าใครรันใน Workspace/งานไหน และจบอย่างไร (`python.run`: `done`, `failed`, `timeout`, `denied`)
ไม่บันทึกโค้ดหรือชื่อไฟล์

## ไลบรารี

`deploy/python-sandbox/requirements.txt` ล็อกเวอร์ชันพร้อม hash: numpy, pandas, scipy, matplotlib, openpyxl,
tabulate (และ dependency) ติดตั้งจาก wheel เท่านั้น เปลี่ยนรายการที่ `requirements.in` แล้วสร้างไฟล์ใหม่ด้วยคำสั่ง
ในหัวไฟล์ กราฟใช้ `server/src/gateway/python/matplotlibrc`: backend Agg และฟอนต์ไทยของเครื่อง (Noto Sans Thai,
Sarabun, Loma, Garuda …) matplotlib 3.11 จัดสระและวรรณยุกต์ไทยถูกต้อง

## ติดตั้งบนเครื่องจริง (ik-node-01)

ทำครั้งเดียว ใช้ user ของ Gateway (`itsara`) จาก worktree ที่ Gateway รัน (`~/step-gateway-host`):

```sh
sudo apt install fonts-thai-tlwg        # ถ้า install.sh เตือนว่าไม่มีฟอนต์ไทย (bubblewrap มีอยู่แล้ว)
~/step-gateway-host/deploy/python-sandbox/install.sh ~/step-python-sandbox
```

แล้วเพิ่มใน `~/step-gateway-trial/gateway-host.env` (และ `gateway.env` ให้ตรงกัน):

```sh
STEP_PYTHON_SANDBOX=systemd
STEP_PYTHON_HOME=/home/itsara/step-python-sandbox
```

`systemctl --user restart step-gateway` แล้วดู log ต้องมีบรรทัด `Python sandbox: systemd (Thai font: …)`
หน้าผู้ดูแล › นโยบายเครื่องมือ AI จะมีสวิตช์ "ให้ AI รัน Python" ปิดได้ทันทีโดยไม่ต้องรีสตาร์ต

ปิดทั้งระบบ: ลบสองบรรทัดนั้น (หรือ `STEP_PYTHON_SANDBOX=off`) แล้วรีสตาร์ต ย้อนไลบรารี: สลับ
`~/step-python-sandbox.previous` กลับมา

## ข้อจำกัด

- กล่องไม่มีอินเทอร์เน็ต `pip install` ไม่ได้ ใช้ได้เฉพาะไลบรารีที่ติดตั้งไว้
- ไม่มีสถานะต่อเนื่อง ตัวแปรหายเมื่อจบการเรียก ต้องอ่านไฟล์ใหม่ทุกครั้ง
- ยังไม่สร้าง Word/PowerPoint (ไม่ได้ติดตั้ง python-docx/python-pptx) เป็นงานถัดไปถ้าเจ้าของต้องการ
- ยกเลิกงานกลางทางไม่หยุดกล่องทันที กล่องจบเองภายในเวลาที่กำหนด
- โควตาต่อวันอยู่ในหน่วยความจำ รีสตาร์ต Gateway แล้วนับใหม่
