import assert from 'node:assert/strict';
import { test } from 'node:test';
import { documentModelForRun } from '../src/workspace/document-model.ts';

const grant = { model: 'step-chat', documentModel: 'step-long' };

test('official-document work picks the document model by Desktop’s rule', () => {
  const run = (task: Partial<Parameters<typeof documentModelForRun>[1]>) =>
    documentModelForRun(grant, { central: true, drafting: false, ...task });
  assert.equal(run({ drafting: true }), 'step-long');
  assert.equal(run({ skill: 'tor-government-writing' }), 'step-long');
  assert.equal(run({ skill: 'thai-official-documents' }), 'step-long');
  assert.equal(run({ skill: 'meeting-summary' }), undefined);
  assert.equal(run({}), undefined);
  assert.equal(run({ drafting: true, central: false }), undefined, 'Local LLM keeps its own model');
  assert.equal(run({ drafting: true, chosenModel: 'step-chat' }), undefined, 'a chosen model is kept');
  assert.equal(run({ drafting: true, scheduled: true }), undefined);
  assert.equal(documentModelForRun({ model: 'step-chat' }, { central: true, drafting: true }), undefined);
  assert.equal(
    documentModelForRun(
      { model: 'step-long', documentModel: 'step-long' },
      { central: true, drafting: true },
    ),
    undefined,
  );
});
