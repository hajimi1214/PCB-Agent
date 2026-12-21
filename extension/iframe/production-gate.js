const GATE_SCHEMA = 'pcb-agent-production-gate/1';
const VALID_STATUSES = new Set(['pass', 'fail', 'not_performed', 'not_verified', 'unknown']);

function statusGate(id, label, status, reason) {
  return { id, label, status, reason };
}

function normalizedStatus(value, fallback = 'not_verified') {
  return VALID_STATUSES.has(value) ? value : fallback;
}

export function buildProductionGate({
  candidateEligible = false,
  softwareVerification = 'not_performed',
  isolatedTargetBound = false,
  nativeWriteback = null,
  nativeDrc = null,
  electricalConnectivity = 'not_performed',
  manufacturingValidation = 'not_performed',
  savePersistence = null,
  independentReopen = null,
} = {}) {
  const electricalStatus = normalizedStatus(electricalConnectivity, 'not_performed');
  const manufacturingStatus = normalizedStatus(manufacturingValidation, 'not_performed');
  const gates = [
    candidateEligible === true && softwareVerification === 'pass'
      ? statusGate('software_candidate', '软件候选独立复核', 'pass', '当前候选 eligible 且独立复核通过。')
      : statusGate('software_candidate', '软件候选独立复核', normalizedStatus(softwareVerification, 'not_performed'),
        candidateEligible !== true ? '没有可用于生产判断的 eligible 候选。' : '候选尚未通过独立复核。'),
    isolatedTargetBound === true
      ? statusGate('isolated_target', '隔离工程目标绑定', 'pass', '当前 PCB 已绑定到本插件本次导入的隔离副本。')
      : statusGate('isolated_target', '隔离工程目标绑定', 'not_verified', '未证明当前 IFrame 对应新建隔离副本；禁止生产写入。'),
    nativeWriteback?.status === 'save_requested' && typeof nativeWriteback.attempt_id === 'string'
      ? statusGate('native_writeback', '原生写回事务', 'pass', '已观察到一次带 attempt ID 的原生写回事务。')
      : nativeWriteback?.status === 'outcome_unknown'
        ? statusGate('native_writeback', '原生写回事务', 'unknown', '写回结果未知；必须人工核对隔离工程，禁止重放。')
        : statusGate('native_writeback', '原生写回事务', 'not_performed', '尚未完成真实宿主中的原生写回。'),
    nativeDrc?.state === 'passed'
      ? statusGate('native_drc', '原生 DRC', 'pass', '原生 DRC 回执报告通过。')
      : nativeDrc?.state === 'failed'
        ? statusGate('native_drc', '原生 DRC', 'fail', '原生 DRC 回执报告存在违规。')
        : statusGate('native_drc', '原生 DRC', nativeDrc?.status === 'unknown' ? 'unknown' : 'not_performed',
          '尚未取得可确认的原生 DRC 结果。'),
    statusGate('electrical_connectivity', '电气连通验收', electricalStatus,
      electricalStatus === 'pass' ? '电气连通结果已独立核验。' : '尚未完成独立电气连通验收。'),
    statusGate('manufacturing', '制造/CAM/DFM 验收', manufacturingStatus,
      manufacturingStatus === 'pass' ? '制造资料和 DFM 结果已独立核验。' : '尚未完成制造资料、CAM/DFM 和板厂适用性验收。'),
    savePersistence === 'verified'
      ? statusGate('save', '持久化保存', 'pass', '保存后的持久化状态已独立核验。')
      : statusGate('save', '持久化保存', savePersistence === 'unknown' ? 'unknown' : 'not_verified',
        '同会话 save 返回不能替代落盘持久化核验。'),
    independentReopen?.status === 'pass'
      ? statusGate('independent_reopen', '独立会话重开', 'pass', '已在不同会话中重开并完成目标核对。')
      : independentReopen?.status === 'pending'
        ? statusGate('independent_reopen', '独立会话重开', 'not_verified',
          '写回后的 pending 回执已保存，但尚未在不同 EDA 会话中重开并由可信适配器核验。')
        : statusGate('independent_reopen', '独立会话重开', independentReopen?.status === 'unknown' ? 'unknown' : 'not_performed',
          '尚未在独立 EDA 会话中重开并重新读取工程。'),
  ];
  const passed = gates.filter(item => item.status === 'pass').length;
  const ready = passed === gates.length;
  const status = ready ? 'pass' : gates.some(item => item.status === 'fail') ? 'fail'
    : gates.some(item => item.status === 'unknown') ? 'unknown' : 'not_ready';
  return {
    schema: GATE_SCHEMA,
    status,
    ready_for_production: ready,
    passed_gates: passed,
    total_gates: gates.length,
    gates,
  };
}
