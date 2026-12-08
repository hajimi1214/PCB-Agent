import { captureCurrentScope } from './capture.js';
import { createStorageAttemptStore, NativeEditExecutor } from './edit.js';
import { KernelConnection } from './ipc.js';
import { createStorageModelTaskStore, ModelValidationTasks, isFinishedTask } from './tasks.js';

const byId = id => document.getElementById(id);
const refreshButton = byId('refresh');
const inventory = byId('inventory');
let lastSnapshot = null;
let kernel = null;
let modelTasks = null;
let nativeEditExecutor = null;
let nativeEditApi = null;
let editInitializationError = null;
let editComponents = [];
let preparedEdit = null;
const registeredEditTargets = new Map();
let nativeEditBinding = null;
let editBusy = false;
let editRevision = 0;

function showMessage(text, tone = 'neutral') {
  byId('message').textContent = text;
  const state = byId('runtime-state');
  state.textContent = tone === 'good' ? '已读取' : tone === 'bad' ? '读取失败' : '等待读取';
  state.className = `pill ${tone}`;
}

function setKernelState(state, message) {
  const badge = byId('kernel-state');
  badge.textContent = state === 'connected' ? '已认证' : state === 'connecting' ? '连接中' : '未连接';
  badge.className = `pill ${state === 'connected' ? 'good' : state === 'connecting' ? 'neutral' : state === 'disconnected' ? 'bad' : 'neutral'}`;
  byId('kernel-message').textContent = message;
}

function kernelStateChanged(state, message) {
  setKernelState(state, message);
  if (state !== 'connected') clearNativeEditBinding();
  renderEditStatus(lastSnapshot);
  if (modelTasks) renderTaskState({ busy: modelTasks.busy, active: modelTasks.active, error: modelTasks.error });
}

function textFact(fact, formatter = value => String(value)) {
  if (fact?.status !== 'observed') return '未知';
  return formatter(fact.value);
}

function countFact(fact) {
  return textFact(fact, value => String(value.count));
}

function setCount(id, scopeId, fact) {
  byId(id).textContent = countFact(fact);
  byId(scopeId).textContent = fact?.status === 'observed'
    ? fact.value.scope.replaceAll('_', ' ')
    : fact?.reason || 'unknown';
}

function addCell(row, label, fact, formatter) {
  const cell = document.createElement('div');
  cell.className = 'inventory-cell';
  const caption = document.createElement('span');
  caption.className = 'inventory-label';
  caption.textContent = label;
  const value = document.createElement('span');
  value.textContent = textFact(fact, formatter);
  if (fact?.status !== 'observed') value.title = fact?.reason || '未观测';
  row.append(caption, value);
}

function formatPin(pin) {
  const number = textFact(pin.number, value => value);
  const pinName = textFact(pin.name, value => value);
  const nc = pin.noConnect?.status === 'observed' ? (pin.noConnect.value ? ' · NC' : '') : ' · NC 未知';
  return `${number}${pinName !== '未知' ? ` ${pinName}` : ''}${nc}`;
}

function formatPad(pad) {
  const id = textFact(pad.primitiveId, value => value);
  const number = textFact(pad.number, value => value);
  const net = textFact(pad.net, value => value);
  const layer = textFact(pad.layer, value => String(value));
  return `Pad ${id} / ${number} / Net ${net} / Layer ${layer}`;
}

function observedComponentId(fact) {
  if (fact?.status !== 'observed') return { observed: false };
  if (typeof fact.value !== 'string' || fact.value.trim().length === 0) {
    return { observed: true, invalid: true };
  }
  return { observed: true, id: fact.value };
}

