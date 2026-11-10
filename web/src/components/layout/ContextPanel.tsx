import { t, useLocale } from "../../i18n";
import type { ReactNode } from "react";

export interface ContextPanelProps {
  children?: ReactNode;
  title?: string;
  status?: string;
  description?: string;
}

export function ContextPanel({
  children,
  title,
  status,
  description,
}: ContextPanelProps) {
  useLocale();
  if (children) {
    return <div className="context-panel">{children}</div>;
  }

  return (
    <div className="context-panel">
      <div className="context-panel__heading">
        <p>{t("上下文检查器")}</p>
        <h2>{title ?? t("上下文")}</h2>
      </div>
      <div className="context-panel__status">
        <span className="status-indicator" aria-hidden="true" />
        {status ?? t("只读")}
      </div>
      {description ? <p className="context-panel__description">{t(description)}</p> : null}
      <dl className="context-panel__facts">
        <div>
          <dt>{t("证据模式")}</dt>
          <dd>{t("只读")}</dd>
        </div>
        <div>
          <dt>{t("数据来源")}</dt>
          <dd>{t("本地记录")}</dd>
        </div>
      </dl>
    </div>
  );
}
