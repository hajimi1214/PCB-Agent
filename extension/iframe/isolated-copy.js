const TRUSTED_COPIES = new WeakSet();
const TRUSTED_BINDINGS = new WeakSet();
const MAX_ARCHIVE_SIZE = 100 * 1024 * 1024;
import { classifyLocalDesignSource, SOURCE_FORMAT_ERROR_SCHEMA } from './import-source.js';
const REGISTRATION_KEY = ['pcb-agent', 'isolated-copy', 'registration', 'v1'].join('/');
const REGISTRATION_SCHEMA = ['pcb-agent', 'copy', 'registration', 'v1'].join('/');
const PREFLIGHT_SCHEMA = ['pcb-agent', 'isolated-copy', 'preflight', 'v1'].join('/');

function fail(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function validRegistration(value) {
  return isRecord(value) && Object.keys(value).sort().join(',') ===
    'board_count,project_uuid,registered_at,schema,source_archive_sha256' &&
    value.schema === REGISTRATION_SCHEMA && typeof value.project_uuid === 'string' && value.project_uuid &&
    Number.isSafeInteger(value.board_count) && value.board_count >= 1 && value.board_count <= 64 &&
    typeof value.source_archive_sha256 === 'string' && /^[a-f0-9]{64}$/.test(value.source_archive_sha256) &&
    Number.isSafeInteger(value.registered_at) && value.registered_at >= 0;
}

function linkedBoardTree(projectUuid, boards, expectedCount = null) {
  return Array.isArray(boards) && boards.length >= 1 && boards.length <= 64 &&
    (expectedCount === null || boards.length === expectedCount) && boards.every(board =>
      board?.parentProjectUuid === projectUuid) && boards.some(board =>
      typeof board?.schematic?.uuid === 'string' && board.schematic.uuid &&
      typeof board?.pcb?.uuid === 'string' && board.pcb.uuid);
}

function requireApi(api, paths) {
  if (!isRecord(api) || paths.some(path => {
    let value = api;
    for (const key of path.split('.')) value = value?.[key];
    return typeof value !== 'function';
  })) throw fail('isolated_copy_api_unavailable');
}

function localMode(api) {
  const environment = api.sys_Environment;
  try {
    if (environment.isClient() !== true || environment.isJLCEDAProEdition() !== true) {
      throw fail('isolated_copy_pro_desktop_required');
    }
    const modes = [environment.isOnlineMode(), environment.isHalfOfflineMode(), environment.isOfflineMode()];
    if (modes.some(value => typeof value !== 'boolean') || modes.filter(Boolean).length !== 1) {
      throw fail('isolated_copy_eda_mode_unknown');
    }
    if (!modes[2]) throw fail('isolated_copy_requires_offline_mode');
  } catch (error) {
    if (typeof error?.code === 'string') throw error;
    throw fail('isolated_copy_eda_mode_unknown');
  }
}

export async function inspectIsolatedCopyPreflight(api) {
  const requiredPaths = [
    'sys_Environment.isClient', 'sys_Environment.isJLCEDAProEdition',
    'sys_Environment.isOnlineMode', 'sys_Environment.isHalfOfflineMode',
    'sys_Environment.isOfflineMode', 'dmt_Project.getCurrentProjectInfo',
  ];
  const missing = requiredPaths.filter(path => {
    let value = api;
    for (const key of path.split('.')) value = value?.[key];
    return typeof value !== 'function';
  });
  if (missing.length) {
    return Object.freeze({ schema: PREFLIGHT_SCHEMA, status: 'blocked', mode: 'unknown',
      project_selected: 'unknown', can_import: false, blockers: ['isolated_copy_api_unavailable'],
      next_steps: ['等待嘉立创 EDA Pro 面板提供环境与当前工程读取 API；不要选择归档或尝试写回。'] });
  }
  let isClient;
  let isPro;
  let modes;
  try {
    isClient = api.sys_Environment.isClient();
    isPro = api.sys_Environment.isJLCEDAProEdition();
    modes = [api.sys_Environment.isOnlineMode(), api.sys_Environment.isHalfOfflineMode(),
      api.sys_Environment.isOfflineMode()];
  } catch {
    return Object.freeze({ schema: PREFLIGHT_SCHEMA, status: 'unknown', mode: 'unknown',
      project_selected: 'unknown', can_import: false, blockers: ['isolated_copy_eda_mode_unknown'],
      next_steps: ['重新打开 PCB-Agent 面板后再检查；无法确认模式前不要导入或写回。'] });
  }
  const blockers = [];
  const nextSteps = [];
  const mode = modes.every(value => typeof value === 'boolean') && modes.filter(Boolean).length === 1
    ? (modes[0] ? 'online' : modes[1] ? 'half_offline' : 'offline') : 'unknown';
  if (isClient !== true || isPro !== true) {
    blockers.push('isolated_copy_pro_desktop_required');
    nextSteps.push('请在嘉立创 EDA 专业版桌面客户端中打开 PCB-Agent；网页或标准版不能执行本地隔离导入。');
  }
  if (mode === 'unknown') {
    blockers.push('isolated_copy_eda_mode_unknown');
    nextSteps.push('请确认 EDA 模式可被面板读取；未知模式时保持写回关闭。');
  } else if (mode !== 'offline') {
    blockers.push('isolated_copy_requires_offline_mode');
    nextSteps.push('在 EDA 设置中切换到离线模式；PCB-Agent 不会自动切换，也不会上传归档。');
  }
  let projectSelected = 'unknown';
  try {
    const project = await api.dmt_Project.getCurrentProjectInfo();
    projectSelected = project?.uuid ? 'yes' : 'no';
    if (projectSelected === 'yes') {
      blockers.push('isolated_copy_requires_blank_session');
      nextSteps.push('关闭当前工程或使用空白 EDA 会话，再重新点击本检查；不会覆盖当前工程。');
    }
  } catch {
    blockers.push('isolated_copy_project_observation_failed');
    nextSteps.push('无法确认当前是否为空白会话；请重新打开面板后再检查，不要选择归档。');
  }
  const status = blockers.length ? 'blocked' : 'ready';
  if (!blockers.length) nextSteps.push('可以点击“导入本地隔离副本”，选择 .epro2 源文件和新的目标父目录。');
  return Object.freeze({ schema: PREFLIGHT_SCHEMA, status, mode, project_selected: projectSelected,
    can_import: status === 'ready', blockers: [...new Set(blockers)], next_steps: [...new Set(nextSteps)] });
}

function normalizeAbsolutePath(value, code) {
  if (typeof value !== 'string' || value.length < 3 || value.length > 4096 ||
    Array.from(value).some(character => character.charCodeAt(0) < 32) || /^(?:\\\\|\/\/)/.test(value)) throw fail(code);
  const path = value.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/\/$/, '');
  if (!/^[a-zA-Z]:\//.test(path) && !path.startsWith('/')) throw fail(code);
  if (path.split('/').some(part => part === '.' || part === '..')) throw fail(code);
  return path;
}

function basename(path) {
  return path.slice(path.lastIndexOf('/') + 1);
}

async function fileSha256(file) {
  if (!file || typeof file.arrayBuffer !== 'function' || !Number.isSafeInteger(file.size) ||
    file.size < 1 || file.size > MAX_ARCHIVE_SIZE) throw fail('isolated_copy_archive_invalid');
  const bytes = await file.arrayBuffer();
  if (!(bytes instanceof ArrayBuffer) || bytes.byteLength !== file.size) {
    throw fail('isolated_copy_archive_size_mismatch');
  }
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('');
}

export function requestEdaConfirmation({ api, message, title, confirmLabel, cancelLabel }) {
  if (typeof api?.sys_Dialog?.showConfirmationMessage !== 'function') {
    return Promise.reject(fail('isolated_copy_confirmation_unavailable'));
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    try {
      api.sys_Dialog.showConfirmationMessage(message, title, confirmLabel, cancelLabel, confirmed => {
        if (settled) return;
        settled = true;
        if (typeof confirmed !== 'boolean') reject(fail('isolated_copy_confirmation_unavailable'));
        else resolve(confirmed);
      });
    } catch {
      reject(fail('isolated_copy_confirmation_unavailable'));
    }
  });
}

