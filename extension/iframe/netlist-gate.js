import { isVerifiedNativeNetlistComparison } from './native-netlist-compare.js';

const NETLIST_ERROR_RULE = 'Import Changes';
const NETLIST_ERROR_TYPE = 'Netlist Error';

function isNetlistViolation(violation) {
  return violation?.ruleName === NETLIST_ERROR_RULE && violation?.errorType === NETLIST_ERROR_TYPE;
}

function snapshotBoardTarget(snapshot) {
  const projectUuid = snapshot?.project?.status === 'observed' ? snapshot.project.value?.uuid : null;
  const board = snapshot?.board?.status === 'observed' ? snapshot.board.value : null;
  const pcbUuid = board?.pcbUuid?.status === 'observed' ? board.pcbUuid.value : null;
  const schematicUuid = board?.schematicUuid?.status === 'observed' ? board.schematicUuid.value : null;
  return [projectUuid, pcbUuid, schematicUuid].every(value => typeof value === 'string' && value.length > 0)
    ? { projectUuid, pcbUuid, schematicUuid } : null;
}

function comparisonMatchesSnapshot(comparison, snapshot, captureTargetSha256) {
  const target = snapshotBoardTarget(snapshot);
  return Boolean(target && isVerifiedNativeNetlistComparison(comparison, target, captureTargetSha256));
}

function completePassingDrc(result) {
  return result?.status === 'observed' && result.state === 'passed' && result.violationsTruncated === false &&
    Array.isArray(result.violations) && result.reportedViolationCount === result.violations.length;
}

export function classifyNetlistGate(result, snapshot = null, comparison = null, drcSequence = null,
  captureTargetSha256 = null) {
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
  const targetMatches = comparisonMatchesSnapshot(comparison, snapshot, captureTargetSha256);
  if (targetMatches && comparison.status === 'mismatch') return {
    schema: 'pcb-agent/netlist-gate/1', status: 'blocked', code: 'independent_netlist_mismatch',
    canGenerateCandidate: false, canPrepareReviewPlan: false, canWrite: false,
    title: '独立 SCH↔PCB 原生声明比较不一致，自动设计已锁定',
    blockers: ['同一 Board 的原生声明比较发现器件、Pin 或网络分配差异。'],
    nextSteps: ['修复同一 Board 的 SCH↔PCB 网表差异，保存后重新读取、比较并运行完整 DRC；当前不生成写回计划。'],
    evidence: comparison.counts,
  };
  if (targetMatches && comparison.status === 'match' && !completePassingDrc(result)) return {
    schema: 'pcb-agent/netlist-gate/1', status: 'not_verified', code: 'native_drc_not_passed',
    canGenerateCandidate: true, canPrepareReviewPlan: true, canWrite: false,
    title: '网表比较一致，但当前完整原生 DRC 未通过',
    blockers: ['网表一致不能替代完整原生 DRC 通过。'],
    nextSteps: ['修复 DRC 违规并重新运行完整检查；写回保持关闭。'],
    evidence: { comparison: comparison.counts, drcState: result?.state ?? null },
  };
  if (targetMatches && comparison.status === 'match' && completePassingDrc(result)) {
    if (!Number.isSafeInteger(comparison.sequence) || !Number.isSafeInteger(drcSequence) ||
      drcSequence <= comparison.sequence) return {
      schema: 'pcb-agent/netlist-gate/1', status: 'not_verified', code: 'drc_not_fresh_after_netlist_compare',
      canGenerateCandidate: true, canPrepareReviewPlan: true, canWrite: false,
      title: '网表一致，但当前完整 DRC 未在比较完成后启动',
      blockers: ['当前 DRC 不能证明原生网表比较后仍保持完整通过。'],
      nextSteps: ['在当前 Board 上重新运行完整原生 DRC；通过后才能继续隔离副本写回。'],
      evidence: { comparison: comparison.counts, drcSequence: drcSequence ?? null,
        netlistComparisonSequence: comparison.sequence ?? null, drcCheckedAt: result.checkedAt ?? null },
    };
    return {
      schema: 'pcb-agent/netlist-gate/1', status: 'passed', code: 'native_netlist_match_and_fresh_drc_passed',
      canGenerateCandidate: true, canPrepareReviewPlan: true, canWrite: true,
      title: '原生声明比较一致且比较后的完整 DRC 通过',
      blockers: [],
      nextSteps: ['写入仍只允许当前已绑定的隔离副本；写后读回、保存及独立重开仍需单独验证。'],
      evidence: { comparison: comparison.counts, drcSequence,
        netlistComparisonSequence: comparison.sequence, drcCheckedAt: result.checkedAt ?? null },
    };
  }
  return {
    schema: 'pcb-agent/netlist-gate/1', status: 'not_verified', code: 'independent_netlist_proof_missing',
    title: '当前 Board 的独立 SCH↔PCB 声明网表比较尚未证明一致',
    canGenerateCandidate: true, canPrepareReviewPlan: true, canWrite: false,
    blockers: ['没有绑定当前 Board 且通过覆盖证明的独立网表 match 回执。'],
    nextSteps: ['在同一 Board 重新采集原生 SCH 与 PCB 网表并比较；比较后还需完整原生 DRC 通过。'],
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
  if (gate?.code === 'native_drc_not_passed') return gate.title + '。先修复并重新运行完整嘉立创 EDA 原生 DRC；网表一致不解锁写回。';
  if (gate?.code === 'drc_not_fresh_after_netlist_compare') return gate.title + '。请在当前 PCB 上重跑完整原生 DRC；通过前写回仍关闭。';
  if (gate?.status === 'not_verified') return gate.title + '。完整 DRC 未报告明确错误不等于 SCH↔PCB 一致；还需当前同板、覆盖完整的比较和之后的完整 DRC。';
  return null;
}