// Only attach a Pad if its observed ownership evidence resolves to one
// existing, unique component. Orphaned, conflicting and empty IDs remain
// visible in the separate unassociated summary.
function groupPadsByComponent(components, pads) {
  const idCounts = new Map();
  for (const component of components || []) {
    const identity = observedComponentId(component?.primitiveId);
    if (!identity.id) continue;
    idCounts.set(identity.id, (idCounts.get(identity.id) || 0) + 1);
  }

  const byComponent = new Map();
  const unassociated = [];
  for (const pad of pads || []) {
    const componentFact = observedComponentId(pad?.componentPrimitiveId);
    const parentFact = observedComponentId(pad?.parentComponentPrimitiveId);
    let reason = null;
    if ((componentFact.observed && componentFact.invalid) || (parentFact.observed && parentFact.invalid)) {
      reason = '组件 ID 为空或无效';
    } else {
      const owners = [componentFact.id, parentFact.id].filter(Boolean);
      const uniqueOwners = new Set(owners);
      if (uniqueOwners.size > 1) {
        reason = '组件归属证据冲突';
      } else if (uniqueOwners.size === 0) {
        reason = '组件归属未观测';
      } else {
        const [id] = uniqueOwners;
        const count = idCounts.get(id) || 0;
        if (count === 0) reason = '引用器件不存在';
        else if (count > 1) reason = '器件 ID 不唯一';
        else {
          const list = byComponent.get(id) || [];
          list.push(pad);
          byComponent.set(id, list);
        }
      }
    }
    if (reason) unassociated.push({ pad, reason });
  }
  return { byComponent, unassociated };
}

// A pin can only be shown under a component when its observed owner resolves
// to exactly one observed component.  An unknown owner is deliberately kept
// in a separate bucket; using the literal key "unknown" would attach every
// such pin to every component whose own ID is unknown.
function groupPinsByComponent(components, pins) {
  const idCounts = new Map();
  for (const component of components || []) {
    if (component?.primitiveId?.status !== 'observed') continue;
    const id = component.primitiveId.value;
    if (typeof id !== 'string' || id.length === 0) continue;
    idCounts.set(id, (idCounts.get(id) || 0) + 1);
  }
  const byComponent = new Map();
  const unassociated = [];
  for (const pin of pins || []) {
    const idFact = pin?.componentPrimitiveId;
    const id = idFact?.status === 'observed' && typeof idFact.value === 'string' && idFact.value.length > 0
      ? idFact.value : null;
    if (id !== null && idCounts.get(id) === 1) {
      const list = byComponent.get(id) || [];
      list.push(pin);
      byComponent.set(id, list);
    } else {
      unassociated.push(pin);
    }
  }
  return { byComponent, unassociated, idCounts };
}

export function renderInventory(snapshot) {
  inventory.replaceChildren();
  const scope = snapshot.currentDocument?.status === 'observed'
    ? snapshot.currentDocument.value.documentType === 3 ? 'PCB 文档' : snapshot.currentDocument.value.documentType === 1 ? '当前原理图页' : '其它文档'
    : '未知范围';
  byId('inventory-scope').textContent = scope;
  byId('inventory-scope').className = 'pill neutral';
  const components = snapshot.details?.components || [];
  const { byComponent: pinsByComponent, unassociated: unassociatedPins, idCounts: componentIdCounts } =
    groupPinsByComponent(components, snapshot.details?.pins || []);
  const { byComponent: padsByComponent, unassociated: unassociatedPads } =
    groupPadsByComponent(components, snapshot.details?.pads || []);

  const anyRows = components.length || pinsByComponent.size || unassociatedPins.length || padsByComponent.size || unassociatedPads.length || snapshot.details?.nets?.length;
  if (!anyRows) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = '当前 API 未返回可展示的对象；对应统计状态保留为未知。';
    inventory.append(empty);
    return;
  }

  for (const component of components) {
    const key = component.primitiveId?.status === 'observed'
      && typeof component.primitiveId.value === 'string'
      && component.primitiveId.value.length > 0
      && componentIdCounts.get(component.primitiveId.value) === 1
      ? component.primitiveId.value : null;
    const article = document.createElement('article');
    article.className = 'component-row';
    const heading = document.createElement('h3');
    const designator = textFact(component.designator, value => value);
    const name = textFact(component.name, value => value);
    heading.textContent = name === '未知' ? designator : `${designator} · ${name}`;
    const identity = document.createElement('small');
    identity.className = 'mono';
    identity.textContent = textFact(component.primitiveId, value => value);
    article.append(heading, identity);
    const facts = document.createElement('div');
    facts.className = 'inventory-grid';
    addCell(facts, '坐标 X', component.x, value => String(value));
    addCell(facts, '坐标 Y', component.y, value => String(value));
    addCell(facts, '旋转', component.rotation, value => `${value}°`);
    addCell(facts, '层', component.layer, value => String(value));
    article.append(facts);

    const pins = key === null ? [] : pinsByComponent.get(key) || [];
    if (pins.length) {
      const pinLine = document.createElement('p');
      pinLine.className = 'object-list';
      pinLine.textContent = `逻辑 Pin：${pins.map(formatPin).join('；')}`;
      article.append(pinLine);
    }

    const pads = key === null ? [] : padsByComponent.get(key) || [];
    if (pads.length) {
      const padLine = document.createElement('p');
      padLine.className = 'object-list';
      padLine.textContent = `物理 Pad：${pads.map(formatPad).join('；')}`;
      article.append(padLine);
    }
    inventory.append(article);
  }

  if (unassociatedPins.length) {
    const unassociated = document.createElement('p');
    unassociated.className = 'object-list';
    unassociated.textContent = `未关联或归属未知 Pin：${unassociatedPins.map(formatPin).join('；')}`;
    inventory.append(unassociated);
  }

  if (unassociatedPads.length) {
    const unassociated = document.createElement('p');
    unassociated.className = 'object-list';
    unassociated.textContent = `未关联或归属未知物理 Pad：${unassociatedPads.map(({ pad, reason }) => `${formatPad(pad)}（${reason}）`).join('；')}`;
    inventory.append(unassociated);
  }
  if (snapshot.details?.nets?.length) {
    const nets = document.createElement('p');
    nets.className = 'object-list';
    nets.textContent = `Net：${snapshot.details.nets.map(net => textFact(net.name, value => value)).join('、')}`;
    inventory.append(nets);
  }
}

