export const SOURCE_FORMAT_ERROR_SCHEMA = 'pcb-agent/isolated-copy/error/1';

const SOURCE_FORMATS = Object.freeze({
  epro2: { status: 'supported', format: 'epro2', code: null },
  eprj2: { status: 'unsupported', format: 'eprj2', code: 'isolated_copy_source_type_invalid' },
  eprj3: { status: 'unsupported', format: 'eprj3', code: 'isolated_copy_source_type_invalid' },
  eagle: { status: 'unsupported', format: 'eagle', code: 'isolated_copy_source_type_invalid' },
  kicad: { status: 'unsupported', format: 'kicad', code: 'isolated_copy_source_type_invalid' },
  unknown: { status: 'unsupported', format: 'unknown', code: 'isolated_copy_source_type_invalid' },
});

export function isFixedSourceFormatError(error) {
  return error?.schema === SOURCE_FORMAT_ERROR_SCHEMA &&
    error?.code === 'isolated_copy_source_type_invalid' &&
    typeof error.source_format === 'string' && typeof error.source_reason === 'string' &&
    error.read_performed === false && error.upload_performed === false &&
    error.source_modified === false && error.retry_allowed === true;
}

export function classifyLocalDesignSource(sourcePath) {
  if (typeof sourcePath !== 'string' || sourcePath.length === 0) {
    return { ...SOURCE_FORMATS.unknown, reason: 'source_path_missing' };
  }
  const normalized = sourcePath.replaceAll('\\', '/').toLowerCase();
  if (normalized.endsWith('.epro2')) return { ...SOURCE_FORMATS.epro2, reason: null };
  if (normalized.endsWith('.eprj2')) return { ...SOURCE_FORMATS.eprj2, reason: 'eprj2_requires_project_directory_handling' };
  if (normalized.endsWith('.eprj3')) return { ...SOURCE_FORMATS.eprj3, reason: 'eprj3_requires_project_directory_handling' };
  if (normalized.endsWith('.brd') || normalized.endsWith('.sch') || normalized.endsWith('.eagle.zip')) {
    return { ...SOURCE_FORMATS.eagle, reason: 'eagle_conversion_required' };
  }
  if (normalized.endsWith('.kicad_pcb') || normalized.endsWith('.kicad_sch') || normalized.endsWith('.kicad_pro')) {
    return { ...SOURCE_FORMATS.kicad, reason: 'kicad_conversion_required' };
  }
  return { ...SOURCE_FORMATS.unknown, reason: 'source_extension_unsupported' };
}
