export const MAX_SCHEMATIC_BOM_BYTES = 32 * 1024 * 1024;

export function safeSchematicBomFilename(name) {
  if (typeof name !== 'string' || !name || name.length > 180 ||
    /[<>:"/\\|?*\u0000-\u001f\u007f]/.test(name) || name.endsWith('.') || name.endsWith(' ')) {
    return 'pcb-agent-schematic-page-bom.csv';
  }
  return /\.csv$/i.test(name) ? name : `${name}.csv`;
}

export function downloadSchematicBom(file, { documentRef = globalThis.document, urlApi = URL,
  schedule = setTimeout } = {}) {
  if (typeof Blob === 'undefined' || !(file instanceof Blob) || !Number.isSafeInteger(file.size) ||
    file.size <= 0 || file.size > MAX_SCHEMATIC_BOM_BYTES) {
    throw new Error('bom_file_invalid_or_out_of_bounds');
  }
  if (!documentRef?.body || typeof documentRef.createElement !== 'function' ||
    typeof urlApi?.createObjectURL !== 'function' || typeof urlApi?.revokeObjectURL !== 'function') {
    throw new Error('bom_download_unavailable');
  }
  const filename = safeSchematicBomFilename(file.name);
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