function renderSnapshot(snapshot) {
  clearNativeEditBinding();
  lastSnapshot = snapshot;
  if (snapshot.project?.status === 'observed') {
    byId('project-friendly-name').textContent = snapshot.project.value.friendlyName;
    byId('project-name').textContent = snapshot.project.value.name;
    byId('project-id').textContent = snapshot.project.value.uuid;
  } else {
    byId('project-friendly-name').textContent = '未知';
    byId('project-name').textContent = '未知';
    byId('project-id').textContent = '未知';
  }
  if (snapshot.currentDocument?.status === 'observed') {
    const document = snapshot.currentDocument.value;
    byId('document-id').textContent = `${document.documentType} / ${document.uuid}`;
  } else byId('document-id').textContent = '未知';

  if (snapshot.board?.status === 'observed') {
    byId('board-name').textContent = snapshot.board.value.name.value;
    byId('board-id').textContent = `${snapshot.board.value.parentProjectUuid.value} / ${snapshot.board.value.schematicUuid.value} / ${snapshot.board.value.pcbUuid.value}`;
  } else {
    byId('board-name').textContent = '未知';
    byId('board-id').textContent = snapshot.board?.reason || '未知';
  }
  setCount('components', 'components-scope', snapshot.statistics.components);
  setCount('pins', 'pins-scope', snapshot.statistics.logicalPins);
  setCount('pads', 'pads-scope', snapshot.statistics.physicalPads);
  setCount('nets', 'nets-scope', snapshot.statistics.nets);
  const nc = snapshot.statistics.explicitNoConnects;
  byId('no-connects').textContent = nc?.status === 'observed' ? String(nc.value.count) : '未知';
  byId('no-connects').title = nc?.reason || '';

  const unknownCount = Object.values(snapshot.statistics).filter(value => value.status !== 'observed').length;
  byId('coverage').textContent = unknownCount === 0 ? '本范围完整' : `${unknownCount} 项未知 / 不适用`;
  byId('coverage').className = unknownCount === 0 ? 'pill good' : 'pill neutral';
  const docType = snapshot.currentDocument?.status === 'observed' ? snapshot.currentDocument.value.documentType : null;
  const scope = docType === 3 ? 'PCB' : docType === 1 ? '当前原理图页' : '当前文档';
  showMessage(`已读取${scope}可观测字段。该统计只覆盖当前焦点文档；未知值不作推断。`, 'good');
  renderInventory(snapshot);
  renderEditForm(snapshot);
}

