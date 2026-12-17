# Phase 0 验收报告

## 交付范围

独立工程版本为 0.1.0。GitHub 仓库已核实为 Private，默认分支配置为 main。项目文件保留在本地，尚未推送、创建 Tag 或 Release。

上游基线为 `3320870c3a3b4befefc26d6a22b939559c71edb0`。上游代码从已提交的 Git 对象读取。此前会话在原仓库的 `desktop` 分支留下了未提交修改，Phase 0 未修改或重置该仓库。阶段结束后，Owner 授权清理，已备份旧改动、恢复文件并删除本地 `desktop` 分支。原仓库现位于 `main`，工作区干净。

## 架构决策

采用 Electron Main、沙箱 Preload、Vue Renderer 和独立 Utility Process。业务数据通过限定的类型化 IPC 访问。未引入 Hono、HTTP 监听、Cookie、Web Session 或 Setup Token。首次启动创建上游格式的本地 Owner 记录，以满足业务外键。随机密码仅用于生成兼容的 scrypt 哈希，原文不保存，应用不提供登录或会话接口。重启验证并保留已有身份。

复用及边界见 [上游审计](upstream-compatibility.md)。数据路径、配对、快照和密钥边界见 [存储设计](storage.md)。进程职责与生命周期见 [架构](architecture.md)。

## SQLite

上游使用 better-sqlite3 12.11.1。本工程选用 13.0.2，保留 SQLite 文件格式和上游迁移。该版本采用 N-API 预构建。实际兼容性以目标 Electron 运行验证为准。版本升级引入的 SQLite 引擎差异仍需在迁移真实实例前验证。

当前 Schema 为 68。验证完整 DDL 指纹、完整性与外键。已知旧版本在升级前生成并验证 SQLite 快照。未知结构、较高版本、缺失密钥、配对不一致和待恢复的跨存储业务日志均拒绝启动。Phase 0 时首次初始化配对意图之前崩溃仍可能无法恢复；该历史缺口由 Phase 0.1 初始化协议修复，当前验证和剩余 fail-closed 窗口见 [Phase 0.1 报告](desktop-phase0.1-closure.md)。

## 验证记录

| 项目 | 状态 |
| --- | --- |
| 上游基线与独立仓库 | 已核实 |
| TypeScript / Vue 类型检查 | 通过 |
| 数据库、身份、快照、WAL 异常恢复、写锁、配对与密钥测试 | 10 项通过 |
| 前端、后端与 Electron 构建 | 通过 |
| macOS ARM64 Electron 开发版 IPC 与重启持久化 | 通过 |
| macOS ARM64 打包版 SQLite、设置闭环与强制结束后恢复 | 通过 |
| macOS ARM64 DMG 挂载后启动与设置闭环 | 通过 |
| Windows x64 Phase 0 CI 开发版、打包版、异常退出恢复及 SQLite 原生模块 | GitHub Actions Run 49703925578 通过；用户实际安装体验仍 Not Verified |
| macOS 安装体验、系统安全提示与签名 | Not Verified |
| 完整跨实例迁移与业务恢复 | Not Verified |
| 真实上游用户数据兼容 | Not Verified |

本地烟雾测试使用临时中文与空格路径，验证重复启动，操作外观设置，经 IPC 写入 SQLite，关闭应用后重新启动验证设置与密钥。打包异常恢复测试强制结束测试应用主进程，等待存储写入者退出后重新启动。另将 DMG 只读挂载并运行其中的应用。报告初稿时 CI 尚未远程执行；之后 Phase 0 基线 Run 49703925578 的 macOS ARM64 与 Windows x64 任务通过。该结果不覆盖 Phase 0.1。

`npm ci`、`typecheck`、`test`、`build`、`pack`、`dist` 均在 macOS ARM64 本地执行。打包复用项目中安装的 Electron 分发包，并限制目标架构为本机支持的平台。打包应用实际加载 better-sqlite3 的 ARM64 原生模块。SQLite 引擎版本为 3.53.4。后续 Phase 0 GitHub Actions Windows x64 矩阵通过开发版、打包版、异常退出恢复和 SQLite 原生模块加载；这不是 Windows 实机安装体验，也不代表 Phase 0.1 修改已经通过 Windows CI。

