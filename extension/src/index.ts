/**
 * PCB-Agent 嘉立创 EDA Pro 原生扩展入口。
 * 菜单配置位于 extension.json；公开导出名由 registerFn 绑定。
 */
const PANEL_ID = 'pcb-agent.dashboard';
const PANEL_FILE = '/iframe/index.html';
const EXTERNAL_API_NAMESPACE = 'pcbAgent_fc2772281b9343f9ad5a1fdcf366c810';
const DASHBOARD_REGISTRATION_RETRY_DELAYS_MS = [250, 500, 1000] as const;
let dashboardApiRegistered = false;
let dashboardRegistrationAttempt = 0;
let dashboardRegistrationTimer: ReturnType<typeof setTimeout> | null = null;
let dashboardRegistrationExhausted = false;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : '未知错误';
}

function log(level: 'info' | 'error', event: string): void {
  try {
    eda.sys_Log.add(`[PCB-Agent] ${event}`, level === 'error' ? ESYS_LogType.ERROR : ESYS_LogType.INFO);
  } catch {
    // Logging must never prevent the editor from opening or dismissing the panel.
  }
}

function scheduleDashboardRegistrationRetry(): void {
  if (dashboardApiRegistered || dashboardRegistrationTimer !== null || dashboardRegistrationExhausted) return;
  if (dashboardRegistrationAttempt >= DASHBOARD_REGISTRATION_RETRY_DELAYS_MS.length + 1) {
    dashboardRegistrationExhausted = true;
    return;
  }
  const delay = DASHBOARD_REGISTRATION_RETRY_DELAYS_MS[dashboardRegistrationAttempt - 1] ?? 1000;
  dashboardRegistrationTimer = setTimeout(() => {
    dashboardRegistrationTimer = null;
    registerDashboardApi();
  }, delay);
}

function registerDashboardApi(): void {
  if (dashboardApiRegistered || dashboardRegistrationTimer !== null || dashboardRegistrationExhausted) return;
  dashboardRegistrationAttempt += 1;
  try {
    eda.sys_ExternalApi.register(
      EXTERNAL_API_NAMESPACE,
      'openDashboard',
      openDashboard,
      {
        title: '打开 PCB-Agent 面板',
        description: '请求在嘉立创 EDA 中打开 PCB-Agent 面板；调用方仍需确认实际显示状态。',
        returns: {
          type: 'Promise<{open_requested: boolean; panel_display_confirmed: false}>',
          description: '报告是否发出了打开请求；不会宣称已确认显示。',
        },
        example: `return await external.${EXTERNAL_API_NAMESPACE}.openDashboard();`,
      },
    );
    dashboardApiRegistered = true;
    dashboardRegistrationAttempt = 0;
    dashboardRegistrationExhausted = false;
  } catch {
    log('error', 'dashboard.external_api.register.failed.attempt_' + dashboardRegistrationAttempt);
    scheduleDashboardRegistrationRetry();
  }
}

export function activate(_status?: 'onStartupFinished', _arg?: string): void {
  log('info', 'extension.activate');
  registerDashboardApi();
}

export function deactivate(): void {
  if (dashboardRegistrationTimer !== null) {
    clearTimeout(dashboardRegistrationTimer);
    dashboardRegistrationTimer = null;
  }
  dashboardRegistrationAttempt = 0;
  dashboardRegistrationExhausted = false;
  dashboardApiRegistered = false;
}

export async function openDashboard(): Promise<{ open_requested: boolean; panel_display_confirmed: false }> {
  log('info', 'dashboard.open');
  try {
    const opened = await eda.sys_IFrame.openIFrame(
      PANEL_FILE,
      760,
      680,
      PANEL_ID,
      { title: 'PCB-Agent' },
    );
    if (opened !== true) {
      throw new Error('嘉立创 EDA 未能打开扩展面板。');
    }
    return { open_requested: true, panel_display_confirmed: false };
  } catch (error) {
    log('error', 'dashboard.open.failed');
    try {
      eda.sys_Dialog.showInformationMessage(
        `PCB-Agent 面板打开失败：${errorText(error)}`,
        'PCB-Agent',
      );
    } catch {
      // The structured extension log remains the fallback diagnostic.
    }
    return { open_requested: false, panel_display_confirmed: false };
  }
}