function observedEditComponents(snapshot) {
  if (snapshot?.currentDocument?.status !== 'observed' || snapshot.currentDocument.value.documentType !== 3) return [];
  const rows = Array.isArray(snapshot.details?.components) ? snapshot.details.components : [];
  const counts = new Map();
  for (const row of rows) {
    const id = row?.primitiveId?.status === 'observed' ? row.primitiveId.value : null;
    if (typeof id === 'string' && id.length > 0) counts.set(id, (counts.get(id) || 0) + 1);
  }
  return rows.filter(row => {
    const id = row?.primitiveId?.status === 'observed' ? row.primitiveId.value : null;
    return typeof id === 'string' && id.length > 0 && counts.get(id) === 1 &&
      ['designator', 'x', 'y', 'rotation', 'layer'].every(field => row[field]?.status === 'observed') &&
      typeof row.designator.value === 'string' &&
      ['x', 'y', 'rotation'].every(field => typeof row[field].value === 'number' && Number.isFinite(row[field].value));
  });
}

function observedEditNets(snapshot) {
  if (snapshot?.currentDocument?.status !== 'observed' || snapshot.currentDocument.value.documentType !== 3) return [];
  const rows = Array.isArray(snapshot.details?.nets) ? snapshot.details.nets : [];
  const counts = new Map();
  for (const row of rows) {
    const name = row?.name?.status === 'observed' ? row.name.value : null;
    if (typeof name === 'string' && name.length > 0) counts.set(name, (counts.get(name) || 0) + 1);
  }
  return rows.filter(row => row?.name?.status === 'observed' &&
    typeof row.name.value === 'string' && row.name.value.length > 0 && counts.get(row.name.value) === 1);
}

function populateSelect(select, entries, valueFor, labelFor, previousValue = '') {
  const options = entries.map(entry => {
    const option = document.createElement('option');
    option.value = valueFor(entry);
    option.textContent = labelFor(entry);
    return option;
  });
  select.replaceChildren(...options);
  const selected = options.some(option => option.value === previousValue) ? previousValue : options[0]?.value || '';
  select.value = selected;
}

function currentEditOperation() {
  const value = id => {
    const raw = byId(id).value.trim();
    if (!raw) throw new Error(`${id}_required`);
    const number = Number(raw);
    if (!Number.isFinite(number)) throw new Error(`${id}_invalid`);
    return number;
  };
  if (byId('edit-operation').value === 'component.pose') {
    const primitiveId = byId('edit-component').value;
    if (!primitiveId) throw new Error('component_id_required');
    return {
      type: 'component.pose',
      primitiveId,
      x: value('edit-x'),
      y: value('edit-y'),
      rotation: value('edit-rotation'),
    };
  }
  if (byId('edit-operation').value !== 'copper.line.create' ||
    !nativeEditExecutor || typeof nativeEditExecutor.captureLineConstraints !== 'function') {
    throw new Error('line_constraints_unavailable');
  }
  const net = byId('edit-net').value;
  if (!net) throw new Error('existing_net_required');
  return {
    type: 'copper.line.create',
    net,
    layer: value('edit-layer'),
    startX: value('edit-line-start-x'),
    startY: value('edit-line-start-y'),
    endX: value('edit-line-end-x'),
    endY: value('edit-line-end-y'),
    lineWidth: value('edit-line-width'),
  };
}

function invalidatePreparedEdit() {
  editRevision += 1;
  preparedEdit = null;
  byId('edit-confirm').checked = false;
  byId('edit-confirm').disabled = true;
  byId('edit-apply').disabled = true;
}

function clearNativeEditBinding() {
  registeredEditTargets.clear();
  nativeEditBinding = null;
  invalidatePreparedEdit();
}

