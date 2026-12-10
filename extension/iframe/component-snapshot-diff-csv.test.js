import assert from 'node:assert/strict';
import test from 'node:test';
import { buildComponentSnapshotDiffCsv } from './component-snapshot-diff-csv.js';

const metadata = {
  capturedAt: '2026-12-11T04:05:06.000Z',
  beforeProjectUuid: 'project-1', afterProjectUuid: 'project-1',
  beforeDocumentUuid: 'pcb-1', afterDocumentUuid: 'pcb-1',
};

function parseCsv(csv) {
  const text = csv.replace(/^\uFEFF/, '').replace(/\r\n$/, '');
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (quoted) {
      if (character === '"' && text[index + 1] === '"') { cell += '"'; index += 1; }
      else if (character === '"') quoted = false;
      else cell += character;
    } else if (character === '"') quoted = true;
    else if (character === ',') { row.push(cell); cell = ''; }
    else if (character === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (character !== '\r') cell += character;
  }
  row.push(cell);
  rows.push(row);
  const [header, ...data] = rows;
  return data.map(values => Object.fromEntries(header.map((key, index) => [key, values[index]])));
}

test('exports summary, each changed field, and added or removed capture rows', () => {
  const csv = buildComponentSnapshotDiffCsv({
    status: 'compared', reason: null, matchedCount: 2, unchangedCount: 1,
    ambiguousCount: 0, unknownFieldCount: 1,
    rows: [
      { kind: 'changed', primitiveId: 'component-1', designator: 'U1',
        changes: [{ field: 'x', before: 10, after: 12 }, { field: 'rotation', before: 0, after: 90 }],
        skippedFields: ['layer'] },
      { kind: 'added', primitiveId: 'component-2', designator: 'R4', changes: [], skippedFields: [] },
      { kind: 'removed', primitiveId: 'component-3', designator: 'C7', changes: [], skippedFields: [] },
    ],
  }, metadata);
  assert.ok(csv.startsWith('\uFEFF'));
  const [summary, ...details] = parseCsv(csv);
  assert.equal(summary.schema_id, 'pcb-agent-component-snapshot-diff/1');
  assert.equal(summary.row_type, 'summary');
  assert.equal(summary.captured_at, metadata.capturedAt);
  assert.equal(summary.before_project_uuid, 'project-1');
  assert.equal(summary.after_document_uuid, 'pcb-1');
  assert.equal(summary.matched_count, '2');
  assert.equal(summary.unchanged_count, '1');
  assert.equal(summary.unknown_field_count, '1');
  assert.deepEqual(details.map(row => [row.row_type, row.kind, row.primitive_id, row.field]), [
    ['change', 'changed', 'component-1', 'x'],
    ['change', 'changed', 'component-1', 'rotation'],
    ['change', 'added', 'component-2', ''],
    ['change', 'removed', 'component-3', ''],
  ]);
  assert.equal(details[0].before, '10');
  assert.equal(details[0].after, '12');
});

test('keeps unavailable and skipped facts explicit without inventing field values', () => {
  const rows = parseCsv(buildComponentSnapshotDiffCsv({
    status: 'compared', reason: null, matchedCount: 1, unchangedCount: 0,
    ambiguousCount: 2, unknownFieldCount: 2,
    rows: [{ kind: 'changed', primitiveId: 'c1', designator: 'U1',
      changes: [{ field: 'x', before: 1, after: 2 }], skippedFields: ['y', 'rotation'] }],
  }, { beforeProjectUuid: { status: 'unknown', reason: 'missing_project' } }));
  assert.equal(rows[0].before_project_uuid, 'UNKNOWN:missing_project');
  assert.equal(rows[0].captured_at, 'UNKNOWN:capture_time_unavailable');
  assert.equal(rows[0].after_document_uuid, 'UNKNOWN:after_document_identity_unavailable');
  assert.equal(rows[1].before, '1');
  assert.equal(rows[1].after, '2');
  assert.equal(rows[1].skipped_fields, '["y","rotation"]');
});

test('protects formula-like text while encoding raw observed values as JSON', () => {
  const csv = buildComponentSnapshotDiffCsv({
    status: 'compared', reason: null, matchedCount: 1, unchangedCount: 0,
    ambiguousCount: 0, unknownFieldCount: 0,
    rows: [{ kind: 'changed', primitiveId: '=HYPERLINK("x")', designator: '@SUM(A1)',
      changes: [{ field: 'designator', before: 'U1', after: '=CMD()' }], skippedFields: [] }],
  }, { ...metadata, beforeProjectUuid: '+project' });
  const [summary, detail] = parseCsv(csv);
  assert.equal(summary.before_project_uuid, "'+project");
  assert.equal(detail.primitive_id, "'=HYPERLINK(\"x\")");
  assert.equal(detail.designator, "'@SUM(A1)");
  assert.equal(detail.before, '"U1"');
  assert.equal(detail.after, '"=CMD()"');
});

test('exports unavailable comparisons as a summary without fabricated detail rows', () => {
  const rows = parseCsv(buildComponentSnapshotDiffCsv({
    status: 'unavailable', reason: 'target_mismatch', rows: [],
    matchedCount: 0, unchangedCount: 0, ambiguousCount: 0, unknownFieldCount: 0,
  }, metadata));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].row_type, 'summary');
  assert.equal(rows[0].result_status, 'unavailable');
  assert.equal(rows[0].result_reason, 'target_mismatch');
  assert.equal(rows[0].kind, '');
});
