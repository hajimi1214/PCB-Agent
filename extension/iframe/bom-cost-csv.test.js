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
  assert.ok(csv.split('\r\n')[0].endsWith('budget_currency,budget_amount,budget_status,budget_reason'));
  for (const scenarioName of ['original', 'economic', 'stable_supply']) {
    assert.ok(csv.includes(`pcb-agent-bom-cost/2,scenario,${scenarioName},10,`));
    assert.ok(csv.includes(`pcb-agent-bom-cost/2,item,${scenarioName},10,U1,`));
  }
  assert.ok(csv.includes('"\'=HYPERLINK(""https://quote"")"'), 'Spreadsheet formulas are escaped and CSV quotes remain valid.');
  const stableSummary = csv.split('\r\n').find(line => line.includes(',scenario,stable_supply,'));
  const stableFields = stableSummary.split(',');
  assert.equal(stableFields[16], 'unknown');
  assert.equal(stableFields[18], '', 'Unknown totals remain empty instead of becoming zero.');
  assert.deepEqual(stableFields.slice(22), ['', '', '', ''], 'No budget stays empty.');
  assert.ok(csv.endsWith('\r\n'));
});

test('BOM cost CSV exports per-scenario budget assessment without repeating it on item rows', () => {
  const amount = '9007199254740993.000000000000001';
  const csv = buildBomCostCsv({
    order_quantity: 10,
    original: { items: [{ reference: 'U1' }] },
    budget_assessment: {
      currency: 'CNY', amount,
      scenarios: {
        original: { status: 'within_budget', reason: null },
        economic: { status: 'over_budget', reason: null },
        stable_supply: { status: 'unknown', reason: 'currency_mismatch' },
      },
    },
  });
  const lines = csv.split('\r\n').slice(1).filter(Boolean).map(line => line.split(','));
  const summary = name => lines.find(fields => fields[1] === 'scenario' && fields[2] === name);
  assert.deepEqual(summary('original').slice(22), ['CNY', amount, 'within_budget', '']);
  assert.deepEqual(summary('economic').slice(22), ['CNY', amount, 'over_budget', '']);
  assert.deepEqual(summary('stable_supply').slice(22), ['CNY', amount, 'unknown', 'currency_mismatch']);
  assert.deepEqual(lines.find(fields => fields[1] === 'item').slice(22), ['', '', '', '']);
  assert.ok(lines.every(fields => fields.length === 26));
});
