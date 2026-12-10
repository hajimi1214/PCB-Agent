import assert from 'node:assert/strict';
import test from 'node:test';
import { buildPinPadCandidateReport } from './pin-pad-candidates.js';

const observed = value => ({ status: 'observed', value });
const unknown = reason => ({ status: 'unknown', value: null, reason });

function makeSnapshots({ schematicPins, pcbPads, projectUuid = 'project-1', schematicUuid = 'schematic-1',
  pcbUuid = 'pcb-1', schematicBoardIdentity = 'project-1/schematic-1/pcb-1',
  pcbBoardIdentity = schematicBoardIdentity, schematicComponentRows, pcbComponentRows } = {}) {
  const pins = schematicPins || [{
    primitiveId: observed('sch-pin-1'), componentPrimitiveId: observed('sch-component-1'),
    designator: observed('U1'), number: observed('1'), name: observed('VIN'),
    net: observed('VCC'), noConnect: observed(false),
  }];
  const pads = pcbPads || [{
    primitiveId: observed('pcb-pad-1'), componentPrimitiveId: observed('pcb-component-1'),
    parentComponentPrimitiveId: observed('pcb-component-1'), number: observed('1'),
    net: observed('VCC'),
  }];
  const schematicComponents = schematicComponentRows || [{
    primitiveId: observed('sch-component-1'), designator: observed('U1'),
  }];
  const pcbComponents = pcbComponentRows || [{
    primitiveId: observed('pcb-component-1'), designator: observed('U1'),
  }];
  const schematic = {
    status: 'observed',
    project: observed({ uuid: projectUuid }),
    currentDocument: observed({ uuid: 'page-1', documentType: 1 }),
    board: observed({ identity: observed(schematicBoardIdentity),
      schematicUuid: observed(schematicUuid), pcbUuid: observed(pcbUuid) }),
    statistics: {
      components: observed({ count: schematicComponents.length }),
      logicalPins: observed({ count: pins.length }),
    },
    details: { components: schematicComponents, pins },
  };
  const pcb = {
    status: 'observed',
    project: observed({ uuid: projectUuid }),
    currentDocument: observed({ uuid: pcbUuid, documentType: 3 }),
    board: observed({ identity: observed(pcbBoardIdentity),
      schematicUuid: observed(schematicUuid), pcbUuid: observed(pcbUuid) }),
    statistics: {
      components: observed({ count: pcbComponents.length }),
      physicalPads: observed({ count: pads.length }),
    },
    details: { components: pcbComponents, pads },
  };
  return { schematic, pcb };
}

function source(snapshot, documentKind, digest, capturedAt) {
  return {
    target: { documents: [{ kind: documentKind, native_id: snapshot.currentDocument.value.uuid, capture_sha256: digest }] },
    capturedAt,
  };
}

test('requires exact project, focus type, and board relationship before comparing', () => {
  const { schematic, pcb } = makeSnapshots();
  const otherProject = makeSnapshots({ projectUuid: 'project-2' }).pcb;
  const otherBoard = makeSnapshots({ pcbBoardIdentity: 'another-board' }).pcb;
  const wrongSchematicRelationship = {
    ...pcb,
    board: observed({ ...pcb.board.value, schematicUuid: observed('other-schematic') }),
  };
  const wrongFocus = { ...pcb, currentDocument: observed({ uuid: 'pcb-1', documentType: 1 }) };
  assert.equal(buildPinPadCandidateReport(schematic, otherProject).reason, 'project_uuid_mismatch');
  assert.equal(buildPinPadCandidateReport(schematic, otherBoard).reason, 'board_identity_mismatch');
  assert.equal(buildPinPadCandidateReport(schematic, wrongSchematicRelationship).reason,
    'board_document_relationship_mismatch');
  assert.equal(buildPinPadCandidateReport(schematic, wrongFocus).reason, 'focus_document_type_mismatch');
});

test('an exact unique designator and number match remains an unconfirmed candidate', () => {
  const { schematic, pcb } = makeSnapshots();
  const result = buildPinPadCandidateReport(schematic, pcb);
  assert.equal(result.status, 'available');
  assert.deepEqual(result.summary, { candidateCount: 1, ambiguousCount: 0, unmatchedCount: 0, conflictCount: 0 });
  assert.equal(result.coverage.schematicPins.reportedCount, 1);
  assert.equal(result.coverage.pcbPads.capturedCount, 1);
  assert.equal(result.rows[0].status, 'candidate');
  assert.match(result.rows[0].reason, /not_a_binding/);
  assert.equal(result.rows[0].componentDesignator.value, 'U1');
  assert.equal(result.rows[0].pin.primitiveId.value, 'sch-pin-1');
  assert.equal(result.rows[0].pad.primitiveId.value, 'pcb-pad-1');
  assert.equal(result.rows[0].netStatus, 'match');
  assert.equal('binding' in result.rows[0], false);
});

