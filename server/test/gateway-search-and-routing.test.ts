import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serverPolicy } from '../src/engine.ts';
import { createGateway } from '../src/gateway/http.ts';
import type { AuditEntry } from '../src/gateway/audit.ts';
import type { Authenticator, Identity } from '../src/gateway/auth.ts';
import { FileStore } from '../src/gateway/files.ts';
import type {
  KnowledgeDocumentDetail,
  KnowledgeOverview,
  KnowledgeService,
} from '../src/gateway/knowledge.ts';
import { parseTeamsDirectoryMarkdown, SearchService } from '../src/gateway/search.ts';
import { RunService, DEFAULT_QUOTAS } from '../src/gateway/runs.ts';
import { skillLibrary } from '../src/gateway/skills.ts';
import { RuntimeManager } from '../src/workspace/manager.ts';
import { workspaceToolsHost } from '../src/workspace-tools.ts';
import { heldDriver } from './support/held-driver.ts';

const SAMPLE_TEAMS_MD = `# STeP 22 Teams Directory

## กลุ่มงานสนับสนุนกลยุทธ์และอำนวยการ

| ทีม | ชื่อทีม | บทบาทหน้าที่หลัก | Skill ที่ใช้ร่วมกัน |
| --- | --- | --- | --- |
| AFP | กองทุนและพันธมิตรด้านนวัตกรรม<br/>Accelerator & Funding Partner | บริหารจัดการทุนสนับสนุนนวัตกรรมและเครือข่ายพันธมิตร | \`grant-management\`, \`funding-match\` |
| GA | งานบริหารทั่วไปและทรัพยากรบุคคล<br/>General Affairs | ดูแลงานสารบรรณ พัสดุ จัดซื้อจัดจ้าง และสวัสดิการ | \`hr-policy\`, \`procurement-checklist\` |
| IASA | สถาปัตยกรรมสารสนเทศและความปลอดภัย<br/>Information & AI Systems Architecture | ดูแลระบบ AI องค์กร ความปลอดภัยสารสนเทศ และ MIS | \`security-audit\`, \`system-architecture\` |
`;

const SAMPLE_POLICY_MD = `# นโยบายการเบิกค่าเดินทางและที่พัก STeP

## อัตราค่าเบี้ยเลี้ยง
พนักงานที่เดินทางไปปฏิบัติงานต่างจังหวัดมีสิทธิ์เบิกค่าเบี้ยเลี้ยงและค่าที่พักตามระเบียบงานคลัง.

## ขั้นตอนขออนุมัติ
1. ยื่นแบบฟอร์มขออนุมัติเดินทางล่วงหน้าอย่างน้อย 3 วันทำการ
2. แนบใบเสร็จรับเงินและบันทึกข้อความสรุปผลหลังกลับจากปฏิบัติงาน
`;

function fakeKnowledge(): KnowledgeService {
  const docs: (KnowledgeDocumentDetail & { keywords: string[] })[] = [
    {
      id: 'teams-directory',
      title: 'ทำเนียบ 22 ทีม STeP',
      path: 'docs/knowledge/teams.md',
      status: 'registered',
      summary: 'ทำเนียบทีมและภารกิจของ STeP',
      sections: ['กลุ่มงานสนับสนุนกลยุทธ์และอำนวยการ'],
      keywords: ['ทีม', 'directory', 'AFP', 'GA', 'IASA'],
      content: SAMPLE_TEAMS_MD,
    },
    {
      id: 'travel-policy',
      title: 'นโยบายการเบิกค่าเดินทางและที่พัก',
      path: 'docs/knowledge/travel-policy.md',
      status: 'registered',
      summary: 'แนวทางการเบิกค่าเดินทางและค่าเบี้ยเลี้ยง',
      sections: ['อัตราค่าเบี้ยเลี้ยง', 'ขั้นตอนขออนุมัติ'],
      keywords: ['ค่าเดินทาง', 'เบี้ยเลี้ยง', 'ที่พัก'],
      content: SAMPLE_POLICY_MD,
    },
    {
      id: 'secret-salary-band',
      title: 'โครงสร้างเงินเดือนผู้บริหาร (จำกัดสิทธิ์)',
      path: 'docs/knowledge/restricted-salary.md',
      status: 'unregistered',
      summary: 'เอกสารจำกัดสิทธิ์',
      sections: [],
      keywords: ['เงินเดือน', 'ความลับ'],
      content: 'เอกสารจำกัดสิทธิ์ ห้ามเปิดเผย',
    },
  ];
  return {
    async list(): Promise<KnowledgeOverview> {
      return {
        status: {
          enabled: true,
          source: 'bundled',
          manifestUrl: 'https://example.invalid/manifest.json',
          documentCount: docs.length,
          packVersion: 'v-test',
          installedAt: '2026-12-15T00:00:00Z',
        },
        documents: docs.map(({ content: _c, ...rest }) => rest),
      };
    },
    async read(id: string): Promise<KnowledgeDocumentDetail> {
      const found = docs.find((d) => d.id === id);
      if (!found || found.status === 'unregistered') throw new Error('NOT_FOUND');
      return found;
    },
  } as unknown as KnowledgeService;
}

