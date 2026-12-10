const COMPONENT_FIELDS = [
  ['designator', value => typeof value === 'string'],
  ['x', Number.isFinite],
  ['y', Number.isFinite],
  ['rotation', Number.isFinite],
  ['layer', Number.isFinite],
  ['mirror', value => typeof value === 'boolean'],
  ['primitiveLock', value => typeof value === 'boolean'],
];

function observedIdentity(snapshot) {
  const project = snapshot?.project;
  const document = snapshot?.currentDocument;
  if (project?.status !== 'observed' || document?.status !== 'observed') return null;
  const projectUuid = project.value?.uuid;
  const documentUuid = document.value?.uuid;
  const documentType = document.value?.documentType;
  if (typeof projectUuid !== 'string' || !projectUuid || typeof documentUuid !== 'string' || !documentUuid ||
    documentType !== 3) return null;
  return { projectUuid, documentUuid };
}

function componentId(row) {
  const fact = row?.primitiveId;
  return fact?.status === 'observed' && typeof fact.value === 'string' && fact.value.length > 0
    ? fact.value : null;
}

function fieldValue(row, field, isValid) {
  const fact = row?.[field];
  return fact?.status === 'observed' && isValid(fact.value)
    ? { available: true, value: fact.value }
    : { available: false };
}

function indexRows(rows) {
  const counts = new Map();
  for (const row of rows) {
    const id = componentId(row);
    if (id !== null) counts.set(id, (counts.get(id) || 0) + 1);
  }
  const unique = new Map();
  let ambiguousCount = 0;
  for (const row of rows) {
    const id = componentId(row);
    if (id === null || counts.get(id) !== 1) {
      ambiguousCount += 1;
      continue;
    }
    unique.set(id, row);
  }
  return { unique, counts, ambiguousCount };
}

function displayDesignator(row) {
  const value = fieldValue(row, 'designator', candidate => typeof candidate === 'string');
  return value.available ? value.value : null;
}

function unavailable(reason) {
  return {
    status: 'unavailable', reason, rows: [], matchedCount: 0, unchangedCount: 0,
    ambiguousCount: 0, unknownFieldCount: 0,
  };
}

/** Compare two observed captures of the same PCB using unique native component IDs only. */
export function comparePcbComponentSnapshots(before, after) {
  if (before?.status !== 'observed') return unavailable('missing_baseline');
  if (after?.status !== 'observed') return unavailable('components_unavailable');
  const beforeIdentity = observedIdentity(before);
  const afterIdentity = observedIdentity(after);
  if (!beforeIdentity || !afterIdentity || beforeIdentity.projectUuid !== afterIdentity.projectUuid ||
    beforeIdentity.documentUuid !== afterIdentity.documentUuid) return unavailable('target_mismatch');
  const beforeRows = before.details?.components;
  const afterRows = after.details?.components;
  if (!Array.isArray(beforeRows) || !Array.isArray(afterRows)) return unavailable('components_unavailable');

  const previous = indexRows(beforeRows);
  const current = indexRows(afterRows);
  const ids = new Set([...previous.unique.keys(), ...current.unique.keys()]);
  const rows = [];
  let matchedCount = 0;
  let unchangedCount = 0;
  let unknownFieldCount = 0;

  for (const id of ids) {
    const oldRow = previous.unique.get(id);
    const newRow = current.unique.get(id);
    // An ID duplicated in either capture cannot safely be classified as present or absent.
    if (previous.counts.get(id) > 1 || current.counts.get(id) > 1) continue;
    if (!oldRow || !newRow) {
      const row = oldRow || newRow;
      rows.push({
        kind: oldRow ? 'removed' : 'added', primitiveId: id,
        designator: displayDesignator(row), changes: [], skippedFields: [],
      });
      continue;
    }

    matchedCount += 1;
    const changes = [];
    const skippedFields = [];
    for (const [field, isValid] of COMPONENT_FIELDS) {
      const oldValue = fieldValue(oldRow, field, isValid);
      const newValue = fieldValue(newRow, field, isValid);
      if (!oldValue.available || !newValue.available) {
        skippedFields.push(field);
        unknownFieldCount += 1;
      } else if (!Object.is(oldValue.value, newValue.value)) {
        changes.push({ field, before: oldValue.value, after: newValue.value });
      }
    }
    if (changes.length) {
      rows.push({ kind: 'changed', primitiveId: id, designator: displayDesignator(newRow), changes, skippedFields });
    } else if (skippedFields.length === 0) unchangedCount += 1;
  }

  return {
    status: 'compared', reason: null, rows, matchedCount, unchangedCount,
    ambiguousCount: previous.ambiguousCount + current.ambiguousCount, unknownFieldCount,
  };
}
