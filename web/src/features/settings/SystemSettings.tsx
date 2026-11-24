import { uiText, t, useLocale } from '../../i18n';
import { Link, useSearchParams, useLocation, useOutletContext } from "react-router-dom";
import { useEffect } from "react";
import { Activity, ArrowLeft, RefreshCw, ShieldCheck, Sparkles, Zap } from "lucide-react";
import { CodexPanel, DiagnosticsPanel, StatusBadge, SystemActionError, XianyuPanel } from "./SystemPanels";
import { useSystemState, setupMode, type ServiceState, type SystemState } from "./systemState";
import "../projects/projects.css";
import "./system-settings.css";
import { workspaceReturn } from "../projects/contextNavigation";
import { rememberedWorkspace } from "../projects/workspaceLocation";

import { onboardingHref } from "./onboardingNavigation";
import { useVisionSettingsStatus, VisionSettings } from "./VisionSettings";
import { AutoCoverCache } from "../projects/AutoCoverCache";
import type { ProjectOverview } from "../../api/projectClient";

const tabs = [["diagnostics", "基础与采集环境", Activity], ["xianyu", "闲鱼账户", ShieldCheck], ["codex", "AI 研究驱动", Zap], ["vision", "视觉模型", Sparkles]] as const;
type Section = typeof tabs[number][0];

function readFailures(system: SystemState) {
  const sources: { label: string; error: Error | null; sections: Section[] }[] = [
    { label: "后端连接", error: system.health.error, sections: ["diagnostics"] },
    { label: "环境与驱动", error: system.setup.error, sections: ["diagnostics", "codex"] },
    { label: "用户设置", error: system.settings.error, sections: ["diagnostics"] },
    { label: "闲鱼状态", error: system.browser.error, sections: ["xianyu"] },
    { label: "采集环境", error: system.engine.error, sections: ["diagnostics"] },
  ];
  return sources.filter(source => source.error);
}

function sectionStatuses(system: SystemState, vision: ReturnType<typeof useVisionSettingsStatus>, failures: ReturnType<typeof readFailures>): Record<Section, ServiceState> {
  const { environment, collection, xianyu, codex } = system.states;
  const unknown: ServiceState = { label: "状态暂不可确认", tone: "unknown", detail: "" };
  const reading: ServiceState = { label: "正在读取", tone: "unknown", kind: "running", detail: "" };
  const diagnosticsChecks = [system.healthState, environment, collection];
  const diagnostics: ServiceState = system.health.isError ? { ...system.healthState, tone: "warn" }
    : diagnosticsChecks.find(check => check.tone === "warn") ?? (
      failures.some(failure => failure.sections.includes("diagnostics")) ? unknown
        : diagnosticsChecks.find(check => check.kind === "running")
          ?? diagnosticsChecks.find(check => check.tone !== "good")
          ?? { label: "检查通过", tone: "good", detail: "" }
    );
  const optionalCodex = codex.tone === "warn" && setupMode(system.settings.data?.setup_mode) === "basic";
  const status = vision.isError ? undefined : vision.data;
  const current = status?.profiles.find(profile => profile.id === status.current_id);
  const visionReady = status?.source === "codex"
    ? status.codex?.available && status.codex.state === "verified"
    : current?.key_configured && current.capability_declared && current.verification.state === "verified";
  return {
    diagnostics,
    xianyu: system.browser.isError ? unknown : xianyu,
    codex: system.setup.isError ? unknown : optionalCodex
      ? { ...codex, label: codex.label === "授权未通过" ? "未授权" : "未配置", tone: "unknown", kind: "inactive" }
      : codex,
    vision: vision.isError ? unknown : vision.isFetching || status?.operation?.state === "running" ? reading
      : !status ? unknown
      : !status.enabled ? { label: "已关闭", tone: "unknown", kind: "inactive", detail: "" }
      : visionReady ? { label: "已启用", tone: "good", detail: "" }
      : { label: "需要处理", tone: "warn", detail: "" },
  };
}

