const PAGE_SIZE = 200;
const MAX_PAGES = 5;
const MAX_RATLINES = 1000;

function unknown(reason) {
  return {
    status: 'unknown',
    reason,
    total: null,
    reportedTotal: null,
    rows: [],
    complete: false,
    truncated: false,
  };
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validText(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 1024;
}

function validCount(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function normalizeRatline(value) {
  if (!isRecord(value) || !validText(value.primitiveId) || !validText(value.net) ||
    !validText(value.startId) || !validText(value.endId) || typeof value.locked !== 'boolean' ||
    !isRecord(value.start) || !Number.isFinite(value.start.x) || !Number.isFinite(value.start.y) ||
    !isRecord(value.end) || !Number.isFinite(value.end.x) || !Number.isFinite(value.end.y) ||
    !Number.isFinite(value.length) || value.length < 0) return null;

  return {
    primitiveId: value.primitiveId,
    net: value.net,
    startId: value.startId,
    endId: value.endId,
    start: { x: value.start.x, y: value.start.y },
    end: { x: value.end.x, y: value.end.y },
    length: value.length,
    locked: value.locked,
  };
}

function pageShape(value) {
  return isRecord(value) && Array.isArray(value.items) && value.items.length <= PAGE_SIZE &&
    typeof value.hasMore === 'boolean' &&
    (value.total === undefined || validCount(value.total)) &&
    (value.nextCursor === undefined || validText(value.nextCursor)) &&
    (!value.hasMore || value.nextCursor !== undefined);
}

/** Read bounded native ratlines only when the caller explicitly requests it. */
export async function readPcbRatlines(api) {
  if (typeof api?.pcb_Document?.getRatlines !== 'function') return unknown('api_missing:pcb_Document.getRatlines');

  const rows = [];
  const seenIds = new Set();
  const seenCursors = new Set();
  let cursor;
  let reportedTotal = null;
  let hasMore = false;
  let pageCount = 0;

  try {
    while (pageCount < MAX_PAGES && rows.length < MAX_RATLINES) {
      const options = { limit: PAGE_SIZE, ...(cursor === undefined ? {} : { cursor }) };
      const page = await api.pcb_Document.getRatlines(options);
      if (!pageShape(page)) return unknown('ratline_page_invalid');

      if (page.total !== undefined) {
        if (reportedTotal !== null && reportedTotal !== page.total) return unknown('ratline_total_changed_between_pages');
        reportedTotal = page.total;
      }
      const normalizedRows = [];
      for (const item of page.items) {
        const row = normalizeRatline(item);
        if (!row || seenIds.has(row.primitiveId)) return unknown('ratline_item_invalid_or_duplicated');
        seenIds.add(row.primitiveId);
        normalizedRows.push(row);
      }
      if (rows.length + normalizedRows.length > MAX_RATLINES) return unknown('ratline_result_exceeds_bound');
      rows.push(...normalizedRows);
      pageCount += 1;
      hasMore = page.hasMore;

      if (reportedTotal !== null && reportedTotal < rows.length) return unknown('ratline_total_below_observed_count');
      if (!hasMore) {
        if (reportedTotal !== null && reportedTotal !== rows.length) return unknown('ratline_total_inconsistent');
        return {
          status: 'observed',
          reason: null,
          total: reportedTotal ?? rows.length,
          reportedTotal,
          rows,
          complete: true,
          truncated: false,
        };
      }

      cursor = page.nextCursor;
      if (seenCursors.has(cursor)) return unknown('ratline_cursor_repeated');
      seenCursors.add(cursor);
    }

    if (reportedTotal !== null && reportedTotal < rows.length) return unknown('ratline_total_below_observed_count');
    return {
      status: 'observed',
      reason: hasMore ? rows.length >= MAX_RATLINES ? 'ratline_row_limit_reached' : 'ratline_page_limit_reached' : null,
      total: reportedTotal ?? rows.length,
      reportedTotal,
      rows,
      complete: !hasMore,
      truncated: hasMore,
    };
  } catch {
    return unknown('ratline_read_failed');
  }
}