test('serverPolicy enables hybridSkillSelection only when workspaceTools is enabled', () => {
  assert.equal(serverPolicy().features.hybridSkillSelection, false);
  assert.equal(serverPolicy({ workspaceTools: false }).features.hybridSkillSelection, false);
  assert.equal(serverPolicy({ workspaceTools: true }).features.hybridSkillSelection, true);
  // The "which work do you mean" question goes with the Skill selection, and its switch can only turn it off.
  assert.equal(serverPolicy().features.chatClarification, false);
  assert.equal(serverPolicy({ workspaceTools: true }).features.chatClarification, true);
  assert.equal(
    serverPolicy({ workspaceTools: true, chatClarification: false }).features.chatClarification,
    false,
  );
  assert.equal(
    serverPolicy({ workspaceTools: false, chatClarification: true }).features.chatClarification,
    false,
  );
});

test('parseTeamsDirectoryMarkdown parses 22-team tables accurately', () => {
  const parsed = parseTeamsDirectoryMarkdown(SAMPLE_TEAMS_MD);
  assert.equal(parsed.length, 3);
  assert.equal(parsed[0].code, 'AFP');
  assert.match(parsed[0].title, /AFP · กองทุนและพันธมิตรด้านนวัตกรรม/);
  assert.equal(parsed[0].subtitle, 'Accelerator & Funding Partner');
  assert.deepEqual(parsed[0].skills, ['grant-management', 'funding-match']);
  assert.equal(parsed[2].code, 'IASA');
});

test('SearchService finds directory teams, Thai docs, excludes unregistered docs, and meets cached latency target', async () => {
  const knowledge = fakeKnowledge();
  const skills = skillLibrary();
  const service = new SearchService({
    knowledge,
    skills,
    directoryMembers: async () => [
      { id: 'u1', name: 'นิภา สุขใจ', team: 'AFP' },
      { id: 'u2', name: 'ธนากร มั่นคง', team: 'IASA' },
    ],
  });

  // Exact acronym search -> directory hit + staff in AFP
  const afp = await service.query('alice', 'AFP');
  assert.ok(afp.directory.some((d) => d.kind === 'team' && d.code === 'AFP'));
  assert.ok(afp.directory.some((d) => d.kind === 'staff' && d.title === 'นิภา สุขใจ'));

  // Thai policy search with snippet extraction
  const thai = await service.query('alice', 'เบี้ยเลี้ยง ค่าเดินทาง');
  assert.ok(thai.documents.some((d) => d.id === 'travel-policy' && d.snippet.includes('เบี้ยเลี้ยง')));

  // Restricted/unregistered document must never appear
  const restricted = await service.query('alice', 'โครงสร้างเงินเดือน');
  assert.equal(
    restricted.documents.some((d) => d.id === 'secret-salary-band'),
    false,
  );

  // Warm cache hit latency
  const warm = await service.query('alice', 'IASA');
  assert.ok(warm.directory.some((d) => d.code === 'IASA'));
  assert.ok(warm.ms < 25, `expected cached search < 25ms, got ${warm.ms}ms`);
});

