const PROTOCOL = 'pcb-agent-ipc/1';
const SERVICE_URI = 'ws://127.0.0.1:49621/';
const SOCKET_ID = 'pcb-agent.kernel';
const CONNECT_TIMEOUT_MS = 10_000;
const REQUEST_TIMEOUT_MS = 10_000;
const HEALTH_CHECK_INTERVAL_MS = 5_000;
const HEALTH_CHECK_TIMEOUT_MS = 2_500;
const EDA_STATUS_TIMEOUT_MS = 20_000;
const MAX_MESSAGE_BYTES = 1_048_576;
const MAX_TASK_INPUT_BYTES = 32 * 1_024 * 1_024;
const TASK_SUBMIT_CHUNK_BYTES = 128 * 1_024;

function uuid() {
  if (typeof globalThis.crypto.randomUUID === 'function') return globalThis.crypto.randomUUID();
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function createTaskId() {
  return uuid();
}

function nonce() {
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');
}

function kernelCapabilitiesFingerprint(capabilities) {
  if (!Array.isArray(capabilities) || !capabilities.every(capability => typeof capability === 'string')) return null;
  return JSON.stringify([...new Set(capabilities)].sort());
}

function requestEnvelope(operation, payload, options = {}) {
  return {
    protocol: PROTOCOL,
    kind: 'request',
    message_id: uuid(),
    task_id: options.taskId ?? null,
    sent_at: new Date().toISOString(),
    deadline_ms: options.deadlineMs ?? 30_000,
    target: options.target ?? null,
    operation,
    payload,
    auth_mac: null,
  };
}

function base64EncodeBytes(bytes) {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 32_768) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(bytes.length, offset + 32_768)));
  }
  return globalThis.btoa(binary);
}

const TASK_STATUSES = new Set(['accepted', 'running', 'cancel_requested', 'succeeded', 'failed', 'cancelled', 'outcome_unknown']);

export async function validateTaskStatus(value, taskId, afterSequence = 0) {
  const baseFields = ['task_id', 'status', 'events', 'last_sequence'];
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
    Object.keys(value).some(key => ![...baseFields, 'result', 'result_sha256', 'error'].includes(key)) ||
    baseFields.some(key => !Object.hasOwn(value, key)) || value.task_id !== taskId ||
    !TASK_STATUSES.has(value.status) || !Number.isSafeInteger(value.last_sequence) ||
    value.last_sequence < afterSequence || !Array.isArray(value.events)) {
    throw new Error('内核任务状态违反字段、ID 或游标合同。');
  }

  let expectedSequence = afterSequence + 1;
  for (const event of value.events) {
    if (!event || typeof event !== 'object' || Array.isArray(event) ||
      Object.keys(event).sort().join(',') !== 'event_type,kind,message_id,occurred_at,payload,protocol,sequence,task_id' ||
      event.protocol !== PROTOCOL || event.kind !== 'event' || event.task_id !== taskId ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(event.message_id) ||
      !Number.isSafeInteger(event.sequence) || event.sequence !== expectedSequence ||
      event.sequence > value.last_sequence || typeof event.event_type !== 'string' ||
      !event.event_type || typeof event.occurred_at !== 'string' || Number.isNaN(Date.parse(event.occurred_at)) ||
      !event.payload || typeof event.payload !== 'object' || Array.isArray(event.payload)) {
      throw new Error('内核任务事件序列或字段无效。');
    }
    expectedSequence += 1;
  }
  if (value.events.length !== value.last_sequence - afterSequence ||
    (value.events.length && value.events.at(-1).sequence !== value.last_sequence)) {
    throw new Error('内核任务事件游标与最新序号不一致。');
  }
  if (value.status === 'succeeded') {
    if (!Object.hasOwn(value, 'result') || !value.result || typeof value.result !== 'object' ||
      Array.isArray(value.result) || !/^[0-9a-f]{64}$/.test(value.result_sha256 || '') ||
      await sha256Hex(canonicalJson(value.result)) !== value.result_sha256 || Object.hasOwn(value, 'error')) {
      throw new Error('内核任务结果缺失或摘要校验失败。');
    }
  } else if (Object.hasOwn(value, 'result') || Object.hasOwn(value, 'result_sha256')) {
    throw new Error('未成功任务不应携带结果。');
  }
  if (Object.hasOwn(value, 'error')) {
    if (!value.error || typeof value.error !== 'object' || Array.isArray(value.error) ||
      Object.keys(value.error).sort().join(',') !== 'code,retryable' ||
      typeof value.error.code !== 'string' || typeof value.error.retryable !== 'boolean' ||
      !['failed', 'outcome_unknown'].includes(value.status)) {
      throw new Error('内核任务错误回执无效。');
    }
  }
  return value;
}

