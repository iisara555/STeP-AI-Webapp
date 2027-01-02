// Logos of apps outside Google (Settings → แอปอื่น), so a person finds the app at a glance. Drawn here, not fetched,
// so the page loads nothing from the app's site. Notion is from Simple Icons (CC0); Canva and Slack are simplified
// marks in each brand's colours. Shown only to name the app a person connects, as the app's own guidelines allow.
import { useId } from 'react';

export type AppBrand = 'canva' | 'notion' | 'slack';

function Canva({ size }: { size: number }) {
  const id = useId();
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <defs>
        <linearGradient id={id} x1="0" y1="1" x2="1" y2="0">
          <stop offset="0" stopColor="#00C4CC" />
          <stop offset="0.55" stopColor="#5A32FA" />
          <stop offset="1" stopColor="#7D2AE8" />
        </linearGradient>
      </defs>
      <circle cx="12" cy="12" r="12" fill={`url(#${id})`} />
      <path
        d="M15.9 8.6a5.3 5.3 0 1 0 0 6.8"
        fill="none"
        stroke="#fff"
        strokeWidth="2.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

function Notion({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#000"
        d="M4.459 4.208c.746.606 1.026.56 2.428.466l13.215-.793c.28 0 .047-.28-.046-.326L17.86 1.968c-.42-.326-.981-.7-2.055-.607L3.01 2.295c-.466.046-.56.28-.374.466zm.793 3.08v13.904c0 .747.373 1.027 1.214.98l14.523-.84c.841-.046.935-.56.935-1.167V6.354c0-.606-.233-.933-.748-.887l-15.177.887c-.56.047-.747.327-.747.933zm14.337.745c.093.42 0 .84-.42.888l-.7.14v10.264c-.608.327-1.168.514-1.635.514-.748 0-.935-.234-1.495-.933l-4.577-7.186v6.952L12.21 19s0 .84-1.168.84l-3.222.186c-.093-.186 0-.653.327-.746l.84-.233V9.854L7.822 9.76c-.094-.42.14-1.026.793-1.073l3.456-.233 4.764 7.279v-6.44l-1.215-.139c-.093-.514.28-.887.747-.933zM1.936 1.035l13.31-.98c1.634-.14 2.055-.047 3.082.7l4.249 2.986c.7.513.934.653.934 1.213v16.378c0 1.026-.373 1.634-1.68 1.726l-15.458.934c-.98.047-1.448-.093-1.962-.747l-3.129-4.06c-.56-.747-.793-1.306-.793-1.96V2.667c0-.839.374-1.54 1.447-1.632z"
      />
    </svg>
  );
}

/** One arm of the Slack mark (a bar and its end dot); the other three are the same arm turned a quarter each. */
const SLACK_ARM =
  'M1 9a2.5 2.5 0 0 1 2.5-2.5H9a2.5 2.5 0 0 1 0 5H3.5A2.5 2.5 0 0 1 1 9zM9 6a2.5 2.5 0 1 1 2.5-2.5V6z';

function Slack({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      {(['#36C5F0', '#2EB67D', '#ECB22E', '#E01E5A'] as const).map((colour, turn) => (
        <path key={colour} d={SLACK_ARM} fill={colour} transform={`rotate(${turn * 90} 12 12)`} />
      ))}
    </svg>
  );
}

export function AppLogo({ brand, size = 26 }: { brand: AppBrand; size?: number }) {
  if (brand === 'canva') return <Canva size={size} />;
  if (brand === 'notion') return <Notion size={size} />;
  return <Slack size={size} />;
}
