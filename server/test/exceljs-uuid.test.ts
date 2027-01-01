// exceljs 4.4.0 still asks for uuid ^8.3.0, which has GHSA-w5hq-g745-h8pq. The root package.json overrides it to
// 11.1.1. These checks keep that override in place and prove exceljs still makes its own IDs with the newer uuid.
// Synthetic workbook only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';

const fromExceljs = createRequire(createRequire(import.meta.url).resolve('exceljs'));

test('exceljs loads a uuid release with the buffer bounds fix', () => {
  const { version } = fromExceljs('uuid/package.json') as { version: string };
  const [major, minor, patch] = version.split('.').map(Number);
  assert.ok(
    major > 11 || (major === 11 && (minor > 1 || (minor === 1 && patch >= 1))),
    `uuid ${version} is older than 11.1.1`,
  );
});

test('a data bar rule still gets a fresh x14 ID and reads back', async () => {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('สรุป');
  [10, 40, 90].forEach((value, i) => (sheet.getCell(`A${i + 1}`).value = value));
  sheet.addConditionalFormatting({
    ref: 'A1:A3',
    rules: [
      { type: 'dataBar', priority: 1, cfvo: [{ type: 'min' }, { type: 'max' }] } as ExcelJS.DataBarRuleType,
    ],
  });

  const saved = Buffer.from(await book.xlsx.writeBuffer());
  const xml = await (await JSZip.loadAsync(saved)).file('xl/worksheets/sheet1.xml')!.async('string');
  const ids = [...xml.matchAll(/\{[0-9A-F]{8}-[0-9A-F]{4}-4[0-9A-F]{3}-[89AB][0-9A-F]{3}-[0-9A-F]{12}\}/g)];
  assert.ok(ids.length >= 1, 'the data bar has no v4 ID');

  const again = new ExcelJS.Workbook();
  await again.xlsx.load(saved as never);
  assert.equal(again.getWorksheet('สรุป')?.getCell('A3').value, 90);
});
