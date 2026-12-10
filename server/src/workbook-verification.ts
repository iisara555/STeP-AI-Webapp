/** Check the generated workbook's structure against its validated creation spec before publication.
 * This does not certify cell values, formula results, or factual correctness.
 */
export function verifyWorkbookStructure(spec: unknown, readback: unknown) {
  const expected = (spec as { sheets?: { name?: unknown }[] } | null)?.sheets;
  const actual = readback as { sheets?: unknown; sheetCount?: unknown } | null;
  if (
    !Array.isArray(expected) ||
    expected.length === 0 ||
    !actual ||
    !Array.isArray(actual.sheets) ||
    actual.sheetCount !== expected.length ||
    actual.sheets.length !== expected.length ||
    expected.some((sheet, i) => typeof sheet?.name !== 'string' || sheet.name !== actual.sheets[i])
  )
    throw new Error('ARTIFACT_VERIFICATION_FAILED');
  return { readable: true, sheetCount: expected.length };
}
