const STATUS_LABELS = Object.freeze({
  ready: '已完成',
  pending: '待处理',
  running: '进行中',
  pass: '通过',
  blocked: '受阻',
  failed: '失败',
  unknown: '未知',
});

function step(id, label, status, detail) {
  return { id, label, status, detail };
}

function nonnegativeCount(value) {
  return Number.isSafeInteger(value) && value >= 0 ? String(value) : '未知';
}

function decimalEstimate(value) {
  return typeof value === 'string' && value.length <= 64 && /^\d+(?:\.\d+)?$/.test(value)
    ? value : '未知';
}

export function buildDesignWorkflowSummary({
  capture, currentTargetSha256, pcbIr, pcbIrTargetSha256, task, taskResult, resultTaskId,
} = {}) {
  const captureReady = capture?.status === 'observed' && capture.document_type === 'pcb' &&
    typeof currentTargetSha256 === 'string' && currentTargetSha256.length > 0;
  const pcbIrReady = captureReady && pcbIr?.schema_id === 'pcb-agent-project-ir/1' &&
    pcbIrTargetSha256 === currentTargetSha256;
  const sameTargetTask = captureReady && task?.target?.target_sha256 === currentTargetSha256;
  const designTask = sameTargetTask && task.taskType === 'design.autoplan';
  const currentResult = designTask && task.status === 'succeeded' && task.taskId === resultTaskId &&
    taskResult?.schema === 'pcb-agent-autodesign/1';
  const selected = currentResult ? taskResult.selected : null;
  const verification = selected?.routing?.independent_verification?.status ||
    selected?.independent_verification?.status || taskResult?.chosen?.independent_verification_status || 'unknown';
  const candidateCount = currentResult && Number.isSafeInteger(taskResult.layout_candidate_count) &&
    taskResult.layout_candidate_count >= 0 ? taskResult.layout_candidate_count : null;
  const eligibleCount = currentResult && Number.isSafeInteger(taskResult.eligible_candidate_count) &&
    taskResult.eligible_candidate_count >= 0 ? taskResult.eligible_candidate_count : null;

  const captureStep = step('capture', '只读 PCB 捕获', captureReady ? 'ready'
    : capture?.status === 'observed' ? 'blocked' : 'pending', captureReady ? '目标摘要已绑定当前捕获'
      : capture?.status === 'observed' ? '当前焦点不是 PCB' : '尚未完成当前 PCB 捕获');
  const irStep = step('pcb_ir', 'PCB-IR', pcbIrReady ? 'ready' : captureReady ? 'pending' : 'blocked',
    pcbIrReady ? '当前捕获已生成 PCB-IR' : captureReady ? '等待生成本地 PCB-IR 预览' : '需先读取当前 PCB');

  let candidateStatus = 'pending';
  let candidateDetail = '等待当前捕获的自动设计任务';
  if (designTask && ['submitting', 'accepted', 'running', 'cancel_requested'].includes(task.status)) {
    candidateStatus = 'running';
    candidateDetail = '当前目标任务仍在运行';
  } else if (currentResult) {
    candidateStatus = selected?.eligible === true ? 'ready' : 'blocked';
    candidateDetail = `布局候选 ${candidateCount ?? '未知'} 个；通过硬门槛 ${eligibleCount ?? '未知'} 个；` +
      `选中方案估算长度 ${decimalEstimate(selected?.routing?.summary?.length_mm_estimate)} mm、` +
      `过孔 ${nonnegativeCount(selected?.routing?.summary?.via_count)}`;
  } else if (designTask && ['failed', 'unavailable', 'outcome_unknown'].includes(task.status)) {
    candidateStatus = task.status === 'failed' ? 'failed' : 'unknown';
    candidateDetail = task.status === 'unavailable' ? '旧任务结果不可恢复；不会自动重提' : '当前任务没有可用的候选结果';
  } else if (captureReady && !sameTargetTask && task?.taskType === 'design.autoplan') {
    candidateDetail = '旧捕获任务已失效';
  }
  const candidateStep = step('candidate', '布局/布线候选', candidateStatus, candidateDetail);

  let verificationStatus = 'pending';
  let verificationDetail = '等待当前候选';
  if (currentResult && selected?.eligible === true && verification === 'pass') {
    verificationStatus = 'pass';
    verificationDetail = '选中候选的软件独立网格复核通过';
  } else if (currentResult && (selected?.eligible !== true || verification === 'fail')) {
    verificationStatus = 'failed';
    verificationDetail = '候选未通过资格或独立复核';
  } else if (currentResult && verification !== 'pass') {
    verificationStatus = 'unknown';
    verificationDetail = '复核状态不完整，不能作为通过候选';
  } else if (candidateStatus === 'running') {
    verificationStatus = 'running';
    verificationDetail = '候选计算尚未结束';
  } else if (candidateStatus === 'unknown') {
    verificationStatus = 'unknown';
    verificationDetail = '没有可复核的当前任务结果';
  }
  const verificationStep = step('independent_verification', '独立软件复核', verificationStatus, verificationDetail);

  let nextAction;
  if (!captureReady) nextAction = capture?.status === 'observed'
    ? '切换到 PCB 文档后重新读取' : '读取当前 PCB 文档';
  else if (!pcbIrReady) nextAction = '生成本地 PCB-IR 预览';
  else if (candidateStatus === 'running') nextAction = '等待任务完成后读取状态';
  else if (verificationStatus === 'pass') nextAction = '查看候选预览与审核摘要';
  else if (candidateStatus === 'failed' || candidateStatus === 'unknown' || verificationStatus === 'failed') {
    nextAction = '检查当前失败/复核原因，再由用户重新提交任务';
  } else nextAction = '手动提交自动设计任务';

  const steps = [captureStep, irStep, candidateStep, verificationStep];
  const status = verificationStatus === 'pass' ? 'candidate_verified'
    : steps.some(item => item.status === 'failed' || item.status === 'blocked') ? 'needs_attention'
      : steps.some(item => item.status === 'running') ? 'running' : 'incomplete';
  return {
    schema: 'pcb-agent-design-workflow/1',
    status,
    steps,
    next_action: nextAction,
    scope: 'read_only_capture_and_software_candidate_only',
    native_writeback: 'not_performed',
    native_drc: 'not_verified',
    manufacturing: 'not_verified',
  };
}

export function formatDesignWorkflowSummary(summary) {
  if (summary?.schema !== 'pcb-agent-design-workflow/1' || !Array.isArray(summary.steps)) {
    return '设计流程：状态未知；没有执行工程写入。';
  }
  const steps = summary.steps.map(item => `${item.label} ${STATUS_LABELS[item.status] || '未知'}（${item.detail}）`).join('；');
  return `设计流程：${steps}。下一步：${summary.next_action}。仅只读捕获与软件候选；原生写回未执行，DRC/制造未验证。`;
}
