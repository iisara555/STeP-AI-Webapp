// Copy Desktop's styles for AI answers (Markdown, tables, code, callouts, Mermaid, charts) from a STeP-AI-Harness
// checkout: node scripts/sync-chat-styles.mjs <harness path>. The web renders answers with Desktop's own
// chat-markdown.tsx (web/src/ChatAnswer.tsx), so it takes the matching rules unchanged, in Desktop's order.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postcss from 'postcss';

const SOURCES = [
  'desktop/src/styles/chat.css',
  'desktop/src/styles/dialogs.css',
  'desktop/src/workbench.css',
];
const KEYFRAMES = [...SOURCES, 'desktop/src/styles/motion.css'];
const SELECTOR =
  /\.(rich-text|chat-(table|code|alert|chart|diagram|preview|html-frame|svg-frame)|chart-|hljs|dialog-backdrop)/;
export const TARGET = 'web/src/chat-rich.css';
export const HEADER =
  '/* Copied from STeP Desktop by scripts/sync-chat-styles.mjs; edit Desktop, not this file. */\n';

/** The answer rules of the Desktop at `harness`, with the keyframes they use. */
export function chatStyles(harness) {
  const out = postcss.root();
  const keyframes = new Set();
  for (const source of SOURCES)
    postcss.parse(readFileSync(join(harness, source), 'utf8')).walkRules((rule) => {
      if (rule.parent?.type === 'atrule' && /keyframes$/.test(rule.parent.name)) return;
      if (!SELECTOR.test(rule.selector)) return;
      let node = rule.clone();
      for (let p = rule.parent; p && p.type === 'atrule'; p = p.parent)
        node = p.clone({ nodes: [] }).append(node);
      out.append(node);
      node.walkDecls(/^animation(-name)?$/, (d) => d.value.split(/[\s,]+/).forEach((n) => keyframes.add(n)));
    });
  for (const source of KEYFRAMES)
    postcss.parse(readFileSync(join(harness, source), 'utf8')).walkAtRules(/keyframes$/, (k) => {
      if (!keyframes.delete(k.params)) return;
      out.append(k.clone());
    });
  return HEADER + out.toString().trim() + '\n';
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const harness = process.argv[2];
  if (!harness) {
    console.error('usage: node scripts/sync-chat-styles.mjs <path to STeP-AI-Harness>');
    process.exit(1);
  }
  writeFileSync(TARGET, chatStyles(harness));
  console.log(`Copied the answer styles from ${SOURCES.join(', ')} to ${TARGET}`);
}
