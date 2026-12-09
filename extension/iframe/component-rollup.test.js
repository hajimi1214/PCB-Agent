import assert from 'node:assert/strict';
import test from 'node:test';
import { buildComponentRollup } from './component-rollup.js';

const observed = value => ({ status: 'observed', value, reason: null });
const unknown = reason => ({ status: 'unknown', value: null, reason });

function component(reference, overrides = {}) {
  return {
    designator: observed(reference),
    libraryComponentLibraryUuid: observed('device-library'),
    libraryComponentUuid: observed('device-1'),
    libraryComponentName: observed('MCU'),
    footprintLibraryUuid: observed('footprint-library'),
    footprintUuid: observed('footprint-1'),
    footprintName: observed('QFN-32'),
    ...overrides,
  };
}

test('component rollup groups exact observed device-footprint identities and preserves coverage gaps', () => {
  const summary = buildComponentRollup({
    status: 'observed',
    currentDocument: observed({ uuid: 'pcb-page', documentType: 3 }),
    statistics: { components: observed({ count: 8, scope: 'current_pcb_document' }) },
    details: { components: [
      component('U1'),
      component('U2'),
      component('R3', { libraryComponentUuid: unknown('device_identity_missing') }),
      component('J4', { footprintUuid: observed('   ') }),
    ] },
  });

  assert.equal(summary.scope, 'current_pcb_document');
  assert.equal(summary.coverageStatus, 'observed');
  assert.equal(summary.coverageReason, null);
  assert.equal(summary.capturedCount, 4);
  assert.equal(summary.reportedCount, 8, 'The reported API total stays distinct from captured detail rows.');
  assert.equal(summary.groups.length, 1);
  assert.deepEqual(summary.groups[0], {
    device: { libraryUuid: 'device-library', uuid: 'device-1', names: ['MCU'], name: 'MCU' },
    footprint: { libraryUuid: 'footprint-library', uuid: 'footprint-1', names: ['QFN-32'], name: 'QFN-32' },
    quantity: 2,
    references: ['U1', 'U2'],
    unknownReferenceCount: 0,
  });
  assert.equal(summary.unclassifiedCount, 2);
  assert.deepEqual(summary.unclassified.map(row => [row.reference, row.reasons.length]), [['R3', 1], ['J4', 1]]);
  assert.match(summary.unclassified[0].reasons[0], /device_identity_missing/);
  assert.match(summary.unclassified[1].reasons[0], /empty_or_invalid/);
  assert.equal(Object.hasOwn(summary, 'price'), false);
  assert.equal(Object.hasOwn(summary, 'stock'), false);
});
