# 桌面运行架构

## 进程边界

Renderer 使用 Vue 3、Naive UI 和 Vue Router。界面通过 `window.nuvyn` 调用具体能力。沙箱中的 Preload 只暴露应用信息、结构化运行状态、外观设置、启动重试和打开固定日志目录的方法。

Main 管理窗口、单实例锁、IPC 网关、存储路径和 Utility Process 生命周期。IPC 校验调用窗口、主框架、页面 URL 和参数。Renderer 无 Node、文件、SQL、命令执行或通用 IPC 接口。窗口禁止导航和新窗口，启用上下文隔离、沙箱和 Web 安全。页面采用本地资源与 CSP。

Utility Process 持有 SQLite 和 Vault 写入权，执行迁移、检查和外观设置事务。Main 与 Utility Process 通过私有消息通道传递有限的请求，使用请求 ID 匹配响应。数据库从不进入 Renderer 或 Main。

## 启停

Main 获取单实例锁后启动 Utility Process。后端准备目录并取得 Vault 和 Data 写锁。新实例在创建密钥或数据库前，先以 create-only 方式写入初始化意图，记录配对 UUID 及 instance、Data、Vault 目录的物理身份。数据库使用该 UUID 命名的 staging 文件，完成迁移、Owner 和 Vault 配对后才发布为 `nuvyn.db`，最后删除初始化意图。启动中断后只有验证意图、目录身份和受限文件清单均匹配时才恢复。无意图的孤立数据库或密钥不会触发自动配对或重建。

现有实例先验证配对，然后打开正式数据库。SQLite 打开前统一检查数据库、WAL、SHM 和 rollback journal 的类型、链接数与父目录身份；打开后复核文件身份。迁移前快照也在只读验证前执行同一组检查。初始 `schema_version`、首个 SQL migration 和版本写入位于同一事务。业务 Schema 仍为 v68。

Main 将 Utility Process 的错误收敛为稳定错误码，并把运行状态及错误码传给 Renderer。详细日志为本地 JSONL，限制字段并按 256 KiB × 3 个文件轮转。日志失败不会遮住启动错误。失败界面可以重试启动或打开预设日志目录。

停止时 Main 禁止新请求，向后端发送停止消息。后端按序完成已接收操作，关闭 SQLite，清理内存密钥并释放写锁。Main 等待退出。超时后终止子进程，下一次启动由写锁机制判断原进程是否确已退出。长同步数据库操作期间，Utility Process 暂缓心跳超时退出检查，并在该操作结束后继续检查。启动失败和意外退出进入 Failed，不自动无限重启。

单实例锁负责窗口体验，存储写锁独立保护数据。写锁沿用上游的所有权记录、进程存活检查和独占接管保护。无法证明安全时拒绝启动。进程被强制结束后若留下不完整的接管保护目录，需要人工检查。

## IPC 结果语义

所有请求通过单一 Utility Process 队列串行执行。Main 最多保留 32 个待处理请求，计时器在成功响应、明确失败、超时和后端退出时都会清理。读取超时返回 `timeout`；设置写入超时返回 `outcome-unknown`，因为写入可能已经提交。未发送的请求返回 `not-accepted`，后端不可用时返回 `unavailable`。迟到或重复响应会被忽略。Appearance 设置超时后 Renderer 发起一次新读取并显示实际持久化状态，不自动重复设置。

未来 Ledger、Diary、Note、Board 等非幂等写入必须使用稳定 Operation ID，并将幂等记录与业务写入放在同一持久化事务中。Main 的内存 Map 不构成跨重启幂等保证。本阶段没有引入 Operation Ledger 或新的业务表。

## 文件组织

- `src/main` 管理窗口和 IPC。
- `src/preload` 提供有限的上下文桥接。
- `src/renderer` 包含工作区、设置和主题。
- `src/backend` 包含 Utility Process、数据库、存储和服务。
- `src/shared` 定义跨进程契约及参数验证。
- `scripts` 包含构建和 Electron 验证脚本。
- `tests` 包含数据库与存储测试。

## 当前范围

应用只实现外观设置闭环。其余业务入口标注开发中。无 HTTP 监听、Cookie、Web Session、Setup Token 或 PWA 注册。业务 IPC 将按实际服务边界逐项增加。
