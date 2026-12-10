import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFootprintPadMatchCsv } from './footprint-pad-match-csv.js';

const observed = value => ({ status: 'observed', value });
const unknown = reason => ({ status: 'unknown', value: null, reason });

function component(overrides = {}) {
  return {
    primitiveId: observed('component-1'), designator: observed('U1'),
    footprintUuid: observed('footprint-1'), footprintLibraryUuid: observed('library-1'),
    ...overrides,
  };
}

function instancePad(id, number, owner = 'component-1') {
  return {
    primitiveId: observed(id),
    number: typeof number === 'string' ? observed(number) : number,
    componentPrimitiveId: owner === null ? unknown('owner_unknown') : observed(owner),
  };
}

function libraryPad(id, number) {
  return { padId: observed(id), padNumber: typeof number === 'string' ? observed(number) : number };
}

function snapshot(overrides = {}) {
  return {
    project: observed({ uuid: 'project-1' }),
    currentDocument: observed({ uuid: 'pcb-1', documentType: 3 }),
    statistics: { physicalPads: observed({ count: 3 }) },
    details: {
      components: [component()],
      pads: [instancePad('instance-1', '1')],
      footprints: [{
        uuid: observed('footprint-1'), libraryUuid: observed('library-1'),
        geometry: observed({ pads: observed([libraryPad('library-pad-1', '1')]) }),
      }],
    },
    ...overrides,
  };
}

test('exports per-component unique, missing, ambiguous, and unknown matches with provenance', () => {
  const input = snapshot();
  input.details.components[0].designator = observed('=U1');
  input.details.pads.push(instancePad('instance-2a', '2'), instancePad('instance-2b', '2'),
    instancePad('instance-unknown', unknown('pad_number_unknown')));
  input.details.footprints[0].geometry.value.pads.value.push(
    libraryPad('library-pad-2', '2'), libraryPad('library-pad-3', '3'),
    libraryPad('library-pad-4a', '4'), libraryPad('library-pad-4b', '4'),
  );
  const csv = buildFootprintPadMatchCsv(input, '2026-12-10T02:03:04.000Z');
  assert.deepEqual([...Buffer.from(csv).subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  assert.match(csv, /pcb-agent-footprint-pad-match\/1,pad_number_match,2026-12-10T02:03:04\.000Z,project-1,pcb-1,'=U1,component-1,footprint-1,library-1/);
  assert.match(csv, /,1,unique,,"\[""instance-1""\]","\[""library-pad-1""\]"/);
  assert.match(csv, /,2,ambiguous,,"\[""instance-2a"",""instance-2b""\]","\[""library-pad-2""\]"/);
  assert.match(csv, /,3,missing,,\[\],"\[""library-pad-3""\]"/);
  assert.match(csv, /,4,ambiguous,,\[\],"\[""library-pad-4a"",""library-pad-4b""\]"/);
  assert.match(csv, /,UNKNOWN:pad_number_unknown,unknown,pad_number_unknown,"\[""instance-unknown""\]",\[\]/);
  assert.doesNotMatch(csv, /pin_primitive_id|pin_to_pad|binding_confirmed|,net,/);
  assert.ok(csv.endsWith('\r\n'));
});

test('downgrades absence to unknown when physical Pad inventory is incomplete', () => {
  const input = snapshot();
  input.details.footprints[0].geometry.value.pads.value.push(libraryPad('library-pad-5', '5'));
  input.statistics.physicalPads = unknown('component_and_global_pad_inventories_not_fully_reconciled');
  input.currentDocument = unknown('current_document_not_observed');
  const csv = buildFootprintPadMatchCsv(input, null);
  assert.match(csv, /UNKNOWN:capture_time_unavailable/);
  assert.match(csv, /,5,unknown,component_and_global_pad_inventories_not_fully_reconciled,/);
  assert.match(csv, /UNKNOWN:current_document_not_observed/);
});

test('duplicate component IDs stay unknown and unknown owner Pads are not attributed', () => {
  const input = snapshot();
  input.details.components.push(component({ designator: observed('U2') }));
  input.details.pads.push(instancePad('unowned-pad', '1', null));
  const csv = buildFootprintPadMatchCsv(input, 'capture-time');
  assert.match(csv, /,1,unknown,component_identity_not_unique,/);
  assert.doesNotMatch(csv, /unowned-pad/);
  assert.match(csv, /component_primitive_id,footprint_uuid/);
});

test('empty component inventory emits a safe summary row', () => {
  const input = snapshot({ details: { components: [], pads: [], footprints: [] } });
  const csv = buildFootprintPadMatchCsv(input, 'capture-time');
  assert.match(csv, /pcb-agent-footprint-pad-match\/1,summary,capture-time,project-1,pcb-1,UNKNOWN:component_inventory_empty_or_unavailable/);
  assert.ok(csv.endsWith('\r\n'));
});
