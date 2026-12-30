import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyLocalDesignSource, isFixedSourceFormatError, SOURCE_FORMAT_ERROR_SCHEMA } from './import-source.js';

test('accepts only the local epro2 archive input', () => {
  assert.deepEqual(classifyLocalDesignSource('C:/input/board.epro2'),
    { status: 'supported', format: 'epro2', code: null, reason: null });
});

test('classifies known migration inputs without reading them', () => {
  assert.equal(classifyLocalDesignSource('D:/input/design.eagle.zip').format, 'eagle');
  assert.equal(classifyLocalDesignSource('D:/input/board.kicad_pcb').format, 'kicad');
  assert.equal(classifyLocalDesignSource('D:/input/project.eprj3').format, 'eprj3');
  for (const source of ['D:/input/design.eagle.zip', 'D:/input/board.kicad_pcb', 'D:/input/project.eprj3']) {
    assert.equal(classifyLocalDesignSource(source).code, 'isolated_copy_source_type_invalid');
  }
});

test('keeps unknown and missing paths fail-closed', () => {
  assert.equal(classifyLocalDesignSource('').reason, 'source_path_missing');
  assert.equal(classifyLocalDesignSource('D:/input/design.bin').reason, 'source_extension_unsupported');
  assert.equal(classifyLocalDesignSource(null).status, 'unsupported');
});

test('accepts only fixed no-read source-format refusal receipts', () => {
  const refusal = Object.freeze({
    schema: SOURCE_FORMAT_ERROR_SCHEMA, code: 'isolated_copy_source_type_invalid',
    source_format: 'eagle', source_reason: 'eagle_conversion_required',
    read_performed: false, upload_performed: false, source_modified: false, retry_allowed: true,
  });
  assert.equal(isFixedSourceFormatError(refusal), true);
  assert.equal(isFixedSourceFormatError({ ...refusal, read_performed: true }), false);
  assert.equal(isFixedSourceFormatError({ ...refusal, upload_performed: true }), false);
  assert.equal(isFixedSourceFormatError({ ...refusal, source_modified: true }), false);
  assert.equal(isFixedSourceFormatError({ ...refusal, schema: 'other' }), false);
  assert.equal(isFixedSourceFormatError({ ...refusal, source_reason: undefined }), false);
});
