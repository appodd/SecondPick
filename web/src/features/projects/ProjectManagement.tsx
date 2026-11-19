import { useRef, useState } from "react";
import { displayApiError } from "../../api/client";
import { projectApi } from "../../api/projectClient";
import type { TaskListItem } from "../../api/types";
import { t, uiText, useLocale } from "../../i18n";
import { Modal } from "./projectUi";

export type ProjectManagementAction = { task: TaskListItem; kind: "complete" | "delete" };

export function ProjectManagement({ target, close, updated }: {
  target: ProjectManagementAction; close: () => void;
  updated: (target: ProjectManagementAction) => void;
}) {
  useLocale();
  const { task, kind } = target;
  const deleting = kind === "delete";
  const [title, setTitle] = useState("");
  const [pause, setPause] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);
  const canSubmit = !deleting || title === task.title;

  async function submit() {
    if (inFlight.current || !canSubmit) return;
    inFlight.current = true;
    setPending(true);
    setError("");
    try {
      if (deleting) {
        const result = await projectApi.remove(task.id, task.title);
        if (result.id !== task.id || result.deleted !== true) throw new Error(t("尚未收到删除成功确认，请重试。"));
      } else await projectApi.control(task.id, pause ? "complete_pause" : "complete_keep");
      updated(target);
    } catch (failure) {
      setError(failure instanceof Error ? displayApiError(failure) : t("操作未完成，请重试。"));
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  return <Modal title={t(deleting ? "永久删除选购项目" : "结束选购")} bodyTitle={false} close={() => { if (!inFlight.current) close(); }}
    footer={<div className="sp-actions">
      <button disabled={pending} onClick={close}>{t("取消")}</button>
      <button className={deleting ? "sp-project-delete" : "sp-primary"} disabled={pending || !canSubmit} onClick={() => void submit()}>
        {t(pending ? "正在处理…" : deleting ? "永久删除项目" : "确认结束选购")}
      </button>
    </div>}>
    <p className="sp-project-management-title"><strong>{task.title}</strong> · #{task.id}</p>
    {deleting ? <>
      <p>{t("删除后无法恢复。将清理此项目的监控、执行历史、收藏与候选、对话、Agent 研究和报告，并解除与采集商品的关联。")}</p>
      <p>{t("共享商品、封面与图片、卖家资料及其他项目的记录会保留。已导出的文件独立保留。")}</p>
      <p>{t("请先暂停监控，并等待正在执行的采集、研究和取证结束。未领取的排队任务会随项目清理。")}</p>
      <label>{t("输入完整项目名称以确认删除")}
        <input value={title} autoComplete="off" disabled={pending} onChange={event => setTitle(event.target.value)}/>
      </label>
    </> : <>
      <p>{t("结束后停止安排新的项目研究。商品、候选和报告继续保留，正在执行的研究可以完成。")}</p>
      <label><input type="checkbox" checked={pause} disabled={pending} onChange={event => setPause(event.target.checked)}/> {t("同时暂停此项目的监控")}</label>
    </>}
    {error && <p role="alert" className="sp-error">{uiText(error)}</p>}
  </Modal>;
}