export async function createIsolatedLocalCopy({ api, confirm }) {
  requireApi(api, [
    'sys_Environment.isClient', 'sys_Environment.isJLCEDAProEdition',
    'sys_Environment.isOnlineMode', 'sys_Environment.isHalfOfflineMode', 'sys_Environment.isOfflineMode',
    'dmt_Project.getCurrentProjectInfo', 'dmt_Project.openProject', 'dmt_Project.waitForReady',
    'dmt_Board.getAllBoardsInfo', 'sys_FileSystem.openReadFilePathDialog',
    'sys_FileSystem.openReadFolderPathDialog', 'sys_FileSystem.readFileFromFileSystem',
    'sys_FileSystem.existsPathInFileSystem', 'sys_FileManager.importProjectByProjectFile',
  ]);
  if (typeof confirm !== 'function') throw fail('isolated_copy_confirmation_unavailable');
  localMode(api);
  let projectBefore;
  try { projectBefore = await api.dmt_Project.getCurrentProjectInfo(); }
  catch { throw fail('isolated_copy_project_observation_failed'); }
  if (projectBefore?.uuid) throw fail('isolated_copy_requires_blank_session');
  let sourcePathValue;
  try { sourcePathValue = await api.sys_FileSystem.openReadFilePathDialog('.epro2', false); }
  catch { throw fail('isolated_copy_file_picker_unavailable'); }
  if (sourcePathValue === undefined) throw fail('isolated_copy_cancelled');
  const sourcePath = normalizeAbsolutePath(sourcePathValue, 'isolated_copy_source_path_invalid');
  const sourceType = classifyLocalDesignSource(sourcePath);
  if (sourceType.status !== 'supported') {
    const error = fail(sourceType.code);
    error.schema = SOURCE_FORMAT_ERROR_SCHEMA;
    error.source_format = sourceType.format;
    error.source_reason = sourceType.reason;
    error.read_performed = false;
    error.upload_performed = false;
    error.source_modified = false;
    error.retry_allowed = true;
    throw Object.freeze(error);
  }
  let file;
  try { file = await api.sys_FileSystem.readFileFromFileSystem(sourcePath); }
  catch { throw fail('isolated_copy_file_read_unavailable'); }
  const archiveSha256 = await fileSha256(file);
  let targetParentValue;
  try { targetParentValue = await api.sys_FileSystem.openReadFolderPathDialog(); }
  catch { throw fail('isolated_copy_target_picker_unavailable'); }
  if (targetParentValue === undefined) throw fail('isolated_copy_cancelled');
  const targetParent = normalizeAbsolutePath(targetParentValue, 'isolated_copy_target_path_invalid');
  const targetDirectory = `${targetParent}/pcb-agent-isolated-${archiveSha256.slice(0, 16)}`;
  let targetExists;
  try { targetExists = await api.sys_FileSystem.existsPathInFileSystem(targetDirectory); }
  catch { throw fail('isolated_copy_target_check_unavailable'); }
  if (targetExists) throw fail('isolated_copy_target_already_exists');
  try {
    if (await confirm({
      archive_name: basename(sourcePath),
      archive_size: file.size,
      destination_name: basename(targetDirectory),
      local_only: true,
    }) !== true) throw fail('isolated_copy_cancelled');
  } catch (error) {
    if (typeof error?.code === 'string') throw error;
    throw fail('isolated_copy_confirmation_unavailable');
  }
  localMode(api);
  try {
    projectBefore = await api.dmt_Project.getCurrentProjectInfo();
    targetExists = await api.sys_FileSystem.existsPathInFileSystem(targetDirectory);
  } catch {
    throw fail('isolated_copy_precondition_recheck_failed');
  }
  if (projectBefore?.uuid || targetExists) throw fail('isolated_copy_target_changed');
  let imported;
  try {
    imported = await api.sys_FileManager.importProjectByProjectFile(
      file, 'JLCEDA Pro', { associateFootprint: true, associate3DModel: false },
      { operation: 'Offline Client Local Path', folderPath: targetDirectory, fileFormat: 'eprj3' },
    );
  } catch {
    const error = fail('isolated_copy_import_outcome_unknown');
    error.project_may_exist = true;
    error.retry_allowed = false;
    error.destination_name = basename(targetDirectory);
    throw error;
  }
  if (typeof imported?.uuid !== 'string' || !imported.uuid) {
    const error = fail('isolated_copy_import_outcome_unknown');
    error.project_may_exist = true;
    error.retry_allowed = false;
    error.destination_name = basename(targetDirectory);
    throw error;
  }
  try {
    const opened = await api.dmt_Project.openProject(imported.uuid);
    const ready = opened === true && await api.dmt_Project.waitForReady(imported.uuid, 60000) === true;
    const project = ready ? await api.dmt_Project.getCurrentProjectInfo() : null;
    const boards = ready ? await api.dmt_Board.getAllBoardsInfo() : null;
    localMode(api);
    const hasLinkedBoardDocuments = linkedBoardTree(imported.uuid, boards);
    if (!ready || project?.uuid !== imported.uuid || !Array.isArray(boards) ||
      !linkedBoardTree(imported.uuid, boards) || !hasLinkedBoardDocuments) {
      throw fail('isolated_copy_project_tree_incomplete');
    }
    const copy = Object.freeze({
      status: 'local_copy_ready',
      project_uuid: imported.uuid,
      board_count: boards.length,
      source_archive_sha256: archiveSha256,
    });
    TRUSTED_COPIES.add(copy);
    return copy;
  } catch {
    const error = fail('isolated_copy_project_tree_incomplete');
    error.project_uuid = imported.uuid;
    error.project_may_exist = true;
    error.retry_allowed = false;
    error.destination_name = basename(targetDirectory);
    throw error;
  }
}

