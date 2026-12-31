import assert from 'node:assert/strict';
import test from 'node:test';
import { buildDesignWorkflowSummary, formatDesignWorkflowSummary } from './design-workflow-summary.js';

const currentTargetSha256 = 'a'.repeat(64);
const capture = { status: 'observed', document_type: 'pcb' };
const pcbIr = { schema_id: 'pcb-agent-project-ir/1' };
const task = {
  taskId: 'task-current', taskType: 'design.autoplan', status: 'succeeded',
  target: { target_sha256: currentTargetSha256 },
};
const taskResult = {
  schema: 'pcb-agent-autodesign/1', layout_candidate_count: 3, eligible_candidate_count: 2,
  selected: { eligible: true, routing: {
    independent_verification: { status: 'pass' },
    summary: { length_mm_estimate: '12.375', via_count: 4 },
  } },
};

test('workflow summary follows the current capture through PCB-IR and verified candidate', () => {
  const summary = buildDesignWorkflowSummary({
    capture, currentTargetSha256, pcbIr, pcbIrTargetSha256: currentTargetSha256,
    task, taskResult, resultTaskId: task.taskId,
  });
  assert.equal(summary.status, 'candidate_verified');
  assert.deepEqual(summary.steps.map(item => item.status), ['ready', 'ready', 'ready', 'pass']);
  assert.equal(summary.steps[2].detail, '布局候选 3 个；通过硬门槛 2 个；选中方案估算长度 12.375 mm、过孔 4');
  assert.equal(summary.native_writeback, 'not_performed');
  assert.equal(summary.native_drc, 'not_verified');
  assert.match(formatDesignWorkflowSummary(summary), /独立软件复核 通过.*下一步：查看候选预览与审核摘要.*原生写回未执行，DRC\/制造未验证/);
});

test('stale PCB-IR and prior candidate cannot appear current after capture identity changes', () => {
  const summary = buildDesignWorkflowSummary({
    capture, currentTargetSha256: 'b'.repeat(64), pcbIr, pcbIrTargetSha256: currentTargetSha256,
    task, taskResult, resultTaskId: task.taskId,
  });
  assert.equal(summary.steps[0].status, 'ready');
  assert.equal(summary.steps[1].status, 'pending');
  assert.equal(summary.steps[2].status, 'pending');
  assert.equal(summary.steps[3].status, 'pending');
  assert.equal(summary.next_action, '生成本地 PCB-IR 预览');
});

test('running and unavailable tasks remain visibly distinct without automatic retry', () => {
  const running = buildDesignWorkflowSummary({
    capture, currentTargetSha256, pcbIr, pcbIrTargetSha256: currentTargetSha256,
    task: { ...task, status: 'running' }, taskResult: null, resultTaskId: null,
  });
  assert.equal(running.status, 'running');
  assert.equal(running.steps[2].status, 'running');
  assert.equal(running.next_action, '等待任务完成后读取状态');

  const unavailable = buildDesignWorkflowSummary({
    capture, currentTargetSha256, pcbIr, pcbIrTargetSha256: currentTargetSha256,
    task: { ...task, status: 'unavailable' }, taskResult: null, resultTaskId: null,
  });
  assert.equal(unavailable.steps[2].status, 'unknown');
  assert.match(unavailable.steps[2].detail, /不会自动重提/);
  assert.equal(unavailable.next_action, '检查当前失败/复核原因，再由用户重新提交任务');
});
