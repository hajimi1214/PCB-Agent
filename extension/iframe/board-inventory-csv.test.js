import test from 'node:test';
import assert from 'node:assert/strict';
import { buildBoardInventoryCsv } from './board-inventory-csv.js';

const observed = value => ({ status: 'observed', value });
const unknown = reason => ({ status: 'unknown', value: null, reason });

test('Board inventory CSV exports captured relations and escapes formula-like values', () => {
  const csv = buildBoardInventoryCsv({
    project: observed({ uuid: 'project-1' }),
    currentDocument: observed({ uuid: 'schematic-1', documentType: 1 }),
    details: { boardInventory: observed([{
      ordinal: 1,
      name: observed('=unsafe'),
      parentProjectUuid: observed('project-1'),
      schematicUuid: observed('schematic-1'),
      schematicPageCount: observed(2),
      schematicPageUuids: observed(['page-1', 'page-2']),
      schematicPageNames: observed([observed('主控'), unknown('schematic_page_name_not_observed')]),
      pcbUuid: unknown('board_pcb_identity_not_observed'),
      current: observed(true),
    }]) },
  }, '2026-12-11T10:00:00.000Z');

  assert.ok(csv.startsWith('\uFEFF'));
  const [header, row] = csv.slice(1).trimEnd().split('\r\n');
  assert.match(header, /board_rows_captured,scope,board_ordinal,board_name_status,board_name_reason,board_name/);
  assert.match(row, /pcb-agent-board-inventory\/2,board,project-1,schematic-1,1,2026-12-11T10:00:00\.000Z,observed,,1,/);
  assert.ok(row.includes("observed,,'=unsafe"), 'Formula-like Board names are escaped.');
  assert.ok(row.includes('unknown,board_pcb_identity_not_observed,UNKNOWN:board_pcb_identity_not_observed'));
  assert.ok(row.includes('observed,,"[""page-1"",""page-2""]"'));
  assert.ok(row.includes('observed,,"[{""status"":""observed"",""value"":""主控""},{""status"":""unknown"",""value"":null,""reason"":""schematic_page_name_not_observed""}]"'));
  assert.ok(row.includes('observed,,true'));
  assert.ok(row.includes('board_relationship_metadata_only;other_board_objects_not_captured'));
});

test('unavailable Board inventory exports a summary row with unknown metadata', () => {
  const csv = buildBoardInventoryCsv({
    project: unknown('project_identity_not_observed'),
    currentDocument: unknown('focus_unavailable'),
    details: { boardInventory: unknown('board_inventory_invalid') },
  }, null);

  const [header, row] = csv.slice(1).trimEnd().split('\r\n');
  assert.equal(header.split(',').length, row.split(',').length);
  assert.match(row, /pcb-agent-board-inventory\/2,summary,UNKNOWN:project_identity_not_observed,UNKNOWN:focus_unavailable,UNKNOWN:focus_unavailable,UNKNOWN:capture_time_unavailable,unknown,board_inventory_invalid,0,/);
  assert.ok(row.includes('UNKNOWN:board_inventory_invalid'));
  assert.ok(row.includes('other_board_objects_not_captured'));
});