export async function registerIsolatedCopy(storage, copy) {
  if (!TRUSTED_COPIES.has(copy) || typeof storage?.getExtensionUserConfig !== 'function' ||
    typeof storage?.setExtensionUserConfig !== 'function') throw fail('isolated_copy_registration_unavailable');
  const value = {
    schema: REGISTRATION_SCHEMA, project_uuid: copy.project_uuid, board_count: copy.board_count,
    registered_at: Date.now(), source_archive_sha256: copy.source_archive_sha256,
  };
  if (!validRegistration(value) || await storage.setExtensionUserConfig(REGISTRATION_KEY, value) !== true) {
    throw fail('isolated_copy_registration_write_failed');
  }
  const readback = await storage.getExtensionUserConfig(REGISTRATION_KEY);
  if (!validRegistration(readback) || JSON.stringify(readback) !== JSON.stringify(value)) {
    throw fail('isolated_copy_registration_readback_failed');
  }
  return value;
}

export async function restoreIsolatedCopyFromRegistration({ api, storage }) {
  if (typeof storage?.getExtensionUserConfig !== 'function' ||
    typeof api?.dmt_Project?.getCurrentProjectInfo !== 'function' ||
    typeof api?.dmt_Board?.getAllBoardsInfo !== 'function') {
    throw fail('isolated_copy_registration_unavailable');
  }
  const registration = await storage.getExtensionUserConfig(REGISTRATION_KEY);
  if (registration === undefined || registration === null) return null;
  if (!validRegistration(registration)) throw fail('isolated_copy_registration_invalid');
  localMode(api);
  const project = await api.dmt_Project.getCurrentProjectInfo();
  const boards = await api.dmt_Board.getAllBoardsInfo();
  if (project?.uuid !== registration.project_uuid || !linkedBoardTree(
    registration.project_uuid, boards, registration.board_count)) {
    throw fail('isolated_copy_registration_target_mismatch');
  }
  const copy = Object.freeze({
    status: 'local_copy_ready', project_uuid: registration.project_uuid,
    board_count: registration.board_count, source_archive_sha256: registration.source_archive_sha256,
  });
  TRUSTED_COPIES.add(copy);
  return copy;
}

export function bindIsolatedCopyToTarget(copy, target) {
  if (!TRUSTED_COPIES.has(copy) || target?.project?.native_id !== copy.project_uuid ||
    !Array.isArray(target?.documents) || target.documents.length !== 1 ||
    target.documents[0]?.kind !== 'pcb' || typeof target.target_sha256 !== 'string') return null;
  const binding = Object.freeze({
    status: 'bound',
    isolated: true,
    original_read_only: true,
    project_uuid: copy.project_uuid,
    target: JSON.parse(JSON.stringify(target)),
  });
  TRUSTED_BINDINGS.add(binding);
  return binding;
}

export function isTrustedIsolatedCopyBinding(binding) {
  return TRUSTED_BINDINGS.has(binding);
}
