import { canonicalJson, createTaskId, sha256Hex, targetForSnapshot } from './ipc.js';
import { buildCapturePcbIrV1 } from './pcb-ir.js';

const FINISHED = new Set(['succeeded', 'failed', 'cancelled', 'unavailable']);
const TASK_JOURNAL_SCHEMA = 'pcb-agent-model-validation-task/1';
const TASK_JOURNAL_KEY = 'pcb-agent/model-validation-task/1';
const TASK_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const TASK_STATES = new Set(['submitting', 'accepted', 'running', 'cancel_requested', 'succeeded', 'failed', 'cancelled', 'outcome_unknown', 'unavailable']);
const TASK_TYPES = new Set(['model.validate', 'geometry.evaluate', 'bom.cost.optimize', 'manufacturing.cost.compare', 'design.autoplan', 'routing.ir.plan', 'routing.ir.retry', 'routing.freerouting.candidate']);

function hasOnlyKeys(value, keys) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).sort().join(',') === [...keys].sort().join(',');
}

async function validateTarget(target) {
  const digestKeys = ['adapter_id', 'editor_version', 'run_mode', 'project', 'board', 'documents'];
  if (!hasOnlyKeys(target, [...digestKeys, 'target_sha256']) ||
    typeof target.adapter_id !== 'string' || typeof target.editor_version !== 'string' || typeof target.run_mode !== 'string' ||
    !hasOnlyKeys(target.project, ['native_id', 'identity_sha256']) || typeof target.project.native_id !== 'string' || !SHA256_PATTERN.test(target.project.identity_sha256) ||
    !hasOnlyKeys(target.board, ['native_id', 'identity_sha256']) || typeof target.board.native_id !== 'string' || !SHA256_PATTERN.test(target.board.identity_sha256) ||
    !Array.isArray(target.documents) || target.documents.length !== 1 ||
    !hasOnlyKeys(target.documents[0], ['kind', 'native_id', 'source_sha256', 'capture_sha256']) ||
    !['schematic', 'pcb'].includes(target.documents[0].kind) || typeof target.documents[0].native_id !== 'string' ||
    !(target.documents[0].source_sha256 === null || SHA256_PATTERN.test(target.documents[0].source_sha256)) ||
    !SHA256_PATTERN.test(target.documents[0].capture_sha256) || !SHA256_PATTERN.test(target.target_sha256)) {
    throw new Error('task_store_history_invalid');
  }
  const digestFields = Object.fromEntries(digestKeys.map(key => [key, target[key]]));
  if (await sha256Hex(canonicalJson(digestFields)) !== target.target_sha256) throw new Error('task_store_history_invalid');
  return JSON.parse(JSON.stringify(target));
}

async function validateTaskJournal(value) {
  if (value === undefined) return { schema_version: TASK_JOURNAL_SCHEMA, task: null };
  if (!hasOnlyKeys(value, ['schema_version', 'task']) || value.schema_version !== TASK_JOURNAL_SCHEMA ||
    !(value.task === null || hasOnlyKeys(value.task, ['taskId', 'target', 'status']) ||
      hasOnlyKeys(value.task, ['taskId', 'target', 'status', 'error']) ||
      hasOnlyKeys(value.task, ['taskId', 'target', 'status', 'taskType']) ||
      hasOnlyKeys(value.task, ['taskId', 'target', 'status', 'taskType', 'error']))) {
    throw new Error('task_store_history_invalid');
  }
  if (value.task === null) return { schema_version: TASK_JOURNAL_SCHEMA, task: null };
  const { taskId, status } = value.task;
  if (typeof taskId !== 'string' || !TASK_ID_PATTERN.test(taskId) || !TASK_STATES.has(status) ||
    (value.task.taskType !== undefined && !TASK_TYPES.has(value.task.taskType))) {
    throw new Error('task_store_history_invalid');
  }
  if (Object.hasOwn(value.task, 'error') && (!['failed', 'unavailable'].includes(status) ||
    !hasOnlyKeys(value.task.error, ['code']) || typeof value.task.error.code !== 'string' ||
    value.task.error.code.length === 0 || value.task.error.code.length > 128 || /[\u0000-\u001f]/.test(value.task.error.code))) {
    throw new Error('task_store_history_invalid');
  }
  return {
    schema_version: TASK_JOURNAL_SCHEMA,
    task: {
      taskId, target: await validateTarget(value.task.target), status,
      ...(value.task.taskType ? { taskType: value.task.taskType } : {}),
      ...(value.task.error ? { error: { code: value.task.error.code } } : {}),
    },
  };
}

