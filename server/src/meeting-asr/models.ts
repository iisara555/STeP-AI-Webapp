// The meeting transcription models this server knows, for the administrator's choice (docs/meeting-audio.md).
// No imports: the Gateway reads this list without loading any model code. Which of them are installed on this
// machine comes from the transcriber's GET /health (`models`), never from here.

export type AsrModelInfo = {
  id: string;
  label: string;
  /** Download size and memory while loaded, as measured on the server. */
  size: string;
  memory: string;
  /** One line on what it is good at. */
  note: string;
  license: string;
};

export const ASR_MODELS: readonly AsrModelInfo[] = [
  {
    id: 'paxa-poopeyasr-50m-int8',
    label: 'Paxa PoopeyASR 50M',
    size: '55 MB',
    memory: 'ต่ำกว่า 0.5 GB',
    note: 'เบาและเร็ว ไทยปนอังกฤษ คำเมือง/อีสาน',
    license: 'CC BY-SA 4.0',
  },
  {
    id: 'visai-openspeech-beam4',
    label: 'VISAI OpenSpeech',
    size: '1.75 GB',
    memory: '3.6–4.2 GB',
    note: 'แม่นที่สุดที่วัดไว้ (CER 7.6%) มีวรรคตอนและตัวเลข',
    license: 'CC BY-SA 4.0',
  },
  {
    id: 'typhoon-asr-realtime',
    label: 'Typhoon ASR Real-Time',
    size: '150 MB',
    memory: 'ราว 2 GB',
    note: 'ตัวเดียวกับ STeP Desktop (CER 13.6%)',
    license: 'CC BY 4.0',
  },
];

export const ASR_MODEL_IDS = new Set(ASR_MODELS.map((m) => m.id));

/** The request header the Gateway uses to ask for an installed model other than the server's default. */
export const ASR_MODEL_HEADER = 'x-step-asr-model';