function updateEditControls() {
  let operationAvailable = false;
  try {
    currentEditOperation();
    operationAvailable = true;
  } catch {
    operationAvailable = false;
  }
  const currentPcb = lastSnapshot?.currentDocument?.status === 'observed' &&
    lastSnapshot.currentDocument.value.documentType === 3 && snapshotIdentityIsObserved(lastSnapshot);
  const hostProvided = Boolean(byId('edit-host-session').value.trim() && byId('edit-native-index').value.trim());
  byId('edit-check').disabled = editBusy || !nativeEditExecutor || !currentPcb || !kernel?.connected ||
    modelTasks?.busy || !hostProvided || !operationAvailable || Boolean(preparedEdit);
  byId('edit-confirm').disabled = editBusy || modelTasks?.busy || !nativeEditBinding || !preparedEdit || !kernel?.connected;
  byId('edit-apply').disabled = editBusy || modelTasks?.busy || !nativeEditBinding || !preparedEdit ||
    !kernel?.connected || !byId('edit-confirm').checked;
  byId('edit-operation').disabled = editBusy || modelTasks?.busy;
  byId('edit-pose-fields').disabled = editBusy || modelTasks?.busy;
  byId('edit-line-fields').disabled = true;
  byId('edit-host-session').disabled = editBusy;
  byId('edit-native-index').disabled = editBusy;
}

function renderEditForm(snapshot) {
  invalidatePreparedEdit();
  const previousComponent = byId('edit-component').value;
  const previousNet = byId('edit-net').value;
  editComponents = observedEditComponents(snapshot);
  const nets = observedEditNets(snapshot);
  populateSelect(byId('edit-component'), editComponents,
    row => row.primitiveId.value,
    row => `${row.designator.value} · ${row.primitiveId.value}`,
    previousComponent);
  populateSelect(byId('edit-net'), nets, row => row.name.value, row => row.name.value, previousNet);
  const component = editComponents.find(row => row.primitiveId.value === byId('edit-component').value);
  byId('edit-x').value = component ? String(component.x.value) : '';
  byId('edit-y').value = component ? String(component.y.value) : '';
  byId('edit-rotation').value = component ? String(component.rotation.value) : '';
  for (const id of ['edit-layer', 'edit-line-start-x', 'edit-line-start-y', 'edit-line-end-x', 'edit-line-end-y', 'edit-line-width']) {
    byId(id).value = '';
  }
  byId('edit-pose-fields').hidden = byId('edit-operation').value !== 'component.pose';
  byId('edit-line-fields').hidden = byId('edit-operation').value !== 'copper.line.create';
  renderEditStatus(snapshot);
}

function renderEditStatus(snapshot) {
  const isPcb = snapshot?.currentDocument?.status === 'observed' && snapshot.currentDocument.value.documentType === 3;
  byId('edit-state').textContent = !isPcb ? '需要当前 PCB' : editInitializationError ? '编辑持久存储不可用'
    : nativeEditBinding ? '目标绑定已验证' : '等待可信副本绑定';
  byId('edit-state').className = 'pill neutral';
  const reasons = [];
  if (!isPcb || !snapshotIdentityIsObserved(snapshot)) reasons.push('请先读取身份完整的当前 PCB');
  if (editInitializationError) reasons.push(`持久编辑日志不可用（${editInitializationError}）`);
  if (!nativeEditBinding) reasons.push('尚未从已认证内核取得与当前 EDA 会话和本地工程索引匹配的副本绑定');
  if (typeof nativeEditExecutor?.captureLineConstraints !== 'function') reasons.push('走线操作已禁用：未取得绑定当前目标的板框、线宽和可用信号层约束');
  byId('edit-message').textContent = `器件位置/角度仅在副本绑定核验通过后开放。走线修改、删除及过孔操作尚无面板输入和目标绑定约束，当前不可用。${reasons.join('；')}。`;
  updateEditControls();
}

function initializeNativeEdit(api) {
  if (nativeEditApi === api && nativeEditExecutor) {
    renderEditForm(lastSnapshot);
    return;
  }
  nativeEditApi = api;
  clearNativeEditBinding();
  nativeEditExecutor = null;
  editInitializationError = null;
  try {
    const attemptStore = createStorageAttemptStore(api?.sys_Storage);
    nativeEditExecutor = new NativeEditExecutor({
      api,
      capture: () => captureCurrentScope(api),
      registeredTargets: registeredEditTargets,
      attemptStore,
    });
  } catch (error) {
    editInitializationError = error instanceof Error ? error.message : 'attempt_store_unavailable';
  }
  renderEditForm(lastSnapshot);
}