test('GET /api/search enforces auth, validates inputs, and isolates workspace files per owner', async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-search-http-'));
  try {
    const people: Record<string, Identity> = {
      alice: { userId: 'alice', email: 'alice@step.example', admin: false },
      bob: { userId: 'bob', email: 'bob@step.example', admin: false },
    };
    const authenticate: Authenticator = async (header) =>
      people[header?.replace(/^Bearer /, '') ?? ''] ?? null;
    const runtime = heldDriver();
    const manager = new RuntimeManager({ dataRoot, driver: runtime.driver });
    const files = new FileStore(manager);
    const audit: AuditEntry[] = [];
    const knowledge = fakeKnowledge();
    const search = new SearchService({ knowledge, skills: skillLibrary(), files });

    const aliceWs = await manager.create('alice', { name: 'งานฝ่าย AFP' });
    const bobWs = await manager.create('bob', { name: 'งานลับของ Bob' });
    const aliceDir = await manager.filesDir('alice', aliceWs.id);
    const bobDir = await manager.filesDir('bob', bobWs.id);
    await mkdir(aliceDir, { recursive: true });
    await mkdir(bobDir, { recursive: true });
    await writeFile(join(aliceDir, 'afp-proposal-notes.md'), '# AFP Proposal');
    await writeFile(join(bobDir, 'bob-afp-secret-budget.md'), '# Secret');

    const server = createGateway({
      manager,
      runs: new RunService(manager, (e) => audit.push(e), DEFAULT_QUOTAS),
      authenticate,
      audit: (e) => audit.push(e),
      origin: 'https://step.example',
      heartbeatMs: 60_000,
      knowledge,
      files,
      skills: skillLibrary(),
      search,
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as AddressInfo).port;
    const base = `http://127.0.0.1:${port}`;

    try {
      // Unauthenticated request rejected
      const unauth = await fetch(`${base}/api/search?q=AFP`);
      assert.equal(unauth.status, 401);

      // Invalid workspaceId rejected
      const badWs = await fetch(`${base}/api/search?q=AFP&workspaceId=bad`, {
        headers: { Authorization: 'Bearer alice' },
      });
      assert.equal(badWs.status, 400);

      // Alice sees her workspace file + AFP directory
      const aliceOwn = await fetch(`${base}/api/search?q=AFP&workspaceId=${aliceWs.id}`, {
        headers: { Authorization: 'Bearer alice' },
      });
      assert.equal(aliceOwn.status, 200);
      const aliceBody = (await aliceOwn.json()) as {
        directory: { code?: string }[];
        files: { name: string }[];
      };
      assert.ok(aliceBody.directory.some((d) => d.code === 'AFP'));
      assert.ok(aliceBody.files.some((f) => f.name === 'afp-proposal-notes.md'));

      // Alice querying Bob's workspaceId receives zero files (strict owner isolation)
      const crossUser = await fetch(`${base}/api/search?q=AFP&workspaceId=${bobWs.id}`, {
        headers: { Authorization: 'Bearer alice' },
      });
      assert.equal(crossUser.status, 200);
      const crossBody = (await crossUser.json()) as { files: { name: string }[] };
      assert.equal(crossBody.files.length, 0);
    } finally {
      await manager.shutdown();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  } finally {
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test('workspaceToolsHost reference action=search finds teams & docs while blocking unregistered files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'step-ref-search-'));
  try {
    const knowledgeDir = join(root, 'docs', 'knowledge');
    await mkdir(knowledgeDir, { recursive: true });
    await writeFile(join(knowledgeDir, 'teams.md'), SAMPLE_TEAMS_MD);
    await writeFile(join(knowledgeDir, 'restricted.md'), 'secret salary table');
    const filesDir = join(root, 'ws-files');
    await mkdir(filesDir, { recursive: true });

    const ac = new AbortController();
    const host = workspaceToolsHost(
      {
        cancel: () => {},
        sessionId: 's1',
        query: 'AFP',
        team: '',
        contract: { authority: { status: 'ALLOW' }, mode: 'ANSWER' } as never,
        connection: {} as never,
        signal: ac.signal,
        search: async () => '',
        activity: () => {},
      },
      {
        root,
        knowledgeRoot: () => root,
        documentCatalog: async () => [
          {
            id: 'teams-directory',
            title: 'ทำเนียบ 22 ทีม STeP',
            path: 'docs/knowledge/teams.md',
            keywords: ['AFP'],
          } as never,
          { id: 'restricted-doc', title: 'เงินเดือนลับ', path: 'docs/knowledge/restricted.md' } as never,
        ],
        documentMetadata: async (ids: string[]) =>
          ids.map((id) =>
            id === 'teams-directory'
              ? { id, title: 'ทำเนียบ 22 ทีม STeP', path: 'docs/knowledge/teams.md', status: 'registered' }
              : { id, title: 'เงินเดือนลับ', path: 'docs/knowledge/restricted.md', status: 'unregistered' },
          ),
      } as never,
      {
        filesDir,
        privacy: (text) => ({ action: 'allow', redactedText: text }),
      },
    );

    const searchResult = (await host.execute(
      { tool: 'reference', input: 'AFP', args: { action: 'search' } },
      ac.signal,
    )) as {
      query: string;
      matches: { kind: string; id: string; title: string }[];
    };
    assert.equal(searchResult.query, 'AFP');
    assert.ok(searchResult.matches.some((m) => m.kind === 'team' && m.title.includes('AFP')));

    const restrictedSearch = (await host.execute(
      { tool: 'reference', input: 'เงินเดือนลับ', args: { action: 'search' } },
      ac.signal,
    )) as {
      matches: { id: string }[];
    };
    assert.equal(
      restrictedSearch.matches.some((m) => m.id === 'restricted-doc'),
      false,
    );

    await assert.rejects(
      () => host.execute({ tool: 'reference', input: 'restricted-doc' }, ac.signal),
      /REFERENCE_UNAVAILABLE/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('workspaceToolsHost reference args.query searches past 4k chars across sections and supports sections/offset reads', async () => {
  const root = await mkdtemp(join(tmpdir(), 'step-ref-deep-'));
  try {
    const knowledgeDir = join(root, 'docs', 'knowledge');
    await mkdir(knowledgeDir, { recursive: true });
    const padding = 'รายละเอียดตัวอย่าง '.repeat(600);
    const longDoc = [
      '# คู่มือและรายชื่อสังเคราะห์',
      '',
      '## หมวดที่ 1 บทนำ',
      padding,
      '',
      '## หมวดที่ 2 รายชื่อทดสอบ',
      'เมย์ทดสอบ (ทีมสื่อสาร Beta) อีเมล may.synthetic@example.invalid',
      '',
      '## หมวดที่ 3 สรุปท้ายเล่ม',
      'จบเอกสารสังเคราะห์ท้ายเล่ม END_MARKER_99',
    ].join('\n');
    await writeFile(join(knowledgeDir, 'long-doc.md'), longDoc);
    const filesDir = join(root, 'ws-files');
    await mkdir(filesDir, { recursive: true });

    const ac = new AbortController();
    const host = workspaceToolsHost(
      {
        cancel: () => {},
        sessionId: 's-deep',
        query: 'เมย์ทดสอบ',
        team: '',
        contract: { authority: { status: 'ALLOW' }, mode: 'ANSWER' } as never,
        connection: {} as never,
        signal: ac.signal,
        search: async () => '',
        activity: () => {},
      },
      {
        root,
        knowledgeRoot: () => root,
        documentCatalog: async () => [
          {
            id: 'long-doc',
            title: 'คู่มือและรายชื่อสังเคราะห์',
            path: 'docs/knowledge/long-doc.md',
            keywords: ['directory'],
          } as never,
        ],
        documentMetadata: async (ids: string[]) =>
          ids.map((id) => ({
            id,
            title: 'คู่มือและรายชื่อสังเคราะห์',
            path: 'docs/knowledge/long-doc.md',
            status: 'registered',
          })),
      } as never,
      { filesDir, privacy: (text) => ({ action: 'allow', redactedText: text }) },
    );

    const searchResult = (await host.execute(
      { tool: 'reference', input: '', args: { query: 'เมย์ทดสอบ' } },
      ac.signal,
    )) as { matches: { id: string; heading?: string; snippet: string }[] };
    assert.ok(
      searchResult.matches.some(
        (m) =>
          m.id === 'long-doc' &&
          m.heading?.includes('หมวดที่ 2') &&
          m.snippet.includes('may.synthetic@example.invalid'),
      ),
    );

    const multiSection = (await host.execute(
      {
        tool: 'reference',
        input: 'long-doc',
        args: { sections: ['หมวดที่ 2 รายชื่อทดสอบ', 'หมวดที่ 3 สรุปท้ายเล่ม'] },
      },
      ac.signal,
    )) as { text: string };
    assert.match(multiSection.text, /may\.synthetic@example\.invalid/);
    assert.match(multiSection.text, /END_MARKER_99/);

    const offsetRead = (await host.execute(
      { tool: 'reference', input: 'long-doc', args: { offset: longDoc.length - 60 } },
      ac.signal,
    )) as { text: string };
    assert.match(offsetRead.text, /END_MARKER_99/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
