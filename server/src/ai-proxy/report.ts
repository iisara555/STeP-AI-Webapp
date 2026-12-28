// Monthly AI spending report for the server's owner, read straight from the usage files:
//   npm run ai-gateway:report -- [YYYY-MM]
// Shows the organization, what the AI was used for, each department and each person (email, requests, spend). No
// prompt or answer exists to show.
import { resolve } from 'node:path';
import { readBudget, withBudget } from './budget.ts';
import { budgetSpend, configFile, isTestUser, UNASSIGNED, userCapUsd } from './config.ts';
import { monthOf, UsageLedger } from './ledger.ts';
import { readTeams, withTeams } from './teams.ts';
import { featureName } from './usage-kind.ts';

const dataRoot = process.env.STEP_DATA_ROOT;
const settings = process.env.STEP_AI_GATEWAY_CONFIG;
if (!dataRoot || !settings) {
  console.error('ต้องตั้ง STEP_DATA_ROOT และ STEP_AI_GATEWAY_CONFIG');
  process.exit(2);
}
const month = process.argv[2] ?? monthOf(Date.now());
if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
  console.error('ระบุเดือนแบบ YYYY-MM');
  process.exit(2);
}
const fileConfig = await configFile(resolve(settings))();
// Teams set on the web admin page replace the settings file's departments, as in the gateway.
const teams = await readTeams(resolve(dataRoot, 'ai-teams.json'))
  .read()
  .catch(() => undefined);
const teamConfig = teams ? withTeams(fileConfig, teams) : fileConfig;
// The monthly budget set there counts first too.
const budget = await readBudget(resolve(dataRoot, 'ai-budget.json'))
  .read()
  .catch(() => undefined);
const config = budget ? withBudget(teamConfig, budget) : teamConfig;
const totals = await new UsageLedger(resolve(dataRoot)).totals(month);
const rate = config.budget.thbPerUsd;
const money = (usd: number) =>
  `$${usd.toFixed(2)}${rate ? ` (≈${Math.round(usd * rate).toLocaleString('th-TH')} บาท)` : ''}`;
const name = (id: string) =>
  config.departments.find((d) => d.id === id)?.name ?? (id === UNASSIGNED.id ? UNASSIGNED.name : id);

const spent = budgetSpend(config, totals);
const testing = config.budget.testing;

console.log(`การใช้ AI ขององค์กร เดือน ${month}`);
console.log(
  `${testing ? 'พนักงาน' : 'ทั้งองค์กร'} ${money(spent.staffUsd)} จากงบ ${money(config.budget.orgMonthlyUsd)} · ${totals.org.requests} คำขอ`,
);
if (testing) console.log(`บัญชีทดสอบ ${money(spent.testUsd)} จากงบ ${money(testing.monthlyUsd)}`);
if (totals.org.inputTokens > 0)
  console.log(
    `Cache: ใช้ซ้ำ ${Math.round((totals.org.cachedTokens / totals.org.inputTokens) * 100)}% ของ token ขาเข้า` +
      ` · เขียนลง cache ${totals.org.cacheWriteTokens.toLocaleString('th-TH')} token` +
      ` · ประหยัดราว ${money(totals.org.cacheSavedUsd)}`,
  );
console.log('\nใช้ทำอะไร');
for (const [id, t] of [...totals.features].sort((a, b) => b[1].requests - a[1].requests))
  console.log(
    `  ${featureName(id)}: ${t.requests} คำขอ · ${money(t.usd)}${t.toolSteps ? ` · ใช้เครื่องมือ ${t.toolSteps}` : ''}`,
  );
if (totals.tools.size)
  console.log(
    `  เครื่องมือที่ AI เรียก: ${[...totals.tools]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([n, c]) => `${n} ${c}`)
      .join(', ')}`,
  );
console.log('\nหน่วยงาน (ตามวันที่ส่งคำขอ)');
for (const [id, t] of [...totals.departments].sort((a, b) => b[1].usd - a[1].usd)) {
  const cap = config.departments.find((d) => d.id === id)?.monthlyUsd;
  console.log(
    `  ${name(id)}: ${money(t.usd)}${cap !== undefined ? ` / ${money(cap)}` : ''} · ${t.requests} คำขอ`,
  );
}
console.log('\nรายคน');
for (const u of [...totals.users.values()].sort((a, b) => b.usd - a.usd))
  console.log(
    `  ${u.email} (${name(u.department)}): ${money(u.usd)} / ${testing && isTestUser(config, u.email) ? `งบทดสอบ ${money(testing.monthlyUsd)}` : money(userCapUsd(config, u.email))} · ${u.requests} คำขอ${u.images ? ` · ${u.images} รูป` : ''}`,
  );
