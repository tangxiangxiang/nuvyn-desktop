# 上游审计与兼容性

## 基线

只读审查 `tangxiangxiang/nuvyn` 的 `main`，远程引用与本地 `origin/main` 一致。基线为 `3320870c3a3b4befefc26d6a22b939559c71edb0`。复用内容来自该提交的 Git 对象，未读取工作区的私人数据。桌面工程无上游运行时依赖。

## 分类

| 范围 | 处理 |
| --- | --- |
| Vue、Naive UI、Router、布局与主题 | 复用主题 token、调色板、Naive overrides 和品牌图形。桌面工作区与导航独立实现。 |
| Markdown、Monaco、Excalidraw、ECharts | 上游已有渲染、编辑、白板和图表实现。依赖业务协议及浏览器资源，留待对应模块逐项移植。 |
| API 与认证 | `src/lib/api.ts`、`auth-session.ts` 和 `server/auth` 依赖 HTTP、Cookie、CSRF 与 Owner 会话。桌面以受控本地 IPC 代替传输，不启动 Web 服务。保留历史认证表。 |
| Hono 路由与业务服务 | `server/index.ts` 挂载路由，`server/*/repository.ts` 等承载数据访问。路由需要拆分请求解析与业务逻辑。Ledger 的金额和事务规则须整体移植。 |
| SQLite | 复用 0001 至 0067 SQL、0068 TypeScript migration、Schema 指纹。保留字段、约束、索引与时间戳。桌面使用原 settings 表保存外观。 |
| Vault、附件与 Markdown | 上游路径校验、原子写入、附件索引和跨文件事务相互关联。桌面目前只创建目录并取得写锁。业务写入需连同恢复协议移植。 |
| Master Key、AI、Diary | 复用上游密钥文件编码及 AES-256-GCM helper。AI 凭据使用独立密钥，Diary 使用独立密码派生与 DEK 包装。当前未启用 AI 或 Diary 业务。 |
| Git History | 上游通过子进程调用 Git，依赖 Vault 中的仓库、元数据与恢复日志。当前未启用 History。 |
| 导出、导入、重置 | 上游 `server/migration`、`server/instanceReset` 涉及配对标识、清单、数据库快照、密钥和跨存储切换。桌面尚未实现，需单独审查后移植。 |
| 崩溃与前向恢复 | `server/crashRecovery.ts`、配对日志及 cutover 协议负责文件和数据库一致性。当前复用写锁、存储配对和配对意图恢复，SQLite 负责 WAL。遇到待处理 cutover 或跨存储业务日志拒绝启动。 |
| PWA、浏览器存储、Docker | Service Worker、HTTP Session、容器入口与部署配置不进入桌面运行时。原浏览器偏好改为 SQLite 设置。 |

## 架构审查依据

### 前端

`src/App.vue` 组合导航、搜索、设置、AI 面板和提示宿主，并依赖认证状态及 Vault 身份。`src/router/index.ts` 使用 Web History、路由元数据和认证守卫，包含登录与初始化页面。桌面以本地 Hash 路由承载工作区，独立实现布局，保留 Vue 3 和 Naive UI。

`src/ui/appearance.ts`、`naiveTheme.ts` 和 `tokens.css` 提供主题及组件配置。`src/composables/useTheme.ts` 将偏好写入浏览器存储，桌面改由现有 SQLite settings 表持久化。上游 `src/lib/api.ts` 依赖 `authFetch`，`src/lib/auth-session.ts` 观察 HTTP 会话失效，Diary 请求还带独立访问能力。业务移植时应提取具体服务契约，避免把 HTTP 请求接口原样暴露到 IPC。

`src/components/vault/RenderedMarkdown.vue`、`monacoMarkdown.ts` 和 `src/lib/markdown.ts` 涉及编辑、扩展语法、资源解析与 DOMPurify 清理。资源解析依赖授权请求，需与本地资源权限一同移植。白板通过 `src/features/board/engine/excalidraw/reactIsland.ts` 挂载 React 组件，并连接白板资源和视口协议。`src/composables/ledger/useAccountBalanceChart.ts` 使用 ECharts 按需组件和主题变量。当前均未启用。上游 `public/manifest.webmanifest`、`public/sw.js` 及浏览器 IndexedDB 检查点依赖 Web 环境，桌面不注册 PWA。

