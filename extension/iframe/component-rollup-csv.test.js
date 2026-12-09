import assert from 'node:assert/strict';
import test from 'node:test';
import { buildComponentRollupCsv } from './component-rollup-csv.js';

const observed = value => ({ status: 'observed', value });
const unknown = reason => ({ status: 'unknown', value: null, reason });

function parseCsv(csv) {
  const text = csv.replace(/^\uFEFF/, '');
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
    else if (character === '\r' && text[index + 1] === '\n') {
      row.push(cell); rows.push(row); row = []; cell = ''; index += 1;
    } else cell += character;
  }
  return rows;
}

function component(reference, device, footprint, overrides = {}) {
  return {
    designator: observed(reference),
    libraryComponentLibraryUuid: observed('device-library'),
    libraryComponentUuid: observed(device),
    libraryComponentName: observed('Device, rev A'),
    footprintLibraryUuid: observed('footprint-library'),
    footprintUuid: observed(footprint),
    footprintName: observed('Package'),
    ...overrides,
  };
}

test('rollup CSV separates exact device/footprint identities and retains unknown rows safely', () => {
  const csv = buildComponentRollupCsv({
    project: observed({ uuid: 'project-1' }),
    currentDocument: observed({ uuid: 'pcb-1', documentType: 3 }),
    statistics: { components: observed({ count: 6 }) },
    details: { components: [
      component('U1', 'device-1', 'footprint-1'),
      component('U2', 'device-1', 'footprint-1'),
      component('U3', 'device-1', 'footprint-2'),
      component('=R4', 'device-2', 'footprint-3', { libraryComponentUuid: unknown('device_uuid_not_observed') }),
    ] },
  }, 'captured-at');

  assert.deepEqual([...Buffer.from(csv).subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  const [header, ...rows] = parseCsv(csv);
  assert.equal(header[0], 'schema_id');
  assert.ok(rows.every(row => row.length === header.length));
  assert.deepEqual(rows.map(row => row[1]), ['device_footprint_group', 'device_footprint_group', 'unclassified_component']);
  assert.equal(rows[0][0], 'pcb-agent-component-rollup/1');
  assert.equal(rows[0][6], 'current_pcb_document');
  assert.equal(rows[0][9], '4');
  assert.equal(rows[0][10], '6', 'API reported total remains distinct from captured rows.');
  assert.equal(rows[0][12], 'device-1');
  assert.equal(rows[0][17], '2');
  assert.equal(rows[0][18], '["U1","U2"]');
  assert.equal(rows[0][23], 'not_connected');
  assert.equal(rows[0][24], 'not_connected');
  assert.equal(rows[0][25], 'not_evaluated');
  assert.equal(rows[1][15], 'footprint-2', 'A footprint identity change produces a separate group.');
  assert.equal(rows[2][1], 'unclassified_component');
  assert.equal(rows[2][21], "'=R4", 'Formula-like standalone references are escaped.');
  assert.match(rows[2][22], /device_uuid_not_observed/);
  assert.equal(csv.endsWith('\r\n'), true);
});

test('missing capture details produce a summary row and explicit unavailable commercial data', () => {
  const csv = buildComponentRollupCsv({
    project: unknown('project_unavailable'),
    currentDocument: unknown('document_unavailable'),
    statistics: { components: unknown('component_capture_failed') },
  });
  const [header, summary] = parseCsv(csv);
  assert.equal(summary.length, header.length);
  assert.equal(summary[1], 'summary');
  assert.equal(summary[3], 'UNKNOWN:project_unavailable');
  assert.equal(summary[4], 'UNKNOWN:document_unavailable');
  assert.equal(summary[6], 'unknown_current_document');
  assert.equal(summary[7], 'unknown');
  assert.equal(summary[9], 'UNKNOWN:component_capture_count_unavailable');
  assert.equal(summary[10], 'UNKNOWN:component_capture_failed');
  assert.deepEqual(summary.slice(23), ['not_connected', 'not_connected', 'not_evaluated']);
  assert.equal(header.includes('unit_price'), false);
  assert.equal(header.includes('stock_quantity'), false);
});
