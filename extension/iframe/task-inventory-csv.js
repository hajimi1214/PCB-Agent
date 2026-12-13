const INVENTORY_FIELDS = Object.freeze(['boards', 'components', 'logical_pins', 'physical_pads', 'nets', 'explicit_nc']);
const COVERAGE = new Set(['complete', 'partial', 'unknown', 'unsupported', 'not_applicable']);

function csvCell(value) {
  const formulaLikeText = typeof value === 'string';
  let text = value === null || value === undefined ? '' : String(value);
  if (formulaLikeText && /^[\t\r ]*[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

const countCell = value => Number.isSafeInteger(value) && value >= 0 ? value : 'UNKNOWN';

/** Export the successful task's retained PCB-IR counts, never current capture counts. */
export function buildTaskInventoryCsv(task) {
  const inventory = task?.result?.inventory;
  if (task?.taskType !== 'model.validate' || task.status !== 'succeeded' || task.result?.valid !== true ||
    !inventory || typeof inventory !== 'object' || Array.isArray(inventory)) {
    throw new Error('model_task_inventory_unavailable');
  }
  const columns = ['schema_id', 'task_id', 'task_type', 'task_status', 'input_sha256',
    'target_sha256', 'object_type', 'observed', 'expected', 'coverage_status', 'scope'];
  const rows = INVENTORY_FIELDS.map(key => {
    const entry = inventory[key];
    return ['pcb-agent-model-task-inventory/1', task.taskId, task.taskType, task.status,
      task.inputSha256 ?? 'UNKNOWN', task.target?.target_sha256 ?? 'UNKNOWN', key,
      countCell(entry?.observed), countCell(entry?.expected),
      COVERAGE.has(entry?.status) ? entry.status : 'unknown', 'submitted_model_only_not_drc'];
  });
  return `\uFEFF${[columns, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
}
