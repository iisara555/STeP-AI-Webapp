/** Check the generated workbook's structure against its validated creation spec before publication.
 * This does not certify cell values, formula results, or factual correctness.
 */
export function verifyWorkbookStructure(spec: unknown, readback: unknown) {
  const expected = (spec as { sheets?: { name?: unknown }[] } | null)?.sheets;
  const actual = readback as { sheets?: unknown; sheetCount?: unknown } | null;
  const names: unknown[] | undefined = Array.isArray(actual?.sheets) ? actual.sheets : undefined;
  if (
    !Array.isArray(expected) ||
    expected.length === 0 ||
    !actual ||
    !names ||
    actual.sheetCount !== expected.length ||
    names.length !== expected.length ||
    expected.some((sheet, i) => typeof sheet?.name !== 'string' || sheet.name !== names[i])
  )
    throw new Error('ARTIFACT_VERIFICATION_FAILED');
  return { readable: true, sheetCount: expected.length };
}
