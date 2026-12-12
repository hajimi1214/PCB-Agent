import assert from 'node:assert/strict';
import test from 'node:test';
import { buildBomCostInputCsv, parseBomCostInputCsv } from './bom-cost-input-csv.js';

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

function serializeCsv(rows) {
  return rows.map(values => values.map(value => {
    const text = String(value ?? '');
    return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  }).join(',')).join('\r\n') + '\r\n';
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

test('BOM cost CSV import round-trips sourced facts and keeps unknown values non-approving', () => {
  const priceTiers = [
    { status: 'observed', currency: 'CNY', quantity: 10, unit_price: '0.35', source: '=supplier', updated_at: '2026-12-11' },
    { status: 'observed', currency: 'CNY', quantity: 100, unit_price: '0.22', source: 'quote-2', updated_at: '2026-12-11' },
    { status: 'unknown', currency: null, quantity: null, unit_price: null, source: null, updated_at: null, reason: 'quote_unavailable' },
  ];
  const input = {
    order_quantity: 50,
    currency: 'CNY',
    budget: { currency: 'CNY', amount: '120.00' },
    preferred_brands: ['NXP'],
    lines: [
      { reference: 'U1', original_part_number: 'MCU-1', quantity_per_board: 1, package: 'QFN', candidates: [{
        part_number: 'MCU-2', brand: 'NXP', package: 'QFN', electrical_compatible: true,
        package_compatible: false, temperature_ok: null, power_ok: true, manufacturing_ok: true,
        price: { status: 'observed', currency: 'CNY', quantity: 10, unit_price: '0.35',
          source: "=supplier\nquote's line", updated_at: '2026-12-11', reason: "'literal\nreason's line" },
        price_tiers: priceTiers, stock_quantity: 500, lead_time_days: null, manufacturing_difficulty: 2,
      }] },
      { reference: 'R1', original_part_number: '10k', quantity_per_board: 2, package: '0603', candidates: [] },
    ],
  };

  const imported = parseBomCostInputCsv(buildBomCostInputCsv(input));

  assert.equal(imported.order_quantity, input.order_quantity);
  assert.equal(imported.currency, input.currency);
  assert.deepEqual(imported.budget, input.budget);
  assert.deepEqual(imported.preferred_brands, input.preferred_brands);
  assert.equal(imported.lines.length, 2);
  assert.deepEqual(imported.lines.map(({ reference, original_part_number, quantity_per_board, package: packageName }) =>
    ({ reference, original_part_number, quantity_per_board, package: packageName })), input.lines.map(({
    reference, original_part_number, quantity_per_board, package: packageName,
  }) => ({ reference, original_part_number, quantity_per_board, package: packageName })));
  assert.equal(imported.lines[0].candidates.length, 1);
  assert.deepEqual(imported.lines[0].candidates[0], {
    part_number: 'MCU-2', brand: 'NXP', package: 'QFN', electrical_compatible: true,
    package_compatible: false, temperature_ok: null, power_ok: true, manufacturing_ok: true,
    price: { status: 'observed', currency: 'CNY', quantity: 10, unit_price: '0.35',
      source: "=supplier\nquote's line", updated_at: '2026-12-11', reason: "'literal\nreason's line" },
    price_tiers: [priceTiers[0], priceTiers[1], { status: 'unknown', reason: 'quote_unavailable' }],
    stock_quantity: 500, lead_time_days: null, manufacturing_difficulty: 2,
  });
  assert.deepEqual(imported.lines[1].candidates, []);
  assert.notEqual(imported.lines[0].candidates[0].temperature_ok, true,
    'An UNKNOWN compatibility cell must never become an approval.');
  assert.notEqual(imported.lines[0].candidates[0].lead_time_days, 0,
    'An UNKNOWN supply cell must never become a fabricated zero.');
  const unknownTier = imported.lines[0].candidates[0].price_tiers[2];
  assert.equal(unknownTier.status, 'unknown');
  assert.equal(Object.hasOwn(unknownTier, 'quantity'), false);
  assert.equal(Object.hasOwn(unknownTier, 'unit_price'), false,
    'A null unknown-tier price must not become a fabricated amount.');
});

test('BOM cost CSV import rejects observed prices without quantity and numeric tier unit prices', () => {
  const input = {
    order_quantity: 1,
    currency: 'CNY',
    lines: [{ reference: 'U1', original_part_number: 'MCU-1', quantity_per_board: 1, package: 'QFN', candidates: [{
      part_number: 'MCU-2', price: { status: 'observed', currency: 'CNY', quantity: 1, unit_price: '0.35',
        source: 'quote', updated_at: '2026-12-12' },
      price_tiers: [{ status: 'observed', currency: 'CNY', quantity: 1, unit_price: '0.35',
        source: 'quote', updated_at: '2026-12-12' }],
    }] }],
  };
  const validRows = parseCsv(buildBomCostInputCsv(input));

  const missingObservedQuantity = validRows.map(values => [...values]);
  missingObservedQuantity[1][24] = 'UNKNOWN:price_quantity_not_provided';
  assert.throws(() => parseBomCostInputCsv(serializeCsv(missingObservedQuantity)),
    'An observed price without a procurement quantity is incomplete and must be rejected.');

  const numericTierPrice = validRows.map(values => [...values]);
  numericTierPrice[1][29] = JSON.stringify([{
    status: 'observed', currency: 'CNY', quantity: 1, unit_price: 0.35,
    source: 'quote', updated_at: '2026-12-12',
  }]);
  assert.throws(() => parseBomCostInputCsv(serializeCsv(numericTierPrice)),
    'Price tier unit prices must remain decimal strings, not JSON numbers.');
});

test('BOM cost CSV import rejects malformed, duplicate-index, and inconsistent rows', () => {
  const input = {
    order_quantity: 1,
    currency: 'CNY',
    lines: [{ reference: 'U1', original_part_number: 'MCU-1', quantity_per_board: 1, package: 'QFN', candidates: [
      { part_number: 'MCU-2' }, { part_number: 'MCU-3' },
    ] }],
  };
  const valid = buildBomCostInputCsv(input);
  const rows = parseCsv(valid);

  assert.throws(() => parseBomCostInputCsv(valid.replace('pcb-agent-bom-cost-input/1', 'other-schema/1')));
  assert.throws(() => parseBomCostInputCsv(valid.replace(/\r\n$/, '').replace(/,[^,]*$/, '')),
    'Rows with missing cells must be rejected.');

  const duplicateCandidateIndex = rows.map(values => [...values]);
  duplicateCandidateIndex[2][13] = duplicateCandidateIndex[1][13];
  assert.throws(() => parseBomCostInputCsv(serializeCsv(duplicateCandidateIndex)),
    'Duplicate candidate indexes must not silently overwrite a candidate.');

  const inconsistentCommonFact = rows.map(values => [...values]);
  inconsistentCommonFact[2][2] = '2';
  assert.throws(() => parseBomCostInputCsv(serializeCsv(inconsistentCommonFact)),
    'Rows with conflicting order quantity must be rejected.');
});
