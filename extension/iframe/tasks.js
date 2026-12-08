import { canonicalJson, createTaskId, sha256Hex, targetForSnapshot } from './ipc.js';
import { buildCapturePcbIrV1 } from './pcb-ir.js';

const FINISHED = new Set(['succeeded', 'failed', 'cancelled']);

function sameScope(left, right) {
  return left?.project?.value?.uuid === right?.project?.value?.uuid &&
    left?.currentDocument?.value?.uuid === right?.currentDocument?.value?.uuid &&
    left?.currentDocument?.value?.documentType === right?.currentDocument?.value?.documentType &&
    left?.board?.value?.identity?.value === right?.board?.value?.identity?.value;
}

export function isFinishedTask(status) {
  return FINISHED.has(status);
}

/**
 * Coordinate bounded, read-only model tasks. EDA writes are deliberately absent.
 * The target and task ID survive a lost reply so a user can query the same task
 * after reconnecting rather than silently submitting a second computation.
 */
export class ModelValidationTasks {
  constructor({ capture, getKernel, onCapture = () => {}, onUpdate = () => {} }) {
    this.capture = capture;
    this.getKernel = getKernel;
    this.onCapture = onCapture;
    this.onUpdate = onUpdate;
    this.busy = false;
    this.active = null;
    this.error = null;
  }

  publish() {
    this.onUpdate({ busy: this.busy, active: this.active, error: this.error });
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
    return this.perform(async () => {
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
      const input = await buildCapturePcbIrV1(fresh, target);
      if (this.getKernel() !== kernel || !kernel.connected) throw new Error('捕获期间内核连接已变化，请重新连接后提交。');
      const taskId = createTaskId();
      this.active = {
        taskId,
        target,
        status: 'submitting',
        requestSha256: null,
        inputSha256: await sha256Hex(canonicalJson(input)),
        payloadSha256: input.payload_sha256,
        lastSequence: 0,
        events: [],
        result: null,
        resultSha256: null,
        error: null,
      };
      this.publish();
      try {
        const accepted = await kernel.submitTask('model.validate', input, target, 30_000, taskId);
        if (accepted.taskId !== taskId) throw new Error('内核接受的任务 ID 与提交不一致。');
        this.active.status = accepted.status;
        this.active.requestSha256 = accepted.requestSha256;
      } catch (error) {
        this.active.status = kernel.connected ? 'failed' : 'outcome_unknown';
        throw error;
      }
      return this.active;
    });
  }

  async refresh() {
    return this.perform(async () => {
      const kernel = this.requireKernel();
      if (!this.active) throw new Error('尚无可查询的任务。');
      const current = this.active;
      const status = await kernel.getTaskStatus(current.taskId, current.target, current.lastSequence);
      // KernelConnection validates the authenticated status and ordered event
      // cursor before handing it to this presentation controller.
      current.status = status.status;
      current.lastSequence = status.last_sequence;
      current.events = [...current.events, ...status.events].slice(-50);
      current.result = status.result ?? null;
      current.resultSha256 = status.result_sha256 ?? null;
      current.error = status.error ?? null;
      return current;
    });
  }

  async cancel() {
    return this.perform(async () => {
      const kernel = this.requireKernel();
      if (!this.active) throw new Error('尚无可取消的任务。');
      if (isFinishedTask(this.active.status)) throw new Error('当前任务已结束。');
      const result = await kernel.cancelTask(this.active.taskId, this.active.target);
      this.active.status = result.status;
      return this.active;
    });
  }
}
