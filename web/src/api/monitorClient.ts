import { t, ui } from "../i18n";
import { request } from "./client";

export type MonitorState = "waiting" | "running" | "paused" | "stopped" | "needs_attention";
export interface MonitorScope {
  keyword: string; max_pages: number; max_items: number; interval_seconds: number;
  max_rounds: number; collect_seller_profiles: boolean;
}
interface CollectionCoverage {
  state: "complete" | "empty" | "partial" | "failed";
  pages_requested: number;
  pages_completed: number;
  detail_attempted: number;
  detail_failed: number;
  first_failed_page?: number;
  search_stop?: string;
}
export interface Monitor extends MonitorScope {
  id: number; task_id: number; state: MonitorState; desired_state: "paused" | "stopped" | null;
  rounds: number; imported: number; next_run_at: string | null; error_code: string | null;
  updated_at: string;
  result: {
    candidate_pool_count?: number; collection?: { raw_saved?: number; seller_records_saved?: number; seller_profile_failures?: number };
    coverage?: CollectionCoverage;
    imported?: number; search_cards?: { imported?: number }; price_observations?: { imported?: number };
    sync_pending?: boolean; diagnostics_available?: boolean;
    worker_status?: { phase: string; error_code: string | null; verification_state?: "SUSPECTED" | "CONFIRMED" | "INCONCLUSIVE" };
    verification_evidence?: "confirmed" | "suspected" | "inconclusive";
    retention?: { warning: boolean };
  };
}
export interface MonitorPage { enabled: boolean; platform_enabled: boolean; candidate_pool_count: number; items: Monitor[] }
export interface MonitorReadiness { ready: boolean; checked_at: string; checks: { code: string; ok: boolean }[] }
export const engineCheckGuidance: Record<string, { label: string; detail: string }> = ui({
  configuration: { label: '采集配置不完整', detail: '运行统一准备命令生成本地配置；已有自定义配置请先核对路径，不会自动覆盖。' },
  source: { label: '采集引擎尚未安装', detail: '统一准备命令会自动获取项目支持的固定版本，无需手动克隆另一个项目。' },
  revision: { label: '引擎版本或源码检查未通过', detail: '请核对 Git、引擎版本与本地修改。准备程序不会重置已有目录；请保留修改并按终端提示处理。' },
  python: { label: '独立 Python 环境尚未准备', detail: '统一准备命令会创建或修复独立采集依赖，不改动工作台的 Python 环境。' },
  dependencies: { label: '采集依赖未就绪', detail: '停止工作台后重新运行统一准备命令，按锁定依赖修复并检查环境。' },
  control_flow: { label: '采集适配不兼容', detail: '检查是否使用项目固定支持的引擎与依赖，不要自行替换为上游最新版。' },
  browser: { label: '采集浏览器未就绪', detail: '统一准备命令会安装用户级 Chromium。已有配置指定系统 Chrome 或 Edge 时，请确认对应浏览器可用。' },
  probe: { label: '环境探测未完成', detail: '检查终端中的失败阶段、权限或超时，处理后重新运行准备命令。' },
});
export interface DiagnosticPage {
  items: { id: number; phase: string; code: string; created_at: string; counts: Record<string, number> }[];
  has_more: boolean; next_before_id: number | null;
}
export interface ConsolePage {
  items: { at: string; text: string }[]; rounds: { id: string; updated_at: string }[];
  round_id: string | null; next_before: number | null; has_more: boolean; capture_enabled: boolean;
  max_bytes: number; max_rounds: number; read_error?: boolean;
}
const path = (taskId: number) => `/api/tasks/${taskId}/monitors`;
export const monitorApi = {
  environment: () => request<{ result: MonitorReadiness | null }>("/api/monitor-engine/check"),
  checkEnvironment: () => request<MonitorReadiness>("/api/monitor-engine/check", { method: "POST" }),
  logs: (taskId: number, id: number, roundId?: string, before?: number) => {
    const params = new URLSearchParams({ limit: "100" });
    if (roundId) params.set("round_id", roundId);
    if (before !== undefined) params.set("before", String(before));
    return request<ConsolePage>(`${path(taskId)}/${id}/logs?${params}`);
  },
  list: async (taskId: number) => {
    const page = await request<MonitorPage>(path(taskId));
    if (typeof page.enabled !== "boolean" || !Array.isArray(page.items) || !Number.isSafeInteger(page.candidate_pool_count)) {
      throw new Error("监控状态数据不完整");
    }
    return page;
  },
  create: (taskId: number, scope: MonitorScope) => request<Monitor>(path(taskId), { method: "POST", body: JSON.stringify({ ...scope, confirmed: true }) }),
  control: (taskId: number, id: number, action: "pause" | "resume" | "stop") => request<Monitor>(`${path(taskId)}/${id}/${action}`, { method: "POST" }),
  events: (taskId: number, id: number, cursor?: number) => request<DiagnosticPage>(`${path(taskId)}/${id}/events?limit=20${cursor ? `&before_id=${cursor}` : ""}`),
};

