const PREFLIGHT_SCHEMA = 'pcb-agent/design-input-preflight/1';
const REQUIRED_COUNTS = [
  ['components', '器件'],
  ['physicalPads', '物理焊盘'],
  ['nets', '网络'],
  ['boardOutlines', '板框'],
];

function observedCount(snapshot, key) {
  const fact = snapshot?.statistics?.[key];
  if (fact?.status !== 'observed') return null;
  const count = Number.isSafeInteger(fact.value) ? fact.value : fact.value?.count;
  return Number.isSafeInteger(count) && count >= 0 ? count : null;
}

export function buildDesignInputPreflight(snapshot) {
  const blockers = [];
  const nextSteps = [];
  const counts = Object.fromEntries(REQUIRED_COUNTS.map(([key]) => [key, observedCount(snapshot, key)]));
  const documentType = snapshot?.currentDocument?.status === 'observed'
    ? snapshot.currentDocument.value?.documentType : null;

  if (snapshot?.status !== 'observed') {
    blockers.push('capture_not_observed');
    nextSteps.push('先读取当前 EDA 文档，确认工程、Board 和焦点文档身份。');
  }
  if (snapshot?.project?.status !== 'observed' || snapshot?.board?.status !== 'observed') {
    blockers.push('board_identity_unknown');
    nextSteps.push('确认当前文档属于唯一可识别的 Board；身份不完整时不生成候选。');
  }
  if (documentType !== 3) {
    blockers.push('pcb_document_required');
    nextSteps.push('打开目标 PCB 文档；若只有原理图，先在隔离副本中创建布局 Board。');
  }
  for (const [key, label] of REQUIRED_COUNTS) {
    const count = counts[key];
    if (count === null) {
      blockers.push(`${key}_unknown`);
      nextSteps.push(`${label}数量未知或捕获不完整；重新读取并保留 unknown，不猜测。`);
    } else if (count < 1) {
      blockers.push(`${key}_empty`);
      nextSteps.push(`当前工程没有可用${label}；导入真实原理图/板框后重新读取。`);
    }
  }
  const copperLayers = observedCount(snapshot, 'copperLayers');
  counts.copperLayers = copperLayers;
  if (copperLayers === null) {
    blockers.push('copperLayers_unknown');
    nextSteps.push('铜层数量未知或捕获不完整；重新读取当前 PCB，不能按默认层数规划。');
  } else if (copperLayers < 2) {
    blockers.push('insufficient_copper_layers');
    nextSteps.push('至少需要两层可用铜层；层叠和制造规则仍需按实际板厂确认。');
  }
  if (!blockers.length) {
    nextSteps.push('设计输入齐全；仍需绑定隔离副本、生成候选并完成原生 DRC/保存重开/制造验收。');
  }
  const uniqueBlockers = [...new Set(blockers)];
  return Object.freeze({
    schema: PREFLIGHT_SCHEMA,
    status: uniqueBlockers.length ? 'blocked' : 'ready',
    ready: uniqueBlockers.length === 0,
    blockers: uniqueBlockers,
    next_steps: [...new Set(nextSteps)],
    counts,
  });
}

export function designInputPreflightMessage(result) {
  if (result?.schema !== PREFLIGHT_SCHEMA) return '设计输入预检格式无效；候选生成保持关闭。';
  if (result.status === 'ready') {
    return '设计输入预检：通过（器件、焊盘、网络和板框均有非零观测）；仍不是 DRC 或生产通过。';
  }
  const blockers = Array.isArray(result.blockers) && result.blockers.length
    ? `阻塞项：${result.blockers.join('、')}。` : '';
  const nextStep = Array.isArray(result.next_steps) && result.next_steps[0] ? `下一步：${result.next_steps[0]}` : '';
  return `设计输入预检：未通过。${blockers}${nextStep}`;
}