### 后端与数据库

`server/index.ts` 挂载 Hono 路由。`server/auth/middleware.ts` 处理 Cookie、CSRF、会话与访问能力，`server/apiErrors.ts` 将已知业务错误映射为安全的 HTTP 响应。桌面保留结构化错误的思路，使用固定 IPC 能力和错误码。Ledger、Board 等服务与仓储位于各自的 `server` 子目录，例如 `server/ledger/repository.ts`、`server/board/repository.ts`。移植时需保留仓储事务和业务校验，逐项拆除 Hono Context、请求头与环境依赖。

`server/db.ts` 按需打开连接并执行历史迁移，设置 WAL 和外键，使用事务逐步更新版本。其路径依赖服务端配置，初始化还涉及 AI 配置。桌面采用显式路径、5000 毫秒 Busy Timeout、单写入者和启动校验，暂不执行 AI 初始化。`server/prod.ts` 在监听前获取写入权、执行恢复并启动 Ledger 回收站维护。桌面当前没有需要定期清理的业务任务，启用相关业务时再接入有界维护任务。

### 文件、安全与恢复

`server/storageLayout.ts` 支持依赖环境变量与工作目录的服务端布局。桌面以 Electron 用户目录定位数据。`server/crashRecovery.ts` 根据日志与文件状态恢复或保留待处理数据，`server/migration/pairing.ts` 管理 Vault 和数据库配对。跨文件写入不能仅靠 SQLite 事务保证一致性。当前只移植配对与其恢复，遇到未处理业务日志时停止启动。

`server/diaryAccess/crypto.ts` 使用独立派生上下文和 AES-GCM 包装 Diary 数据密钥，支持密码保护与服务器密钥模式。`server/ai/keyEncryption.ts` 处理 AI 凭据加密。桌面保留协议与相关辅助代码，尚未启用 Diary 解锁或 AI 凭据管理。实例导入、导出及重置涉及 `server/migration` 与 `server/instanceReset` 的清单、切换日志和恢复流程，需作为整体移植。

`server/history/git.ts` 使用无 shell 的子进程调用 Git，并限制执行时间与输出。`server/history/metadataRevisions.ts` 将历史与元数据关联。桌面需同时处理 Git 可执行文件分发、许可证、路径验证和历史恢复；当前未启动 Git。

### 复用分类

| 类别 | 范围 |
| --- | --- |
| 直接复用 | 历史 SQL、版本 68 迁移、Schema 指纹、主题资源、加密格式辅助代码。 |
| 桌面适配 | 存储写锁、配对与持久化辅助代码、主题设置、Owner 身份初始化。 |
| 重新实现 | 进程生命周期、IPC 网关、桌面路径、最小工作区。业务服务按模块继续评估。 |
| 桌面不需要 | HTTP 监听、Cookie、CSRF、Setup Token、PWA 注册与容器部署。历史认证表仍保留。 |

## 代码复用清单

- `server/migrations/*.sql`、`0068_ledger_icon_default.ts`、`databaseSchema.ts` 保留历史迁移与指纹。
- `server/vaultWriterOwnership.ts` 适配为 `src/backend/storage/ownership.ts`，保留记录与接管算法。
- `server/migration/pairing.ts` 和 durable 文件辅助模块适配到 `src/backend/storage`，保留配对恢复与身份检查。
- `server/ai/keyEncryption.ts` 复用加解密格式。
- `server/auth/password.ts` 的 scrypt v1 参数和编码用于本地 Owner 的兼容哈希。首次启动生成不可恢复的随机密码，不创建会话。
- `src/ui/appearance.ts`、`naiveTheme.ts`、`tokens.css` 和选定 Logo 资源复用视觉基础。
- 其余进程管理、IPC、存储路径和外观服务为桌面实现。

## 数据兼容

版本号不足以证明结构一致。桌面验证完整 DDL 指纹、完整性和外键。旧版本使用同一套历史迁移重建参考结构后比较，无法匹配时拒绝升级。上游 v67 特殊历史变体目前可能被保守拒绝，尚未完成兼容性验证。桌面额外要求密钥校验文件，直接复制上游数据库不能导入。

