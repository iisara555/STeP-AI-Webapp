import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { AuditEntry } from '../src/gateway/audit.ts';
import type { Authenticator, Identity } from '../src/gateway/auth.ts';
import { createGateway } from '../src/gateway/http.ts';
import { DEFAULT_QUOTAS, RunService } from '../src/gateway/runs.ts';
import { SkillPublisher } from '../src/gateway/skill-publisher.ts';
import { skillLibrary } from '../src/gateway/skills.ts';
import { RuntimeManager } from '../src/workspace/manager.ts';
import { heldDriver } from './support/held-driver.ts';

test('SkillPublisher publishes, hot-reloads into skillLibrary, withdraws, rolls back, and injects into runs with admin-only access', async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-skill-pub-'));
  try {
    const people: Record<string, Identity> = {
      admin: { userId: 'admin', email: 'admin@step.example', admin: true },
      staff: { userId: 'staff', email: 'staff@step.example', admin: false },
    };
    const authenticate: Authenticator = async (header) =>
      people[header?.replace(/^Bearer /, '') ?? ''] ?? null;
    const runtime = heldDriver();
    const manager = new RuntimeManager({ dataRoot, driver: runtime.driver });
    const skillPublisher = new SkillPublisher({ dataRoot });
    const skills = skillLibrary(undefined, skillPublisher);
    const audit: AuditEntry[] = [];

    const staffWs = await manager.create('staff', { name: 'Workspace ของ Staff' });
    const server = createGateway({
      manager,
      runs: new RunService(manager, (e) => audit.push(e), DEFAULT_QUOTAS),
      authenticate,
      audit: (e) => audit.push(e),
      origin: 'https://step.example',
      heartbeatMs: 60_000,
      admins: new Set(['admin']),
      skills,
      skillPublisher,
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    try {
      // Non-admin staff cannot access admin skill routes.
      const forbidden = await fetch(`${base}/api/admin/skills`, {
        headers: { Authorization: 'Bearer staff' },
      });
      assert.equal(forbidden.status, 403);

      // Admin cannot use reserved personal- prefix.
      const invalidPrefix = await fetch(`${base}/api/admin/skills`, {
        method: 'POST',
        headers: { Authorization: 'Bearer admin', 'content-type': 'application/json' },
        body: JSON.stringify({
          key: 'personal-hack',
          title: 'Invalid',
          instructions: 'Test instructions',
        }),
      });
      assert.equal(invalidPrefix.status, 400);

      // Admin publishes a brand-new Skill live (no restart needed).
      const created = await fetch(`${base}/api/admin/skills`, {
        method: 'POST',
        headers: { Authorization: 'Bearer admin', 'content-type': 'application/json' },
        body: JSON.stringify({
          key: 'synthetic-event-pack',
          title: 'เช็กลิสต์จัดงาน STeP',
          description: 'สรุปรายการเตรียมจัดงานแบบสังเคราะห์',
          instructions: 'แยกหัวข้อเป็น 1) สถานที่ 2) ทีมงาน 3) งบประมาณ',
          owner: 'cc',
          teams: ['CC'],
          triggers: ['จัดงาน'],
        }),
      });
      assert.equal(created.status, 200);
      const createdBody = (await created.json()) as { saved: true; version: number };
      assert.equal(createdBody.saved, true);
      assert.equal(createdBody.version, 1);

      // Staff sees the new Skill immediately in /api/skills and can invoke it in a chat run.
      const listRes = await fetch(`${base}/api/skills`, {
        headers: { Authorization: 'Bearer staff' },
      });
      const list = (await listRes.json()) as { skill_key: string; source_version: string }[];
      assert.ok(list.some((s) => s.skill_key === 'synthetic-event-pack' && s.source_version === 'web v1'));

      const runRes = await fetch(`${base}/api/workspaces/${staffWs.id}/runs`, {
        method: 'POST',
        headers: { Authorization: 'Bearer staff', 'content-type': 'application/json' },
        body: JSON.stringify({
          text: 'ช่วยเตรียมงานสัปดาห์วิทยาศาสตร์',
          skill: 'synthetic-event-pack',
        }),
      });
      assert.equal(runRes.status, 202);
      for (let i = 0; i < 20 && runtime.asks.length === 0; i++) {
        await new Promise((r) => setTimeout(r, 25));
      }
      const askCall = runtime.asks.at(-1) as {
        sessionId?: string;
        personalSkill?: { title: string; instructions: string };
      };
      assert.equal(askCall?.personalSkill?.title, 'เช็กลิสต์จัดงาน STeP');
      assert.match(askCall?.personalSkill?.instructions ?? '', /สถานที่/);
      runtime.answer(String(askCall.sessionId ?? 'c1'), 'เรียบร้อยครับ');

      // Withdraw hides the Skill from staff immediately.
      const delRes = await fetch(`${base}/api/admin/skills/synthetic-event-pack`, {
        method: 'DELETE',
        headers: { Authorization: 'Bearer admin' },
      });
      assert.equal(delRes.status, 200);
      const afterDel = (await (
        await fetch(`${base}/api/skills`, { headers: { Authorization: 'Bearer staff' } })
      ).json()) as { skill_key: string }[];
      assert.ok(!afterDel.some((s) => s.skill_key === 'synthetic-event-pack'));

      // Restore v1 brings it back live.
      const restoreRes = await fetch(`${base}/api/admin/skills/restore`, {
        method: 'POST',
        headers: { Authorization: 'Bearer admin', 'content-type': 'application/json' },
        body: JSON.stringify({ version: 1 }),
      });
      assert.equal(restoreRes.status, 200);
      const afterRestore = (await (
        await fetch(`${base}/api/skills`, { headers: { Authorization: 'Bearer staff' } })
      ).json()) as { skill_key: string }[];
      assert.ok(afterRestore.some((s) => s.skill_key === 'synthetic-event-pack'));

      // A plan already holds its steps: "ทำต่อ" goes on with a web Skill still selected, without repeating its text.
      const start = async (body: Record<string, unknown>) => {
        const seen = runtime.asks.length;
        const res = await fetch(`${base}/api/workspaces/${staffWs.id}/runs`, {
          method: 'POST',
          headers: { Authorization: 'Bearer staff', 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
        assert.equal(res.status, 202, await res.clone().text());
        for (let i = 0; i < 40 && runtime.asks.length === seen; i++)
          await new Promise((r) => setTimeout(r, 25));
        const ask = runtime.asks.at(-1)!;
        runtime.answer(String(ask.sessionId), 'เรียบร้อยครับ');
        return ask;
      };
      const continued = await start({
        text: 'ทำต่อ',
        skill: 'synthetic-event-pack',
        continuePlan: true,
      });
      assert.equal(continued.continuePlan, true);
      assert.equal(continued.skill, undefined);
      assert.equal(continued.personalSkill, undefined);

      // A Harness Skill edited on the web still runs as that Skill; the runtime gets the new text beside it.
      const edit = await fetch(`${base}/api/admin/skills/meeting-summary`, {
        method: 'PUT',
        headers: { Authorization: 'Bearer admin', 'content-type': 'application/json' },
        body: JSON.stringify({
          key: 'meeting-summary',
          title: 'สรุปประชุมแบบใหม่',
          instructions: 'กติกาใหม่สังเคราะห์',
        }),
      });
      assert.equal(edit.status, 200);
      for (const continuePlan of [false, true]) {
        const ask = await start({
          text: 'สรุปประชุม',
          skill: 'meeting-summary',
          ...(continuePlan ? { continuePlan } : {}),
        });
        assert.equal(ask.skill, 'meeting-summary');
        assert.equal(ask.personalSkill, undefined);
        const { edited } = ask.orgSkills as { edited: { key: string; instructions: string }[] };
        assert.equal(edited.find((s) => s.key === 'meeting-summary')?.instructions, 'กติกาใหม่สังเคราะห์');
      }

      // Withdrawing it reaches the next run of everyone, whichever Skill was picked; the browser cannot say otherwise.
      const gone = await fetch(`${base}/api/admin/skills/meeting-summary`, {
        method: 'DELETE',
        headers: { Authorization: 'Bearer admin' },
      });
      assert.equal(gone.status, 200);
      const plain = await start({ text: 'สรุปประชุมให้หน่อย', orgSkills: { withdrawn: [], edited: [] } });
      assert.deepEqual((plain.orgSkills as { withdrawn: string[] }).withdrawn, ['meeting-summary']);

      assert.ok(audit.some((e) => e.action === 'skills.publish' && e.outcome === 'v1'));
      assert.ok(audit.some((e) => e.action === 'skills.withdraw' && e.outcome === 'v2'));
      assert.ok(audit.some((e) => e.action === 'skills.restore' && e.outcome === 'v3'));
    } finally {
      await manager.shutdown();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  } finally {
    await rm(dataRoot, { recursive: true, force: true });
  }
});
