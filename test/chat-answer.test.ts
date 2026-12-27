import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { chatStyles, TARGET, uiStyles, UI_TARGET } from '../scripts/sync-chat-styles.mjs';

// Answers in chat use Desktop's own renderer (harness/desktop/src/chat-markdown.tsx) and Desktop's styles for it,
// copied into web/src/chat-rich.css by scripts/sync-chat-styles.mjs. A new engine pin must bring both along.
test('the web answer styles match the pinned Desktop', (t) => {
  if (!existsSync('harness/desktop/src/chat-markdown.tsx'))
    return t.skip('harness submodule not checked out');
  assert.equal(
    readFileSync(TARGET, 'utf8'),
    chatStyles('harness'),
    'run: node scripts/sync-chat-styles.mjs harness',
  );
});

// The command palette, / Skill menu, answer feedback and the working line are Desktop's controls; their rules come
// from the pinned Desktop the same way, into web/src/desktop-ui.css.
test('the web chat control styles match the pinned Desktop', (t) => {
  if (!existsSync('harness/desktop/src/chat-markdown.tsx'))
    return t.skip('harness submodule not checked out');
  assert.equal(
    readFileSync(UI_TARGET, 'utf8'),
    uiStyles('harness'),
    'run: node scripts/sync-chat-styles.mjs harness',
  );
  assert.match(readFileSync('web/src/main.tsx', 'utf8'), /import '\.\/desktop-ui\.css'/);
});

test('assistant answers go through the Desktop renderer; the person’s own words stay plain text', () => {
  const chat = readFileSync('web/src/Chat.tsx', 'utf8');
  assert.match(chat, /<ChatTranscript/);
  const transcript = readFileSync('web/src/ChatTranscript.tsx', 'utf8');
  // Desktop's saved thinking, when the answer kept any, sits folded above it.
  assert.match(
    transcript,
    /m\.role === 'assistant' \? \(\s*<>[\s\S]{0,300}?<SavedThinking value=\{m\.thinking\} \/>[\s\S]{0,120}?<ChatAnswer\s+text=\{answerText\}[^>]*\/>/,
  );
  // The answer as saved, less any tool result the model typed back into it.
  assert.match(
    transcript,
    /const answerText = m\.role === 'assistant' \? withoutToolEcho\(m\.body\) : m\.body;/,
  );
  const render = readFileSync('web/src/chat-answer-render.tsx', 'utf8');
  assert.match(render, /from '\.\.\/\.\.\/harness\/desktop\/src\/chat-markdown\.tsx'/);
  assert.match(render, /import '\.\/chat-rich\.css'/);
});

test('the answer renderer is left out of the offline shell and falls back to plain text when it cannot load', () => {
  const config = readFileSync('web/vite.config.ts', 'utf8');
  assert.match(config, /c\.name === 'chat-answer-render'/);
  assert.match(config, /!answerOnly\.has\(n\)/);
  const answer = readFileSync('web/src/ChatAnswer.tsx', 'utf8');
  assert.match(answer, /\(\) => \(\{ default: PlainAnswer \}\)/);
});
