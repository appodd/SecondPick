import { uiText, t, useLocale, LanguageSelector } from '../../i18n';
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  Link,
  Outlet,
  useNavigate,
  useLocation,
  useMatch,
  useSearchParams,
} from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Sparkles, Layers, Plus, Settings } from "lucide-react";
import { api } from "../../api/client";
import { projectApi } from "../../api/projectClient";
import { ResponsiveDrawer } from "../../components/layout/ResponsiveDrawer";
import { ProjectListingDetails } from "./ProjectListingDetails";
import { ListingEvidencePanel } from "../inspector/ListingEvidencePanel";
import { SellerResearch } from "./SellerResearch";
import { Investigations } from "./Investigations";
import { EvidenceChanges } from "./EvidenceChanges";
import { Modal, Panel, views, pageDescriptions } from "./projectUi";
import { Overview } from "./Overview";
import { ProjectGuide } from "./ProjectGuide";
import { Products } from "./Products";
import { Shortlist } from "./Shortlist";
import { Research } from "./Research";
import { Monitors } from "./Monitors";
import { ProjectAgentLauncher, ProjectAgentProvider, SharedAgentPanel } from "./ProjectAgent";
import { ProjectCreator } from "./ProjectCreator";
import { MonitorCreator } from "./MonitorCreator";
import "./projects.css";
import "./workspace-polish.css";
import { FirstRunEntry } from "../settings/Onboarding";
import { StatusSnapshot } from "../../components/status/ExecutionStatus";
import { ProjectRuntimeNavigation } from "./WorkspaceRuntime";
import { ProjectManagement, type ProjectManagementAction } from "./ProjectManagement";
import type { TaskListResponse } from "../../api/types";
import { contextHref, entryHref, useEntryHref, useViewScrollRestoration, workspaceReturn } from "./contextNavigation";
import { forgetWorkspaceProject, rememberWorkspace, rememberedWorkspace } from "./workspaceLocation";
import { GoalAdjustment, GoalContinuityProvider } from "./GoalContinuity";
import { ContextReturnLink } from "./ContextReturnLink";
import { marketHref } from "../market/marketAnalysis";

