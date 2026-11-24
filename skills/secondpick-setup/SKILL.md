---
name: secondpick-setup
description: Set up, upgrade, or troubleshoot a local SecondPick installation. Use for Windows deployment, workbench startup, onboarding, collection environment setup, and Codex CLI authorization for AI research.
---

# SecondPick 安装配置

先找到用户要操作的 SecondPick 仓库和工作台。确认仓库根目录、remote、分支、未提交改动，以及工作台实际使用的端口、Python 环境、配置和数据库。以该仓库的文档和运行结果为准。首次部署还没有仓库时，从 [SecondPick 官方仓库](https://github.com/appodd/SecondPick) 的快速开始进入。

## 按任务读取文档

以下路径以 SecondPick 仓库根目录为准。此 Skill 被复制到其他目录时，仍从实际仓库读取。

- **首次部署**。读 `README.md` 的快速开始和 `docs/user-guide.md` 的安装、首次配置。按用户选择的基础或 AI 增强模式准备能力。采集环境由 `scripts/setup_monitor.py` 准备。用实际工作台的「使用引导」完成验收。
- **更新现有安装**。读 `docs/agent-prompts.md` 的「更新现有安装」及 `docs/DEVELOPMENT.md` 的构建和测试说明。核对已有任务和迁移要求，保留数据、配置、登录资料和未提交改动。等正在执行的任务结算，沿用原安装的生命周期管理和配置。涉及数据库迁移时，在一致状态下备份。
- **配置或排障**。读 `docs/user-guide.md` 中对应章节。自定义安装沿用实际 `--config`，可用 `scripts/setup_monitor.py --check-only` 检查采集环境。区分工作台可访问、采集就绪、CLI 授权和实际 AI 研究这几个结果。

## Codex CLI 授权

AI 增强模式优先复用本机已有授权的 CLI。核对服务实际选中的可执行文件和启动环境。多套 CLI 并存时，按用户指南用当前 TOML 的 `codex_bin` 指定已验证的入口，并保留相同的 Windows 用户和登录目录。

如果终端已登录而工作台授权未通过，读 `docs/user-guide.md` 的「命令行已登录但工作台授权未通过」。先比较实际 CLI 和启动环境。确认受限终端影响授权读取时，使用同一 Windows 用户的普通 PowerShell 按原配置正常停启。保持研究沙箱和审批设置，已有授权无法复用时由用户本人登录。

以「设置 → AI 研究驱动 → 检测 CLI 与授权」的服务端结果为准。验收报告中区分通过的本地检查和用户另行授权的真实采集或模型测试。保持已有采集、自动研究和视觉授权范围。
