import { useEffect, useId, useRef, useState } from "react";
import {
  projectApi,
  type WindowDraft,
  type WindowMonitor,
} from "../../api/projectClient";
import { Modal, Panel } from "./projectUi";
import { AiTaskFeedback, type AiFeedbackState } from "../../components/status/AiTaskFeedback";
import { Check } from "lucide-react";

const draftFieldLabels: Record<keyof WindowDraft, string> = {
  name: "监控名称", keyword: "搜索关键词", mode: "运行方式",
  duration_seconds: "运行窗口", interval_seconds: "检查间隔",
  max_pages: "搜索页数上限", max_items: "详情处理上限", collect_seller_profiles: "卖家主页采集",
};

export function MonitorCreator({
  id,
  goal,
  close,
  saved,
  existing,
  initialKeyword,
  projectTitle,
  projectCreated = false,
  embedded = false,
  goalFromProject = false,
}: {
  id: number;
  goal: string;
  close: () => void;
  saved: () => Promise<void>;
  existing?: WindowMonitor;
  initialKeyword?: string;
  projectTitle?: string;
  projectCreated?: boolean;
  embedded?: boolean;
  goalFromProject?: boolean;
}) {
  const [requestKey] = useState(() => crypto.randomUUID());
  const [draft, commitDraft] = useState<WindowDraft>(
    existing
      ? {
          name: existing.name,
          keyword: existing.monitor.keyword,
          mode: existing.mode,
          duration_seconds: existing.duration_seconds ?? 1800,
          interval_seconds: existing.monitor.interval_seconds,
          max_pages: existing.monitor.max_pages,
          max_items: existing.monitor.max_items,
          collect_seller_profiles: existing.monitor.collect_seller_profiles,
        }
      : {
          name: initialKeyword ? `${initialKeyword} · 补充监控` : "",
          keyword: initialKeyword ?? "",
          mode: "timed",
          duration_seconds: 1800,
          interval_seconds: 1800,
          max_pages: 3,
          max_items: 50,
          collect_seller_profiles: false,
        },
  );
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [natural, setNatural] = useState(goal);
  const naturalHelpId = useId();
  const [parseFeedback, setParseFeedback] = useState<{ state: AiFeedbackState; title: string; description: string }>();
  const revisions = useRef<Record<keyof WindowDraft, number>>({ name: 0, keyword: 0, mode: 0, duration_seconds: 0, interval_seconds: 0, max_pages: 0, max_items: 0, collect_seller_profiles: 0 });
  const currentDraft = useRef(draft), naturalRevision = useRef(0);
  const parsing = useRef(false), saving = useRef(false), mounted = useRef(true);
  const nameInput = useRef<HTMLInputElement>(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  function edit<K extends keyof WindowDraft>(key: K, value: WindowDraft[K]) {
    revisions.current[key]++;
    currentDraft.current = { ...currentDraft.current, [key]: value };
    commitDraft(currentDraft.current);
  }
  async function parse() {
    if (parsing.current || busy || !natural.trim()) return;
    parsing.current = true;
    const before = { ...revisions.current };
    const sourceRevision = naturalRevision.current;
    setBusy(true);
    setError("");
    setParseFeedback({ state: "working", title: "AI 正在整理监控草案…", description: "正在将要求整理为可编辑规则，尚未保存或启动采集。" });
    try {
      const result = await projectApi.monitorDraft(id, natural);
      if (!mounted.current) return;
      if (naturalRevision.current !== sourceRevision) {
        setParseFeedback({ state: "notice", title: "监控要求已修改，请重新生成", description: "本次结果基于之前提交的要求，未填入表单。你的最新输入和规则已保留。" });
        return;
      }
      const next = { ...currentDraft.current };
      const protectedFields: string[] = [];
      for (const key of Object.keys(draftFieldLabels) as (keyof WindowDraft)[]) {
        if (revisions.current[key] === before[key]) Object.assign(next, { [key]: result[key] });
        else protectedFields.push(draftFieldLabels[key]);
      }
      currentDraft.current = next;
      commitDraft(next);
      setReview(false);
      setParseFeedback({ state: "success", title: "监控草案已整理", description: protectedFields.length
        ? `已填入未修改的字段，并保留你修改的${protectedFields.join("、")}。请检查下方规则，预览并明确确认后才会保存。`
        : "请检查下方规则，预览并明确确认后才会保存。" });
    } catch (e) {
      if (mounted.current) setParseFeedback({ state: "error", title: "监控草案未生成", description: `${(e as Error).message}。可重试或继续手动填写。` });
    } finally {
      parsing.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  async function save() {
    if (saving.current || busy) return;
    saving.current = true;
    setBusy(true);
    setError("");
    try {
      if (existing) {
        await projectApi.editMonitor(id, existing, draft);
      } else {
        await projectApi.createMonitor(id, draft, requestKey);
      }
      await saved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }
  return (
    <Modal title={existing ? "监控计划草案" : "新建监控任务"} close={close} bodyTitle={!!existing} embedded={embedded}>
      {projectCreated ? <>
        <div className="sp-project-created" role="status">
          <span className="sp-project-created-icon" aria-hidden="true"><Check size={16} /></span>
          <div><strong>选购项目已创建</strong><p>「{projectTitle ?? `项目 #${id}`}」已保存。现在为该项目配置首次商品监控。</p></div>
        </div>
        <ol className="sp-creation-steps" aria-label="创建流程">
          <li className="done" aria-label="创建选购项目已完成"><span aria-hidden="true">✓</span>创建选购项目</li>
          <li aria-current="step"><span aria-hidden="true">2</span>配置首次监控</li>
        </ol>
      </> : null}
      <p className="sp-monitor-project-context">所属选购项目：<strong>{projectTitle ?? `项目 #${id}`}</strong></p>
      <p>
        项目目标：{goal}
        。生成草案会调用 AI；确认启动后才访问闲鱼。
      </p>
      <label>
        自然语言监控要求
        <textarea
          value={natural}
          aria-describedby={naturalHelpId}
          onChange={(e) => { naturalRevision.current++; setNatural(e.target.value); }}
        />
      </label>
      <p id={naturalHelpId} className="sp-muted">{goalFromProject
        ? "已根据选购项目目标自动填充，可按本次监控需要修改。"
        : "已根据当前入口预填充，可按本次监控需要修改。"}修改仅用于本次监控草案，不影响项目目标或其他监控任务。</p>
      <button disabled={busy || !natural.trim()} onClick={parse}>
        AI 生成可编辑草案
      </button>
      {parseFeedback ? <AiTaskFeedback {...parseFeedback}>{parseFeedback.state === "error" ? <div className="sp-actions"><button disabled={busy || !natural.trim()} onClick={parse}>重试生成</button><button onClick={() => nameInput.current?.focus()}>手动填写监控规则</button></div> : null}</AiTaskFeedback> : null}
      <label>
        监控名称
        <input
          ref={nameInput}
          value={draft.name}
          onChange={(e) => {
            setReview(false);
            edit("name", e.target.value);
          }}
        />
      </label>
      <label>
        搜索关键词
        <input
          value={draft.keyword}
          onChange={(e) => {
            setReview(false);
            edit("keyword", e.target.value);
          }}
        />
      </label>
      <label>
        运行方式
        <select
          value={draft.mode}
          onChange={(e) => {
            setReview(false);
            edit("mode", e.target.value as WindowDraft["mode"]);
          }}
        >
          <option value="once">单次采集</option>
          <option value="timed">限时监控</option>
          <option value="ongoing">长期周期监控</option>
        </select>
      </label>
      {draft.mode === "timed" ? (
        <label>
          运行窗口（分钟）
          <input
            type="number"
            min="1"
            max="1440"
            value={draft.duration_seconds / 60}
            onChange={(e) => {
              setReview(false);
              edit("duration_seconds", Number(e.target.value) * 60);
            }}
          />
        </label>
      ) : null}
      {draft.mode !== "once" ? (
        <label>
          检查间隔（分钟）
          <input
            type="number"
            min="1"
            max="1440"
            value={draft.interval_seconds / 60}
            onChange={(e) => {
              setReview(false);
              edit("interval_seconds", Number(e.target.value) * 60);
            }}
          />
        </label>
      ) : null}
      <label>
        每轮搜索页数上限
        <input
          type="number"
          min="1"
          max="50"
          value={draft.max_pages}
          onChange={(e) => {
            setReview(false);
            edit("max_pages", Number(e.target.value));
          }}
        />
      </label>
      <label>
        每轮详情处理上限
        <input
          type="number"
          min="1"
          max="1000"
          value={draft.max_items}
          onChange={(e) => {
            setReview(false);
            edit("max_items", Number(e.target.value));
          }}
        />
      </label>
      <label className="sp-check">
        <input
          type="checkbox"
          checked={draft.collect_seller_profiles}
          onChange={(e) => {
            setReview(false);
            edit("collect_seller_profiles", e.target.checked);
          }}
        />
        允许采集公开卖家主页与发布记录
      </label>
      <p className="sp-muted">
        预算用于研究初筛；当前采集引擎未提供严格价格过滤。偏好不会自动转为搜索过滤。
      </p>
      {review ? (
        <Panel className="sp-notice">
          <h3>待确认 · 尚未执行</h3>
          {existing ? (
            <p>
              Monitor #{existing.monitor_id} · 原关键词：
              {existing.monitor.keyword} → 新关键词：{draft.keyword}；原模式：
              {existing.mode} → 新模式：{draft.mode}
              。请先暂停采集；保存会结束暂停的旧窗口，后续需明确再次运行。搜索词限制可能遗漏标题不完整的商品。
            </p>
          ) : null}
          <p>
            {draft.keyword} ·{" "}
            {draft.mode === "timed"
              ? `${draft.duration_seconds / 60} 分钟运行窗口；到期停止新采集`
              : draft.mode === "once"
                ? "采集一轮后结束"
                : "周期检查，直到暂停或停止"}
          </p>
          <p>
            每轮最多 {draft.max_pages} 页搜索、{draft.max_items} 件详情。{draft.collect_seller_profiles ? "包含公开卖家主页。" : "不访问卖家主页。"}
          </p>
          <p>
            采集受平台验证与服务器速率限制，实际频率可能更低。已有研究独立继续。
          </p>
          <button className="sp-primary" disabled={busy} onClick={save}>
            {busy
              ? "提交中…"
              : existing
                ? "明确确认永久变更"
                : "明确确认并启动监控"}
          </button>
        </Panel>
      ) : (
        <button
          className="sp-primary"
          disabled={!draft.name.trim() || !draft.keyword.trim()}
          onClick={() => {
            const valid = (n: number, min: number, max: number) => Number.isInteger(n) && n >= min && n <= max;
            if (!valid(draft.max_pages, 1, 50) || !valid(draft.max_items, 1, 1000) || !valid(draft.interval_seconds, 60, 86400) || !valid(draft.duration_seconds, 60, 86400)) { setError("请检查采集范围：搜索页数1–50，详情数量1–1000，间隔和窗口1–1440分钟。"); return; }
            setError(""); setReview(true);
          }}
        >
          预览计划
        </button>
      )}
      {error ? (
        <p className="sp-error" role="alert">
          {error}
        </p>
      ) : null}
    </Modal>
  );
}
