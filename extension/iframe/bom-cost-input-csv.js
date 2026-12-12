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
  else if (formulaLikeText && text.startsWith("'")) text = `'${text}`;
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

function parseCsvRows(text) {
  if (typeof text !== 'string' || text.length > 4 * 1024 * 1024) throw new TypeError('invalid_bom_cost_csv');
  const source = text.replace(/^\uFEFF/, '');
  const rows = [];
  let rowValues = [];
  let cell = '';
  let quoted = false;
  let quoteClosed = false;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (quoted) {
      if (character === '"' && source[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (character === '"') {
        quoted = false;
        quoteClosed = true;
      } else cell += character;
      continue;
    }
    if (character === '"') {
      if (cell !== '' || quoteClosed) throw new TypeError('invalid_bom_cost_csv_quote');
      quoted = true;
    } else if (character === ',') {
      rowValues.push(cell);
      cell = '';
      quoteClosed = false;
    } else if (character === '\n' || (character === '\r' && source[index + 1] === '\n')) {
      if (character === '\r') index += 1;
      rowValues.push(cell);
      if (rowValues.length !== COLUMNS.length) throw new TypeError('invalid_bom_cost_csv_column_count');
      rows.push(rowValues);
      if (rows.length > 100_001) throw new TypeError('invalid_bom_cost_csv_row_count');
      rowValues = [];
      cell = '';
      quoteClosed = false;
    } else {
      if (character === '\r' || quoteClosed) throw new TypeError('invalid_bom_cost_csv_delimiter');
      cell += character;
    }
  }
  if (quoted) throw new TypeError('invalid_bom_cost_csv_quote');
  if (cell !== '' || rowValues.length > 0 || quoteClosed) {
    rowValues.push(cell);
    if (rowValues.length !== COLUMNS.length) throw new TypeError('invalid_bom_cost_csv_column_count');
    rows.push(rowValues);
  }
  if (rows.length < 2 || rows.length > 100_001 || rows[0].some((column, index) => column !== COLUMNS[index])) {
    throw new TypeError('invalid_bom_cost_csv_header_or_rows');
  }
  return rows.slice(1).map(values => values.map(value => {
    if (value.startsWith("''")) return value.slice(1);
    return value.startsWith("'") && /^[\t\r ]*[=+\-@]/.test(value.slice(1)) ? value.slice(1) : value;
  }));
}

const unknownCell = value => value === '' || value.startsWith('UNKNOWN:');

function csvText(value) {
  return unknownCell(value) ? null : value;
}

function csvInteger(value, { minimum = 0, optional = true } = {}) {
  if (unknownCell(value)) {
    if (optional) return null;
    throw new TypeError('required_bom_cost_csv_integer_unknown');
  }
  if (!/^(0|[1-9][0-9]*)$/.test(value)) throw new TypeError('invalid_bom_cost_csv_integer');
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < minimum || number > 2_000_000_000) {
    throw new TypeError('invalid_bom_cost_csv_integer');
  }
  return number;
}

function csvBoolean(value) {
  if (unknownCell(value)) return null;
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new TypeError('invalid_bom_cost_csv_boolean');
}

function csvPrice(fields) {
  const [statusCell, currencyCell, quantityCell, unitPriceCell, sourceCell, updatedCell, reasonCell] = fields;
  const status = csvText(statusCell) || 'unknown';
  if (!['observed', 'estimated', 'unknown'].includes(status)) throw new TypeError('invalid_bom_cost_csv_price_status');
  const price = { status };
  const currency = csvText(currencyCell);
  const quantity = csvInteger(quantityCell);
  const unitPrice = csvText(unitPriceCell);
  const source = csvText(sourceCell);
  const updatedAt = csvText(updatedCell);
  const reason = csvText(reasonCell);
  if (currency !== null) price.currency = currency;
  if (quantity !== null) price.quantity = quantity;
  if (unitPrice !== null) {
    if (!/^(0|[1-9][0-9]{0,17})(\.[0-9]{1,8})?$/.test(unitPrice)) throw new TypeError('invalid_bom_cost_csv_unit_price');
    price.unit_price = unitPrice;
  }
  if (source !== null) price.source = source;
  if (updatedAt !== null) price.updated_at = updatedAt;
  if (reason !== null) price.reason = reason;
  if (status === 'unknown' && Object.hasOwn(price, 'unit_price')) throw new TypeError('unknown_bom_cost_csv_price_has_value');
  if (status !== 'unknown' && (!price.currency || !Number.isSafeInteger(price.quantity) || price.quantity < 1 || price.unit_price === undefined ||
      !price.source || !price.updated_at)) throw new TypeError('incomplete_bom_cost_csv_price');
  if ((price.currency && !/^[A-Z]{3}$/.test(price.currency)) ||
      (price.source && price.source.length > 512) || (price.updated_at && price.updated_at.length > 64) ||
      (price.reason && price.reason.length > 128)) throw new TypeError('invalid_bom_cost_csv_price');
  return price;
}

