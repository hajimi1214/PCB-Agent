import assert from 'node:assert/strict';
import test from 'node:test';
import { buildBomCostInputCsv } from './bom-cost-input-csv.js';

function parseCsv(csv) {
  const text = csv.replace(/^\uFEFF/, '').replace(/\r\n$/, '');
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (quoted) {
      if (character === '"' && text[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (character === '"') quoted = false;
      else cell += character;
    } else if (character === '"') quoted = true;
    else if (character === ',') {
      row.push(cell);
      cell = '';
    } else if (character === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else if (character !== '\r') cell += character;
  }
  row.push(cell);
  rows.push(row);
  return rows;
}

function keyed(header, values) {
  return Object.fromEntries(header.map((name, index) => [name, values[index]]));
}

test('BOM cost input CSV preserves candidate facts, quote tiers, and explicit unknowns', () => {
  const priceTiers = [
    { status: 'observed', currency: 'CNY', quantity: 10, unit_price: '0.35', source: '=supplier', updated_at: '2026-12-11' },
    { status: 'observed', currency: 'CNY', quantity: 100, unit_price: '0.22', source: 'quote-2', updated_at: '2026-12-11' },
  ];
  const rows = parseCsv(buildBomCostInputCsv({
    order_quantity: 50,
    currency: 'CNY',
    budget: { currency: 'CNY', amount: '120.00' },
    preferred_brands: ['NXP'],
    lines: [
      { reference: 'U1', original_part_number: 'MCU-1', quantity_per_board: 1, package: 'QFN', candidates: [{
        part_number: 'MCU-2', brand: 'NXP', package: 'QFN', electrical_compatible: true,
        package_compatible: false, temperature_ok: null, power_ok: true, manufacturing_ok: true,
        price: { status: 'observed', currency: 'CNY', quantity: 10, unit_price: '0.35',
          source: '=supplier', updated_at: '2026-12-11' },
        price_tiers: priceTiers, stock_quantity: 500, lead_time_days: null, manufacturing_difficulty: 2,
      }] },
      { reference: 'R1', original_part_number: '10k', quantity_per_board: 2, candidates: [] },
    ],
  }));
  const [header, candidateValues, lineValues] = rows;
  assert.ok(rows.every(values => values.length === header.length));
  const candidate = keyed(header, candidateValues);
  const line = keyed(header, lineValues);

  assert.equal(candidate.schema_id, 'pcb-agent-bom-cost-input/1');
  assert.equal(candidate.row_type, 'candidate');
  assert.equal(candidate.order_quantity, '50');
  assert.equal(candidate.budget_amount, '120.00');
  assert.equal(candidate.preferred_brands_json, '["NXP"]');
  assert.equal(candidate.electrical_compatible, 'true');
  assert.equal(candidate.package_compatible, 'false');
  assert.equal(candidate.temperature_ok, 'UNKNOWN:not_provided');
  assert.equal(candidate.price_source, "'=supplier");
  assert.equal(candidate.price_tiers_json, JSON.stringify(priceTiers));
  assert.equal(candidate.stock_quantity, '500');
  assert.equal(candidate.lead_time_days, 'UNKNOWN:lead_time_days_not_provided');
  assert.equal(candidate.manufacturing_difficulty, '2');

  assert.equal(line.row_type, 'line');
  assert.equal(line.reference, 'R1');
  assert.equal(line.part_number, 'UNKNOWN:candidate_not_provided');
  assert.equal(line.price_status, 'UNKNOWN:candidate_not_provided');
});

test('BOM cost input CSV rejects invalid root shapes', () => {
  assert.throws(() => buildBomCostInputCsv(null), { name: 'TypeError', message: 'invalid_bom_cost_draft' });
  assert.throws(() => buildBomCostInputCsv({ lines: {} }), { name: 'TypeError', message: 'invalid_bom_cost_draft' });
});
