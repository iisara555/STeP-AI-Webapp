import { useCallback, useState } from 'react';
export type Theme = 'system' | 'light' | 'dark';
export type FontStyle = 'looped' | 'loopless';
export const THEMES: [Theme, string][] = [
  ['system', 'ตามระบบ'],
  ['light', 'สว่าง'],
  ['dark', 'มืด'],
];
export const FONT_STYLES: [FontStyle, string, string][] = [
  ['looped', 'มีหัว', 'Noto Sans Thai Looped'],
  ['loopless', 'ไม่มีหัว', 'Noto Sans Thai'],
];
const current = (): Theme => {
  const value = document.documentElement.dataset.theme;
  return value === 'light' || value === 'dark' ? value : 'system';
};
const currentFontStyle = (): FontStyle =>
  document.documentElement.dataset.fontStyle === 'loopless' ? 'loopless' : 'looped';
function syncThemeColor(theme: Theme) {
  const meta = document.querySelector('meta[name="theme-color"]');
  if (!meta) return;
  const dark =
    theme === 'dark' ||
    (theme === 'system' && Boolean(window.matchMedia?.('(prefers-color-scheme: dark)').matches));
  meta.setAttribute('content', dark ? '#1b1819' : '#ffffff');
}
/** The theme is a display preference only; it is applied before first paint by public/theme.js. */
export function useTheme() {
  const [theme, setState] = useState<Theme>(current);
  const setTheme = useCallback((value: Theme) => {
    setState(value);
    document.documentElement.dataset.theme = value;
    syncThemeColor(value);
    try {
      localStorage.setItem('step-theme', value);
    } catch {
      /* Theme still works without storage. */
    }
  }, []);
  return [theme, setTheme] as const;
}
export function useFontStyle() {
  const [fontStyle, setState] = useState<FontStyle>(currentFontStyle);
  const setFontStyle = useCallback((value: FontStyle) => {
    setState(value);
    document.documentElement.dataset.fontStyle = value;
    try {
      localStorage.setItem('step-font-style', value);
    } catch {
      /* Font preference still works without storage. */
    }
  }, []);
  return [fontStyle, setFontStyle] as const;
}
export function ThemeChoice({ theme, onChange }: { theme: Theme; onChange: (theme: Theme) => void }) {
  return (
    <div className="theme-choice" role="radiogroup" aria-label="ธีมหน้าจอ">
      {THEMES.map(([value, label]) => (
        <button
          key={value}
          type="button"
          role="radio"
          aria-checked={theme === value}
          onClick={() => onChange(value)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
export function FontStyleChoice({
  fontStyle,
  onChange,
}: {
  fontStyle: FontStyle;
  onChange: (value: FontStyle) => void;
}) {
  return (
    <div className="theme-choice" role="radiogroup" aria-label="แบบอักษรภาษาไทย">
      {FONT_STYLES.map(([value, label, family]) => (
        <button
          key={value}
          type="button"
          role="radio"
          aria-checked={fontStyle === value}
          title={family}
          onClick={() => onChange(value)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