export function createStorageModelTaskStore(storage, key = TASK_JOURNAL_KEY) {
  if (typeof storage?.getExtensionUserConfig !== 'function' ||
    typeof storage?.setExtensionUserConfig !== 'function') throw new Error('task_store_storage_api_unavailable');
  let queue = Promise.resolve();
  const serialize = action => {
    const next = queue.then(action, action);
    queue = next.then(() => undefined, () => undefined);
    return next;
  };
  const read = async () => validateTaskJournal(await storage.getExtensionUserConfig(key));
  const write = async journal => {
    if (await storage.setExtensionUserConfig(key, journal) !== true) throw new Error('task_store_write_failed');
    if (canonicalJson(await read()) !== canonicalJson(journal)) throw new Error('task_store_readback_failed');
  };
  return {
    load: () => serialize(async () => (await read()).task),
    save: task => serialize(async () => {
      const journal = await validateTaskJournal({ schema_version: TASK_JOURNAL_SCHEMA, task });
      await write(journal);
    }),
  };
}

function sameScope(left, right) {
  return left?.project?.value?.uuid === right?.project?.value?.uuid &&
    left?.currentDocument?.value?.uuid === right?.currentDocument?.value?.uuid &&
    left?.currentDocument?.value?.documentType === right?.currentDocument?.value?.documentType &&
    left?.board?.value?.identity?.value === right?.board?.value?.identity?.value;
}

export function isFinishedTask(status) {
  return FINISHED.has(status);
}

export function taskConnectionRecoveryMessage(active, kernelConnected) {
  if (!active || kernelConnected === true || isFinishedTask(active.status)) return null;
  return `本机内核已断开；任务 ${active.taskId} 的结果尚未确认。显式重连后先刷新同一任务状态，不会自动续传或重提。`;
}

/**
 * Coordinate bounded, read-only model tasks. EDA writes are deliberately absent.
 * The target and task ID survive a lost reply so a user can query the same task
 * after reconnecting rather than silently submitting a second computation.
 */
export class ModelValidationTasks {
  constructor({ capture, getKernel, store, onCapture = () => {}, onUpdate = () => {}, onModelSubmitted = () => {} }) {
    this.capture = capture;
    this.getKernel = getKernel;
    this.store = store;
    this.onCapture = onCapture;
    this.onUpdate = onUpdate;
    this.onModelSubmitted = onModelSubmitted;
    this.busy = false;
    this.active = null;
    this.error = null;
    this.storageError = null;
    this.storageAvailable = false;
    this.ready = false;
    this.initializing = null;
  }

  publish() {
    this.onUpdate({ busy: this.busy, active: this.active, error: this.error, storageError: this.storageError,
      storageAvailable: this.storageAvailable, ready: this.ready });
  }

  async initialize() {
    if (this.ready) return;
    if (!this.initializing) {
      this.initializing = (async () => {
        try {
          if (typeof this.store?.load !== 'function' || typeof this.store?.save !== 'function') {
            throw new Error('task_store_storage_api_unavailable');
          }
          const saved = await this.store.load();
          if (saved) {
            const status = isFinishedTask(saved.status) ? saved.status : 'outcome_unknown';
            this.active = {
              taskId: saved.taskId, target: saved.target, status, requestSha256: null,
              taskType: saved.taskType || 'model.validate',
              inputSha256: null, payloadSha256: null, lastSequence: 0, events: [], result: null,
              resultSha256: null, error: saved.error ?? null,
            };
          }
          this.storageAvailable = true;
        } catch (error) {
          this.storageError = error instanceof Error ? error.message : 'task_store_load_failed';
        } finally {
          this.ready = true;
          this.publish();
        }
      })();
    }
    await this.initializing;
  }

  async persist(task) {
    if (!this.storageAvailable) throw new Error(this.storageError || 'task_store_storage_api_unavailable');
    const record = { taskId: task.taskId, target: task.target, status: task.status, taskType: task.taskType };
    if (['failed', 'unavailable'].includes(task.status) && typeof task.error?.code === 'string') {
      record.error = { code: task.error.code };
    }
    await this.store.save(record);
  }

  requireKernel() {
    const kernel = this.getKernel();
    if (!kernel?.connected) throw new Error('请先连接并认证本地计算内核。');
    return kernel;
  }