test('reports unreferenced PCB Pads only when their owner, number, and schematic key coverage are known', () => {
  const { schematic, pcb } = makeSnapshots({ pcbPads: [
    { primitiveId: observed('matched-pad'), componentPrimitiveId: observed('pcb-component-1'), number: observed('1'), net: observed('VCC') },
    { primitiveId: observed('extra-pad'), componentPrimitiveId: observed('pcb-component-1'), number: observed('2'), net: observed('GND') },
    { primitiveId: observed('owner-unknown-pad'), componentPrimitiveId: unknown('pad_owner_not_captured'), number: observed('3') },
    { primitiveId: observed('number-unknown-pad'), componentPrimitiveId: observed('pcb-component-1'), number: unknown('pad_number_not_captured') },
  ] });
  const result = buildPinPadCandidateReport(schematic, pcb);

  assert.deepEqual(result.unreferencedPads.map(row => [row.pad.primitiveId.value, row.status]), [
    ['extra-pad', 'unreferenced'],
    ['owner-unknown-pad', 'unknown'],
    ['number-unknown-pad', 'unknown'],
  ]);
  assert.equal(result.unreferencedPads[0].componentDesignator.value, 'U1');
  assert.equal(result.unreferencedPads[0].reason, 'no_exact_schematic_designator_and_number_key');
  assert.match(result.unreferencedPads[1].reason, /pad_owner_not_captured/);
  assert.match(result.unreferencedPads[2].reason, /pad_number_not_captured/);

  const unknownSchematicPin = {
    primitiveId: observed('sch-pin-unknown-number'), componentPrimitiveId: observed('sch-component-1'),
    designator: observed('U1'), number: unknown('schematic_pin_number_not_captured'),
  };
  const incompleteKeys = makeSnapshots({ schematicPins: [
    schematic.details.pins[0], unknownSchematicPin,
  ], pcbPads: [
    { primitiveId: observed('possibly-referenced-pad'), componentPrimitiveId: observed('pcb-component-1'), number: observed('2') },
  ] });
  const incompleteKeyReport = buildPinPadCandidateReport(incompleteKeys.schematic, incompleteKeys.pcb);
  assert.equal(incompleteKeyReport.unreferencedPads[0].status, 'unknown');
  assert.match(incompleteKeyReport.unreferencedPads[0].reason, /schematic_pin_keys_incomplete/);

  incompleteKeys.schematic.statistics.logicalPins = observed({ count: 3 });
  const incompleteInventoryReport = buildPinPadCandidateReport(incompleteKeys.schematic, incompleteKeys.pcb);
  assert.equal(incompleteInventoryReport.unreferencedPads[0].status, 'unknown');
  assert.match(incompleteInventoryReport.unreferencedPads[0].reason, /schematic_pin_inventory_incomplete/);
});

test('an explicitly unknown conflicting Pad owner cannot fall back to its reported parent', () => {
  const conflictPad = {
    primitiveId: observed('pad-owner-conflict'),
    componentPrimitiveId: unknown('pad_parent_component_conflict'),
    parentComponentPrimitiveId: observed('pcb-component-1'),
    number: observed('1'),
    net: observed('VCC'),
  };
  const conflictSnapshots = makeSnapshots({ pcbPads: [conflictPad] });
  const conflictReport = buildPinPadCandidateReport(conflictSnapshots.schematic, conflictSnapshots.pcb);

  assert.equal(conflictReport.summary.candidateCount, 0);
  assert.equal(conflictReport.rows[0].status, 'unmatched');
  assert.equal(conflictReport.rows[0].pad, null);
  assert.match(conflictReport.rows[0].reason, /matching_number_pad_owner_unknown/);
  assert.match(conflictReport.rows[0].reason, /pad_owner_source:pad_parent_component_conflict/);

  const legacyPad = { ...conflictPad };
  delete legacyPad.componentPrimitiveId;
  const legacySnapshots = makeSnapshots({ pcbPads: [legacyPad] });
  const legacyReport = buildPinPadCandidateReport(legacySnapshots.schematic, legacySnapshots.pcb);
  assert.equal(legacyReport.rows[0].status, 'candidate', 'Legacy captures without the owner fact keep parent fallback.');
});

