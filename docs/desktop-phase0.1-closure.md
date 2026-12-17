# Nuvyn Desktop Phase 0.1 — Foundation Hardening 验收报告

## 验收状态

Phase 0.1 的实现与 macOS ARM64 本地验证已完成，供 Owner 审查。当前工作区未提交、未推送，未创建 Tag 或 Release，产品版本仍为 `0.1.0`。Phase 0.1 修改尚未经过远程 Windows x64 CI；跨平台验收仍需补齐。

## 1. 实际开发基线

| 项目 | 记录 |
| --- | --- |
| 仓库 | `tangxiangxiang/nuvyn-desktop` |
| 分支 | `main` |
| Review Baseline / 当前 HEAD | `5460ab4639fb99709d3a6524bd928434c223071d` |
| 本地 `origin/main` | `5460ab4639fb99709d3a6524bd928434c223071d` |
| 上游 Nuvyn Baseline | `3320870c3a3b4befefc26d6a22b939559c71edb0` |
| 产品版本 / SQLite Schema | `0.1.0` / `68` |
| 本机验证平台 | macOS ARM64，Node.js `24.15.0` |

本轮开始时工作区干净。当前本地 `origin/main` 与基线相同；尝试访问远端时 Git 的 `FETCH_HEAD` 写入受限，`git ls-remote` 又因代理/DNS 不可用而失败，因此无法证明远端分支在基线之后没有新提交。原 `/Users/txx/nuvyn` 仓库只读检查，状态为干净；本阶段没有修改它。