async function checkNativeEdit() {
  if (editBusy || byId('edit-check').disabled) return;
  invalidatePreparedEdit();
  editBusy = true;
  updateEditControls();
  const revision = editRevision;
  try {
    const operation = currentEditOperation();
    const registration = await requestNativeEditBinding();
    if (revision !== editRevision || !kernel?.connected) return;
    registeredEditTargets.set('active', registration);
    nativeEditBinding = registration;
    renderEditStatus(lastSnapshot);
    const prepared = await nativeEditExecutor.prepare('active', operation);
    if (revision !== editRevision || !kernel?.connected) return;
    preparedEdit = prepared;
    byId('edit-result').textContent = JSON.stringify({ status: prepared.status, operation: prepared.operation,
      attemptId: prepared.attemptId, targetId: prepared.targetId, confirmationSha256: prepared.confirmationSha256,
      persistence: prepared.persistence }, null, 2);
    byId('edit-state').textContent = '已准备，等待用户确认';
    byId('edit-state').className = 'pill neutral';
  } catch (error) {
    if (revision !== editRevision) return;
    registeredEditTargets.clear();
    nativeEditBinding = null;
    renderEditStatus(lastSnapshot);
    const reason = error instanceof Error ? error.message : 'edit_preflight_failed';
    byId('edit-result').textContent = JSON.stringify({ status: 'blocked', reason, write_dispatched: false }, null, 2);
    byId('edit-state').textContent = reason === 'registered_copy_required' ? '缺少可信副本登记' : '前置条件未满足';
    byId('edit-state').className = 'pill neutral';
  } finally {
    editBusy = false;
    updateEditControls();
  }
}

async function requestNativeEditBinding() {
  if (!kernel?.connected) throw new Error('kernel_not_authenticated');
  if (typeof kernel.getNativeEditTarget !== 'function') throw new Error('native_edit_binding_unavailable');
  return kernel.getNativeEditTarget(lastSnapshot, {
    hostSessionId: byId('edit-host-session').value.trim(),
    nativeIndex: byId('edit-native-index').value.trim(),
  });
}

async function applyNativeEdit() {
  if (editBusy || modelTasks?.busy || !kernel?.connected || !nativeEditBinding || !preparedEdit ||
    byId('edit-confirm').checked !== true) return;
  const prepared = preparedEdit;
  editBusy = true;
  invalidatePreparedEdit();
  updateEditControls();
  const revision = editRevision;
  let terminalEditState = null;
  try {
    const registration = await requestNativeEditBinding();
    if (revision !== editRevision || !kernel?.connected) return;
    registeredEditTargets.set('active', registration);
    nativeEditBinding = registration;
    renderEditStatus(lastSnapshot);
    const receipt = await nativeEditExecutor.apply({ targetId: prepared.targetId,
      attemptId: prepared.attemptId, confirmed: true, confirmationSha256: prepared.confirmationSha256 });
    byId('edit-result').textContent = JSON.stringify(receipt, null, 2);
    terminalEditState = receipt.status === 'succeeded'
      ? { text: '写后读回通过，尚未保存', tone: 'good' }
      : { text: '操作未通过', tone: 'bad' };
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'edit_apply_failed';
    byId('edit-result').textContent = JSON.stringify({ status: 'blocked', reason, write_dispatched: false }, null, 2);
    terminalEditState = { text: '执行未完成', tone: 'bad' };
  } finally {
    editBusy = false;
    clearNativeEditBinding();
    renderEditStatus(lastSnapshot);
    if (terminalEditState) {
      byId('edit-state').textContent = terminalEditState.text;
      byId('edit-state').className = `pill ${terminalEditState.tone}`;
    }
  }
}

const taskStatusText = Object.freeze({
  submitting: '正在提交', accepted: '已接受', running: '正在校验', cancel_requested: '取消请求中',
  succeeded: '校验完成', failed: '校验失败', cancelled: '已取消', outcome_unknown: '结果未知',
});

