import assert from 'node:assert/strict';
import test from 'node:test';
import { buildPinPadCandidateCsv } from './pin-pad-candidate-csv.js';

const observed = value => ({ status: 'observed', value });
const unknown = reason => ({ status: 'unknown', value: null, reason });

function target(documentType, uuid) {
  return {
    project: observed({ uuid: 'project-1' }),
    currentDocument: observed({ documentType, uuid }),
    board: observed({ identity: observed('board-1') }),
  };
}

function candidate(index) {
  return {
    status: 'ambiguous',
    reason: 'multiple_pad_candidates',
    componentDesignator: observed(index === 0 ? '=U1' : `U${index}`),
    pin: {
      primitiveId: observed(`pin-${index}`), componentPrimitiveId: observed('sch-component-1'),
      number: observed(String(index)), name: unknown('pin_name_not_captured'),
      net: observed('GND'), noConnect: observed(false),
    },
    pad: {
      primitiveId: observed(`pad-${index}`), componentPrimitiveId: observed('pcb-component-1'),
      parentComponentPrimitiveId: observed('pcb-component-1'), number: observed(String(index)),
      net: unknown('pad_net_not_captured'),
    },
    netStatus: 'unknown', conflicts: ['explicit_nc_pad_connected'], reasons: ['multiple_pad_candidates', '=formula_reason'],
  };
}

function report(rows = [candidate(0)]) {
  return {
    status: 'available', reason: null,
    provenance: {
      schematic: {
        projectUuid: observed('project-1'), documentUuid: observed('schematic-1'),
        captureSha256: observed('a'.repeat(64)), capturedAt: observed('2026-12-10T01:02:03.000Z'),
      },
      pcb: {
        projectUuid: observed('project-1'), documentUuid: observed('pcb-1'),
        captureSha256: observed('b'.repeat(64)), capturedAt: observed('2026-12-10T01:03:04.000Z'),
      },
    },
    coverage: {
      schematicPins: { status: 'observed', reason: null, reportedCount: 301, capturedCount: 301, complete: true },
      pcbPads: { status: 'unknown', reason: 'pad_read_partial', reportedCount: 400, capturedCount: 301, complete: false },
    },
    summary: { candidateCount: 0, ambiguousCount: rows.length, unmatchedCount: 0, conflictCount: 0 },
    rows,
  };
}

test('exports candidate evidence and coverage as formula-safe CSV without promoting bindings', () => {
  const csv = buildPinPadCandidateCsv(report(), target(1, 'schematic-1'), target(3, 'pcb-1'));
  assert.deepEqual([...Buffer.from(csv).subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  assert.match(csv, /pcb-agent-pin-pad-candidates\/2,candidate,available,,unconfirmed_candidate_only/);
  assert.match(csv, /schematic_capture_sha256,schematic_captured_at,pcb_capture_sha256,pcb_captured_at/);
  assert.match(csv, /board-1,board-1,[a]{64},2026-12-10T01:02:03\.000Z,[b]{64},2026-12-10T01:03:04\.000Z,observed,,301,301,true,unknown,pad_read_partial,400,301,false,/);
  assert.match(csv, /,'=U1,pin-0,sch-component-1,0,UNKNOWN:pin_name_not_captured,GND,false/);
  assert.match(csv, /pad-0,pcb-component-1,pcb-component-1,0,UNKNOWN:pad_net_not_captured,ambiguous,unknown,explicit_nc_pad_connected/);
  assert.match(csv, /multiple_pad_candidates;=formula_reason/);
  assert.match(csv, /unconfirmed_candidate_only/);
  assert.doesNotMatch(csv, /unit_price|stock_quantity|binding_confirmed/);
  assert.ok(csv.endsWith('\r\n'));
});

test('exports every candidate row regardless of the panel display cap', () => {
  const csv = buildPinPadCandidateCsv(report(Array.from({ length: 301 }, (_, index) => candidate(index))),
    target(1, 'schematic-1'), target(3, 'pcb-1'));
  const rows = csv.replace(/^\uFEFF/, '').trimEnd().split('\r\n');
  assert.equal(rows.length, 302);
  assert.match(rows.at(-1), /pad-300/);
});

test('exports PCB Pad reference checks as typed rows without inventing a schematic Pin', () => {
  const input = report([]);
  input.unreferencedPads = [
    {
      status: 'unreferenced', reason: '=no_exact_schematic_designator_and_number_key',
      componentDesignator: observed('U1'),
      pad: {
        primitiveId: observed('extra-pad'), componentPrimitiveId: observed('pcb-component-1'),
        parentComponentPrimitiveId: observed('pcb-component-1'), number: observed('99'), net: observed('GND'),
      },
    },
    {
      status: 'unknown', reason: 'pad_owner_not_captured', componentDesignator: unknown('pad_owner_not_captured'),
      pad: { primitiveId: observed('unknown-pad'), number: unknown('pad_number_not_captured') },
    },
  ];
  const csv = buildPinPadCandidateCsv(input, target(1, 'schematic-1'), target(3, 'pcb-1'));
  const [header, ...lines] = csv.replace(/^\uFEFF/, '').trimEnd().split('\r\n');
  const columns = header.split(',');
  const rows = lines.map(line => line.split(','));
  const rowType = columns.indexOf('row_type');
  const byType = rows.filter(row => row[rowType] === 'pad_reference');
  assert.equal(byType.length, 2);
  const column = name => columns.indexOf(name);
  const extraPad = byType.find(row => row[column('pad_primitive_id')] === 'extra-pad');
  assert.ok(extraPad);
  assert.equal(extraPad[column('pin_primitive_id')], '');
  assert.equal(extraPad[column('pin_number')], '');
  assert.equal(extraPad[column('candidate_status')], 'unreferenced');
  assert.equal(extraPad[column('reasons')], "'=no_exact_schematic_designator_and_number_key");
  const unknownPad = byType.find(row => row[column('pad_primitive_id')] === 'unknown-pad');
  assert.ok(unknownPad);
  assert.equal(unknownPad[column('candidate_status')], 'unknown');
  assert.equal(unknownPad[column('pad_number')], 'UNKNOWN:pad_number_not_captured');
  assert.equal(unknownPad[column('reasons')], 'pad_owner_not_captured');
  assert.equal(rows.some(row => row[rowType] === 'summary'), false);
});

test('unavailable reports retain reason and coverage in a summary row', () => {
  const unavailable = {
    status: 'unavailable', reason: 'board_identity_unknown',
    coverage: { schematicPins: { status: 'unknown', reason: 'pin_capture_failed', reportedCount: null, capturedCount: 0, complete: false } },
    summary: { candidateCount: 0, ambiguousCount: 0, unmatchedCount: 0, conflictCount: 0 }, rows: [],
  };
  const csv = buildPinPadCandidateCsv(unavailable, target(1, 'schematic-1'), target(3, 'pcb-1'));
  assert.match(csv, /pcb-agent-pin-pad-candidates\/2,summary,unavailable,board_identity_unknown,unconfirmed_candidate_only/);
  assert.match(csv, /UNKNOWN:capture_digest_unavailable,UNKNOWN:capture_time_unavailable,UNKNOWN:capture_digest_unavailable,UNKNOWN:capture_time_unavailable,unknown,pin_capture_failed,UNKNOWN:reported_count_unavailable,0,false/);
});