export function ProjectWorkspace() {
  useLocale();
  const projectId = useMatch("/projects/:projectId")?.params.projectId;
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const isSettings = location.pathname === "/settings";
  const back = workspaceReturn(params.get("returnTo") || rememberedWorkspace());
  const id = Number(projectId ?? (isSettings ? back.href.match(/^\/projects\/(\d+)/)?.[1] : undefined));
  const view = views.some(([key]) => key === params.get("view"))
    ? params.get("view")!
    : "overview";
  const navigate = useNavigate();
  const entry = useEntryHref(id);
  useEffect(() => {
    if (projectId) rememberWorkspace(`${location.pathname}${location.search || "?view=overview"}${location.hash}`);
  }, [projectId, location.pathname, location.search, location.hash]);
  const tasks = useQuery({
    queryKey: ["projects", "list"],
    queryFn: () => api.getTasks(100),
    refetchInterval: 10000,
  });
  const project = useQuery({
    queryKey: ["project", id],
    queryFn: () => projectApi.overview(id),
    enabled: Number.isSafeInteger(id) && id > 0,
    refetchInterval: 5000,
  });
  const [newProject, setNewProject] = useState(params.get("create") === "1");
  useEffect(() => {
    const create = params.get("create") === "1";
    if (create || params.has("runtime")) {
      const next = new URLSearchParams(params);
      if (create) {
        setNewProject(true);
        next.delete("create");
      }
      // Discard the retired drawer flag without losing the project view or task anchor.
      next.delete("runtime");
      navigate({ pathname: location.pathname, search: next.toString(), hash: location.hash }, { replace: true, state: location.state });
    }
  }, [params, navigate, location.pathname, location.hash, location.state]);
  const [monitorDraft, setMonitorDraft] = useState(false);
  const [createdProject, setCreatedProject] = useState<{ id: number; title: string; goal: string }>();
  const [mobileMenu, setMobileMenu] = useState(false);
  const [management, setManagement] = useState<ProjectManagementAction>();
  useEffect(() => { setMobileMenu(false); }, [location.pathname, view]);
  const [selected, setSelected] = useState<number[]>([]);
  const [listing, setListing] = useState<number>();
  const listingBody = useRef<HTMLDivElement>(null);
  const [listingSequence, setListingSequence] = useState<number[]>([]);
  const [listingSection, setListingSection] = useState<"images">();
  const listingIndex = listing === undefined ? -1 : listingSequence.indexOf(listing);
  const productDrawer = view === "products" || view === "shortlist" || view === "overview";
  useLayoutEffect(() => {
    if (listingBody.current?.parentElement) listingBody.current.parentElement.scrollTop = 0;
  }, [listing]);
  function openListing(listingId: number, sequence: number[] = [], section?: "images") {
    setListingSequence(sequence);
    setListingSection(section);
    setListing(listingId);
  }
  function openListingImages(listingId: number) {
    openListing(listingId, [], "images");
  }
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const actionPending = useRef(false);
  const queryClient = useQueryClient();
  async function projectUpdated(target: ProjectManagementAction) {
    const taskId = target.task.id;
    if (target.kind === "delete") {
      await queryClient.cancelQueries({ queryKey: ["projects", "list"] });
      const previous = queryClient.getQueryData<TaskListResponse>(["projects", "list"]);
      const removed = previous?.items.some(task => task.id === taskId);
      if (previous && removed) queryClient.setQueryData<TaskListResponse>(["projects", "list"], {
        ...previous,
        items: previous.items.filter(task => task.id !== taskId),
        total_count: previous.total_count - 1,
        returned_count: previous.returned_count - 1,
      });
      forgetWorkspaceProject(taskId);
      if (id === taskId) {
        const next = previous?.items.find(task => task.id !== taskId);
        navigate(next ? `/projects/${next.id}` : "/", { replace: true });
      }
    }
    setManagement(undefined);
    void queryClient.invalidateQueries({ queryKey: ["projects", "list"] });
    void queryClient.invalidateQueries({ queryKey: ["tasks"] });
    void queryClient.invalidateQueries({ queryKey: ["project", taskId] });
    void queryClient.invalidateQueries({ queryKey: ["monitors", taskId] });
  }
  const evidence = useQuery({
    queryKey: ["project", id, "evidence", listing],
    queryFn: () => api.getListingEvidence(id, listing!),
    enabled: listing !== undefined,
  });
  useEffect(() => {
    setSelected([]);
    setListing(undefined);
    setError("");
    setMonitorDraft(false);
    setCreatedProject(current => current?.id === id ? current : undefined);
  }, [id]);
  function changeView(next: string) {
    if (isSettings) {
      const source = new URL(back.href, "https://secondpick.local");
      navigate(source.searchParams.get("view") === next ? back.href : `/projects/${id}?view=${next}`);
    } else setParams({ view: next });
  }
  function openOverviewView(next: string) {
    navigate(contextHref(id, `/projects/${id}?view=${next}`, `${location.pathname}${location.search || "?view=overview"}`));
  }
  async function action(fn: () => Promise<unknown>) {
    if (actionPending.current) return;
    actionPending.current = true;
    setBusy(true);
    setError("");
    try {
      await fn();
      await queryClient.invalidateQueries({ queryKey: ["project", id] });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      actionPending.current = false;
      setBusy(false);
    }
  }
  const data = project.data;
  const isComparableMarket = view === "products" && params.get("display") === "market" && !!data?.market;
  function openListingMarket(listingId: number) {
    setListing(undefined);
    if (isComparableMarket) {
      const next = new URLSearchParams(params);
      if (next.get("marketFor") !== String(listingId)) next.delete("market_layer");
      next.set("marketFor", String(listingId));
      next.set("market_view", "listing");
      setParams(next);
    } else {
      navigate(contextHref(id, marketHref(id, listingId), `${location.pathname}${location.search || "?view=overview"}`));
    }
  }
  const projectNavTitle = (data?.project.id === id ? data.project.title.trim() : "")
    || tasks.data?.items.find(task => task.id === id)?.title.trim();
  // The successful create response is enough to open the next form. Do not
  // uncover the previous page while list/overview queries catch up.
  const monitorProject = createdProject && (monitorDraft || (params.get("setup") === "1" && createdProject.id === id))
    ? createdProject : data?.project;
  const showMonitorCreator = !newProject && !!monitorProject && (monitorDraft || params.get("setup") === "1");
  function closeCreation() {
    setNewProject(false);
    setCreatedProject(undefined);
    setMonitorDraft(false);
    const next = new URLSearchParams(params);
    next.delete("setup"); next.delete("draftGoal"); next.delete("draftKeyword");
    setParams(next, { replace: true });
  }
  useViewScrollRestoration(!!data || isSettings);
  return (
    <StatusSnapshot observedAt={project.dataUpdatedAt} unavailable={project.isError || project.failureCount > 0 || project.fetchStatus === "paused"}><div className={`sp-shell${isSettings ? " ss-shell" : ""}`}><ProjectAgentProvider key={id > 0 ? String(id) : "home"} data={data} view={view} selected={selected}><GoalContinuityProvider data={data} unavailable={project.isError || project.failureCount > 0 || project.fetchStatus === "paused"}>
      <header className="sp-top">
        <Link className="sp-brand" to="/">
          <span>
            <Sparkles size={21} />
          </span>
          SecondPick <small>{t("AI 二手选购研究")}</small>
        </Link>
        <div className="sp-global-tools"><ProjectAgentLauncher /><LanguageSelector /></div>
        <button className="sp-mobile-tools" aria-expanded={mobileMenu} aria-controls="sp-workspace-navigation" onClick={() => setMobileMenu(open => !open)}>{mobileMenu ? t("收起导航") : t("更多导航")}</button>
      </header>
      <aside id="sp-workspace-navigation" className={`sp-side${mobileMenu ? " sp-mobile-expanded" : ""}`}>
        <div className="sp-project-entry">
        <select
          className="sp-mobile-project"
          aria-label={t("切换选购项目")}
          value={id || ""}
          onChange={(event) =>
            navigate(
              event.target.value ? `/projects/${event.target.value}` : "/",
            )
          }
        >
          <option value="">{t("选择选购项目")}</option>
          {tasks.data?.items.map((task) => (
            <option key={task.id} value={task.id}>
              {task.title}
            </option>
          ))}
        </select>
        <button className="sp-new" onClick={() => setNewProject(true)}>
          <Plus size={17} />
          {t("新建选购项目")}</button>
        </div>
        <div className="sp-project-region">
        {tasks.isLoading ? <p>{t("加载项目…")}</p> : null}
        {tasks.error ? (
          <p role="alert">
            {t("项目加载失败")}<button onClick={() => tasks.refetch()}>{t("重试")}</button>
          </p>
        ) : null}
        <ProjectRuntimeNavigation tasks={tasks.data} active={id} returnHref={isSettings ? back.href : undefined} manage={setManagement} />
        </div>
        {id > 0 ? (
          <section className="sp-nav-group" aria-labelledby="project-nav-label">
            <div className="sp-side-label" id="project-nav-label" title={projectNavTitle}>{projectNavTitle || t("当前项目")}</div>
            <nav aria-label={t("当前项目")}>
              {[{ title: t("决策与商品"), items: views.slice(0, 3) }, { title: t("采集与研究执行"), items: views.slice(3) }].map(group => <div className="sp-project-nav-section" role="group" aria-label={group.title} key={group.title}>
              <div className="sp-nav-subheading" aria-hidden="true">{group.title}</div>
              {group.items.map(([key, name, Icon]) => (
                <button
                  key={key}
                  aria-current={!isSettings && view === key ? "page" : undefined}
                  className={!isSettings && view === key ? "active" : ""}
                  onClick={() => changeView(key)}
                >
                  <Icon size={17} />
                  {uiText(name)}
                </button>
              ))}
              </div>)}
            </nav>
          </section>
        ) : null}
        <div className="ss-sidebar-bottom"><FirstRunEntry suppress={newProject || isSettings} /><Link className={`ss-side-link${isSettings ? " active" : ""}`} aria-current={isSettings ? "page" : undefined} to={isSettings ? `${location.pathname}${location.search}` : id > 0 ? entry("/settings") : "/settings"}><Settings size={17} />{t("设置")}</Link></div>
      </aside>
      <main
        className={`sp-main ${isSettings ? "ss-main" : ""}`}
      >
        {createdProject && !(monitorProject && (monitorDraft || params.get("setup") === "1")) ? (
          <Panel className="sp-notice"><p role="status">{t("选购项目已创建：")}{createdProject.title}</p></Panel>
        ) : null}
        {isSettings ? <Outlet context={data?.project} /> : null}
        {!projectId && !isSettings ? (
          <>
            <div className="sp-heading">
              <div>
                <p className="sp-eyebrow">{t("你的下一次理性选购")}</p>
                <h1>{tasks.data?.items.length ? t("继续你的选购研究") : t("把寻找，交给研究。")}</h1>
                <p>{t("建立选购目标，持续观察市场，用有依据的结论做决定。")}</p>
              </div>
            </div>
            <Panel>
              <Sparkles className="sp-blue" size={28} />
              <h2>{tasks.data?.items.length ? t("选择已有项目，或开始新的选购") : t("开始一个选购项目")}</h2>
              <p>
                {t("告诉 SecondPick 想买什么。确认需求和监控计划后，商品与研究成果会积累在这里。")}</p>
              <button
                className="sp-primary"
                onClick={() => setNewProject(true)}
              >
                {t("新建选购项目")}</button>
            </Panel>
            <div className="sp-home-grid">
              {tasks.data?.items.map((task) => (
                <Link
                  className="sp-panel"
                  to={`/projects/${task.id}`}
                  key={task.id}
                >
                  <Layers size={20} />
                  <h2>{task.title}</h2>
                  <p>
                    {" "}
                    {task.status === "completed" ? t("已完成") : t("选购研究")}
                  </p>
                </Link>
              ))}
            </div>
          </>
        ) : null}
        {projectId && project.isLoading ? (
          <Panel>
            <p role="status">{t("正在加载真实项目状态…")}</p>
          </Panel>
        ) : null}
        {projectId && project.error ? (
          <Panel>
            <h2>{t("项目暂不可用")}</h2>
            <p role="alert">{project.error.message}</p>
            <button onClick={() => project.refetch()}>{t("重新连接")}</button>
          </Panel>
        ) : null}
        {data && !isSettings ? (
          <>
            <div className="sp-breadcrumb">
              {t("选购项目 /")}{data.project.title} /{" "}
              {isComparableMarket ? t("挂牌行情") : views.find(([key]) => key === view)?.[1]}{data.policy.budget !== null ? t(" · 预算 ¥{0}", [data.policy.budget.toLocaleString()]) : ""}
            </div>
            <div className={view === "overview" ? "sp-heading sp-overview-heading" : "sp-heading"}>
              <div>
                <h1>
                  {isComparableMarket ? t("挂牌行情") : views.find(([key]) => key === view)?.[1]}
                </h1>
                <p className="sp-page-description">{isComparableMarket ? t("按可比条件查看项目中已保存的挂牌价格。") : view === "monitors" ? <>{t("管理搜索与采集计划，查看运行状态；采集到的商品可在")}<Link to={contextHref(id, `/projects/${id}?view=products`, `${location.pathname}${location.search || "?view=monitors"}`)}>{t("「全部商品」")}</Link>{t("中查看。")}</> : pageDescriptions[view as keyof typeof pageDescriptions]}</p>
              </div>
              {view === "overview" ? <ProjectGuide key={id} data={data} go={openOverviewView} /> : <div className="sp-actions">
                {view === "monitors" ? <button
                  className="sp-primary sp-new-monitor-action"
                  onClick={() => setMonitorDraft(true)}
                >
                  <Plus size={15} />
                  {t("新建监控")}</button> : null}
              </div>}
            </div>
            {project.isRefetchError ? (
              <p className="sp-error" role="status">
                {t("连接已中断，显示上次成功的数据；正在重试。")}</p>
            ) : null}
            {error ? (
              <p className="sp-error" role="alert">
                {uiText(error)}
              </p>
            ) : null}
            <ContextReturnLink project={id} />
            {!isComparableMarket && data.region_preference?.legacy_unverified ? <aside className="sp-muted" role="note"><p>{t("历史地区偏好「")}{data.region_preference.legacy_city}{t("」待确认。")}{data.report ? t("旧报告中的地区相关结论需复核。") : null}</p><details className="sp-copy-help"><summary>{t("地区来源与调整")}</summary><p>{t("历史城市「")}{data.region_preference.legacy_city}{t("」的来源待确认，记录已保留，不据此优先推荐同城商品。")}{data.report ? t("旧报告可能受旧版地区排序影响，请核对地区相关结论；需要调整时可确认选购条件或手动研究。") : t("可在调整选购条件中明确地区要求。")}</p></details></aside> : null}

            {view === "overview" ? (
              <Overview
                key={`overview-${id}`}
                data={data}
                go={openOverviewView}
                select={openListing}
                openImageEvidence={openListingImages}
                busy={busy}
                action={action}
              />
            ) : null}
            {view === "products" ? (
              <Products
                data={data}
                selected={selected}
                setSelected={setSelected}
                select={openListing}
                action={action}
                busy={busy}
              />
            ) : null}
            {view === "shortlist" ? (
              <Shortlist data={data} select={openListing} openImageEvidence={openListingImages} action={action} />
            ) : null}
            {view === "monitors" ? (
              <Monitors
                id={id}
                action={action}
                busy={busy}
              />
            ) : null}
            {view === "research" ? (
              <Research key={id} data={data} action={action} busy={busy} select={openListing} />
            ) : null}
          </>
        ) : null}
      </main>
      {data && !isSettings ? <GoalAdjustment data={data} hideTrigger /> : null}
      <SharedAgentPanel select={openListing} />
      {management && <ProjectManagement key={`${management.task.id}:${management.kind}`} target={management}
        close={() => setManagement(undefined)} updated={target => void projectUpdated(target)} />}
      {listing !== undefined && data ? (
        <div className={productDrawer ? "sp-listing-drawer" : undefined}>
        <ResponsiveDrawer
          title={t(productDrawer ? "商品详情" : "商品与卖家证据")}
          triggerLabel={t("查看选中商品")}
          headerActions={listingIndex >= 0 && listingSequence.length > 1 ? <div className="sp-listing-nav">
            <button type="button" className="icon-button" aria-label={t("上一件商品")} disabled={listingIndex === 0}
              onClick={() => setListing(listingSequence[listingIndex - 1])}><ChevronLeft size={18} aria-hidden="true"/></button>
            <button type="button" className="icon-button" aria-label={t("下一件商品")} disabled={listingIndex === listingSequence.length - 1}
              onClick={() => setListing(listingSequence[listingIndex + 1])}><ChevronRight size={18} aria-hidden="true"/></button>
          </div> : undefined}
          open
          onOpenChange={(open) => {
            if (!open) setListing(undefined);
          }}
        >
          <div className="sp-detail" key={listing} ref={listingBody}>
            {!productDrawer && <><Investigations id={id} listing={listing} /><EvidenceChanges data={data} listing={listing} /></>}
            {evidence.isLoading ? (
              <p>{t("加载证据…")}</p>
            ) : evidence.error ? (
              <p role="alert">
                {evidence.error.message}
                <button onClick={() => evidence.refetch()}>{t("重试")}</button>
              </p>
            ) : evidence.data && productDrawer ? <ProjectListingDetails evidence={evidence.data} project={data} busy={busy} action={action} error={error}
              openImageEvidence={listingSection === "images"}
              onQuestion={() => setListing(undefined)}
              onMarket={() => openListingMarket(listing)}
              additional={<><Investigations id={id} listing={listing} /><EvidenceChanges data={data} listing={listing} /></>} /> : evidence.data ?
              <ListingEvidencePanel taskId={id} project={data} evidence={evidence.data} beforeQuestion={() => setListing(undefined)}
                marketReference={() => openListingMarket(listing)}
                sellerResearch={<SellerResearch id={id} listing={listing} evidence={evidence.data} studies={data.studies} />}
                imageUrls={data.cards.filter(card => card.listing_id === listing && card.image_url).map(card => card.image_url!)} /> : null}
          </div>
        </ResponsiveDrawer>
        </div>
      ) : null}
    </GoalContinuityProvider></ProjectAgentProvider>
      {/* Keep the creation drawer outside the project-keyed Agent context. */}
      {newProject || showMonitorCreator ? <Modal title={newProject ? t("新建选购项目") : t("新建监控任务")} close={closeCreation} bodyTitle={false} stage={newProject ? "project" : "monitor"}>
        <div className="sp-creation-stage" key={newProject ? "project" : "monitor"}>
          {newProject ? (
            <ProjectCreator
              embedded
              close={closeCreation}
              created={async (newId, monitor, title, goal) => {
                setCreatedProject({ id: newId, title, goal });
                setNewProject(false);
                navigate(
                  `/projects/${newId}${monitor ? "?view=monitors&setup=1" : ""}`,
                );
                setMonitorDraft(monitor);
                await queryClient.invalidateQueries({
                  queryKey: ["projects", "list"],
                });
              }}
            />
          ) : null}
          {showMonitorCreator && monitorProject ? (
            <MonitorCreator
              embedded
              id={monitorProject.id}
              projectTitle={monitorProject.title}
              projectCreated={createdProject?.id === monitorProject.id}
              initialKeyword={params.get('draftKeyword') ?? undefined}
              goal={params.get("draftGoal") ?? monitorProject.goal}
              goalFromProject={!params.has("draftGoal")}
              close={closeCreation}
              saved={async () => {
                setCreatedProject(undefined);
                setMonitorDraft(false);
                if (view !== "monitors") navigate(entryHref(id, `/projects/${id}?view=monitors`, `${location.pathname}${location.search || "?view=overview"}`));
                else { const next = new URLSearchParams(params); next.delete("setup"); next.delete("draftGoal"); next.delete('draftKeyword'); setParams(next, { replace: true }); }
                await queryClient.invalidateQueries({ queryKey: ["project", id] });
                await queryClient.invalidateQueries({ queryKey: ["goal-monitors", id] });
              }}
            />
          ) : null}
        </div>
      </Modal> : null}
    </div></StatusSnapshot>
  );
}
