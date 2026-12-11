const COLUMNS = [
  'schema_id', 'row_type', 'order_quantity', 'currency', 'budget_status', 'budget_currency', 'budget_amount',
  'preferred_brands_json', 'line_index', 'reference', 'original_part_number', 'quantity_per_board', 'line_package',
  'candidate_index', 'part_number', 'brand', 'candidate_package', 'electrical_compatible',
  'package_compatible', 'temperature_ok', 'power_ok', 'manufacturing_ok', 'price_status', 'price_currency',
  'price_quantity', 'price_unit_price', 'price_source', 'price_updated_at', 'price_reason', 'price_tiers_json',
  'stock_quantity', 'lead_time_days', 'manufacturing_difficulty',
];

const UNKNOWN = reason => `UNKNOWN:${reason}`;

function csvCell(value) {
  const formulaLikeText = typeof value === 'string';
  let text = value === null || value === undefined ? '' : String(value);
  if (formulaLikeText && /^[\t\r ]*[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function row(values) {
  return values.map(csvCell).join(',');
}

function textValue(value, reason) {
  return typeof value === 'string' && value.length > 0 ? value : UNKNOWN(reason);
}

function scalarValue(value, reason) {
  return value === null || value === undefined ? UNKNOWN(reason) : value;
}

function hardFact(value) {
  return typeof value === 'boolean' ? value : UNKNOWN(value === null || value === undefined
    ? 'not_provided' : 'invalid_boolean_fact');
}

function jsonValue(value, reason) {
  try {
    const serialized = JSON.stringify(value);
    return typeof serialized === 'string' ? serialized : UNKNOWN(reason);
  } catch {
    return UNKNOWN(reason);
  }
}

/** Export an editable BOM cost draft without converting missing facts to zero or compatibility. */
export function buildBomCostInputCsv(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || !Array.isArray(input.lines)) {
    throw new TypeError('invalid_bom_cost_draft');
  }

  const budget = input.budget && typeof input.budget === 'object' && !Array.isArray(input.budget)
    ? input.budget : null;
  const common = [
    'pcb-agent-bom-cost-input/1', null,
    scalarValue(input.order_quantity, 'order_quantity_not_provided'),
    textValue(input.currency, 'currency_not_provided'),
    budget ? 'provided' : 'not_provided',
    textValue(budget?.currency, 'budget_currency_not_provided'),
    textValue(budget?.amount, 'budget_amount_not_provided'),
    Array.isArray(input.preferred_brands) ? jsonValue(input.preferred_brands, 'preferred_brands_not_serializable')
      : UNKNOWN('preferred_brands_not_provided'),
  ];
  const rows = [row(COLUMNS)];

  for (const [lineIndex, line] of input.lines.entries()) {
    const base = [
      ...common.slice(0, 1), null, ...common.slice(2), lineIndex,
      textValue(line?.reference, 'reference_not_provided'),
      textValue(line?.original_part_number, 'original_part_number_not_provided'),
      scalarValue(line?.quantity_per_board, 'quantity_per_board_not_provided'),
      textValue(line?.package, 'line_package_not_provided'),
    ];
    const candidates = Array.isArray(line?.candidates) ? line.candidates : [];
    if (candidates.length === 0) {
      rows.push(row([
        ...base.slice(0, 1), 'line', ...base.slice(2), null,
        ...Array(19).fill(UNKNOWN('candidate_not_provided')),
      ]));
      continue;
    }

    for (const [candidateIndex, candidate] of candidates.entries()) {
      const price = candidate?.price && typeof candidate.price === 'object' && !Array.isArray(candidate.price)
        ? candidate.price : null;
      const tiers = Array.isArray(candidate?.price_tiers)
        ? jsonValue(candidate.price_tiers, 'price_tiers_not_serializable')
        : UNKNOWN('price_tiers_not_provided');
      rows.push(row([
        ...base.slice(0, 1), 'candidate', ...base.slice(2), candidateIndex,
        textValue(candidate?.part_number, 'candidate_part_number_not_provided'),
        textValue(candidate?.brand, 'candidate_brand_not_provided'),
        textValue(candidate?.package, 'candidate_package_not_provided'),
        hardFact(candidate?.electrical_compatible), hardFact(candidate?.package_compatible),
        hardFact(candidate?.temperature_ok), hardFact(candidate?.power_ok), hardFact(candidate?.manufacturing_ok),
        textValue(price?.status, 'price_status_not_provided'),
        textValue(price?.currency, 'price_currency_not_provided'),
        scalarValue(price?.quantity, 'price_quantity_not_provided'),
        textValue(price?.unit_price, 'price_unit_price_not_provided'),
        textValue(price?.source, 'price_source_not_provided'),
        textValue(price?.updated_at, 'price_updated_at_not_provided'),
        textValue(price?.reason, 'price_reason_not_provided'), tiers,
        scalarValue(candidate?.stock_quantity, 'stock_quantity_not_provided'),
        scalarValue(candidate?.lead_time_days, 'lead_time_days_not_provided'),
        scalarValue(candidate?.manufacturing_difficulty, 'manufacturing_difficulty_not_provided'),
      ]));
    }
  }

  return `\uFEFF${rows.join('\r\n')}\r\n`;
}