function parsePriceTiersCell(value) {
  if (unknownCell(value)) return null;
  let tiers;
  try { tiers = JSON.parse(value); }
  catch { throw new TypeError('invalid_bom_cost_csv_price_tiers'); }
  if (!Array.isArray(tiers) || tiers.length > 100) throw new TypeError('invalid_bom_cost_csv_price_tiers');
  return tiers.map(tier => {
    if (!tier || typeof tier !== 'object' || Array.isArray(tier) ||
        Object.keys(tier).some(key => !['status', 'currency', 'quantity', 'unit_price', 'source', 'updated_at', 'reason'].includes(key)) ||
        !['observed', 'estimated', 'unknown'].includes(tier.status)) {
      throw new TypeError('invalid_bom_cost_csv_price_tiers');
    }
    const fields = ['status', 'currency', 'quantity', 'unit_price', 'source', 'updated_at', 'reason'].map(key => {
      const field = tier[key];
      if (field === null || field === undefined) return `UNKNOWN:${key}_not_provided`;
      if (key === 'quantity' ? !Number.isSafeInteger(field) : typeof field !== 'string') {
        throw new TypeError('invalid_bom_cost_csv_price_tier_field');
      }
      return String(field);
    });
    try { return csvPrice(fields); }
    catch { throw new TypeError('invalid_bom_cost_csv_price_tiers'); }
  });
}

