import { t, useLocale } from "../../i18n";
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Ellipsis } from "lucide-react";
import type { TaskListItem, TaskListResponse } from "../../api/types";
import { monitorApi } from "../../api/monitorClient";
import { projectApi } from "../../api/projectClient";
import { StatusBadge, StatusSnapshot } from "../../components/status/ExecutionStatus";
import { workspaceMonitorStatus, workspaceResearchStatus } from "./workspaceRuntimeModel";
import "./workspace-runtime.css";
import { ProjectNameEditor } from "./ProjectNameEditor";
import type { ProjectManagementAction } from "./ProjectManagement";

function useProjectRuntime(id: number) {
  const monitors = useQuery({ queryKey: ["monitors", id], queryFn: () => monitorApi.list(id), refetchInterval: 5000, staleTime: 3000 });
  const research = useQuery({ queryKey: ["project", id], queryFn: () => projectApi.overview(id), refetchInterval: 10000, staleTime: 5000 });
  return { monitors, research };
}
function ReadSnapshot({ query, children }: { query: { dataUpdatedAt: number; isError: boolean; failureCount: number; fetchStatus: string }; children: ReactNode }) {
  useLocale();
  return <StatusSnapshot observedAt={query.dataUpdatedAt} unavailable={query.isError || query.failureCount > 0 || query.fetchStatus === "paused"}>{children}</StatusSnapshot>;
}
function ProjectLink({ task, active, returnHref, manage, menuGroup }: {
  task: TaskListItem; active: number; returnHref?: string; manage: (target: ProjectManagementAction) => void; menuGroup: string;
}) {
  useLocale();
  const { monitors, research } = useProjectRuntime(task.id);
  const selected = active === task.id, [editing,setEditing] = useState(false), eligibleClick = useRef(selected);
  const menu = useRef<HTMLDetailsElement>(null);
  useEffect(()=>{if(!selected)setEditing(false)},[selected]);
  useEffect(() => {
    const close = (event: MouseEvent) => {
      if (event.target instanceof Node && menu.current?.open && !menu.current.contains(event.target)) menu.current.open = false;
    };
    // Closing on pointerdown moves the next row before the browser can deliver its click.
    document.addEventListener("click", close);
    return () => document.removeEventListener("click", close);
  }, []);
  const monitorStatus = workspaceMonitorStatus(monitors.data);
  const researchStatus = workspaceResearchStatus(research.data, t);
  const badges = <span className="sp-project-runtime-badges">
      <ReadSnapshot query={monitors}><StatusBadge status={monitorStatus} className={monitorStatus.label === "尚无监控" ? "sp-project-status-quiet" : ""} live /></ReadSnapshot>
      <ReadSnapshot query={research}><StatusBadge status={researchStatus} className={researchStatus.label === "AI 空闲" ? "sp-project-status-quiet" : ""} live /></ReadSnapshot>
    </span>;
  if (editing) return <div className="sp-project-renaming" data-runtime-project={task.id}><ProjectNameEditor id={task.id} title={task.title} close={()=>setEditing(false)}/>{badges}</div>;
  function choose(kind: "rename" | ProjectManagementAction["kind"]) {
    if (menu.current) menu.current.open = false;
    if (kind === "rename") setEditing(true);
    else manage({ task, kind });
  }
  return <div className="sp-project-row">
  <Link data-runtime-project={task.id} to={selected && returnHref ? returnHref : `/projects/${task.id}`} className={selected ? "active" : ""} aria-current={selected ? "page" : undefined} onKeyDown={e=>{if(selected&&e.key==='F2'){e.preventDefault();setEditing(true)}}}>
    <strong title={selected ? t("{0} · 双击重命名（或按 F2）", [task.title]) : task.title} onMouseDown={e=>{if(e.detail===1)eligibleClick.current=selected}} onClick={e=>{if(selected&&!e.ctrlKey&&!e.metaKey&&!e.shiftKey)e.preventDefault()}} onDoubleClick={e=>{if(selected&&eligibleClick.current){e.preventDefault();e.stopPropagation();setEditing(true)}}}>{task.title}</strong>{badges}
  </Link>
  <details className="sp-project-actions" name={menuGroup} ref={menu} onKeyDown={event => {
    if (event.key === "Escape" && menu.current?.open) {
      event.stopPropagation();
      menu.current.open = false;
      menu.current.querySelector("summary")?.focus();
    }
  }}>
    <summary aria-label={t("{0} 的更多操作", [task.title])}><Ellipsis size={16} aria-hidden="true"/></summary>
    <div className="sp-project-action-list">
      <button onClick={() => choose("rename")}>{t("重命名")}</button>
      {task.status !== "completed" && <button onClick={() => choose("complete")}>{t("结束选购")}</button>}
      <button className="sp-project-delete" onClick={() => choose("delete")}>{t("永久删除项目")}</button>
    </div>
  </details>
  </div>;
}
export function ProjectRuntimeNavigation({ tasks, active, returnHref, manage }: {
  tasks?: TaskListResponse; active: number; returnHref?: string; manage: (target: ProjectManagementAction) => void;
}) {
  useLocale();
  const [limit, setLimit] = useState(8);
  const menuGroup = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const items = tasks?.items ?? [];
  const visible = items.slice(0, limit);
  const selected = items.find(task => task.id === active);
  if (selected && !visible.some(task => task.id === active)) visible[visible.length - 1] = selected;
  // Only a selection change (or its first arrival) reveals the item. Polling must not move the list.
  useLayoutEffect(() => {
    const list = listRef.current, item = list?.querySelector<HTMLElement>(`[data-runtime-project="${active}"]`);
    if (!list || !item || !list.clientHeight) return;
    const bounds = list.getBoundingClientRect(), target = item.getBoundingClientRect();
    if (target.top < bounds.top) list.scrollTop += target.top - bounds.top;
    else if (target.bottom > bounds.bottom) list.scrollTop += target.bottom - bounds.bottom;
  }, [active, selected?.id]);
  return <div className="sp-project-list" ref={listRef} role="region" aria-label={t("选购项目列表")} tabIndex={0}>{visible.map(task => <ProjectLink key={task.id} task={task} active={active} returnHref={returnHref} manage={manage} menuGroup={menuGroup} />)}
    {items.length > limit ? <button className="sp-runtime-more" onClick={() => setLimit(limit + 8)}>{t("显示更多项目（已显示")}{" "}{visible.length} / {items.length}）</button> : null}
    {tasks?.truncated || tasks?.page?.has_more ? <p className="sp-runtime-note">{t("项目列表仅显示前 100 个项目。")}</p> : null}
  </div>;
}
