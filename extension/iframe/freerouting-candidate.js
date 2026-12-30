import { canonicalJson, sha256Hex } from './ipc.js';

export const MAX_ROUTING_FILE_BYTES = 650_000;

function bytesToBase64(bytes) {
  const chunks = [];
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + chunkSize)));
  }
  return btoa(chunks.join(''));
}

function decodeBase64(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length % 4 !== 0 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new Error('freerouting_candidate_result_invalid');
  }
  let binary;
  try {
    binary = atob(value);
  } catch {
    throw new Error('freerouting_candidate_result_invalid');
  }
  if (binary.length < 1 || binary.length > MAX_ROUTING_FILE_BYTES) {
    throw new Error('freerouting_candidate_result_invalid');
  }
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export async function encodeDsnFile(file) {
  if (!file || typeof file.arrayBuffer !== 'function') {
    throw new Error('freerouting_candidate_input_unavailable');
  }
  if (!Number.isSafeInteger(file.size) || file.size < 1 || file.size > MAX_ROUTING_FILE_BYTES) {
    throw new Error('freerouting_candidate_input_limit_exceeded');
  }
  let bytes;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    throw new Error('freerouting_candidate_input_unavailable');
  }
  if (bytes.length !== file.size || bytes.length > MAX_ROUTING_FILE_BYTES) {
    throw new Error('freerouting_candidate_input_limit_exceeded');
  }
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Error('freerouting_candidate_input_invalid');
  }
  if (!text.trimStart().startsWith('(pcb')) throw new Error('freerouting_candidate_input_invalid');
  return bytesToBase64(bytes);
}

export async function decodeCandidateSes(result) {
  if (!result || result.schema !== 'pcb-agent-freerouting-candidate/1' ||
      result.status !== 'candidate_ready' || result.algorithm !== 'freerouting_local_cli' ||
      result.eda_written !== false || result.native_drc !== 'not_performed' ||
      result.independent_verification !== 'not_performed' ||
      !Number.isSafeInteger(result.output_bytes) || !/^[0-9a-f]{64}$/.test(result.output_ses_sha256 || '')) {
    throw new Error('freerouting_candidate_result_invalid');
  }
  const bytes = decodeBase64(result.ses_base64);
  if (bytes.length !== result.output_bytes || await sha256Hex(bytes) !== result.output_ses_sha256) {
    throw new Error('freerouting_candidate_result_invalid');
  }
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Error('freerouting_candidate_result_invalid');
  }
  if (!text.trimStart().startsWith('(session')) throw new Error('freerouting_candidate_result_invalid');
  return bytes;
}

export async function buildFreeroutingImportGuardPlan(target, result) {
  if (!target || !/^[0-9a-f]{64}$/.test(target.target_sha256 || '') ||
      !result || result.schema !== 'pcb-agent-freerouting-candidate/1' ||
      result.status !== 'candidate_ready' || !/^[0-9a-f]{64}$/.test(result.output_ses_sha256 || '') ||
      !Number.isSafeInteger(result.output_bytes) || result.output_bytes < 1 ||
      result.eda_written !== false || result.native_drc !== 'not_performed' ||
      result.independent_verification !== 'not_performed') {
    throw new Error('freerouting_candidate_result_invalid');
  }
  const digestInput = {
    schema: 'pcb-agent-freerouting-import-attempt/1',
    target_sha256: target.target_sha256,
    candidate_sha256: result.output_ses_sha256,
    candidate_bytes: result.output_bytes,
  };
  return {
    schema: digestInput.schema,
    target,
    candidate_sha256: digestInput.candidate_sha256,
    candidate_bytes: digestInput.candidate_bytes,
    plan_sha256: await sha256Hex(canonicalJson(digestInput)),
  };
}

export async function downloadCandidateSes(result, { documentRef = globalThis.document, urlApi = globalThis.URL } = {}) {
  if (typeof documentRef?.createElement !== 'function' || typeof urlApi?.createObjectURL !== 'function' ||
      typeof urlApi?.revokeObjectURL !== 'function') throw new Error('freerouting_candidate_download_unavailable');
  const bytes = await decodeCandidateSes(result);
  const url = urlApi.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
  try {
    const link = documentRef.createElement('a');
    link.href = url;
    link.download = 'pcb-agent-freerouting-candidate.ses';
    documentRef.body.append(link);
    link.click();
    link.remove();
  } finally {
    setTimeout(() => urlApi.revokeObjectURL(url), 1000);
  }
}