  async perform(action) {
    if (this.busy) throw new Error('上一项任务请求尚未结束。');
    this.busy = true;
    this.error = null;
    this.publish();
    try {
      return await action();
    } catch (error) {
      this.error = error instanceof Error ? error.message : '任务请求失败。';
      throw error;
    } finally {
      this.busy = false;
      this.publish();
    }
  }

  async submit(displayedSnapshot) {
    return this.submitInput(displayedSnapshot, 'model.validate', async (fresh, target) =>
      buildCapturePcbIrV1(fresh, target));
  }

  async submitInput(displayedSnapshot, taskType, buildInput) {
    return this.perform(async () => {
      if (!TASK_TYPES.has(taskType) || typeof buildInput !== 'function') throw new Error('计算任务类型不支持。');
      await this.initialize();
      if (!this.storageAvailable) throw new Error(this.storageError || 'task_store_storage_api_unavailable');
      const kernel = this.requireKernel();
      if (this.active && !isFinishedTask(this.active.status)) {
        throw new Error('当前任务尚未确认结束；请先读取状态或请求取消。');
      }
      // Validate what the user saw before doing any new work. The current focus
      // may change while the user is inspecting another editor tab.
      await targetForSnapshot(displayedSnapshot);
      const fresh = await this.capture();
      this.onCapture(fresh);
      if (!sameScope(displayedSnapshot, fresh)) {
        throw new Error('当前 EDA 工程、Board 或焦点文档已变化。已刷新显示，请核对后重新提交。');
      }
      const target = await targetForSnapshot(fresh);
      const input = await buildInput(fresh, target);
      if (this.getKernel() !== kernel || !kernel.connected) throw new Error('捕获期间内核连接已变化，请重新连接后提交。');
      const taskId = createTaskId();
      const task = {
        taskId,
        taskType,
        target,
        status: 'submitting',
        requestSha256: null,
        inputSha256: await sha256Hex(canonicalJson(input)),
        payloadSha256: input.payload_sha256 ?? null,
        lastSequence: 0,
        events: [],
        result: null,
        resultSha256: null,
        error: null,
      };
      await this.persist(task);
      this.active = task;
      this.publish();
      try {
        const accepted = await kernel.submitTask(taskType, input, target, 30_000, taskId);
        if (accepted.taskId !== taskId) throw new Error('内核接受的任务 ID 与提交不一致。');
        this.active.status = accepted.status;
        this.active.requestSha256 = accepted.requestSha256;
        await this.persist(this.active);
      } catch (error) {
        if (error?.name === 'KernelResponseError' && typeof error.code === 'string' && error.code.length > 0) {
          this.active.status = 'failed';
          this.active.error = { code: error.code };
        } else {
          this.active.status = 'outcome_unknown';
          this.active.error = null;
        }
        await this.persist(this.active);
        throw error;
      }
      if (taskType === 'model.validate') this.onModelSubmitted(input, fresh);
      return this.active;
    });
  }

  async refresh() {
    return this.perform(async () => {
      await this.initialize();
      const kernel = this.requireKernel();
      if (!this.active) throw new Error('尚无可查询的任务。');
      const current = this.active;
      let status;
      try {
        status = await kernel.getTaskStatus(current.taskId, current.target, current.lastSequence);
      } catch (error) {
        if (error?.code !== 'task_not_found') throw error;
        current.status = 'unavailable';
        current.error = { code: 'task_result_unavailable_after_reconnect' };
        current.result = null;
        current.resultSha256 = null;
        await this.persist(current);
        return current;
      }
      // KernelConnection validates the authenticated status and ordered event
      // cursor before handing it to this presentation controller.
      current.status = status.status;
      current.lastSequence = status.last_sequence;
      current.events = [...current.events, ...status.events].slice(-50);
      current.result = status.result ?? null;
      current.resultSha256 = status.result_sha256 ?? null;
      current.error = status.error ?? null;
      await this.persist(current);
      return current;
    });
  }

  async cancel() {
    return this.perform(async () => {
      await this.initialize();
      const kernel = this.requireKernel();
      if (!this.active) throw new Error('尚无可取消的任务。');
      if (isFinishedTask(this.active.status)) throw new Error('当前任务已结束。');
      const result = await kernel.cancelTask(this.active.taskId, this.active.target);
      this.active.status = result.status;
      await this.persist(this.active);
      return this.active;
    });
  }
}