Phase 0 GitHub Actions Run [49703925578](https://github.com/tangxiangxiang/nuvyn-desktop/actions/runs/49703925578) 的 macOS ARM64 与 Windows x64 基线任务通过。该结果不代表本次 Phase 0.1 修改通过了远程 CI。

## 2. F01–F07 修复结果

| ID | 结果 | 代码与测试依据 |
| --- | --- | --- |
| F01 首次初始化恢复 | 实现受验证的初始化意图、身份锚点、staging DB、幂等恢复、最终发布与清理；未知资源拒绝启动 | `src/backend/storage/initialization.ts`、`initializationRuntime.ts`、`src/backend/database/generation.ts`、`tests/database.test.ts` |
| F02 SQLite 文件安全 | 主数据库、WAL、SHM、Journal 在正式连接前统一检查，打开后复核主文件及父目录身份 | `src/backend/database/fileSafety.ts`、`src/backend/database/runtime.ts`、`startupPairing.ts`、数据库安全测试 |
| F03 初始迁移原子性 | `schema_version`、第一个历史 SQL migration、初始版本号在同一事务；后续 migration 逐版本提交 | `src/backend/database/migrations.ts`、首个迁移失败回滚测试 |
| F04 Master Key 绑定 | 新实例 v2 HMAC 绑定稳定 Pairing UUID；Phase 0 v1 check 可验证但不改写、不冒称已绑定 | `src/backend/storage/masterKey.ts`、密钥替换与兼容测试 |
| F05 错误与日志 | 稳定错误码进入 Main/Renderer；本地 JSONL 日志限定字段、容量和文件数量；日志故障不掩盖原错 | `src/shared/runtimeErrors.ts`、`runtimeDiagnostics.ts`、`src/backend/storage/diagnostics.ts`、`tests/diagnostics.test.ts` |
| F06 IPC 结果语义 | 写入超时和后端退出时报告结果未知；读取超时、未接受、后端不可用明确区分；Appearance 未知写入后重新读取 | `src/main/requestTracker.ts`、`src/main/backend.ts`、`src/renderer/App.vue`、`tests/requestTracker.test.ts` |
| F07 文档同步 | README、架构、存储、兼容性与 Phase 0 历史报告已同步，并新增本报告 | `README.md`、`docs/architecture.md`、`docs/storage.md`、`docs/upstream-compatibility.md`、`docs/desktop-phase0-closure.md` |

未添加 Ledger、Diary、Note、Board 或其他业务 UI；没有改变 Electron 进程架构、Schema v68 或历史 SQL migration。

## 3. 首次初始化状态与恢复协议

取得 Data 与 Vault 写入权后，桌面先确认两处存储满足新实例空白条件，再通过 create-only 文件 `.nuvyn-initialization.json` 固化 `nuvyn-desktop` 标记、配对 UUID，以及 instance、Data、Vault 三个目录的物理身份。这个 UUID 同时用于新实例 Pairing Identity 和 Master Key v2 绑定。

初始化将 SQLite 创建在 `.nuvyn-init-<uuid>.db`。相邻 `.db.identity` 记录数据库文件的设备号、inode 和创建时间；初始化意图仅允许清单中的 Key、Check、staging/final DB、SQLite sidecar 和 pairing 文件。随后恢复或执行迁移、Owner 初始化和 pairing journal / Vault Identity 发布。确认配对一致后，staging DB 原子重命名为 `nuvyn.db`，再清理初始化意图与短期身份锚点。启动若在任一持久化边界后中断，可继续同一 UUID 的流程；不会重建 Key、替换 Owner、覆盖未知资源或删除数据库。

有一个无法由当前跨平台 Node 文件 API 消除的微小窗口：SQLite 空文件创建成功，但 `.db.identity` 尚未持久化时进程立即终止。恢复端无法证明这个文件归本次初始化，因此 fail closed 并要求人工检查，不会接管或删除。测试构造了这个无锚点状态并验证拒绝恢复；checkpoint 测试从身份锚点已持久化的 `sqlite-created` 边界开始。

## 4. SQLite 文件安全验证边界

统一检查 `nuvyn.db`、`-wal`、`-shm` 和 `-journal` 的文件类型、符号链接、硬链接、父目录边界和父目录物理身份。只读 Startup Pairing Probe、Pairing Recovery、正常 Database Open、初始化 staging DB，以及 SQLite Snapshot 验证均在连接前执行检查；连接后复核文件列表和主数据库 inode。Snapshot 只包含经过 SQLite backup API 验证的数据库，不是 Vault、Key 与配置组成的完整实例备份。

在 lstat/身份检查与 SQLite 按路径打开之间，仍存在无法完全消除的操作系统级 TOCTOU 竞态。独占写入权和打开前后身份复核缩小该窗口，但不能对抗拥有当前操作系统账户权限、可并发替换整个存储的恶意进程。

本机 macOS symlink、hardlink、异常 Journal 文件类型、父目录链接及数据库 inode 替换测试通过。Windows symlink/junction/reparse point 行为、ACL 与非管理员路径尚未在 Windows 实机验证。测试在 Windows 上只跳过需要符号链接权限的 symlink 测试；hardlink 与异常文件类型检查仍保留执行。

## 5. 数据库初始迁移原子性设计

新库在单个 SQLite 事务内创建 `schema_version`、执行原始 `0001` SQL 并写入版本 `1`。失败时版本表和迁移 DDL 一并回滚。其余 SQL migration 仍按原编号逐个事务执行；版本 68 TypeScript migration 保持原语义。空版本表只允许初始化意图授权的 staging DB 继续迁移。任意来源不明的空库仍拒绝自动修复。

故障测试验证首个 SQL 失败后没有 `schema_version`、后续 migration 失败后版本仍停在已提交的 `1`，以及较高版本和 DDL 指纹不匹配时拒绝启动。历史 `src/backend/database/migrations/*.sql` 未修改，当前 Schema 仍为 v68。

## 6. Master Key 实例绑定协议

上游 32 字节随机 Master Key 与 Base64 文件格式、AES-GCM 与 Diary DEK 协议均未改变。新建的 `.nuvyn-master-key.check` 为 v2 JSON，包含 Pairing UUID 与 HMAC-SHA256；稳定实例身份参与 HMAC 上下文，因此单独换 Key、单独换 Check、从另一个实例同时复制 Key/Check、或传入不同实例 UUID 都会失败。Key 和 Check 只在有持久化初始化意图时以 create-only 方式创建。

Phase 0 已有 v1 固定上下文 Check 仍按原样校验，缺失 Key 不会自动生成。旧 Check 不会被覆盖或自动“升级”；成功校验只表示 Key/Check 自洽，不能证明它们与某个 Pairing UUID 绑定。运行日志用 `master-key-binding-unverified` 明确记录此限制。未来实例迁移或密钥转移需要单独的授权协议。

## 7. Phase 0 已有实例兼容方案

旧实例在配对通过后可按 v1 校验继续运行，保留原始 Check 字节，不生成新的绑定信息，也不轮换密钥。无 Key、无 Check、格式错误、校验不匹配或数据库/Vault 配对不一致均拒绝启动。v1 兼容不是迁移证明，也不代表旧实例已经具备 v2 的实例身份绑定。

## 8. IPC 请求结果语义

| 结果 | 当前语义 |
| --- | --- |
| `not-accepted` | 后端未就该请求接收执行，例如 Main 正在关闭、pending 达上限或发送失败 |
| 业务错误码 | 后端明确返回执行失败 |
| 成功值 | 后端明确返回执行成功 |
| `timeout` | 读取请求等待超时 |
| `outcome-unknown` | 写入超时或后端在响应前退出；不能推断写入失败 |
| `unavailable` | 后端已不可用 |

pending 最多 32 个，请求计时器在响应、超时或后端退出时清理。重复/迟到响应被忽略，shutdown 状态拒绝新请求。Appearance 写入结果未知时，Renderer 重新读取 SQLite 的实际设置来协调界面状态。Utility Process 仍保持串行请求处理；长初始化和同步请求期间 heartbeat watchdog 不会误判退出。

未来 Ledger、Diary、Note、Board 非幂等写入必须使用稳定 Operation ID 或等价机制，并把幂等记录与业务写入放在同一数据库事务边界。Main 内存 Map 不足以提供跨重启幂等。本阶段未实现持久化 Operation Ledger、消息队列或任何业务 IPC。

## 9. 日志与错误码设计

Main/Backend 使用固定错误码区分写锁冲突、存储路径或 DB 文件不安全、Schema/Integrity/Migration 错误、Master Key 缺失/无效/绑定不符、Pairing 不一致、初始化恢复、启动/退出超时、意外退出和权限拒绝。Main 保留后端状态；Renderer 展示短提示、错误码、重试和打开日志目录操作，不接收原始异常堆栈。

`userData/logs/main.jsonl` 与 `backend.jsonl` 使用字段白名单，只记录事件名、版本、状态、Schema 版本和错误码等诊断元数据；每个日志文件最多 256 KiB，每进程保留最多 3 个文件。日志目录尝试使用 0700、文件 0600；没有日志内容、Key、凭据、请求体、Note、Diary 或 Ledger 私密数据。日志失败不会覆盖原始运行错误。

## 10. 新增及修改文件清单

- 数据库与初始化：`src/backend/database/fileSafety.ts`、`generation.ts`（新）；`runtime.ts`、`migrations.ts`。
- 存储与身份：`src/backend/storage/initialization.ts`、`initializationRuntime.ts`、`diagnostics.ts`（新）；`masterKey.ts`、`pairing.ts`、`startupPairing.ts`、`layout.ts`；`src/backend/security/localOwner.ts`、`worker.ts`。
- Main、Preload 与 UI：`src/main/requestTracker.ts`（新）、`src/main/backend.ts`、`index.ts`、`src/preload/index.ts`、`src/renderer/App.vue`、`src/shared/contracts.ts`、`runtimeErrors.ts` 与 `runtimeDiagnostics.ts`（新）。
- 测试：`tests/database.test.ts`、`tests/diagnostics.test.ts`（新）、`tests/requestTracker.test.ts`（新）、`tests/fixtures/initialization-crash-worker.ts`（新）。
- 文档：`README.md`、`docs/architecture.md`、`docs/storage.md`、`docs/upstream-compatibility.md`、`docs/desktop-phase0-closure.md`；本报告 `docs/desktop-phase0.1-closure.md`。

未修改产品版本、历史 SQL migration、原 Nuvyn 仓库或业务 Schema。

## 11. 故障注入测试结果

`npm test` 共 3 个测试文件、28 项测试全部通过。新增与扩展覆盖：

- 在初始化意图、Key、Check、SQLite 创建/初始 Schema/后续 migration、Owner、Pairing Intent、Vault Identity、配对完成、数据库发布及清理边界注入中断，并验证同 UUID 重试。
- 缺少身份锚点和出现意图清单外资源时 fail closed，未知资源不会触发 Key 创建。
- 独立子进程在 Pairing Intent 已提交后收到真实 `SIGKILL`；随后使用独立临时用户目录持有写入权并恢复成功。不是仅用 Mock 模拟进程死亡。
- 数据库/WAL/SHM 符号链接、Journal 异常目录、硬链接、父目录链接和数据库身份变化检查；启动 Pairing Probe 与 Pairing Recovery 的安全路径。
- Key 稳定重启、格式错误、缺失、Key/Check 不匹配、成对交换另一实例 Key/Check、身份不匹配以及 Phase 0 v1 原样兼容。
- IPC 读取超时、写入结果未知、发送未接受、重复/迟到响应、pending 上限、后端退出清理和关闭期间拒绝新请求；日志白名单与日志失败不遮蔽原错。

真实进程终止测试仅作用于测试临时目录，不访问用户实际数据目录。Windows symlink/reparse point 能力未在当前 macOS 主机上验证。

## 12. 完整回归测试结果

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过 |
| `npm test` | 通过，3 个测试文件、28 项测试 |
| `npm run build` | 通过，Backend、Vite Renderer、Electron 均构建成功 |
| `npm run test:smoke` | 通过，Electron 开发版重复启动与设置持久化 |
| `npm run pack` | 通过，生成 macOS ARM64 unpacked `.app` |
| `npm run test:smoke -- --packaged --crash` | 通过，打包版经主进程强杀后恢复并保留设置与 Master Key |

Electron smoke 需要在能够控制子进程的环境执行；沙箱内第一次启动被 `kill EPERM` 阻止，随后经受审查的提权执行通过。`git diff --check` 无空白错误，当前历史 SQL migration 目录无差异。

## 13. 跨平台验证状态

| 平台/项目 | Phase 0 基线 | Phase 0.1 当前修改 |
| --- | --- | --- |
| macOS ARM64 开发版、设置持久化 | 已验证 | 本地 Electron smoke 通过 |
| macOS ARM64 unpacked 打包版与异常退出恢复 | 已验证 | 本地 `pack` 与 packaged crash smoke 通过 |
| macOS ARM64 DMG 启动 | Phase 0 报告记录已通过 | Phase 0.1 未重新生成/验证 DMG |
| Windows x64 开发版、unpacked 打包、原生 SQLite、异常退出恢复 | Phase 0 GitHub Actions Run 49703925578 通过 | 当前修改尚未运行 Windows CI |
| Windows NSIS 安装过程、真实用户安装体验 | Not Verified | Not Verified |
| Windows ACL、非管理员权限、Junction/Reparse Point 实机验证 | Not Verified | Not Verified |
| macOS 正式签名、公证及正式安装体验 | Not Verified | Not Verified |
| 真实上游实例、完整业务恢复、Server/Desktop 双向迁移 | Not Verified | Not Verified |
| Git Runtime 分发 | Not Verified | Not Verified |

当前 `npm run pack` 产物是 `release/mac-arm64/Nuvyn Desktop.app`，未生成安装包/DMG，也未发布。Phase 0 的历史平台结果只作为基线，不折算为 Phase 0.1 跨平台通过。

## 14. 剩余风险

1. 需要在网络可用时刷新远程 `main` 与 Actions，并运行当前修改的 Windows x64 CI；本轮无法进行 Git 远端查询。
2. Windows ACL、junction/reparse、非管理员目录权限、NSIS 安装体验，以及正式 macOS 签名/公证未验证。
3. 空数据库文件已创建但身份锚点未持久化的极窄崩溃窗口会 fail closed，需要人工检查；不会自动清理或恢复归属未知的数据。
4. 可移植 Node API 无法消除全部路径检查 TOCTOU；本地同账户恶意进程不在此机制防护范围内。
5. 当前数据库快照不含 Vault 与密钥，不能用于完整实例迁移或备份。
6. `npm audit --json` 曾因无法解析 `registry.npmjs.org`（`ENOTFOUND`）未能刷新全量依赖审计。本机锁文件版本与已知公告记录见 [上游兼容性审计](upstream-compatibility.md)；没有宣称全量审计为零，也没有为清零而盲目升级核心依赖。

## 15. Phase 1 Readiness Assessment

本地实现和 macOS ARM64 回归已达到 Owner 代码审查条件；核心进程结构、Schema 与业务范围约束均保留。Phase 1 尚不应由本任务自动启动：建议先审阅本报告与未提交差异，并在可用 CI 环境验证当前 Windows x64 修改。上述验证完成后，可以开始全局布局、导航、主题和设置的业务 UI 移植。本阶段到此停止。
