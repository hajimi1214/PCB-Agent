const NETLIST_ERROR_RULE = 'Import Changes';
const NETLIST_ERROR_TYPE = 'Netlist Error';

function isNetlistViolation(violation) {
  return violation?.ruleName === NETLIST_ERROR_RULE && violation?.errorType === NETLIST_ERROR_TYPE;
}

export function classifyNetlistGate(result, snapshot = null) {
  const check = result?.netlistCheck;
  if (check?.status === 'blocked') {
    const violations = Array.isArray(result?.violations) ? result.violations : [];
    const violation = violations.find(isNetlistViolation);
    return {
      schema: 'pcb-agent/netlist-gate/1', status: 'blocked', code: 'sch_pcb_netlist_mismatch',
      canGenerateCandidate: false, canPrepareReviewPlan: false, canWrite: false,
      title: '原理图与 PCB 网表不一致，已锁定自动设计',
      blockers: [
        '嘉立创 EDA 原生 Import Changes 检查报告 Schematic Netlist 与 PCB Netlist 不一致。',
        '当前捕获不能证明器件、焊盘和网络的真实对应关系；禁止生成、写回或导出生产文件。',
      ],
      nextSteps: [
        '回到嘉立创 EDA 的 Import Changes 明细，修复或重新导入原理图到同一 Board。',
        '保存工程后重新打开同一 Board，重新读取 PCB-Agent，再运行新鲜 DRC。',
        '之后仍需完整、独立的 SCH↔PCB 声明网表比较；DRC 未报告错误本身不构成通过。',
      ],
      evidence: { ruleName: violation?.ruleName || 'Import Changes', errorType: violation?.errorType || 'Netlist Error',
        explanation: typeof violation?.explanation === 'string' ? violation.explanation : null,
        checkedCount: check.checkedCount, mismatchCount: check.mismatchCount,
        projectUuid: snapshot?.project?.status === 'observed' ? snapshot.project.value?.uuid : null,
        documentUuid: snapshot?.currentDocument?.status === 'observed' ? snapshot.currentDocument.value?.uuid : null,
        checkedAt: Number.isSafeInteger(result?.checkedAt) ? result.checkedAt : null },
    };
  }
  if (check?.status === 'unknown') return {
    schema: 'pcb-agent/netlist-gate/1', status: 'unknown', code: 'netlist_drc_details_incomplete',
    title: 'DRC 网表检查明细不完整，真实写回保持关闭',
    canGenerateCandidate: true, canPrepareReviewPlan: false, canWrite: false,
    blockers: ['原生 DRC 返回的违规明细不完整，不能排除被截断的 Import Changes 网表错误。'],
    nextSteps: ['软件候选可继续离线计算；重新运行完整 DRC 前不生成写回计划，且不能写回。'],
    evidence: { checkedCount: check.checkedCount, mismatchCount: check.mismatchCount,
      projectUuid: snapshot?.project?.status === 'observed' ? snapshot.project.value?.uuid : null,
      documentUuid: snapshot?.currentDocument?.status === 'observed' ? snapshot.currentDocument.value?.uuid : null },
  };
  if (check?.status !== 'not_reported') return {
    schema: 'pcb-agent/netlist-gate/1', status: 'unknown', code: 'netlist_drc_result_missing',
    title: '当前 DRC 没有可用的完整网表检查结果，真实写回保持关闭',
    canGenerateCandidate: true, canPrepareReviewPlan: false, canWrite: false,
    blockers: ['当前结果没有可核对的完整网表违规扫描状态。'],
    nextSteps: ['重新读取当前 Board 并运行完整原生 DRC；在此之前写回保持关闭。'],
    evidence: null,
  };
  return {
    schema: 'pcb-agent/netlist-gate/1', status: 'not_verified', code: 'independent_netlist_proof_missing',
    title: '独立 SCH↔PCB 声明网表比较未接入面板，真实写回保持关闭',
    canGenerateCandidate: true, canPrepareReviewPlan: true, canWrite: false,
    blockers: ['完整 DRC 仅未报告明确 Import Changes 错误；面板尚无绑定当前 Board 的独立比较回执。'],
    nextSteps: ['当前软件候选和审核计划可继续；写回仍关闭，直到独立比较回执接入并验证。'],
    evidence: check?.status === 'not_reported'
      ? { checkedCount: check.checkedCount, mismatchCount: check.mismatchCount,
        projectUuid: snapshot?.project?.status === 'observed' ? snapshot.project.value?.uuid : null,
        documentUuid: snapshot?.currentDocument?.status === 'observed' ? snapshot.currentDocument.value?.uuid : null }
      : null,
  };
}

export function netlistGateMessage(gate) {
  if (gate?.status === 'blocked') return gate.title + '。恢复：修复同一 Board 的 SCH↔PCB 网表关系，保存并重开后重新读取和运行 DRC；在此之前不会生成候选或允许写回。';
  if (gate?.status === 'unknown') return gate.title + '。软件候选可继续计算；重新运行完整 DRC 前不会生成写回计划或允许写回。';
  if (gate?.status === 'not_verified') return gate.title + '。完整 DRC 未报告明确错误不等于 SCH↔PCB 一致；当前没有可解锁写回的面板证明路径。';
  return null;
}