function renderTaskState(state) {
  state = {
    ready: modelTasks?.ready ?? false,
    storageAvailable: modelTasks?.storageAvailable ?? false,
    storageError: modelTasks?.storageError ?? null,
    ...state,
  };
  const active = state.active;
  const status = active?.status || 'idle';
  const badge = byId('task-state');
  badge.textContent = taskStatusText[status] || '等待操作';
  badge.className = `pill ${status === 'succeeded' ? 'good' : ['failed', 'outcome_unknown'].includes(status) ? 'bad' : 'neutral'}`;
  const storageMessage = state.storageError
    ? `任务存储不可用：${state.storageError}。仍可只读读取工程；任务提交已禁用。`
    : null;
  byId('task-message').textContent = state.error || storageMessage || (active
    ? `任务 ${active.taskId} · 输入摘要 ${active.inputSha256 ? `${active.inputSha256.slice(0, 16)}…` : '重启后未保存'} · 事件 ${active.lastSequence}`
    : state.ready === false ? '正在恢复本地任务记录…' : '需要先读取工程身份并连接本地计算内核。');
  const result = active?.result;
  const receipt = result
    ? { result_sha256: active.resultSha256, diagnostics: result.diagnostics ?? [], diagnostic_count: result.diagnostic_count, schema_id: result.schema_id, schema_version: result.schema_version }
    : active?.error ?? active?.events ?? null;
  byId('task-result').textContent = receipt ? JSON.stringify(receipt, null, 2) : '尚无任务结果。';
  byId('submit-ir').disabled = state.busy || state.ready === false || !state.storageAvailable || !kernel?.connected || Boolean(active && !isFinishedTask(active.status));
  byId('refresh-task').disabled = state.busy || !kernel?.connected || !active;
  byId('cancel-task').disabled = state.busy || !kernel?.connected || !active || isFinishedTask(active.status) || active.status === 'outcome_unknown' || active.status === 'cancel_requested';
}

function initializeModelTasks() {
  if (modelTasks) return;
  let store;
  try {
    store = createStorageModelTaskStore(globalThis.eda?.sys_Storage);
  } catch (error) {
    modelTasks = new ModelValidationTasks({ capture: async () => { throw error; }, getKernel: () => kernel, onUpdate: renderTaskState });
    modelTasks.storageError = error instanceof Error ? error.message : 'task_store_storage_api_unavailable';
    modelTasks.ready = true;
    modelTasks.publish();
    return;
  }
  modelTasks = new ModelValidationTasks({
    capture: async () => {
      const api = globalThis.eda;
      if (!api) throw new Error('此 IFrame 未发现嘉立创 EDA API。');
      const snapshot = await captureCurrentScope(api);
      if (snapshot.status !== 'observed') throw new Error(snapshot.diagnostics[0] || '当前工程数据不可用。');
      return snapshot;
    },
    getKernel: () => kernel,
    store,
    onCapture: renderSnapshot,
    onUpdate: renderTaskState,
  });
  void modelTasks.initialize();
}

async function runTaskAction(action) {
  try {
    await action();
  } catch (error) {
    const state = {
      busy: false,
      active: modelTasks?.active ?? null,
      error: error instanceof Error ? error.message : '任务请求失败。',
    };
    renderTaskState(state);
  }
}

async function readCurrentDocument() {
  if (editBusy || refreshButton.getAttribute('aria-busy') === 'true') return;
  clearNativeEditBinding();
  updateEditControls();
  refreshButton.setAttribute('aria-busy', 'true');
  showMessage('读取当前 EDA 工程、焦点文档和支持的数据对象…');
  try {
    const api = globalThis.eda;
    if (!api) throw new Error('此 IFrame 未发现 globalThis.eda；iframe 到 EDA API 的宿主桥接尚未验证。');
    const snapshot = await captureCurrentScope(api);
    if (snapshot.status !== 'observed') throw new Error(snapshot.diagnostics[0] || '当前工程数据不可用。');
    renderSnapshot(snapshot);
    initializeNativeEdit(api);
    if (!kernel) {
      kernel = new KernelConnection(api, kernelStateChanged);
      initializeModelTasks();
    }
  } catch (error) {
    lastSnapshot = null;
    renderEditForm(null);
    const message = error instanceof Error ? error.message : '读取失败，错误详情未知。';
    showMessage(message, 'bad');
  } finally {
    refreshButton.removeAttribute('aria-busy');
  }
}

