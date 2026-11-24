import { uiText, t, useLocale } from '../../i18n';
import { Activity, Database, Info, RefreshCw, ShieldCheck, Zap } from "lucide-react";
import { browserStageLabel, isBrowserActive } from "../../api/browserClient";
import { type ServiceState, type SystemState } from "./systemState";
import { StatusBadge as SharedStatusBadge } from "../../components/status/ExecutionStatus";
import { serviceStatus } from "../../components/status/statusModel";
import { engineCheckGuidance } from "../../api/monitorClient";
import { Link } from "react-router-dom";
import { rememberedWorkspace } from "../projects/workspaceLocation";

export function StatusBadge({ state }: { state: ServiceState }) {
  useLocale();
  return <SharedStatusBadge status={serviceStatus(state)} className="ss-badge" />;
}
function ObservedServiceBadge({ system, source, state, field = "codex" }: { system: SystemState; source: "setup" | "engine"; state: ServiceState; field?: "environment" | "codex" }) {
  useLocale();
  const query = source === "setup" ? system.setup : system.engine;
  return <StatusBadge state={query.isError ? { label: "状态暂不可确认", tone: "unknown", detail: "状态读取失败，上次结果无法确认当前就绪情况。" }
    : system.observe(state, source === "setup" ? system.observedAt[field] : system.observedAt.engine, query.isFetching)} />;
}
export function StateCards({ system, includeEngine=true }: { system: SystemState; includeEngine?:boolean }) {
  useLocale();
  const entries:[string,ServiceState][]=[['应用基础检查',system.states.environment],['闲鱼连接',system.states.xianyu],...(includeEngine?[["采集引擎",system.states.collection] as [string,ServiceState]]:[]),['AI 研究驱动',system.states.codex]];
  return <div className="ss-cards">{entries.map(([title, state]) => <section className="ss-card" key={title}><p>{uiText(title)}</p><StatusBadge state={state} /><p>{t(state.detail)}</p></section>)}</div>;
}
export function SystemErrors({ system }: { system: SystemState }) {
  useLocale();
  const errors = [["后端连接", system.health.error], ["环境与驱动", system.setup.error], ["用户设置", system.settings.error],
    ["闲鱼状态", system.browser.error], ["采集环境", system.engine.error]] as const;
  return <>{errors.filter(([, error]) => error).map(([label, error]) => <div className="ss-notice ss-status-error" role="alert" key={label}>
    <strong>{uiText(label)}{t("暂不可用")}</strong><p>{uiText(error?.message)}{t("。这一部分的状态无法确认，其他已读取的数据仍可查看。")}</p>
    <ActionButton system={system} kind="refresh">{t("重新读取状态")}</ActionButton></div>)}
    <SystemActionError system={system} /></>;
}
export function SystemActionError({ system }: { system: SystemState }) {
  useLocale();
  return system.action.error ? <div className="ss-notice ss-status-error" role="alert">
    <strong>{t("操作未完成")}</strong><p>{uiText(system.action.error.message)}</p><p>{t("未确认成功。可修复原因后重试原操作。")}</p>
  </div> : null;
}
export function ActionButton({ system, kind, children }: { system: SystemState; kind: Parameters<SystemState["action"]["mutate"]>[0]; children: React.ReactNode }) {
  useLocale();
  return <button disabled={system.action.isPending} onClick={() => system.action.mutate(kind)}>
    <RefreshCw size={14} />{system.action.isPending && system.action.variables === kind ? t("处理中…") : children}</button>;
}
export function EnvironmentPanel({ system }: { system: SystemState }) {
  useLocale();
  return <section className="ss-card"><div className="ss-panel-title"><Database /><div><h2>{t("应用基础检查")}</h2><p>{t("检查应用配置与项目数据库；采集依赖由下方采集引擎单独检查。")}</p></div><StatusBadge state={system.states.environment} /></div>
    {system.setup.isLoading ? <p role="status">{t("正在读取环境…")}</p> : null}
    <div className="ss-rows">{!system.setup.isError && system.setup.data?.environment.map(check => <div className="ss-row" key={check.name}><div><b>{({ config: t("应用配置"), database: t("项目数据库") } as Record<string, string>)[check.name] ?? check.name}</b><p>{uiText(check.detail)}</p>{check.name === "config" && check.detail.includes("default_city=") ? <p>{t("此为兼容旧工具的技术配置，不代表项目交易地区偏好，也不限定监控采集地区。")}</p> : null}</div><ObservedServiceBadge system={system} source="setup" field="environment" state={{ label: check.ok ? "通过" : "未通过", tone: check.ok ? "good" : "warn", detail: "" }} /></div>)}</div>
    <div className="ss-panel-foot"><ActionButton system={system} kind="environment">{t("检查应用基础环境")}</ActionButton></div>
  </section>;
}
export function XianyuPanel({ system }: { system: SystemState }) {
  useLocale();
  const browser = system.browser.data;
  const job = browser?.login_job;
  const active = isBrowserActive(job);
  const check = browser?.session_check;
  const collectionLocked = !!browser?.manual_requirement?.required;
  const pending = system.action.isPending ? system.action.variables : undefined;
  const loginFlow = active || pending === "login";
  const stopping = active && (job?.stop_requested || job?.stage === "stopping" || pending === "cancel");
  const verifying = active && (job?.stage === "verifying_login" || job?.verify_requested || pending === "verify");
  const canVerify = !stopping && !verifying && job?.state === "running"
    && ["waiting_login", "login_not_verified"].includes(job.stage);
  const canOpenLogin = !!browser?.enabled && !system.browser.isError && !browser?.active_job;
  const verified = !loginFlow && !system.browser.isError && system.states.xianyu.tone === "good";
  const primaryLabel = stopping ? "正在取消登录…"
    : verifying ? "正在验证连接…"
    : canVerify ? "我已登录，验证连接"
    : loginFlow ? "正在打开登录窗口…"
    : verified ? "重新打开登录窗口" : "打开闲鱼登录窗口";
  const connectionState: ServiceState = loginFlow && !collectionLocked && !system.browser.isError
    ? { label: "登录任务进行中", tone: "unknown", kind: "running", detail: "任务结束后更新登录状态。" }
    : system.states.xianyu;
  const monitorProject = /^\/projects\/\d+/.exec(rememberedWorkspace())?.[0];
  const reasons: Record<string, string> = {
    snapshot_unavailable: t("未找到可用的登录快照，或快照无法解密，请本人重新登录。"),
    requests_blocked: t("验证所需的动态请求或资源被严格策略拦截，无法确认登录状态；未放宽请求范围。"),
    check_timeout: t("登录检查超时，未将会话判定为失效。"),
    check_failed: t("登录检查遇到浏览器或网络异常，未将会话判定为失效。"),
    rate_limited: t("为避免反复访问平台，两次自动或手动检查至少间隔五分钟。可本人登录验证。"),
    snapshot_changed: t("登录快照在检查期间发生变化，当前结果未被用于放行采集。"),
    navigation_not_confirmed: t("个人中心导航未成功，或出现被禁止的跳转，无法确认登录状态。"),
    no_positive_evidence: t("未取得明确的已登录页面证据，登录快照保持不变。"),
  };
  return <section className="ss-card"><div className="ss-panel-title"><ShieldCheck /><div><h2>{t("闲鱼账户")}</h2><p>{t("在本机浏览器中登录，复用现有登录态管理。")}</p></div><StatusBadge state={connectionState} /></div>
    <div className="ss-rows"><div className="ss-row"><div><b>{collectionLocked ? t("采集安全状态") : t("登录有效性")}</b><p>{t(connectionState.detail)}</p></div><StatusBadge state={connectionState} /></div>
      {collectionLocked && <div className="ss-row"><div><b>{t("最近一次登录验证成功")}</b></div><span>{check?.verified_at ? new Date(check.verified_at).toLocaleString() : t("未提供")}</span></div>}
      <div className="ss-row"><div><b>{t("本地登录资料")}</b><p>{system.setup.isError || !system.setup.data ? t("未知") : system.setup.data.xianyu.profile_present ? t("检测到资料目录；内容与有效期未检查。") : t("尚未检测到资料。")}</p></div></div>
      <div className="ss-row"><div><b>{t("账户标识与登录时间")}</b><p>{t("后端未提供安全账户标识或授权有效期。")}</p></div><span>{t("未提供")}</span></div></div>
    {check?.reason && reasons[check.reason] ? <p role="status">{reasons[check.reason]}</p> : null}
    {check?.checked_at ? <p>{t("最近会话检查：{0}", [new Date(check.checked_at).toLocaleString()])}</p> : null}
    {verified ? <div className="ss-notice neutral"><p>{t("账号已验证。重启后暂停的监控仍需你明确恢复，不会自动开始采集。")}</p><Link to={monitorProject ? `${monitorProject}?view=monitors` : '/'}>{monitorProject ? t("查看项目监控") : t("选择项目并查看监控")}</Link></div> : null}
    {job && (!verified || job.state !== "completed") ? <div className="ss-notice neutral ss-login-status" role="status"><strong>{t("登录任务 #")}{job.id} · {t(browserStageLabel[job.stage] ?? job.stage)}</strong>{!active ? <p>{t("任务状态：")}{job.state}</p> : null}{job.error_detail ? <p>{job.error_detail}</p> : null}</div> : null}
    {browser && !browser.enabled ? <div className="ss-notice"><strong>{t("后端未启用闲鱼登录")}</strong><p>{t("无法在网页打开登录窗口。请维护者检查现有平台与登录权限配置；此处不会修改采集策略。")}</p></div> : null}
    {browser?.active_job && !active ? <p>{t("浏览器正被任务 #")}{browser.active_job.id} {" "}{t("使用，请等待该任务结束。")}</p> : null}
    {canVerify || (verifying && !stopping) ? <div className="ss-login-reminder" role="note"><Info size={17} aria-hidden="true"/><p>{t(canVerify
      ? "在闲鱼窗口完成登录后，请保持窗口打开，再点击下方的「我已登录，验证连接」。"
      : "请保持闲鱼窗口打开，等待验证结果。")}</p></div> : null}
    <div className="ss-panel-foot ss-xianyu-actions">
      {!loginFlow || system.browser.isError ? <div className="ss-login-utilities">
        <ActionButton system={system} kind="refresh">{t("刷新已保存状态")}</ActionButton>
        <button disabled={system.action.isPending || !canOpenLogin || collectionLocked || ['checking', 'invalid', 'verification_required'].includes(check?.phase ?? '') || browser?.auth_status === 'invalid'} onClick={() => system.action.mutate('session')}>{t("检查已保存的登录状态")}</button>
      </div> : null}
      <div className="ss-login-actions">
        {active ? <button disabled={system.action.isPending || !!stopping || system.browser.isError} onClick={() => system.action.mutate("cancel")}>{t("取消登录任务")}</button> : null}
        <button className="sp-primary ss-login-primary" disabled={system.action.isPending || system.browser.isError || (loginFlow ? !canVerify : !canOpenLogin)} onClick={() => system.action.mutate(loginFlow ? "verify" : "login")}>{t(primaryLabel)}</button>
      </div>
    </div>
  </section>;
}
export function CodexPanel({ system }: { system: SystemState }) {
  useLocale();
  const codex = system.setup.isError ? undefined : system.setup.data?.codex;
  return <section className="ss-card"><div className="ss-panel-title"><Zap /><div><h2>{t("AI 研究驱动")}</h2><p>{t("沿用后端现有 Codex CLI 驱动。")}</p></div><StatusBadge state={system.states.codex} /></div>
    <div className="ss-rows"><div className="ss-row"><div><b>{t("基础可用性")}</b><p>{t(system.states.codex.detail)}</p></div><StatusBadge state={system.states.codex} /></div>
      <div className="ss-row"><div><b>{t("CLI 检测")}</b><p>{t("后端服务环境是否能找到现有 CLI。")}</p></div><ObservedServiceBadge system={system} source="setup" state={{ label: !codex ? "未知" : codex.cli_available ? "已找到" : "未找到", tone: !codex ? "unknown" : codex.cli_available ? "good" : "warn", detail: "" }} /></div>
      <div className="ss-row"><div><b>{t("CLI 授权")}</b><p>{t("由后端现有授权检查返回，不读取或展示凭据。")}</p></div><ObservedServiceBadge system={system} source="setup" state={{ label: !codex || !codex.cli_available || codex.detail === "check failed" ? "未知" : codex.auth_available ? "授权可用" : "授权未通过", tone: !codex || !codex.cli_available || codex.detail === "check failed" ? "unknown" : codex.auth_available ? "good" : "warn", detail: "" }} /></div>
      <div className="ss-row"><div><b>{t("版本与当前运行状态")}</b><p>{t("现有检测接口未提供可信的版本和实时任务状态。")}</p></div><span>{t("未知")}</span></div>
      <div className="ss-row"><div><b>{t("端到端研究测试")}</b><p>{t("基础检测仅检查 CLI 是否可找到及授权状态。可在选购项目中提交真实研究并查看结果。")}</p></div><span>{t("未测试")}</span></div></div>
    <div className="ss-panel-foot"><ActionButton system={system} kind="codex">{t("检测 CLI 与授权")}</ActionButton></div>
  </section>;
}
export function DiagnosticsPanel({ system }: { system: SystemState }) {
  useLocale();
  return <><EnvironmentPanel system={system}/><EnginePanel system={system}/></>;
}
export function EnginePanel({ system }: { system: SystemState }) {
  useLocale();
  const checked = system.engine.data?.result;
  return <section className="ss-card"><div className="ss-panel-title"><Activity /><div><h2>{t("采集引擎")}</h2><p>{t("检查引擎配置、采集依赖及浏览器，不访问商品或验证闲鱼登录。")}</p></div><StatusBadge state={system.states.collection} /></div>
    <p>{t(system.states.collection.detail)}</p><p>{t("最近环境检查：")}{checked?.checked_at ? new Date(checked.checked_at).toLocaleString() : t("尚无结果")}</p>
    {checked?.checks.map(check => <div className="ss-row" key={check.code}><div><b>{({ configuration: t("引擎配置"), source: t("引擎安装"), revision: t("引擎版本兼容性"), python: t("Python 环境"), dependencies: t("采集依赖"), control_flow: t("采集控制流程"), browser: t("浏览器启动"), probe: t("探测进程") } as Record<string, string>)[check.code] ?? check.code}</b>{!check.ok ? <p>{engineCheckGuidance[check.code]?.detail}</p> : null}</div><ObservedServiceBadge system={system} source="engine" state={{ label: check.ok ? "通过" : check.code === 'source' ? "未安装" : "未通过", tone: system.engine.isError ? "unknown" : check.ok ? "good" : "warn", detail: "" }} /></div>)}
    <details open={!system.engine.isError && !checked?.ready} className="ss-notice neutral"><summary>{t("安装或修复采集环境")}</summary>
      <p>{t("先停止当前工作台，在仓库根目录激活项目 Python 环境，然后运行：")}</p>
      <pre><code>python scripts/setup_monitor.py</code></pre>
      <p>{t("程序会获取固定版本引擎、准备独立依赖与用户级浏览器，并检查环境。已有配置与数据会保留；如遇本地修改或版本冲突，按终端提示处理，不要直接重置目录。")}</p>
      <p>{t("成功后运行")}{" "}<code>shopping-agent-web</code>{t("，再回到这里检查。显式使用自定义配置启动的用户需核对原配置；安装不会创建任务、登录闲鱼或启动真实采集。")}</p>
      <a href="https://github.com/appodd/SecondPick/blob/main/docs/user-guide.md#准备独立采集环境" target="_blank" rel="noreferrer">{t("完整安装与修复说明")}</a>
    </details>
    <div className="ss-panel-foot"><ActionButton system={system} kind="engine">{t("检查采集引擎环境")}</ActionButton></div>
    <p className="ss-fine">{t("引擎检查通过不代表闲鱼登录有效，也不会启动监控。缺少引擎配置或依赖时，按检查结果在本机补齐后重新检查。")}</p></section>;
}