export function SystemSettings() {
  const locale = useLocale();
  useEffect(() => { const previous = document.title; document.title = `SecondPick · ${t("系统设置")}`; return () => { document.title = previous; }; }, [locale]);
  const system = useSystemState();
  const vision = useVisionSettingsStatus();
  const location = useLocation();
  const source = `${location.pathname}${location.search}`;
  const [params, setParams] = useSearchParams();
  const back = workspaceReturn(params.get("returnTo") || rememberedWorkspace());
  const project = useOutletContext<ProjectOverview["project"] | undefined>();
  function sectionParams(key: Section) {
    const next = new URLSearchParams(params);
    next.set("section", key);
    return next;
  }
  const tab = tabs.find(([key]) => key === params.get("section"))?.[0] ?? "diagnostics";
  const failures = readFailures(system);
  const localFailures = failures.filter(failure => failure.sections.includes(tab));
  const statuses = sectionStatuses(system, vision, failures);
  const setupIncomplete = !system.settings.isError && system.settings.data?.setup_completed === false;
  const refreshing = (system.action.isPending && system.action.variables === "refresh") || vision.isRefetching;

  return <>
    <div className="sp-breadcrumb">{t("SecondPick / 系统设置")}</div>
    <Link className="sp-status-link ss-return" to={back.href}><ArrowLeft size={15} aria-hidden="true" /> {t(back.label)}</Link>
    <div className="sp-heading">
      <h1>{t("系统设置")}</h1>
      <div className="sp-actions">
        <button type="button" disabled={system.action.isPending || vision.isRefetching} onClick={() => {
          system.action.mutate("refresh");
          void vision.refetch();
        }}><RefreshCw size={14} aria-hidden="true" />{t(refreshing ? "正在刷新…" : "刷新状态")}</button>
        <Link className={`ss-button ${setupIncomplete ? "primary" : "ss-guide-button"}`}
          to={onboardingHref(setupIncomplete ? "resume" : "review", source)}>
          <Sparkles size={15} aria-hidden="true" />{t(setupIncomplete ? "继续首次配置 →" : "使用引导")}
        </Link>
      </div>
    </div>
    <section className="ss-topline" aria-label={t("系统状态")} aria-live="polite">
      {tabs.map(([key, label]) =>
        <Link key={key} aria-current={key === tab ? "page" : undefined}
          aria-label={`${t(label)} ${uiText(statuses[key].label)}`} to={{ search: sectionParams(key).toString() }}>
          <span className="ss-section-name">{t(label)}</span>
          <StatusBadge state={statuses[key]} />
        </Link>)}
    </section>
    <div className="ss-layout">
      <nav className="ss-nav" aria-label={t("系统配置")}><p>{t("系统配置")}</p>{tabs.map(([key, label, Icon]) =>
        <button key={key} type="button" className={tab === key ? "active" : ""} aria-current={tab === key ? "page" : undefined}
          onClick={() => setParams(sectionParams(key))}><Icon size={17} aria-hidden="true" />{t(label)}</button>)}
      </nav>
      <div className="ss-stack">
        {localFailures.length > 0 && <div className="ss-notice neutral ss-section-read-error">
          <strong>{t("此分区有状态未读到")}</strong>
          <ul>{localFailures.map(({ label, error }) => <li key={label}>{t(label)} · {uiText(error?.message)}</li>)}</ul>
        </div>}
        {system.action.variables !== "refresh" && <SystemActionError system={system} />}
        {tab === "xianyu" && <XianyuPanel system={system} />}
        {tab === "codex" && <CodexPanel system={system} />}
        {tab === "vision" && <VisionSettings />}
        {tab === "diagnostics" && <><DiagnosticsPanel system={system} />{project &&
          <AutoCoverCache key={project.id} taskId={project.id} projectTitle={project.title} />}</>}
      </div>
    </div>
  </>;
}