Phase 0 当时的依赖审计历史快照发现 11 项中危和 1 项高危，集中在打包工具的间接依赖。高危来自构建工具使用的 `tar`。Vue、Vite、Vitest 已更新到当时审计建议的修复版本。`npm audit --omit=dev` 当时为 0 项，前端构建依赖仍需单独审查。当前锁文件和已知公告状态见 [Phase 0.1 上游兼容性审计](upstream-compatibility.md#phase-01-依赖安全状态)；该历史结果不代表当前全量审计状态。

## 验收范围

| 要求 | 结果 |
| --- | --- |
| 独立工程、Private 仓库、上游基线记录 | 已核实 |
| 上游只读审查及复用清单 | 已记录，见上游审计 |
| Electron、Vue、Naive UI 和进程职责 | 本地运行与构建通过 |
| 类型化 IPC、无 HTTP 与 Setup Token | 实现及本地闭环通过 |
| 空库完整迁移、结构验证、升级快照 | 单元测试通过 |
| 数据路径、密钥稳定、Owner 身份与配对 | 单元测试及本地重启通过 |
| 设置持久化、重复启动、正常退出 | 开发版与打包版测试通过 |
| 已提交数据的异常恢复 | SQLite 进程终止及打包应用恢复测试通过 |
| macOS ARM64 原生模块 | 打包版与 DMG 内应用通过 |
| Windows x64 Phase 0 CI 原生模块 | Run 49703925578 通过；Windows 安装包与实机安装 Not Verified |
| 真实安装体验与系统安全提示 | Not Verified |
| 真实用户数据及跨实例迁移 | Not Verified，尚未实现导入 |
| 私人配置与真实用户数据 | 仅使用合成测试数据和上游已提交源文件 |
| 原 Nuvyn 工程无任何改动 | Phase 0 结束时存在历史遗留修改。经 Owner 授权清理后，工作区已恢复干净 |

报告初稿时 GitHub Actions 尚未运行。之后 Run [49703925578](https://github.com/tangxiangxiang/nuvyn-desktop/actions/runs/49703925578) 的 macOS ARM64 和 Windows x64 两个任务通过。CI 使用的架构标签依据 [GitHub 托管运行器文档](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)。该结果验证 Phase 0 基线，不代表当前 Phase 0.1 工作区修改。

## 已知限制

Phase 0 时首次初始化在创建数据库后、配对意图提交前崩溃无法自动恢复。Phase 0.1 已增加可验证的初始化意图与 staging 恢复；数据库空文件已创建但物理身份锚点尚未持久化的极短窗口仍会 fail closed，需要人工检查。待处理的上游业务文件事务、实例导入与重置暂未移植。密钥与数据库均受操作系统账户权限保护，未实现全盘加密。Windows ACL 与非管理员安装尚未实机验证。

Windows 安装包、正式签名和公证尚未验证。未签名安装包可能触发系统警告。Git Runtime 与 History 尚未集成。未发布任何安装包。

本地生成未签名的 `release/Nuvyn Desktop-0.1.0-arm64.dmg` 和 `release/Nuvyn Desktop-0.1.0-arm64-mac.zip`。镜像内应用启动通过，拖入 Applications 后的安装体验尚未验证。构建工具依赖的安全公告仍需跟踪。

## Phase 1 建议

先完善配对前初始化中断的安全恢复和故障注入测试。随后移植 Note 的文件写入、身份索引和跨存储恢复，再逐项移植 Diary 与 Ledger。每个业务模块应保持原有事务、金额精度和加密协议。独立评估实例迁移、密钥转移和 Git 分发许可。

## Phase 0 基线 CI 事后核验

Phase 0 报告编写时远程 CI 尚未运行。之后 GitHub Actions Run [49703925578](https://github.com/tangxiangxiang/nuvyn-desktop/actions/runs/49703925578) 的 macOS ARM64 与 Windows x64 任务均完成并通过。该状态只描述 Phase 0 基线提交，不代表 Phase 0.1 修改已通过远程 CI。
