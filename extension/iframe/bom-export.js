export const MAX_SCHEMATIC_BOM_BYTES = 32 * 1024 * 1024;

export function safeSchematicBomFilename(name, fileType = 'csv') {
  const extension = fileType === 'xlsx' ? 'xlsx' : 'csv';
  if (typeof name !== 'string' || !name || name.length > 180 ||
    /[<>:"/\\|?*\u0000-\u001f\u007f]/.test(name) || name.endsWith('.') || name.endsWith(' ')) {
    return `pcb-agent-schematic-page-bom.${extension}`;
  }
  const base = name.replace(/\.(?:csv|xlsx)$/i, '');
  return `${base}.${extension}`;
}

export function downloadSchematicBom(file, { fileType = 'csv', documentRef = globalThis.document, urlApi = URL,
  schedule = setTimeout } = {}) {
  if (typeof Blob === 'undefined' || !(file instanceof Blob) || !Number.isSafeInteger(file.size) ||
    file.size <= 0 || file.size > MAX_SCHEMATIC_BOM_BYTES) {
    throw new Error('bom_file_invalid_or_out_of_bounds');
  }
  if (!documentRef?.body || typeof documentRef.createElement !== 'function' ||
    typeof urlApi?.createObjectURL !== 'function' || typeof urlApi?.revokeObjectURL !== 'function') {
    throw new Error('bom_download_unavailable');
  }
  const filename = safeSchematicBomFilename(file.name, fileType);
  const url = urlApi.createObjectURL(file);
  const link = documentRef.createElement('a');
  link.href = url;
  link.download = filename;
  documentRef.body.append(link);
  link.click();
  link.remove();
  schedule(() => urlApi.revokeObjectURL(url), 1000);
  return { filename, bytes: file.size };
}