/** Import only this module's bounded BOM cost CSV schema; unknown facts stay non-approving. */
export function parseBomCostInputCsv(text) {
  const rows = parseCsvRows(text);
  const globalFields = rows[0].slice(2, 8);
  if (rows.some(row => row[0] !== 'pcb-agent-bom-cost-input/1' || row.slice(2, 8).some((value, index) => value !== globalFields[index]))) {
    throw new TypeError('invalid_bom_cost_csv_schema_or_common_fields');
  }
  const orderQuantity = csvInteger(globalFields[0], { minimum: 1, optional: false });
  const currency = csvText(globalFields[1]);
  if (orderQuantity > 1_000_000) throw new TypeError('invalid_bom_cost_csv_order_quantity');
  if (currency !== null && !/^[A-Z]{3}$/.test(currency)) throw new TypeError('invalid_bom_cost_csv_currency');
  const budgetStatus = globalFields[2];
  const budgetCurrency = csvText(globalFields[3]);
  const budgetAmount = csvText(globalFields[4]);
  if (!['provided', 'not_provided'].includes(budgetStatus)) throw new TypeError('invalid_bom_cost_csv_budget_status');
  let budget;
  if (budgetStatus === 'provided') {
    if (budgetCurrency === null || budgetAmount === null || !/^[A-Z]{3}$/.test(budgetCurrency) || !/^(0|[1-9][0-9]{0,17})(\.[0-9]{1,8})?$/.test(budgetAmount)) {
      throw new TypeError('invalid_bom_cost_csv_budget');
    }
    budget = { currency: budgetCurrency, amount: budgetAmount };
  } else if (budgetCurrency !== null || budgetAmount !== null) {
    throw new TypeError('inconsistent_bom_cost_csv_budget');
  }
  const brandsCell = csvText(globalFields[5]);
  let preferredBrands;
  if (brandsCell !== null) {
    try { preferredBrands = JSON.parse(brandsCell); }
    catch { throw new TypeError('invalid_bom_cost_csv_preferred_brands'); }
    if (!Array.isArray(preferredBrands) || preferredBrands.length > 32 ||
      preferredBrands.some(brand => typeof brand !== 'string' || !brand.trim() || brand.length > 128) ||
      new Set(preferredBrands.map(brand => brand.trim().toLowerCase())).size !== preferredBrands.length) {
      throw new TypeError('invalid_bom_cost_csv_preferred_brands');
    }
  }

  const lines = new Map();
  for (const row of rows) {
    const lineIndex = csvInteger(row[8], { minimum: 0, optional: false });
    let line = lines.get(lineIndex);
    if (!line && lines.size >= 1_000) throw new TypeError('invalid_bom_cost_csv_line_count');
    const lineFields = row.slice(9, 13);
    if (!line) {
      line = { fields: lineFields, candidates: new Map(), hasEmptyLine: false };
      lines.set(lineIndex, line);
    } else if (line.fields.some((value, index) => value !== lineFields[index])) {
      throw new TypeError('inconsistent_bom_cost_csv_line');
    }
    if (row[1] === 'line') {
      if (row[13] !== '' || line.hasEmptyLine || line.candidates.size > 0 ||
        row.slice(14).some(value => value !== 'UNKNOWN:candidate_not_provided')) {
        throw new TypeError('invalid_bom_cost_csv_empty_line');
      }
      line.hasEmptyLine = true;
      continue;
    }
    if (row[1] !== 'candidate' || line.hasEmptyLine) throw new TypeError('invalid_bom_cost_csv_row_type');
    const candidateIndex = csvInteger(row[13], { minimum: 0, optional: false });
    if (line.candidates.size >= 100) throw new TypeError('invalid_bom_cost_csv_candidate_count');
    if (line.candidates.has(candidateIndex)) throw new TypeError('duplicate_bom_cost_csv_candidate_index');
    const priceTiers = parsePriceTiersCell(row[29]);
    const candidate = {
      part_number: csvText(row[14]),
      brand: csvText(row[15]),
      package: csvText(row[16]),
      electrical_compatible: csvBoolean(row[17]),
      package_compatible: csvBoolean(row[18]),
      temperature_ok: csvBoolean(row[19]),
      power_ok: csvBoolean(row[20]),
      manufacturing_ok: csvBoolean(row[21]),
      price: csvPrice(row.slice(22, 29)),
      stock_quantity: csvInteger(row[30]),
      lead_time_days: csvInteger(row[31]),
      manufacturing_difficulty: csvInteger(row[32]),
    };
    if (priceTiers !== null) candidate.price_tiers = priceTiers;
    line.candidates.set(candidateIndex, candidate);
  }

  const orderedLineIndexes = [...lines.keys()].sort((a, b) => a - b);
  if (orderedLineIndexes.some((value, index) => value !== index)) {
    throw new TypeError('invalid_bom_cost_csv_line_index');
  }
  const result = {
    order_quantity: orderQuantity,
    lines: orderedLineIndexes.map(index => {
      const line = lines.get(index);
      const candidateIndexes = [...line.candidates.keys()].sort((a, b) => a - b);
      if ((candidateIndexes.length === 0) !== line.hasEmptyLine ||
        candidateIndexes.some((value, position) => value !== position)) {
        throw new TypeError('invalid_bom_cost_csv_candidate_index');
      }
      const [reference, originalPartNumber, quantityPerBoard, packageName] = line.fields;
      const parsedReference = csvText(reference);
      const parsedOriginalPartNumber = csvText(originalPartNumber);
      if (!parsedReference || parsedReference.length > 128 || !parsedOriginalPartNumber || parsedOriginalPartNumber.length > 256) {
        throw new TypeError('invalid_bom_cost_csv_line_identity');
      }
      const parsedQuantityPerBoard = csvInteger(quantityPerBoard, { minimum: 1, optional: false });
      if (csvText(packageName)?.length > 256) throw new TypeError('invalid_bom_cost_csv_line_package');
      return {
        reference: parsedReference,
        original_part_number: parsedOriginalPartNumber,
        quantity_per_board: parsedQuantityPerBoard,
        package: csvText(packageName),
        candidates: candidateIndexes.map(candidateIndex => {
          const candidate = line.candidates.get(candidateIndex);
          if (!candidate.part_number || candidate.part_number.length > 256 || candidate.brand?.length > 128 ||
              candidate.package?.length > 256) throw new TypeError('invalid_bom_cost_csv_candidate');
          return candidate;
        }),
      };
    }),
  };
  if (currency !== null) result.currency = currency;
  if (budget !== undefined) result.budget = budget;
  if (preferredBrands !== undefined) result.preferred_brands = preferredBrands;
  return result;
}
