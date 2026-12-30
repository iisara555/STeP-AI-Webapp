// A plan can lose its runtime between publishing a file and ticking the checklist. Keep a receipt in
// the session's workspace SQLite DB, including the exact collision-safe name chosen before link().
import { constants } from 'node:fs';
import { createHash } from 'node:crypto';
import { lstat, open, readdir, unlink } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { Session, WorkPlan } from '../../../harness/desktop/src/types.ts';
import type { Store } from '../../../harness/desktop/electron/store.ts';

export const PLAN_ARTIFACTS = 'plan-artifacts';
type Receipt = { name: string; digest: string; bytes: number; dev: string; ino: string; published: boolean };
type Journal = { legacyStep?: number; approvedAt: string; outputs: Record<string, Receipt> };
export type PlanArtifact = ReturnType<typeof planArtifact>;

export function currentPlanStep(plan?: WorkPlan) {
  for (const status of ['doing', 'todo', 'blocked']) {
    const step = plan?.tasks.findIndex((task) => task.status === status) ?? -1;
    if (step >= 0) return step;
  }
  return -1;
}

/** A pre-upgrade interrupted step has no receipt to identify which existing file it published. */
export function beginPlanArtifacts(store: Store, session: Session) {
  const approvedAt = session.workPlan?.approvedAt;
  if (!approvedAt || store.get<Journal>(PLAN_ARTIFACTS, session.id)?.approvedAt === approvedAt) return;
  store.put(PLAN_ARTIFACTS, session.id, {
    approvedAt,
    outputs: {},
    ...(session.longTask?.status === 'interrupted' ? { legacyStep: currentPlanStep(session.workPlan) } : {}),
  });
}

export function planArtifact(
  store: Store,
  session: string,
  approvedAt: string,
  step: number,
  name: string,
  ordinal: number,
  body: string,
) {
  const slot = JSON.stringify([step, name, ordinal]);
  const digest = createHash('sha256').update(body).digest('hex');
  const journal = (): Journal => {
    const previous = store.get<Journal>(PLAN_ARTIFACTS, session);
    return previous?.approvedAt === approvedAt ? previous : { approvedAt, outputs: {} };
  };
  function record(receipt: Receipt) {
    const state = journal();
    state.outputs[slot] = receipt;
    store.put(PLAN_ARTIFACTS, session, state);
  }
  return {
    async recover(root: string) {
      const state = journal();
      const receipt = state.outputs[slot];
      if (!receipt) {
        if (state.legacyStep === step) {
          const exists = await lstat(join(root, name)).then(
            () => true,
            (error) => {
              if (error.code !== 'ENOENT') throw error;
              return false;
            },
          );
          if (exists) throw new Error('PLAN_ARTIFACT_REVIEW_REQUIRED');
        }
        return;
      }
      if (basename(receipt.name) !== receipt.name || receipt.name.startsWith('.'))
        throw new Error('INVALID_PATH');
      const path = join(root, receipt.name);
      const stat = await lstat(path, { bigint: true }).catch((error) => {
        if (error.code !== 'ENOENT') throw error;
        return null;
      });
      if (!receipt.published && !stat) return; // Reserved, but never linked.
      if (!stat?.isFile()) throw new Error('PLAN_ARTIFACT_REVIEW_REQUIRED');
      // With a pending receipt only our staged inode proves the link succeeded. A foreign collision
      // after a crash is ambiguous. Leave both the file and the receipt intact for review.
      if (!receipt.published && (String(stat.dev) !== receipt.dev || String(stat.ino) !== receipt.ino))
        throw new Error('PLAN_ARTIFACT_REVIEW_REQUIRED');
      if (stat.size !== BigInt(receipt.bytes)) throw new Error('PLAN_ARTIFACT_REVIEW_REQUIRED');
      const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
      try {
        const opened = await file.stat({ bigint: true });
        if (
          opened.dev !== stat.dev ||
          opened.ino !== stat.ino ||
          createHash('sha256')
            .update(await file.readFile())
            .digest('hex') !== receipt.digest
        )
          throw new Error('PLAN_ARTIFACT_REVIEW_REQUIRED');
      } finally {
        await file.close();
      }
      if (!receipt.published) record({ ...receipt, published: true });
      return { path: receipt.name, bytes: receipt.bytes };
    },
    reserve(name: string, identity: { dev: bigint; ino: bigint }) {
      const receipt = {
        name,
        digest,
        bytes: Buffer.byteLength(body),
        dev: String(identity.dev),
        ino: String(identity.ino),
        published: false,
      };
      record(receipt);
      return () => record({ ...receipt, published: true });
    },
  };
}

/** The runtime is the only plan writer in its workspace. A process death can leave its staging link behind. */
export async function clearPlanArtifactTemps(filesDir: string) {
  for (const entry of await readdir(filesDir, { withFileTypes: true })) {
    if (entry.isFile() && /^\.plan-artifact-\d+-[0-9a-f]{8}\.tmp$/.test(entry.name))
      await unlink(join(filesDir, entry.name));
  }
}
