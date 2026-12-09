import assert from 'node:assert/strict';
import test from 'node:test';
import { buildSchematicNcCsv } from './schematic-nc-csv.js';

const observed = value => ({ status: 'observed', value });
const unknown = reason => ({ status: 'unknown', value: null, reason });

test('NC CSV exports only observed true schematic Pins with coverage and formula-safe facts', () => {
  const pin = (id, noConnect, designator) => ({
    componentPrimitiveId: observed(`${id}-owner`),
    designator,
    primitiveId: observed(id),
    number: observed('3'),
    name: observed('NC_IN'),
    net: observed(null),
    noConnect,
  });
  const snapshot = {
    project: observed({ uuid: 'project-1' }),
    currentDocument: observed({ uuid: 'page-1', documentType: 1 }),
    board: observed({ name: observed('Main, Board'), identity: observed('board-1') }),
    statistics: {
      logicalPins: observed({ count: 3 }),
      explicitNoConnects: unknown('no_connect_coverage_partial'),
    },
    details: { pins: [
      pin('pin-true', observed(true), observed('=U1')),
      pin('pin-false', observed(false), observed('U2')),
      pin('pin-unknown', unknown('api_field_missing'), observed('U3')),
    ] },
  };

  const csv = buildSchematicNcCsv(snapshot, 'captured-at');
  assert.match(csv, /pcb-agent-schematic-explicit-nc\/1,explicit_nc_pin,current_schematic_page,project-1,page-1,1/);
  assert.match(csv, /,captured-at,observed,,3,unknown,no_connect_coverage_partial,UNKNOWN:no_connect_coverage_partial,/);
  assert.match(csv, /Main, Board/);
  assert.match(csv, /pin-true-owner,'=U1,pin-true,3,NC_IN,/);
  assert.doesNotMatch(csv, /pin-false|pin-unknown|U2|U3/);

  const pcbCsv = buildSchematicNcCsv({ ...snapshot,
    currentDocument: observed({ uuid: 'pcb-1', documentType: 3 }) }, 'captured-at');
  assert.match(pcbCsv, /,summary,unknown_or_non_schematic_document,project-1,pcb-1,3/);
  assert.doesNotMatch(pcbCsv, /pin-true/);
});
