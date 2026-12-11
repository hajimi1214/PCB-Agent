import assert from 'node:assert/strict';
import test from 'node:test';
import { buildBomCostCsv } from './bom-cost-csv.js';

test('BOM cost CSV includes all scenarios, sourced item prices, totals, and spreadsheet formula protection', () => {
  const scenario = (name, selected, status, total, itemTotal, reason) => ({
    name,
    replacement_count: selected === 'MCU-2' ? 1 : 0,
    requires_user_confirmation: selected === 'MCU-2',
    total_cost: { status, currency: 'CNY', total, reason: null },
    items: [{
      reference: 'U1', original_part_number: 'MCU-1', selected_part_number: selected,
      package: 'QFN', quantity: 10, reason,
      requires_user_confirmation: selected === 'MCU-2',
      cost: { status, currency: 'CNY', quantity: 10, unit_price: '1.25', source: '=HYPERLINK("https://quote")',
        updated_at: '2026-12-11', total: itemTotal, price_break_quantity: 10 },
    }],
  });
  const csv = buildBomCostCsv({
    order_quantity: 10,
    original: scenario('original', 'MCU-1', 'observed', '12.50', '12.50', 'current_selection_preserved'),
    economic: scenario('economic', 'MCU-2', 'estimated', '8.00', '8.00', 'lowest_cost_hard_compatible_candidate'),
    stable_supply: scenario('stable_supply', 'MCU-1', 'unknown', null, null, 'supply_facts_incomplete_or_insufficient_kept_original'),
  });

  assert.ok(csv.startsWith('\uFEFFschema_id,row_type,scenario,'));
  for (const scenarioName of ['original', 'economic', 'stable_supply']) {
    assert.ok(csv.includes(`,scenario,${scenarioName},10,`));
    assert.ok(csv.includes(`,item,${scenarioName},10,U1,`));
  }
  assert.ok(csv.includes('"\'=HYPERLINK(""https://quote"")"'), 'Spreadsheet formulas are escaped and CSV quotes remain valid.');
  const stableSummary = csv.split('\r\n').find(line => line.includes(',scenario,stable_supply,'));
  const stableFields = stableSummary.split(',');
  assert.equal(stableFields[16], 'unknown');
  assert.equal(stableFields[18], '', 'Unknown totals remain empty instead of becoming zero.');
  assert.ok(csv.endsWith('\r\n'));
});
