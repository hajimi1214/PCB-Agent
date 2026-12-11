const SCENARIOS = ['original', 'economic', 'stable_supply'];
const COLUMNS = [
  'schema_id', 'row_type', 'scenario', 'order_quantity', 'reference', 'original_part_number',
  'selected_part_number', 'brand', 'package', 'quantity', 'stock_quantity', 'lead_time_days',
  'manufacturing_difficulty', 'price_status', 'currency', 'unit_price',
  'price_source', 'price_updated_at', 'price_break_quantity', 'line_total',
  'scenario_total_status', 'scenario_total_currency', 'scenario_total', 'replacement_count',
  'requires_user_confirmation', 'reason',
  'budget_currency', 'budget_amount', 'budget_status', 'budget_reason',
];

function csvCell(value) {
  const formulaLikeText = typeof value === 'string';
  let text = value === null || value === undefined ? '' : String(value);
  if (formulaLikeText && /^[\t\r ]*[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function row(values) {
  return values.map(csvCell).join(',');
}

/** Export cost evidence and recommendations without claiming unknown prices are zero. */
export function buildBomCostCsv(result) {
  const rows = [row(COLUMNS)];
  const budget = result?.budget_assessment;
  for (const scenarioName of SCENARIOS) {
    const scenario = result?.[scenarioName];
    const total = scenario?.total_cost || {};
    const assessment = budget?.scenarios?.[scenarioName];
    rows.push(row([
      'pcb-agent-bom-cost/4', 'scenario', scenarioName, result?.order_quantity,
      null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null,
      total.status || 'unknown', total.currency, total.total, scenario?.replacement_count,
      scenario?.requires_user_confirmation, total.reason,
      budget?.currency, budget?.amount, assessment?.status, assessment?.reason,
    ]));
    for (const item of Array.isArray(scenario?.items) ? scenario.items : []) {
      const cost = item?.cost || {};
      rows.push(row([
        'pcb-agent-bom-cost/4', 'item', scenarioName, result?.order_quantity,
        item?.reference, item?.original_part_number, item?.selected_part_number, item?.brand, item?.package,
        item?.quantity,
        item?.stock_quantity ?? 'UNKNOWN:not_provided',
        item?.lead_time_days ?? 'UNKNOWN:not_provided',
        item?.manufacturing_difficulty ?? 'UNKNOWN:not_provided',
        cost.status || 'unknown', cost.currency, cost.unit_price, cost.source,
        cost.updated_at, cost.price_break_quantity, cost.total, null, null, null, null,
        item?.requires_user_confirmation, item?.reason,
        null, null, null, null,
      ]));
    }
  }
  return `\uFEFF${rows.join('\r\n')}\r\n`;
}