export const monitorErrors: Record<string, string> = ui({
  service_restarted: "服务已重启，监控已暂停。核对原范围后可恢复。",
  login_required: "登录状态不可用。请到设置页重新登录并验证，再恢复监控。",
  verification_required: "检测到可能的闲鱼安全验证，监控已暂停。请到设置页检查并验证登录后再恢复。",
  verification_inconclusive: "发现疑似闲鱼安全验证，未能确认。监控已暂停，请到设置页人工检查后再恢复。",
  engine_not_configured: "监控引擎尚未配置完成，请完成本地引擎配置后恢复。",
  engine_version_unsupported: "采集引擎版本不兼容，需要检查本地引擎版本。",
  engine_timeout: "本轮采集超时，已保存的数据保留。可恢复原范围继续采集。",
  engine_paused: "连续失败触发采集保护，等待保护期结束或重新验证登录后再恢复。",
  engine_sync_failed: "数据同步未完成，源记录和已入库商品保留，请检查后恢复。",
  engine_save_failed: "采集记录保存失败，已入库商品保留，请检查本地存储。",
  engine_pipeline_failed: "采集处理未完成，已保存的数据保留，请检查后恢复。",
  engine_search_failed: "本轮未取得可用的搜索结果，请查看采集日志。",
  engine_dependencies_missing: "采集环境缺少依赖，请修复本地引擎环境。",
  engine_timezone_missing: "采集环境缺少时区数据，请修复本地引擎环境。",
  engine_failed: "本轮采集未完成，已保存的数据保留，可查看运行记录。",
  cancelled: "本轮采集已中止，已保存的数据保留。",
});
function initialSearchTimedOut(monitor: Monitor): boolean {
  return monitor.error_code === "engine_failed" && monitor.result?.coverage?.search_stop === "initial_response_timeout";
}
export function hasScheduledSearchRetry(monitor: Monitor): boolean {
  return monitor.state === "waiting" && !!monitor.next_run_at && initialSearchTimedOut(monitor);
}
export function monitorErrorMessage(monitor: Monitor): string | undefined {
  if (hasScheduledSearchRetry(monitor)) return t("首次搜索响应超时，将按原监控间隔自动重试一次。");
  if (monitor.state === "needs_attention" && initialSearchTimedOut(monitor)) {
    return t("首次搜索响应超时，监控已暂停，请查看采集日志。");
  }
  if (monitor.error_code === "verification_required" && monitor.result?.verification_evidence === "confirmed") {
    return t("闲鱼要求安全验证，本次监控已暂停。请到设置页完成登录验证后恢复。");
  }
  return monitorErrors[monitor.error_code ?? ""];
}
const coverageLabels = ui({
  complete: "本轮采集完成", empty: "本轮搜索无匹配商品",
  partial: "本轮部分完成", failed: "本轮采集失败",
});
const searchStopLabels: Record<string, string> = ui({
  initial_response_timeout: "等待首次搜索响应超时",
  click_timeout: "点击下一页超时", response_timeout: "等待搜索响应超时",
  invalid_response: "搜索响应无效", invalid_search_payload: "无法解析搜索结果", search_interrupted: "搜索中断",
});
export function monitorCoverageMessage(monitor: Monitor): string | undefined {
  const coverage = monitor.result.coverage;
  if (!coverage || !coverageLabels[coverage.state]) return undefined;
  const parts = [coverageLabels[coverage.state],
    t("已读取 {0} 页，设置上限 {1} 页", [coverage.pages_completed, coverage.pages_requested])];
  const reason = searchStopLabels[coverage.search_stop ?? ""];
  if (coverage.first_failed_page && reason) parts.push(t("第 {0} 页：{1}", [coverage.first_failed_page, reason]));
  if (coverage.detail_failed) parts.push(t("商品详情 {0}/{1} 件未完成", [coverage.detail_failed, coverage.detail_attempted]));
  return parts.join(" · ");
}
export const monitorPhases: Record<string, string> = ui({
  bootstrap: "准备采集", timezone_check: "检查采集环境", engine_import: "加载采集引擎",
  collecting: "正在采集", completed: "采集程序已返回",
});
