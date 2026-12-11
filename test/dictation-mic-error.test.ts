import { test } from 'node:test';
import assert from 'node:assert/strict';
import { micError } from '../web/src/DictationButton.tsx';
import { errorView } from '../packages/harness-core/src/index.ts';

test('a microphone the browser will not open is explained, never shown as a network error', () => {
  const cases: [string, string][] = [
    ['NotAllowedError', 'AUDIO_MIC_DENIED'],
    ['SecurityError', 'AUDIO_MIC_DENIED'],
    ['NotFoundError', 'AUDIO_MIC_UNAVAILABLE'],
    ['NotReadableError', 'AUDIO_MIC_BUSY'],
    ['NotSupportedError', 'AUDIO_RECORD_FAILED'],
  ];
  for (const [name, code] of cases) {
    const mapped = micError(new DOMException('synthetic', name));
    assert.equal(mapped.code, code, name);
    assert.notEqual(errorView(mapped.code).title, errorView('NETWORK_ERROR').title, name);
    assert.notEqual(errorView(mapped.code).title, 'ทำรายการไม่สำเร็จ', name);
  }
});