async function connectKernel() {
  const api = globalThis.eda;
  const tokenInput = byId('pairing-token');
  const token = tokenInput.value;
  tokenInput.value = '';
  if (!api) {
    kernel?.disconnect();
    clearNativeEditBinding();
    renderEditStatus(lastSnapshot);
    setKernelState('disconnected', 'IFrame 未发现 globalThis.eda，当前环境无法访问官方 WebSocket API。');
    return;
  }
  if (!snapshotIdentityIsObserved(lastSnapshot)) {
    kernel?.disconnect();
    clearNativeEditBinding();
    renderEditStatus(lastSnapshot);
    setKernelState('disconnected', '请先读取工程身份；当前项目、Board 或文档身份不完整。');
    return;
  }
  if (!kernel) {
    kernel = new KernelConnection(api, kernelStateChanged);
    initializeModelTasks();
  }
  try {
    await kernel.connect(token, {
      extensionUuid: 'fc2772281b9343f9ad5a1fdcf366c810',
      extensionVersion: '0.1.0',
      coreVersion: '0.1.0',
    });
    renderTaskState({ busy: false, active: modelTasks.active, error: null });
  } catch {
    // Detailed status is presented by the client callback; do not log pairing material.
  }
}

function snapshotIdentityIsObserved(snapshot) {
  return snapshot?.project?.status === 'observed' && snapshot?.currentDocument?.status === 'observed' &&
    snapshot?.board?.status === 'observed';
}

byId('connect-kernel').addEventListener('click', connectKernel);
byId('disconnect-kernel').addEventListener('click', () => {
  kernel?.disconnect();
  clearNativeEditBinding();
  renderEditStatus(lastSnapshot);
  setKernelState('disconnected', '已关闭当前内核连接。');
  renderTaskState({ busy: false, active: modelTasks?.active ?? null, error: null });
});
refreshButton.addEventListener('click', readCurrentDocument);
byId('submit-ir').addEventListener('click', () => runTaskAction(() => modelTasks.submit(lastSnapshot)));
byId('refresh-task').addEventListener('click', () => runTaskAction(() => modelTasks.refresh()));
byId('cancel-task').addEventListener('click', () => runTaskAction(() => modelTasks.cancel()));
byId('edit-operation').addEventListener('change', () => {
  byId('edit-pose-fields').hidden = byId('edit-operation').value !== 'component.pose';
  byId('edit-line-fields').hidden = byId('edit-operation').value !== 'copper.line.create';
  invalidatePreparedEdit();
  updateEditControls();
});
byId('edit-component').addEventListener('change', () => {
  const component = editComponents.find(row => row.primitiveId.value === byId('edit-component').value);
  byId('edit-x').value = component ? String(component.x.value) : '';
  byId('edit-y').value = component ? String(component.y.value) : '';
  byId('edit-rotation').value = component ? String(component.rotation.value) : '';
  invalidatePreparedEdit();
  updateEditControls();
});
for (const id of ['edit-host-session', 'edit-native-index']) {
  byId(id).addEventListener('input', () => { clearNativeEditBinding(); renderEditStatus(lastSnapshot); });
  byId(id).addEventListener('change', () => { clearNativeEditBinding(); renderEditStatus(lastSnapshot); });
}
for (const id of ['edit-x', 'edit-y', 'edit-rotation', 'edit-net', 'edit-layer',
  'edit-line-start-x', 'edit-line-start-y', 'edit-line-end-x', 'edit-line-end-y', 'edit-line-width']) {
  byId(id).addEventListener('input', () => { invalidatePreparedEdit(); updateEditControls(); });
  byId(id).addEventListener('change', () => { invalidatePreparedEdit(); updateEditControls(); });
}
byId('edit-confirm').addEventListener('change', updateEditControls);
byId('edit-check').addEventListener('click', () => { void checkNativeEdit(); });
byId('edit-apply').addEventListener('click', () => { void applyNativeEdit(); });
renderEditForm(null);
renderTaskState({ busy: false, active: null, error: null });
readCurrentDocument();