Phase 0.1 的初始化意图将新实例 UUID 同时用于 Storage Pairing 和新式 Master Key HMAC 绑定。Stage 数据库、Data/Vault 根物理身份及受限文件清单共同构成恢复证据。Phase 0 原实例的 v1 固定上下文 HMAC 仍可验证，但不能验证 Key/Check 对实例身份的绑定；Desktop 保留原文件、记录 `master-key-binding-unverified`，不自动“升级”该证明。

新库的 `schema_version`、首个历史 SQL migration 和版本 1 写入现在处于同一事务。后续 migration 的逐版本事务语义、全部历史 migration 文件、Schema 指纹与当前版本 68 不变。

## Owner 身份

上游 `server/auth/service.ts` 通过 `auth_instance.owner_user_id` 定位 Owner，Diary 等表以 `users.id` 为外键。身份也参与 Diary 文件与加密访问边界。桌面首次启动在同一事务中创建 `users` 和 `auth_instance`，保留整数主键和上游哈希格式，重启检查现有 Owner。桌面不创建 `auth_sessions`。将实例迁回 Server 时如何为 Owner 建立可用登录凭据，须由迁移协议明确处理。当前不支持直接迁入或改写既有身份。

Server → Desktop、Desktop → Server、Desktop → Desktop 均为后续工作。需验证完整实例清单、Vault 身份与文件、附件索引、Git 历史、密钥转移、认证表处理、运行时配置及目标版本。迁移时必须处理 WAL 和跨存储恢复，不能复制运行中的数据库主文件。

## Phase 0.1 依赖安全状态

2026-12-16 按锁文件核对直接依赖和打包链。生产运行时直接依赖只有 `better-sqlite3@13.0.2`；公开 Snyk 记录对该版本显示 0 项直接漏洞，但这不覆盖其间接依赖。Electron `45.7.0` 随应用打包。Vue、Naive UI、Vite、Vitest 属于前端构建/测试依赖；`electron-builder@26.18.0`、`app-builder-lib`、`@electron/rebuild` 和 node-gyp 属于打包工具链。

锁文件解析得到 `tar@7.5.24`（经 `app-builder-lib` 和 `node-gyp`）及 `minimatch@10.2.6`。GitHub 当前 Advisory Database 将若干 `tar` 7.x 版本列为受影响，包含高危同步解包挂起和中危 PAX 文件混淆；已知修复版在 `tar` 8.x。electron-builder 26.18.x 仍声明 `tar@^7.5.7`，node-gyp 依赖链也尚未完全切到 tar 8。强制越过主版本范围会改变打包器依赖行为，本阶段没有盲目添加 override；影响限定在开发/安装/打包工具链，不是应用运行时直接依赖。记录参考 [GHSA-25mm-r35j-6hgm](https://github.com/advisories/GHSA-25mm-r35j-6hgm)、[GHSA-p96f-8xj2-g85p](https://github.com/advisories/GHSA-p96f-8xj2-g85p) 和 [electron-builder 依赖链跟踪](https://github.com/electron-userland/electron-builder/issues/10683)。

Vite `8.4.3` 不在已核对的 `GHSA-p4f5-76q4-ffq7` 受影响范围内；该公告针对暴露到网络的开发服务器版本。Vite 在本项目中仅作构建工具。运行时 Electron 的单条 ASAR 校验公告已在 45.1.0 修复，当前锁定的 `45.7.0` 高于修复版本。参考 [Vite 公告](https://github.com/vitejs/vite/security/advisories/GHSA-p4f5-76q4-ffq7)、[Electron 公告](https://github.com/electron/electron/security/advisories/GHSA-296p-m29w-w257) 和 [Electron 45.7.0 发布记录](https://github.com/electron/electron/releases/tag/v45.7.0)。

本机 `npm audit --json` 因无法解析 `registry.npmjs.org` 而未能刷新完整清单；因此本报告不声称当前全量审计为零。Phase 0 的历史报告记录当时 `npm audit --omit=dev` 为 0 项，该旧结果不作为本次当前审计结果。

## Git 分发

上游依赖 Git 命令行，桌面尚未附带 Git。Windows 需评估 Git for Windows 的可重分发目录、辅助程序与许可证。macOS 需评估独立的 ARM64 Git 构建、动态库及签名，系统 Git 可能依赖开发工具。分发前应完成 GPL 对应源码、第三方声明和可执行文件路径审查。当前 UI 不提供 History 功能。
