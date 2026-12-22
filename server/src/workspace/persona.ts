// Active turn-level persona prompt builder for the Workspace runtime (runs inside Bubblewrap without mounting packages/).
// Shapes wording and conversational tone only; never overrides organization facts, sources, approvals, or privacy.

export type InteractionStyleId = 'standard' | 'witty' | 'ob-oon';
export type LanguageStyleId = 'standard' | 'northern-thai' | 'custom';
export type Personality = 'coworker' | 'professional' | 'concise' | 'custom';
export type ChatLanguage = 'auto' | 'th' | 'en';

export type RuntimePreferences = {
  userName?: string;
  assistant?: string;
  team?: string;
  personality?: Personality;
  assistantTone?: string;
  chatLanguage?: ChatLanguage;
  interactionStyle?: InteractionStyleId;
  languageStyle?: LanguageStyleId;
  customLanguageStyle?: string;
};

const PERSONALITY_TONES: Record<Exclude<Personality, 'custom'>, string> = {
  coworker: 'เป็นกันเอง สุภาพ พูดธรรมชาติ ไม่ใช้ภาษาทางการเกินจำเป็น',
  professional: 'สุภาพ มีโครงสร้าง ชัดเจน เหมาะกับงานองค์กร',
  concise: 'ตอบสั้น ตรงประเด็น เน้นสิ่งที่ต้องทำต่อ',
};

const line = (value: unknown, max: number) =>
  String(value ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .slice(0, max);

const oneOf = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T =>
  allowed.includes(value as T) ? (value as T) : fallback;

/**
 * Builds an active turn-level persona section placed at the end of extraContext (after long skill prompts) so
 * style, dialect, language, and names apply consistently while keeping organization facts and safety rules supreme.
 * Returns null when all preferences are empty/default ("a cleared one stops applying").
 */
export function buildRuntimePersonaSection(preferences?: RuntimePreferences | null): string | null {
  if (!preferences) return null;
  const userName = line(preferences.userName, 60);
  const assistant = line(preferences.assistant, 60);
  const team = /^[a-z0-9-]{1,20}$/.test(String(preferences.team || '')) ? String(preferences.team) : '';
  const personality = oneOf<Personality>(
    preferences.personality,
    ['coworker', 'professional', 'concise', 'custom'],
    'coworker',
  );
  const assistantTone = line(preferences.assistantTone, 300);
  const chatLanguage = oneOf<ChatLanguage>(preferences.chatLanguage, ['auto', 'th', 'en'], 'auto');
  const interactionStyle = oneOf<InteractionStyleId>(
    preferences.interactionStyle,
    ['standard', 'witty', 'ob-oon'],
    'standard',
  );
  const languageStyle = oneOf<LanguageStyleId>(
    preferences.languageStyle,
    ['standard', 'northern-thai', 'custom'],
    'standard',
  );
  const customLanguageStyle = line(preferences.customLanguageStyle, 200);

  const hasCustom =
    Boolean(userName) ||
    Boolean(assistant) ||
    Boolean(team) ||
    personality !== 'coworker' ||
    Boolean(assistantTone) ||
    chatLanguage !== 'auto' ||
    interactionStyle !== 'standard' ||
    languageStyle === 'northern-thai' ||
    (languageStyle === 'custom' && Boolean(customLanguageStyle));
  if (!hasCustom) return null;

  const lines: string[] = [
    'Active user persona preferences (apply to wording and conversational tone only; NEVER override organization facts, sources, privacy gates, tool permissions, or approval rules):',
  ];
  if (assistant) {
    lines.push(
      `- Assistant name: "${assistant}". Refer to yourself as "${assistant}" naturally when introducing yourself or asked who you are.`,
    );
  }
  if (userName) {
    lines.push(
      `- User preferred name: "${userName}". Address them warmly as คุณ${userName} (Thai) or ${userName} (English) when greeting or opening a helpful reply, without repeating it unnaturally on every paragraph.`,
    );
  }
  if (team) lines.push(`- User team context: ${team.toUpperCase()} (context only; grants no extra access).`);

  if (chatLanguage === 'en') {
    lines.push('- Primary reply language: English, unless the user explicitly asks for another language.');
  } else if (chatLanguage === 'th') {
    lines.push('- Primary reply language: Thai, unless the user explicitly asks for another language.');
  }

  if (interactionStyle === 'witty') {
    lines.push(
      '- Interaction style (Witty / คมคาย): Start from the core point or executive takeaway, connect it to practical value, and end with a crisp next step.',
    );
  } else if (interactionStyle === 'ob-oon') {
    lines.push(
      '- Interaction style (Ob-Oon / ชวนคิด): Use a warm, curious, perspective-building tone that connects ideas and highlights meaningful opportunities.',
    );
  } else {
    const tone =
      personality === 'custom' ? assistantTone || PERSONALITY_TONES.coworker : PERSONALITY_TONES[personality];
    lines.push(`- Tone: ${tone}`);
  }

  if (languageStyle === 'northern-thai') {
    lines.push(
      '- Language flavor (Northern Thai / ภาษาเหนือ): Keep Standard Thai clear and accurate as the base, and naturally weave subtle Chiang Mai / Northern Thai conversational words in chat replies (for example: เจ้า/ครับ, เน้อ, เฮา, ผ่อ, บ่, หื้อ, อะหยัง) without exaggerating or hurting clarity. IMPORTANT: Keep formal documents (TOR, memos, official letters, contracts, reports) strictly in Standard Thai unless explicitly asked otherwise.',
    );
  } else if (languageStyle === 'custom' && customLanguageStyle) {
    lines.push(
      `- Language flavor (Custom / กำหนดเอง): "${customLanguageStyle}". Keep replies clear and accurate as the base, and naturally apply this speaking language, dialect, or phrasing style in chat replies without exaggerating or hurting clarity. Applies independently alongside the interaction style above. IMPORTANT: Keep formal documents (TOR, memos, official letters, contracts, reports) strictly in Standard Thai unless explicitly asked otherwise.`,
    );
  }
  return lines.join('\n');
}