class KernelResponseError extends Error {
  constructor(code, message = `内核请求失败：${code}`) {
    super(message);
    this.name = 'KernelResponseError';
    this.code = code;
  }
}

function encodeHex(bytes) {
  return Array.from(new Uint8Array(bytes), value => value.toString(16).padStart(2, '0')).join('');
}

function decodeHex(hex) {
  if (typeof hex !== 'string' || !/^(?:[0-9a-f]{2})+$/.test(hex)) throw new Error('Invalid hexadecimal proof.');
  const bytes = new Uint8Array(hex.length / 2);
  for (let index = 0; index < bytes.length; index += 1) bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  return bytes;
}

function concatBytes(...parts) {
  const length = parts.reduce((sum, part) => sum + part.length, 0);
  const output = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) { output.set(part, offset); offset += part.length; }
  return output;
}

function assertWellFormedUnicode(value) {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) throw new Error('IPC canonical JSON rejects unpaired UTF-16 surrogates.');
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      throw new Error('IPC canonical JSON rejects unpaired UTF-16 surrogates.');
    }
  }
}

export function canonicalJson(value) {
  if (value === null || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'string') {
    assertWellFormedUnicode(value);
    return JSON.stringify(value);
  }
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) throw new Error('IPC canonical JSON allows safe integers only.');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).sort(); // ECMAScript default order is UTF-16 code-unit order.
    keys.forEach(assertWellFormedUnicode);
    return `{${keys.map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  throw new Error('IPC canonical JSON rejects undefined, functions, and unsupported values.');
}

async function importHmacKey(rawBytes) {
  if (!globalThis.crypto?.subtle || typeof globalThis.crypto.getRandomValues !== 'function') {
    throw new Error('当前 EDA 扩展运行时不提供 Web Crypto，安全握手无法继续。');
  }
  const key = await globalThis.crypto.subtle.importKey(
    'raw',
    rawBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return key;
}

async function hmacSha256(key, messageBytes) {
  return new Uint8Array(await globalThis.crypto.subtle.sign('HMAC', key, messageBytes));
}

export async function hmacSha256Hex(rawKey, message) {
  const key = await importHmacKey(new TextEncoder().encode(rawKey));
  return encodeHex(await hmacSha256(key, new TextEncoder().encode(message)));
}

export async function deriveSessionKey(pairingToken, proofMessage, proofHex) {
  const utf8 = new TextEncoder();
  const pairingKey = await importHmacKey(utf8.encode(pairingToken));
  const proofBytes = decodeHex(proofHex);
  const derivationMessage = concatBytes(
    utf8.encode('pcb-agent-session-key\0'),
    utf8.encode(proofMessage),
    proofBytes,
  );
  return importHmacKey(await hmacSha256(pairingKey, derivationMessage));
}

export async function requestAuthMac(sessionKey, envelope) {
  const { auth_mac: _ignoredAuthMac, ...unsignedRequest } = envelope;
  const canonical = canonicalJson(unsignedRequest);
  const bytes = concatBytes(new TextEncoder().encode('pcb-agent-ipc-message/1\0'), new TextEncoder().encode(canonical));
  return encodeHex(await hmacSha256(sessionKey, bytes));
}

export async function responseAuthMac(sessionKey, envelope) {
  const { auth_mac: _ignoredAuthMac, ...unsignedResponse } = envelope;
  const bytes = concatBytes(
    new TextEncoder().encode('pcb-agent-ipc-response/1\0'),
    new TextEncoder().encode(canonicalJson(unsignedResponse)),
  );
  return encodeHex(await hmacSha256(sessionKey, bytes));
}

export async function sha256Hex(value) {
  const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : value;
  return encodeHex(await globalThis.crypto.subtle.digest('SHA-256', bytes));
}

function stableHashValue(value, seen = new WeakSet()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('捕获数据包含非有限数字，不能绑定为任务目标。');
    return Number.isSafeInteger(value) ? value : String(value);
  }
  if (Array.isArray(value)) return value.map(item => stableHashValue(item, seen));
  if (value && typeof value === 'object') {
    if (seen.has(value)) throw new Error('捕获数据含循环对象，不能安全构造任务摘要。');
    seen.add(value);
    const result = {};
    for (const key of Object.keys(value).sort()) result[key] = stableHashValue(value[key], seen);
    seen.delete(value);
    return result;
  }
  throw new Error('捕获数据包含非 JSON 值，不能安全构造任务摘要。');
}

/** Bind a task to the current bounded API capture, never claiming native-file bytes. */
export async function targetForSnapshot(snapshot) {
  if (snapshot?.status !== 'observed' || snapshot.project?.status !== 'observed' ||
    snapshot.currentDocument?.status !== 'observed' || snapshot.board?.status !== 'observed') {
    throw new Error('当前工程、Board 和文档身份必须均可观测后才能提交任务。');
  }
  const project = snapshot.project.value;
  const board = snapshot.board.value;
  const document = snapshot.currentDocument.value;
  if (typeof project.uuid !== 'string' || typeof document.uuid !== 'string' ||
    typeof board.identity?.value !== 'string' || !board.identity.value) {
    throw new Error('任务目标缺少稳定的原生身份。');
  }
  const documentKind = document.documentType === 1 ? 'schematic' : document.documentType === 3 ? 'pcb' : null;
  if (!documentKind) throw new Error('当前文档类型不支持计算任务目标绑定。');
  const capture = stableHashValue({
    project: snapshot.project,
    currentDocument: snapshot.currentDocument,
    board: snapshot.board,
    statistics: snapshot.statistics,
    details: snapshot.details,
  });
  const captureSha256 = await sha256Hex(canonicalJson(capture));
  const projectFacts = stableHashValue(project);
  const boardFacts = stableHashValue(board);
  const digestFields = {
    adapter_id: 'lceda',
    editor_version: 'unknown',
    run_mode: 'unknown',
    project: { native_id: project.uuid, identity_sha256: await sha256Hex(canonicalJson(projectFacts)) },
    board: { native_id: board.identity.value, identity_sha256: await sha256Hex(canonicalJson(boardFacts)) },
    documents: [{
      kind: documentKind,
      native_id: document.uuid,
      source_sha256: null,
      capture_sha256: captureSha256,
    }],
  };
  return {
    ...digestFields,
    target_sha256: await sha256Hex(canonicalJson(digestFields)),
  };
}

async function parseResponse(data, pending, sessionKey) {
  if (typeof data !== 'string') throw new Error('内核返回的响应不是 UTF-8 JSON 文本。');
  let value;
  try { value = JSON.parse(data); } catch { throw new Error('内核返回了无效 JSON。'); }
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.protocol !== PROTOCOL || value.kind !== 'response' ||
    value.in_reply_to !== pending.messageId || typeof value.message_id !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value.message_id) ||
    typeof value.status !== 'string' || (Object.hasOwn(value, 'result') === Object.hasOwn(value, 'error'))) {
    throw new Error('内核响应不符合 pcb-agent-ipc/1 请求/响应契约。');
  }
  const fields = Object.hasOwn(value, 'result')
    ? ['protocol', 'kind', 'message_id', 'in_reply_to', 'task_id', 'status', 'result', 'auth_mac']
    : ['protocol', 'kind', 'message_id', 'in_reply_to', 'task_id', 'status', 'error', 'auth_mac'];
  if (Object.keys(value).some(key => !fields.includes(key)) ||
    Object.keys(value).length !== fields.length || value.task_id !== pending.taskId ||
    !(value.auth_mac === null || (typeof value.auth_mac === 'string' && /^[0-9a-f]{64}$/.test(value.auth_mac)))) {
    throw new Error('内核响应包含未知字段或 task_id 不匹配。');
  }
  if (pending.operation === 'session.hello') {
    if (value.auth_mac !== null) throw new Error('未认证的 challenge 响应不应携带 MAC。');
  } else if (pending.operation === 'session.prove' && value.auth_mac === null &&
    value.status === 'failed' && Object.hasOwn(value, 'error')) {
    // An unauthenticated rejection can only fail pairing; never trust its contents as success.
  } else {
    if (!sessionKey || typeof value.auth_mac !== 'string') throw new Error('内核响应缺少认证 MAC。');
    const expectedMac = await responseAuthMac(sessionKey, value);
    if (expectedMac !== value.auth_mac) throw new Error('内核响应认证失败；已拒绝该响应。');
  }
  if (Object.hasOwn(value, 'error')) {
    if (!value.error || typeof value.error !== 'object' || Array.isArray(value.error) ||
      Object.keys(value.error).length !== 2 || !Object.hasOwn(value.error, 'code') ||
      !Object.hasOwn(value.error, 'retryable') || typeof value.error.code !== 'string' ||
      typeof value.error.retryable !== 'boolean') {
      throw new Error('内核错误响应不符合错误码与重试标志契约。');
    }
    throw new KernelResponseError(value.error.code || 'unknown_error');
  }
  if (!value.result || typeof value.result !== 'object' || Array.isArray(value.result)) {
    throw new Error('内核响应缺少结果对象。');
  }
  return value;
}

export class KernelConnection {
  constructor(api, onState = () => {}, { healthIntervalMs = HEALTH_CHECK_INTERVAL_MS,
    healthTimeoutMs = HEALTH_CHECK_TIMEOUT_MS } = {}) {
    this.api = api;
    this.onState = onState;
    this.healthIntervalMs = healthIntervalMs;
    this.healthTimeoutMs = healthTimeoutMs;
    this.pending = new Map();
    this.connected = false;
    this.nextConnect = null;
    this.rejectConnect = null;
    this.connectionTimer = null;
    this.sessionKey = null;
    this.chunkedSubmitSupported = false;
    this.chunkedIpcCapabilityStatus = 'unknown';
    this.kernelCapabilitiesFingerprint = null;
    this.healthTimer = null;
    this.healthGeneration = 0;
  }

  async sendRequest(operation, payload, timeoutMs = REQUEST_TIMEOUT_MS, options = {}) {
    const envelope = requestEnvelope(operation, payload, options);
    const requiresMac = operation !== 'session.hello' && operation !== 'session.prove';
    const unauthenticatedBytes = new TextEncoder().encode(JSON.stringify(envelope)).byteLength;
    const expectedBytes = unauthenticatedBytes + (requiresMac ? 62 : 0);
    if (expectedBytes > MAX_MESSAGE_BYTES) {
      throw new KernelResponseError('message_too_large',
        `本地内核请求为 ${expectedBytes} 字节，超过单条消息上限 ${MAX_MESSAGE_BYTES} 字节；任务未发送，EDA 未修改。请先使用本地预览，或缩小任务输入后重试；工程事实不会被自动截断。`);
    }
    if (requiresMac) {
      if (!this.sessionKey) throw new Error('内核会话尚未完成认证。');
      envelope.auth_mac = await requestAuthMac(this.sessionKey, envelope);
    }
    const encodedEnvelope = JSON.stringify(envelope);
    const messageBytes = new TextEncoder().encode(encodedEnvelope).byteLength;
    if (messageBytes > MAX_MESSAGE_BYTES) {
      throw new KernelResponseError('message_too_large',
        `本地内核请求为 ${messageBytes} 字节，超过单条消息上限 ${MAX_MESSAGE_BYTES} 字节；任务未发送，EDA 未修改。请先使用本地预览，或缩小任务输入后重试；工程事实不会被自动截断。`);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(envelope.message_id);
        reject(new Error(`内核请求超时：${operation}`));
        if (this.connected) this.failConnection(`内核请求超时（${operation}），执行状态未知；连接已关闭。`);
      }, timeoutMs);
      this.pending.set(envelope.message_id, {
        resolve,
        reject,
        timer,
        messageId: envelope.message_id,
        taskId: envelope.task_id,
        operation,
      });
      try {
        this.api.sys_WebSocket.send(SOCKET_ID, encodedEnvelope);
      } catch {
        clearTimeout(timer);
        this.pending.delete(envelope.message_id);
        reject(new Error('嘉立创 EDA 拒绝发送 WebSocket 消息，请检查扩展外部交互权限。'));
        if (this.connected) this.failConnection('嘉立创 EDA 拒绝发送 IPC 消息；连接已关闭。');
      }
    });
  }

  receiveMessage(event) {
    void this.verifyAndResolveMessage(event);
  }

  async verifyAndResolveMessage(event) {
    const data = event?.data;
    let envelope;
    try { envelope = typeof data === 'string' ? JSON.parse(data) : null; } catch { return; }
    const pending = envelope && this.pending.get(envelope.in_reply_to);
    if (!pending) return;
    try {
      const parsed = await parseResponse(data, pending, this.sessionKey);
      if (this.pending.get(pending.messageId) !== pending) return;
      clearTimeout(pending.timer);
      this.pending.delete(pending.messageId);
      pending.resolve(parsed);
    } catch (error) {
      if (this.pending.get(pending.messageId) !== pending) return;
      if (error instanceof KernelResponseError) {
        clearTimeout(pending.timer);
        this.pending.delete(pending.messageId);
        pending.reject(error);
        return;
      }
      this.failConnection(error instanceof Error ? error.message : '内核响应校验失败。');
    }
  }

  waitForConnection() {
    return new Promise((resolve, reject) => {
      const finish = (callback, value) => {
        clearTimeout(this.connectionTimer);
        this.connectionTimer = null;
        this.nextConnect = null;
        this.rejectConnect = null;
        callback(value);
      };
      this.connectionTimer = setTimeout(() => finish(reject, new Error('连接本地计算内核超时。')), CONNECT_TIMEOUT_MS);
      this.nextConnect = () => finish(resolve);
      this.rejectConnect = reason => finish(reject, reason);
    });
  }

  async probe(identity) {
    if (this.connected) throw new Error('内核已处于认证连接；请先断开后再进行未认证探测。');
    if (!this.api?.sys_WebSocket?.register || !this.api?.sys_WebSocket?.send || !this.api?.sys_WebSocket?.close) {
      throw new Error('当前 iframe 没有可用的嘉立创 EDA WebSocket API。');
    }
    this.disconnect();
    this.onState('connecting', '正在检查本机内核 WebSocket 与未认证协议挑战；不会使用配对口令。');
    const opened = this.waitForConnection();
    try {
      try {
        this.api.sys_WebSocket.register(
          SOCKET_ID,
          SERVICE_URI,
          event => this.receiveMessage(event),
          () => this.nextConnect?.(),
        );
      } catch {
        throw new Error('嘉立创 EDA 拒绝创建 IPC 连接；请在扩展管理器检查“外部交互”权限。');
      }
      await opened;
      const clientNonce = nonce();
      const hello = await this.sendRequest('session.hello', {
        client_id: identity.extensionUuid,
        client_version: identity.extensionVersion,
        core_version: identity.coreVersion,
        client_nonce: clientNonce,
        protocol_versions: [PROTOCOL],
        capabilities: ['session.hello', 'session.prove', 'health.get', 'eda.status.get', 'eda.capabilities.get',
          'task.submit.begin', 'task.submit.chunk', 'task.submit.commit', 'task.submit.abort'],
      });
      const challenge = hello.result;
      if (hello.status !== 'challenge' || challenge.protocol !== PROTOCOL ||
        challenge.client_nonce !== clientNonce || typeof challenge.challenge_id !== 'string' ||
        typeof challenge.session_id !== 'string' || typeof challenge.server_nonce !== 'string' ||
        challenge.expires_in_ms !== 60_000) {
        throw new Error('内核 challenge 与预期握手合同不符。');
      }
      this.onState('disconnected', '本机内核已响应未认证协议挑战；尚未配对，未提交口令。');
      return { reachable: true, authenticated: false, protocol: PROTOCOL };
    } catch (error) {
      this.rejectConnect?.(error);
      await opened.catch(() => {});
      const reason = error instanceof Error ? error.message : '内核可达性检查失败。';
      const message = reason === '连接本地计算内核超时。'
        ? '没有建立本机连接；请确认内核正在运行，并将面板显示的精确 Origin 加入白名单。'
        : reason === '内核请求超时：session.hello'
          ? 'WebSocket 已连接但内核没有返回协议挑战；请确认内核端口和协议版本后再检查。'
          : reason;
      this.onState('disconnected', message);
      throw new Error(message);
    } finally {
      this.disconnect();
    }
  }

  async connect(pairingToken, identity) {
    if (!pairingToken || pairingToken.length < 32) throw new Error('配对口令至少需要 32 个字符。');
    if (!this.api?.sys_WebSocket?.register || !this.api?.sys_WebSocket?.send || !this.api?.sys_WebSocket?.close) {
      throw new Error('当前 iframe 没有可用的嘉立创 EDA WebSocket API。');
    }
    this.disconnect();
    this.onState('connecting', '正在请求连接 127.0.0.1:49621…');
    const opened = this.waitForConnection();
    try {
      try {
        this.api.sys_WebSocket.register(
          SOCKET_ID,
          SERVICE_URI,
          event => this.receiveMessage(event),
          () => this.nextConnect?.(),
        );
      } catch {
        throw new Error('嘉立创 EDA 拒绝创建 IPC 连接；请在扩展管理器检查“外部交互”权限。');
      }
      await opened;
      const clientNonce = nonce();
      const hello = await this.sendRequest('session.hello', {
        client_id: identity.extensionUuid,
        client_version: identity.extensionVersion,
        core_version: identity.coreVersion,
        client_nonce: clientNonce,
        protocol_versions: [PROTOCOL],
        capabilities: ['session.hello', 'session.prove', 'health.get', 'eda.status.get', 'eda.capabilities.get',
          'task.submit.begin', 'task.submit.chunk', 'task.submit.commit', 'task.submit.abort'],
      });
      const challenge = hello.result;
      if (hello.status !== 'challenge' || challenge.protocol !== PROTOCOL ||
        challenge.client_nonce !== clientNonce || typeof challenge.challenge_id !== 'string' ||
        typeof challenge.session_id !== 'string' || typeof challenge.server_nonce !== 'string' ||
        challenge.expires_in_ms !== 60_000) {
        throw new Error('内核 challenge 与预期握手合同不符。');
      }

      const proofMessage = `${PROTOCOL}\0${challenge.challenge_id}\0${challenge.session_id}\0${clientNonce}\0${challenge.server_nonce}`;
      const proof = await hmacSha256Hex(pairingToken, proofMessage);
      this.sessionKey = await deriveSessionKey(pairingToken, proofMessage, proof);
      const authenticated = await this.sendRequest('session.prove', {
        challenge_id: challenge.challenge_id,
        session_id: challenge.session_id,
        client_nonce: clientNonce,
        server_nonce: challenge.server_nonce,
        proof,
      });
      if (authenticated.status !== 'succeeded' || authenticated.result.authenticated !== true ||
        authenticated.result.session_id !== challenge.session_id || authenticated.result.protocol !== PROTOCOL) {
        throw new Error('内核未确认配对认证。');
      }
      const health = await this.sendRequest('health.get', {});
      if (health.result.ready !== true || health.result.protocol !== PROTOCOL) {
        throw new Error('本地计算内核尚未就绪。');
      }
      const kernelCapabilities = health.result.capabilities;
      this.kernelCapabilitiesFingerprint = kernelCapabilitiesFingerprint(kernelCapabilities);
      this.chunkedIpcCapabilityStatus = Array.isArray(kernelCapabilities) &&
        kernelCapabilities.every(capability => typeof capability === 'string')
        ? kernelCapabilities.includes('transport.task_submit_chunked') ? 'supported' : 'unsupported'
        : 'unknown';
      this.chunkedSubmitSupported = this.chunkedIpcCapabilityStatus === 'supported';
      this.connected = true;
      this.startHealthMonitor();
      this.onState('connected', `内核版本 ${String(health.result.kernel_version || authenticated.result.kernel_version || '未知')}，认证与健康检查通过。`);
      return health.result;
    } catch (error) {
      this.rejectConnect?.(error);
      await opened.catch(() => {});
      this.disconnect();
      const reason = error instanceof Error ? error.message : '内核连接失败。';
      const message = reason === '内核请求失败：authentication_failed'
        ? '配对码不正确或已过期；请从当前运行的本地内核窗口重新复制配对码，再连接。'
        : reason === '连接本地计算内核超时。'
          ? '连接本地计算内核超时；请确认内核正在运行，且其 Origin 白名单与面板显示值一致。'
          : reason === '本地计算内核尚未就绪。'
            ? '内核已接受连接但健康检查未就绪；请在本地启动器重启内核后重新连接。'
          : reason;
      this.onState('disconnected', message);
      throw error;
    }
  }

  startHealthMonitor() {
    this.stopHealthMonitor();
    const generation = this.healthGeneration;
    const check = async () => {
      this.healthTimer = null;
      if (generation !== this.healthGeneration || !this.connected) return;
      try {
        const health = await this.sendRequest('health.get', {}, this.healthTimeoutMs);
        if (health.result?.ready !== true || health.result.protocol !== PROTOCOL ||
          kernelCapabilitiesFingerprint(health.result.capabilities) !== this.kernelCapabilitiesFingerprint) {
          throw new Error('kernel_health_changed');
        }
      } catch {
        if (generation === this.healthGeneration && this.connected) {
          this.failConnection('本机内核健康检查未通过；连接和能力状态已清除。确认内核运行后，请显式重新连接；任务不会自动恢复或重提。');
        }
        return;
      }
      if (generation === this.healthGeneration && this.connected) {
        this.healthTimer = setTimeout(check, this.healthIntervalMs);
        this.healthTimer?.unref?.();
      }
    };
    this.healthTimer = setTimeout(check, this.healthIntervalMs);
    this.healthTimer?.unref?.();
  }

  stopHealthMonitor() {
    this.healthGeneration += 1;
    if (this.healthTimer !== null) {
      clearTimeout(this.healthTimer);
      this.healthTimer = null;
    }
  }

  async submitTask(taskType, input, target, deadlineMs = 30_000, taskId = uuid()) {
    if (!this.connected || !this.sessionKey) throw new Error('请先连接并认证本地计算内核。');
    if (!['model.validate', 'geometry.evaluate', 'bom.cost.optimize', 'manufacturing.cost.compare', 'design.autoplan', 'routing.ir.plan', 'routing.ir.retry', 'routing.freerouting.candidate'].includes(taskType)) {
      throw new Error('该任务类型不在当前内核白名单中。');
    }
    const canonicalInput = canonicalJson(input);
    const inputBytes = new TextEncoder().encode(canonicalInput);
    if (inputBytes.byteLength > MAX_TASK_INPUT_BYTES) {
      throw new KernelResponseError('task_input_too_large',
        `PCB-IR 输入超过本地内核限制 ${MAX_TASK_INPUT_BYTES} 字节；任务未发送，EDA 未修改。`);
    }
    const inputSha256 = await sha256Hex(canonicalInput);
    let response;
    try {
      response = await this.sendRequest('task.submit', {
        task_type: taskType,
        input,
        input_sha256: inputSha256,
      }, REQUEST_TIMEOUT_MS, { taskId, target, deadlineMs });
    } catch (error) {
      if (!(error instanceof KernelResponseError) || error.code !== 'message_too_large') throw error;
      if (!this.chunkedSubmitSupported) {
        const capabilityMessage = this.chunkedIpcCapabilityStatus === 'unsupported'
          ? '当前连接的本地内核明确不支持 chunked_ipc。'
          : '当前连接未能确认本地内核的 chunked_ipc 能力。';
        throw new KernelResponseError('chunked_submit_unavailable',
          `${capabilityMessage}本次大任务未发送，未创建或续用分块暂存，EDA 未修改。先在面板点击“断开内核”清除旧会话，再在可见内核窗口点击“停止内核”；然后在当前 PCB-Agent 源码目录运行 Start-PCB-Agent.cmd kernel。确认新窗口就绪后，重新输入配对口令并连接，再由你手动重新提交完整任务。若使用便携包，请先更新含分块 IPC 的内核版本。插件不会自动重启、降级、续传或重提旧任务。`);
      }
      response = await this.submitTaskChunked(taskType, inputBytes, inputSha256, target, deadlineMs, taskId);
    }
    if (!['accepted', 'succeeded'].includes(response.status) || response.result?.task_id !== taskId ||
      !['accepted', 'running', 'cancel_requested', 'succeeded', 'failed', 'cancelled', 'outcome_unknown'].includes(response.result.status) ||
      !/^[0-9a-f]{64}$/.test(response.result.request_sha256)) {
      throw new Error('内核没有接受该任务。');
    }
    return { taskId, status: response.result.status, requestSha256: response.result.request_sha256 };
  }

  async submitTaskChunked(taskType, inputBytes, inputSha256, target, deadlineMs, taskId) {
    const options = { taskId, target, deadlineMs };
    let uploadStarted = false;
    try {
      const begin = await this.sendRequest('task.submit.begin', {
        task_type: taskType, input_bytes: inputBytes.byteLength, input_sha256: inputSha256,
      }, REQUEST_TIMEOUT_MS, options);
      uploadStarted = true;
      const chunkBytes = begin.result?.chunk_bytes;
      if (begin.status !== 'succeeded' || begin.result?.ready !== true ||
        !Number.isSafeInteger(chunkBytes) || chunkBytes < 1 || chunkBytes > TASK_SUBMIT_CHUNK_BYTES ||
        begin.result.received_bytes !== 0 || begin.result.next_chunk_index !== 0) {
        throw new Error('本地内核没有接受分块任务上传。');
      }
      let receivedBytes = 0;
      let chunkIndex = 0;
      for (let offset = 0; offset < inputBytes.byteLength; offset += chunkBytes) {
        const chunk = inputBytes.subarray(offset, Math.min(inputBytes.byteLength, offset + chunkBytes));
        const acknowledgement = await this.sendRequest('task.submit.chunk', {
          chunk_index: chunkIndex, chunk_base64: base64EncodeBytes(chunk),
        }, REQUEST_TIMEOUT_MS, options);
        receivedBytes += chunk.byteLength;
        chunkIndex += 1;
        if (acknowledgement.status !== 'succeeded' ||
          acknowledgement.result?.received_bytes !== receivedBytes ||
          acknowledgement.result?.next_chunk_index !== chunkIndex) {
          throw new Error('本地内核分块确认与发送进度不一致。');
        }
      }
      const committed = await this.sendRequest('task.submit.commit', { input_sha256: inputSha256 },
        REQUEST_TIMEOUT_MS, options);
      uploadStarted = false;
      return committed;
    } catch (error) {
      if (uploadStarted && this.connected && this.sessionKey) {
        try {
          await this.sendRequest('task.submit.abort', {}, REQUEST_TIMEOUT_MS, options);
        } catch {}
      }
      throw error;
    }
  }

  async getTaskStatus(taskId, target, afterSequence = 0) {
    if (!this.connected || !this.sessionKey) throw new Error('请先连接并认证本地计算内核。');
    const response = await this.sendRequest('task.status', { after_sequence: afterSequence }, REQUEST_TIMEOUT_MS,
      { taskId, target });
    if (response.status !== 'succeeded' || response.result?.task_id !== taskId) {
      throw new Error('内核返回的任务状态不匹配。');
    }
    return validateTaskStatus(response.result, taskId, afterSequence);
  }

  async getEdaStatus() {
    if (!this.connected || !this.sessionKey) throw new Error('请先连接并认证本地计算内核。');
    return this.sendRequest('eda.status.get', {}, EDA_STATUS_TIMEOUT_MS);
  }

  async getEdaExtensionStatus() {
    if (!this.connected || !this.sessionKey) throw new Error('请先连接并认证本地计算内核。');
    return this.sendRequest('eda.extension.status.get', {}, EDA_STATUS_TIMEOUT_MS);
  }

  async getEdaCapabilities() {
    if (!this.connected || !this.sessionKey) throw new Error('请先连接并认证本地计算内核。');
    return this.sendRequest('eda.capabilities.get', {}, EDA_STATUS_TIMEOUT_MS);
  }

  async cancelTask(taskId, target) {
    if (!this.connected || !this.sessionKey) throw new Error('请先连接并认证本地计算内核。');
    const response = await this.sendRequest('task.cancel', {}, REQUEST_TIMEOUT_MS, { taskId, target });
    if (!['succeeded', 'cancel_requested'].includes(response.status) || response.result?.task_id !== taskId ||
      !['cancel_requested', 'succeeded', 'failed', 'cancelled', 'outcome_unknown'].includes(response.result.status)) {
      throw new Error('内核没有确认取消请求。');
    }
    return response.result;
  }

  disconnect() {
    this.stopHealthMonitor();
    this.connected = false;
    this.sessionKey = null;
    this.chunkedSubmitSupported = false;
    this.chunkedIpcCapabilityStatus = 'unknown';
    this.kernelCapabilitiesFingerprint = null;
    if (this.connectionTimer !== null) {
      clearTimeout(this.connectionTimer);
      this.connectionTimer = null;
    }
    this.rejectConnect?.(new Error('内核连接已关闭。'));
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(new Error('内核连接已关闭。'));
      this.pending.delete(id);
    }
    if (!this.api?.sys_WebSocket?.close) return;
    try { this.api.sys_WebSocket.close(SOCKET_ID, 1000, 'user_or_retry'); } catch { /* connection may not exist */ }
  }

  failConnection(message) {
    this.disconnect();
    this.onState('disconnected', message);
  }
}

export const kernelClientContract = Object.freeze({ protocol: PROTOCOL, serviceUri: SERVICE_URI, socketId: SOCKET_ID });
