// A synthetic agency memo form for the tests and the browser checks: never a real form.
import JSZip from 'jszip';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const p = (text: string, props = '') =>
  `<w:p><w:pPr>${props}</w:pPr><w:r><w:rPr><w:rFonts w:ascii="TH SarabunIT๙" w:cs="TH SarabunIT๙"/><w:sz w:val="32"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;

/** A filled memo form: its own margins, font and footer, with example facts that must never leave it. */
export async function memoForm(first = 'บันทึกข้อความ') {
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
  );
  zip.file(
    '_rels/.rels',
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="doc" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`,
  );
  zip.file(
    'word/document.xml',
    `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${[
      p(first),
      p('ส่วนงาน FILLED EXAMPLE'),
      p('ที่ EXAMPLE-0007 วันที่ 1 มกราคม 2500'),
      p('เรื่อง FILLED EXAMPLE'),
      p('เรียน FILLED EXAMPLE'),
      p('ด้วย FILLED EXAMPLE', '<w:ind w:firstLine="1418"/>'),
      p('(FILLED EXAMPLE)', '<w:jc w:val="center"/>'),
    ].join(
      '',
    )}<w:sectPr><w:footerReference w:type="default" r:id="footer"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1418" w:left="1777" w:right="1134" w:bottom="1134"/></w:sectPr></w:body></w:document>`,
  );
  zip.file('word/footer1.xml', `<w:ftr xmlns:w="${W}">${p('แบบสังเคราะห์ ฉบับทดสอบ')}</w:ftr>`);
  zip.file(
    'word/_rels/document.xml.rels',
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="footer" Type="${R}/footer" Target="footer1.xml"/></Relationships>`,
  );
  return zip.generateAsync({ type: 'nodebuffer' });
}