test('candidate reports retain each source capture digest, document, and capture time', () => {
  const { schematic, pcb } = makeSnapshots();
  const schematicDigest = 'a'.repeat(64);
  const pcbDigest = 'b'.repeat(64);
  const result = buildPinPadCandidateReport(schematic, pcb, {
    schematic: source(schematic, 'schematic', schematicDigest, '2026-12-10T01:02:03.000Z'),
    pcb: source(pcb, 'pcb', pcbDigest, '2026-12-10T01:03:04.000Z'),
  });
  assert.deepEqual(result.provenance.schematic, {
    projectUuid: observed('project-1'), documentUuid: observed('page-1'),
    captureSha256: observed(schematicDigest), capturedAt: observed('2026-12-10T01:02:03.000Z'),
  });
  assert.deepEqual(result.provenance.pcb, {
    projectUuid: observed('project-1'), documentUuid: observed('pcb-1'),
    captureSha256: observed(pcbDigest), capturedAt: observed('2026-12-10T01:03:04.000Z'),
  });
  const missingSource = buildPinPadCandidateReport(schematic, pcb);
  assert.equal(missingSource.provenance.schematic.captureSha256.reason, 'capture_digest_unavailable');
  assert.equal(missingSource.provenance.pcb.capturedAt.reason, 'capture_time_unavailable');
});

test('duplicate matching Pads are retained as ambiguous candidates', () => {
  const { schematic, pcb } = makeSnapshots({ pcbPads: [
    { primitiveId: observed('pad-a'), componentPrimitiveId: observed('pcb-component-1'), number: observed('1'), net: observed('VCC') },
    { primitiveId: observed('pad-b'), componentPrimitiveId: observed('pcb-component-1'), number: observed('1'), net: observed('VCC') },
  ] });
  const result = buildPinPadCandidateReport(schematic, pcb);
  assert.equal(result.summary.ambiguousCount, 2);
  assert.deepEqual(result.rows.map(row => row.pad.primitiveId.value), ['pad-a', 'pad-b']);
  assert.ok(result.rows.every(row => row.status === 'ambiguous' && row.reason.includes('multiple_pad_candidates')));
});

test('reports observed Net mismatch separately from unavailable Net facts', () => {
  const mismatchSnapshots = makeSnapshots({ pcbPads: [{
    primitiveId: observed('pad-vcc'), componentPrimitiveId: observed('pcb-component-1'),
    number: observed('1'), net: observed('GND'),
  }] });
  const mismatchReport = buildPinPadCandidateReport(mismatchSnapshots.schematic, mismatchSnapshots.pcb);
  assert.equal(mismatchReport.rows[0].status, 'candidate', 'Net status is independent from candidate classification.');
  assert.equal(mismatchReport.rows[0].netStatus, 'mismatch');
  assert.ok(mismatchReport.rows[0].conflicts.includes('observed_net_mismatch'));
  assert.equal(mismatchReport.summary.conflictCount, 1);

  const unknownSnapshots = makeSnapshots({ pcbPads: [{
    primitiveId: observed('pad-unknown-net'), componentPrimitiveId: observed('pcb-component-1'),
    number: observed('1'), net: unknown('pad_net_not_read'),
  }] });
  assert.equal(buildPinPadCandidateReport(unknownSnapshots.schematic, unknownSnapshots.pcb).rows[0].netStatus, 'unknown');
});

test('flags an explicit no-connect Pin paired with an observed connected Pad', () => {
  const { schematic, pcb } = makeSnapshots({ schematicPins: [{
    primitiveId: observed('nc-pin'), componentPrimitiveId: observed('sch-component-1'),
    designator: observed('U1'), number: observed('1'), net: observed(null), noConnect: observed(true),
  }] });
  const result = buildPinPadCandidateReport(schematic, pcb);
  assert.equal(result.summary.conflictCount, 1);
  assert.deepEqual(result.rows[0].conflicts, ['observed_net_mismatch', 'explicit_nc_pad_connected']);
  assert.equal(result.rows[0].status, 'candidate');
  assert.equal(result.rows[0].netStatus, 'mismatch');
});
