import assert from 'node:assert/strict';
import { link, lstat, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Store } from '../../harness/desktop/electron/store.ts';
import { beginPlanArtifacts, clearPlanArtifactTemps, planArtifact } from '../src/workspace/plan-artifact.ts';

test('a restart on either side of link reconciles the pending receipt and removes only staging files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'step-plan-receipt-'));
  const path = join(root, 'workspace.sqlite');
  let store = new Store(path);
  const receipt = () => planArtifact(store, 'session', 'approved', 0, 'report.md', 0, 'Synthetic file');
  try {
    const temp = join(root, '.plan-artifact-42-12345678.tmp');
    await writeFile(temp, 'Synthetic file');
    receipt().reserve('report.md', await lstat(temp, { bigint: true }));
    store.close();
    store = new Store(path);
    assert.equal(await receipt().recover(root), undefined);
    await link(temp, join(root, 'report.md'));
    store.close();
    store = new Store(path);
    await clearPlanArtifactTemps(root);
    assert.deepEqual(await receipt().recover(root), { path: 'report.md', bytes: 14 });
    assert.ok(!(await readdir(root)).includes('.plan-artifact-42-12345678.tmp'));
    await rm(join(root, 'report.md'));
    await assert.rejects(receipt().recover(root), /PLAN_ARTIFACT_REVIEW_REQUIRED/);
  } finally {
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('an interrupted step from before the upgrade requires review of an existing file only in that step', async () => {
  const root = await mkdtemp(join(tmpdir(), 'step-legacy-plan-'));
  const store = new Store(':memory:');
  try {
    const session = store.create('synthetic', 'cc');
    session.workPlan = {
      approvedAt: 'approved',
      goal: 'Synthetic',
      tasks: [
        { title: 'First', status: 'doing' },
        { title: 'Second', status: 'todo' },
      ],
    };
    session.longTask = {
      status: 'interrupted',
      rounds: 1,
      maxRounds: 3,
      maxTokens: 50000,
      maxMs: 600000,
      startedAt: 'synthetic',
    };
    beginPlanArtifacts(store, session);
    const receipt = (step: number) =>
      planArtifact(store, session.id, 'approved', step, 'report.md', 0, 'Draft');
    assert.equal(await receipt(0).recover(root), undefined);
    await writeFile(join(root, 'report.md'), 'Original file');
    await assert.rejects(receipt(0).recover(root), /PLAN_ARTIFACT_REVIEW_REQUIRED/);
    assert.equal(await receipt(1).recover(root), undefined);
  } finally {
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});
