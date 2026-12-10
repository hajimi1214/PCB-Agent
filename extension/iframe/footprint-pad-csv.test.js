import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFootprintPadCsv } from './footprint-pad-csv.js';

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

function pad(overrides = {}) {
  return {
    padId: observed('pad-1'), padNumber: observed('1'), shape: observed('RECT'), type: observed('NORMAL'),
    plated: observed(true), x: observed(25), y: observed(-50), rotation: observed(90),
    width: observed(40), height: observed(20), layerIds: observed([1, 4]),
    holeType: unknown('property_missing:holeType'), holeDiameter: unknown('property_missing:holeDiameter'),
    slotSize: unknown('property_missing:slotSize'), bbox: unknown('footprint_pad_bbox_not_observed'),
    ...overrides,
  };
}

function footprint(geometry, overrides = {}) {
  return {
    libraryUuid: observed('library-1'), uuid: observed('footprint-1'),
    geometry: observed({ uuid: observed('footprint-1'), pads: observed([pad()]) }),
    ...overrides,
    ...(geometry === undefined ? {} : { geometry }),
  };
}

function snapshot(footprints) {
  return {
    project: observed({ uuid: 'project-1' }),
    currentDocument: observed({ uuid: 'pcb-1', documentType: 3 }),
    details: { footprints },
  };
}

test('footprint pad CSV exports observed library geometry with scope and native fields', () => {
  const csv = buildFootprintPadCsv(snapshot([footprint(undefined, {
    libraryUuid: observed('library,"quoted"'),
    geometry: observed({ uuid: observed('footprint-1'), pads: observed([pad({
      padNumber: observed('A1'), holeType: observed('SLOT'), holeDiameter: observed(12),
      slotSize: observed({ length: 18.5, width: 4 }),
      bbox: observed({ minX: 10, minY: 20, maxX: 50, maxY: 70 }),
    })]) }),
  })]), '2026-12-10T10:00:00.000Z');
  const [header, row] = parseCsv(csv);
  assert.deepEqual([...Buffer.from(csv).subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  assert.equal(header.length, row.length);
  assert.equal(row[0], 'pcb-agent-footprint-pad-library/2');
  assert.equal(row[1], 'footprint_pad');
  assert.equal(row[2], '2026-12-10T10:00:00.000Z');
  assert.equal(row[3], 'project-1');
  assert.equal(row[4], 'pcb-1');
  assert.equal(row[5], '3');
  assert.equal(row[6], 'library,"quoted"');
  assert.equal(row[11], '1');
  assert.equal(row[12], 'pad-1');
  assert.equal(row[13], 'A1');
  assert.equal(row[14], 'RECT');
  assert.equal(row[18], '-50');
  assert.equal(row[22], '[1,4]');
  assert.equal(row[23], 'SLOT');
  assert.equal(row[24], '12');
  assert.equal(row[25], '{"length":18.5,"width":4}');
  assert.equal(row[26], '{"minX":10,"minY":20,"maxX":50,"maxY":70}');
  assert.match(csv, /"library,""quoted"""/);
  assert.equal(csv.endsWith('\r\n'), true);
  assert.doesNotMatch(csv, /pcb_instance_x|pin_to_pad|net_name|price|stock/);
});

test('unknown geometry and missing pad facts remain explicit', () => {
  const csv = buildFootprintPadCsv(snapshot([
    footprint(unknown('footprint_geometry_read_failed')),
    footprint(observed({ uuid: observed('footprint-1'), pads: observed([pad({
      padNumber: unknown('pad_number_not_observed'), x: unknown('pad_x_not_observed'),
    })]) })),
  ]), undefined);
  const [header, unknownSummary, padRow] = parseCsv(csv);
  assert.equal(unknownSummary.length, header.length);
  assert.equal(unknownSummary[1], 'footprint_summary');
  assert.equal(unknownSummary[2], 'UNKNOWN:capture_time_unavailable');
  assert.equal(unknownSummary[3], 'project-1');
  assert.equal(unknownSummary[9], 'unknown');
  assert.equal(unknownSummary[10], 'footprint_geometry_read_failed');
  assert.equal(unknownSummary[11], 'UNKNOWN:footprint_geometry_read_failed');
  assert.equal(padRow[1], 'footprint_pad');
  assert.equal(padRow[13], 'UNKNOWN:pad_number_not_observed');
  assert.equal(padRow[23], 'UNKNOWN:property_missing:holeType');
  assert.equal(padRow[17], 'UNKNOWN:pad_x_not_observed');
  assert.equal(padRow[26], 'UNKNOWN:footprint_pad_bbox_not_observed');
});

test('zero-pad and unavailable pad lists emit one summary row per footprint', () => {
  const csv = buildFootprintPadCsv(snapshot([
    footprint(observed({ uuid: observed('footprint-1'), pads: observed([]) })),
    footprint(observed({ uuid: observed('footprint-1'), pads: unknown('api_pad_list_unavailable') }), {
      uuid: observed('footprint-2'),
    }),
  ]), 'captured');
  const [header, zeroSummary, unknownSummary] = parseCsv(csv);
  assert.equal(zeroSummary.length, header.length);
  assert.equal(unknownSummary.length, header.length);
  assert.equal(zeroSummary[1], 'footprint_summary');
  assert.equal(zeroSummary[10], 'footprint_pad_list_empty');
  assert.equal(zeroSummary[11], '0');
  assert.equal(unknownSummary[1], 'footprint_summary');
  assert.equal(unknownSummary[7], 'footprint-2');
  assert.equal(unknownSummary[10], 'api_pad_list_unavailable');
  assert.equal(unknownSummary[11], 'UNKNOWN:api_pad_list_unavailable');
});

test('documented no-hole values export as NONE while unknown remains explicit', () => {
  const csv = buildFootprintPadCsv(snapshot([footprint(undefined, {
    geometry: observed({ uuid: observed('footprint-1'), pads: observed([pad({ holeType: observed(null) })]) }),
  })]), 'captured');
  const [, row] = parseCsv(csv);
  assert.equal(row[23], 'NONE');
});

test('formula-like pad text is escaped and CSV metacharacters remain quoted', () => {
  const csv = buildFootprintPadCsv(snapshot([footprint(undefined, {
    geometry: observed({ uuid: observed('footprint-1'), pads: observed([pad({
      padNumber: observed('=SUM(1,1)'), shape: observed('RECT,custom'),
    })]) }),
  })]), 'captured');
  const [header, row] = parseCsv(csv);
  assert.equal(row.length, header.length);
  assert.equal(row[13], "'=SUM(1,1)");
  assert.equal(row[14], 'RECT,custom');
});
