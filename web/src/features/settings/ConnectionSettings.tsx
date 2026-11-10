import { uiText, t, useLocale } from '../../i18n';
import { CheckCircle2, CircleAlert, RefreshCw } from "lucide-react";

import type { SetupStatus } from "../../api/types";
import { XianyuConnection } from "./XianyuConnection";

export interface ConnectionSettingsProps {
  setup: SetupStatus;
  sections?: Array<"environment" | "codex" | "xianyu">;
  checkingEnvironment?: boolean;
  checkingCodex?: boolean;
  onCheckEnvironment?: () => void | Promise<void>;
  onCheckCodex?: () => void | Promise<void>;
}

function statusText(ok: boolean, success: string, failure: string) {
  return ok ? success : failure;
}

export function ConnectionSettings({
  setup,
  sections = ["environment", "codex", "xianyu"],
  checkingEnvironment = false,
  checkingCodex = false,
  onCheckEnvironment,
  onCheckCodex,
}: ConnectionSettingsProps) {
  useLocale();
  return (
    <div className="connection-settings">
      {sections.includes("environment") ? <div className="settings-subsection">
        <div className="settings-subsection__heading">
          <div>
            <h3>{t("本地环境")}</h3>
            <p>{t("检查配置与本地数据库，不启动浏览器。")}</p>
          </div>
          {onCheckEnvironment ? (
            <button
              className="secondary-button"
              type="button"
              disabled={checkingEnvironment}
              onClick={onCheckEnvironment}
            >
              <RefreshCw aria-hidden="true" size={15} />
              {checkingEnvironment ? t("检查中...") : t("重新检查")}
            </button>
          ) : null}
        </div>
        <ul className="status-list">
          {setup.environment.map((check) => (
            <li key={check.name}>
              {check.ok ? (
                <CheckCircle2 aria-hidden="true" size={16} />
              ) : (
                <CircleAlert aria-hidden="true" size={16} />
              )}
              <span>{uiText(check.name)}</span>
              <strong>{check.ok ? t("可用") : t("需处理")}</strong>
              <small>{uiText(check.detail)}</small>
            </li>
          ))}
        </ul>
      </div> : null}

      {sections.includes("codex") ? <div className="settings-subsection">
        <div className="settings-subsection__heading">
          <div>
            <h3>Codex</h3>
            <p>{t("研究请求发生时按需启动")}</p>
          </div>
          {onCheckCodex ? (
            <button
              className="secondary-button"
              type="button"
              disabled={checkingCodex}
              onClick={onCheckCodex}
            >
              <RefreshCw aria-hidden="true" size={15} />
              {checkingCodex ? t("检查中...") : t("检查可用性")}
            </button>
          ) : null}
        </div>
        <dl className="settings-facts">
          <div>
            <dt>CLI</dt>
            <dd>
              {statusText(setup.codex.cli_available, t("已安装"), t("不可用"))}
            </dd>
          </div>
          <div>
            <dt>{t("认证")}</dt>
            <dd>
              {statusText(setup.codex.auth_available, t("可用"), t("需要认证"))}
            </dd>
          </div>
          <div>
            <dt>{t("运行状态")}</dt>
            <dd>{t("按需启动，当前未运行")}</dd>
          </div>
        </dl>
      </div> : null}

      {sections.includes("xianyu") ? <div className="settings-subsection">
        <h3>{t("闲鱼")}</h3>
        <dl className="settings-facts">
          <div>
            <dt>{t("浏览器资料")}</dt>
            <dd>{setup.xianyu.profile_present ? t("已存在") : t("未创建")}</dd>
          </div>
        </dl>
        <XianyuConnection />
      </div> : null}
    </div>
  );
}
