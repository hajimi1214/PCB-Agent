const NETLIST_ERROR_RULE = 'Import Changes';
const NETLIST_ERROR_TYPE = 'Netlist Error';

function isNetlistViolation(violation) {
  return violation?.ruleName === NETLIST_ERROR_RULE && violation?.errorType === NETLIST_ERROR_TYPE;
}

export function classifyNetlistGate(result, snapshot = null) {
  const violations = Array.isArray(result?.violations) ? result.violations : [];
  const violation = violations.find(isNetlistViolation);
  if (!violation) return {
    schema: 'pcb-agent/netlist-gate/1', status: 'not_triggered', code: null,
    canGenerateCandidate: result?.state === 'passed', canWrite: false,
    blockers: [], nextSteps: [], evidence: null,
  };
  const projectUuid = snapshot?.project?.status === 'observed' ? snapshot.project.value?.uuid : null;
  const documentUuid = snapshot?.currentDocument?.status === 'observed' ? snapshot.currentDocument.value?.uuid : null;
  return {
    schema: 'pcb-agent/netlist-gate/1', status: 'blocked', code: 'sch_pcb_netlist_mismatch',
    canGenerateCandidate: false, canWrite: false,
    title: '原理图与 PCB 网表不一致，已锁定自动设计',
    blockers: [
      '嘉立创 EDA 原生 Import Changes 检查报告 Schematic Netlist 与 PCB Netlist 不一致。',
      '当前捕获不能证明器件、焊盘和网络的真实对应关系；禁止生成、写回或导出生产文件。',
    ],
    nextSteps: [
      '回到嘉立创 EDA 的 Import Changes 明细，修复或重新导入原理图到同一 Board。',
      '保存工程后重新打开同一 Board，重新读取 PCB-Agent，再运行新鲜 DRC。',
      '只有 Import Changes 消失且独立复核通过后，才解锁候选生成；真实工程仍需单独完成保存、重开和制造审查。',
    ],
    evidence: { ruleName: violation.ruleName, errorType: violation.errorType,
      explanation: typeof violation.explanation === 'string' ? violation.explanation : null,
      projectUuid, documentUuid, checkedAt: Number.isSafeInteger(result?.checkedAt) ? result.checkedAt : null },
  };
}

export function netlistGateMessage(gate) {
  if (gate?.status !== 'blocked') return null;
  return gate.title + '。恢复：修复同一 Board 的 SCH↔PCB 网表关系，保存并重开后重新读取和运行 DRC；在此之前不会生成候选或允许写回。';
}
