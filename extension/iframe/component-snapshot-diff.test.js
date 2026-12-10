import assert from 'node:assert/strict';
import test from 'node:test';
import { comparePcbComponentSnapshots } from './component-snapshot-diff.js';

const observed = value => ({ status: 'observed', value });
const unknown = reason => ({ status: 'unknown', value: null, reason });
const component = (primitiveId, overrides = {}) => ({
  primitiveId: observed(primitiveId),
  designator: observed('U1'),
  x: observed(10),
  y: observed(20),
  rotation: observed(0),
  layer: observed(1),
  mirror: observed(false),
  primitiveLock: observed(false),
  ...overrides,
});
const snapshot = (components, documentUuid = 'pcb-1') => ({
  status: 'observed',
  project: observed({ uuid: 'project-1' }),
  currentDocument: observed({ uuid: documentUuid, documentType: 3 }),
  details: { components },
});

test('reports changed fields and matched unchanged components by unique native ID', () => {
  const result = comparePcbComponentSnapshots(
    snapshot([component('c1'), component('c2')]),
    snapshot([component('c1', { x: observed(12), rotation: observed(90) }), component('c2')]),
  );
  assert.deepEqual(result, {
    status: 'compared', reason: null,
    rows: [{ kind: 'changed', primitiveId: 'c1', designator: 'U1', changes: [
      { field: 'x', before: 10, after: 12 }, { field: 'rotation', before: 0, after: 90 },
    ], skippedFields: [] }],
    matchedCount: 2, unchangedCount: 1, ambiguousCount: 0, unknownFieldCount: 0,
  });
});

test('treats zero and false as observed values', () => {
  const result = comparePcbComponentSnapshots(
    snapshot([component('c1', { x: observed(1), mirror: observed(true), primitiveLock: observed(true) })]),
    snapshot([component('c1', { x: observed(0), mirror: observed(false), primitiveLock: observed(false) })]),
  );
  assert.deepEqual(result.rows[0].changes, [
    { field: 'x', before: 1, after: 0 },
    { field: 'mirror', before: true, after: false },
    { field: 'primitiveLock', before: true, after: false },
  ]);
});

test('unknown values are skipped instead of reported as changes', () => {
  const result = comparePcbComponentSnapshots(
    snapshot([component('c1', { x: unknown('getter_failed') })]),
    snapshot([component('c1', { x: observed(100), layer: unknown('api_missing') })]),
  );
  assert.deepEqual(result.rows, []);
  assert.equal(result.matchedCount, 1);
  assert.equal(result.unchangedCount, 0);
  assert.equal(result.unknownFieldCount, 2);
});

test('does not pair duplicate or missing component IDs', () => {
  const result = comparePcbComponentSnapshots(
    snapshot([component('duplicate'), component('duplicate'), component('unique'), component('')]),
    snapshot([component('duplicate'), component('unique')]),
  );
  assert.deepEqual(result.rows, []);
  assert.equal(result.matchedCount, 1);
  assert.equal(result.ambiguousCount, 3);
});

test('refuses cross-document snapshots and missing baseline', () => {
  assert.equal(comparePcbComponentSnapshots(snapshot([]), snapshot([], 'pcb-2')).reason, 'target_mismatch');
  assert.equal(comparePcbComponentSnapshots(null, snapshot([])).reason, 'missing_baseline');
});
