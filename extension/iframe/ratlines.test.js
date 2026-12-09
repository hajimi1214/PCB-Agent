import assert from 'node:assert/strict';
import test from 'node:test';
import { readPcbRatlines } from './ratlines.js';

function ratline(id, overrides = {}) {
  return {
    primitiveId: id,
    net: 'GND',
    startId: `start-${id}`,
    endId: `end-${id}`,
    start: { x: 10, y: 20 },
    end: { x: 30, y: 40 },
    length: 28.28,
    locked: false,
    ...overrides,
  };
}

test('reads ratlines across native pages and preserves a confirmed API total', async () => {
  const calls = [];
  const api = { pcb_Document: { async getRatlines(options) {
    calls.push(options);
    return options.cursor === undefined
      ? { items: [ratline('r1')], hasMore: true, nextCursor: 'next', total: 2 }
      : { items: [ratline('r2')], hasMore: false, total: 2 };
  } } };

  const result = await readPcbRatlines(api);
  assert.deepEqual(calls, [{ limit: 200 }, { limit: 200, cursor: 'next' }]);
  assert.deepEqual(result, {
    status: 'observed', reason: null, total: 2, reportedTotal: 2,
    rows: [ratline('r1'), ratline('r2')], complete: true, truncated: false,
  });
});

test('reports a bounded partial read as truncated without calling it complete', async () => {
  let page = 0;
  const result = await readPcbRatlines({ pcb_Document: { async getRatlines(options) {
    page += 1;
    assert.equal(options.limit, 200);
    return {
      items: [ratline(`r${page}`)], hasMore: true, nextCursor: `cursor-${page}`,
    };
  } } });

  assert.equal(page, 5);
  assert.equal(result.status, 'observed');
  assert.equal(result.total, 5);
  assert.equal(result.reportedTotal, null);
  assert.equal(result.rows.length, 5);
  assert.equal(result.complete, false);
  assert.equal(result.truncated, true);
  assert.equal(result.reason, 'ratline_page_limit_reached');
});

test('unknowns a cursor loop or failed later page without exposing partial rows', async () => {
  const repeatedCursor = await readPcbRatlines({ pcb_Document: { async getRatlines(options) {
    return options.cursor === undefined
      ? { items: [ratline('r1')], hasMore: true, nextCursor: 'same' }
      : { items: [ratline('r2')], hasMore: true, nextCursor: 'same' };
  } } });
  assert.equal(repeatedCursor.status, 'unknown');
  assert.equal(repeatedCursor.reason, 'ratline_cursor_repeated');
  assert.deepEqual(repeatedCursor.rows, []);

  let calls = 0;
  const failedPage = await readPcbRatlines({ pcb_Document: { async getRatlines() {
    calls += 1;
    if (calls === 1) return { items: [ratline('r1')], hasMore: true, nextCursor: 'next' };
    throw new Error('private EDA response');
  } } });
  assert.equal(failedPage.status, 'unknown');
  assert.equal(failedPage.reason, 'ratline_read_failed');
  assert.deepEqual(failedPage.rows, []);
  assert.doesNotMatch(JSON.stringify(failedPage), /private EDA response/);
});

test('rejects duplicate IDs, invalid geometry, negative lengths, and malformed page contracts', async () => {
  const invalidRows = [
    [ratline('same'), ratline('same')],
    [ratline('bad-coordinate', { start: { x: Infinity, y: 1 } })],
    [ratline('negative-length', { length: -1 })],
  ];
  for (const items of invalidRows) {
    const result = await readPcbRatlines({ pcb_Document: { getRatlines: async () => ({ items, hasMore: false }) } });
    assert.equal(result.status, 'unknown');
    assert.equal(result.rows.length, 0);
  }

  const malformed = await readPcbRatlines({ pcb_Document: { getRatlines: async () => ({ items: [], hasMore: true }) } });
  assert.equal(malformed.status, 'unknown');
  assert.equal(malformed.reason, 'ratline_page_invalid');
});

test('missing API remains unknown rather than appearing as an empty ratline set', async () => {
  const result = await readPcbRatlines({});
  assert.deepEqual(result, {
    status: 'unknown', reason: 'api_missing:pcb_Document.getRatlines', total: null,
    reportedTotal: null, rows: [], complete: false, truncated: false,
  });
});
