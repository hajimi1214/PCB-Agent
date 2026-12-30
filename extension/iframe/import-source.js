export const SOURCE_FORMAT_ERROR_SCHEMA = 'pcb-agent/isolated-copy/error/1';

const SOURCE_FORMATS = Object.freeze({
  epro2: { status: 'supported', format: 'epro2', code: null },
  eprj2: { status: 'unsupported', format: 'eprj2', code: 'isolated_copy_source_type_invalid' },
  eprj3: { status: 'unsupported', format: 'eprj3', code: 'isolated_copy_source_type_invalid' },
  eagle: { status: 'unsupported', format: 'eagle', code: 'isolated_copy_source_type_invalid' },
  kicad: { status: 'unsupported', format: 'kicad', code: 'isolated_copy_source_type_invalid' },
  unknown: { status: 'unsupported', format: 'unknown', code: 'isolated_copy_source_type_invalid' },
});

const SOURCE_REASON_BY_FORMAT = Object.freeze({
  eprj2: ['eprj2_requires_project_directory_handling'],
  eprj3: ['eprj3_requires_project_directory_handling'],
  eagle: ['eagle_conversion_required'],
  kicad: ['kicad_conversion_required'],
  unknown: ['source_path_missing', 'source_extension_unsupported'],
});

export function isFixedSourceFormatError(error) {
  const sourceReasons = SOURCE_REASON_BY_FORMAT[error?.source_format];
  return error?.schema === SOURCE_FORMAT_ERROR_SCHEMA &&
    error?.code === 'isolated_copy_source_type_invalid' &&
    Array.isArray(sourceReasons) && sourceReasons.includes(error.source_reason) &&
    error.read_performed === false && error.upload_performed === false &&
    error.source_modified === false && error.retry_allowed === true;
}

const SOURCE_RECOVERY = Object.freeze({
  eagle: Object.freeze({
    title: 'Eagle 源格式暂不支持',
    next_step: '先使用受支持的转换流程生成嘉立创 EDA .epro2 归档，再重新选择转换产物。',
  }),
  kicad: Object.freeze({
    title: 'KiCad 源格式暂不支持',
    next_step: '先使用受支持的转换流程生成嘉立创 EDA .epro2 归档，再重新选择转换产物。',
  }),
  eprj2: Object.freeze({
    title: '.eprj2 工程需要目录转换',
    next_step: '当前入口只接收单文件 .epro2；请先将工程转换为受支持的本地归档。',
  }),
  eprj3: Object.freeze({
    title: '.eprj3 工程需要目录转换',
    next_step: '当前入口只接收单文件 .epro2；请先将工程转换为受支持的本地归档。',
  }),
  unknown: Object.freeze({
    title: '源格式暂不支持',
    next_step: '请选择嘉立创 EDA .epro2 归档；未读取或改动当前选择的源文件。',
  }),
});

export function buildSourceFormatRecoveryState(error) {
  if (!isFixedSourceFormatError(error)) return Object.freeze({
    schema: 'pcb-agent/isolated-copy/recovery/1', status: 'unknown', source_format: 'unknown',
    reason: 'source_refusal_receipt_invalid', read_performed: false, upload_performed: false,
    source_modified: false, title: '拒绝回执无法验证',
    next_step: '没有继续读取、上传或修改；请重新打开面板并重新选择受支持输入。',
  });
  const recovery = Object.prototype.hasOwnProperty.call(SOURCE_RECOVERY, error.source_format)
    ? SOURCE_RECOVERY[error.source_format] : SOURCE_RECOVERY.unknown;
  return Object.freeze({
    schema: 'pcb-agent/isolated-copy/recovery/1', status: 'blocked_input',
    source_format: SOURCE_RECOVERY[error.source_format] ? error.source_format : 'unknown',
    reason: error.source_reason, read_performed: false, upload_performed: false,
    source_modified: false, title: recovery.title, next_step: recovery.next_step,
  });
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
