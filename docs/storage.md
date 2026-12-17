# 存储与安全

## 路径

以 Electron 的 `app.getPath('userData')` 为根。正式版、开发版和测试分别使用独立目录。

```text
Nuvyn Desktop/
  instance/
    data/
      nuvyn.db
      nuvyn.db-wal
      nuvyn.db-shm
      .nuvyn-master-key
      .nuvyn-master-key.check
      .nuvyn-init-<pairing-uuid>.db       # 仅初始化期间
      .nuvyn-init-<pairing-uuid>.db.identity # 仅初始化期间，绑定 DB 物理身份
    .nuvyn-initialization.json            # 仅初始化期间
    vault/
      .nuvyn/
        storage-identity.json
  backups/
  logs/
```

WAL、SHM 和 rollback journal 由 SQLite 管理，关闭后可能不存在。备份位于实例边界之外。日志位于 `logs/main.jsonl` 和 `logs/backend.jsonl`，只记录固定事件、版本、状态、Schema 版本和错误码，单文件最多 256 KiB，每个进程最多保留 3 个日志文件。应用资源与用户数据分离。目录不依赖工作目录。启动拒绝不安全目录以及数据库、WAL、SHM、Journal 的符号链接、硬链接和非普通文件。

## 数据库

复用上游全部 67 个 SQL migration、版本 68 TypeScript migration 和 Schema 指纹。初始 `schema_version` 建表、首个 SQL migration 和初始版本号在同一个事务内提交；后续 migration 保持逐版本事务。启用 WAL、外键和 5000 毫秒 Busy Timeout。启动时验证版本、实际 DDL 指纹、SQLite 完整性与外键。未知版本或结构拒绝启动。历史版本先与迁移重建的参考结构比较，再使用 SQLite backup API 生成一致性快照，验证后才升级。备份失败会阻止升级。快照覆盖 SQLite，尚未覆盖 Vault 与密钥，不能代替完整实例备份。

任何正式实例 SQLite 连接前均通过统一文件检查，范围为主数据库、`-wal`、`-shm` 和 `-journal`。检查文件类型、符号链接、硬链接、父目录边界及物理目录身份；连接打开后再次检查主数据库 inode 与父目录身份。只读配对探测和 pairing recovery 也使用该入口。SQLite backup API 生成的快照在验证连接前执行相同检查。

首次初始化同时写入 `users` 和 `auth_instance` 的本地 Owner，供上游业务外键使用。密码为安全随机值，只保存上游格式的 scrypt 哈希。桌面不提供登录和会话能力。已有实例缺少有效 Owner 时拒绝启动，避免替换业务身份。

## Master Key

沿用上游 32 字节随机密钥的 Base64 文件格式。密钥仅在后端内存和独立文件中使用。首次启动以独占创建方式写入，POSIX 文件权限为 0600，目录权限为 0700。新的 `.nuvyn-master-key.check` 使用版本 2 JSON 格式，HMAC 上下文绑定稳定 `storage.pairing` UUID。仅在持有有效初始化意图时允许创建密钥和校验文件；已有实例不得自动补建缺失密钥。密钥不会通过 IPC 返回。

Phase 0 已有实例继续验证原版本 1 固定上下文 HMAC，且不改写原校验文件。该格式无法证明 Key/Check 文件与实例配对身份的关系，运行日志记录 `master-key-binding-unverified`。不把旧密钥重新绑定后宣称其来源已验证；经授权的实例迁移或密钥转移仍需单独协议。

Windows 的实际 ACL、非管理员权限、junction 与其他 reparse point 在本地 macOS 上无法验证；CI 只运行硬链接及异常文件类型测试。Node 的可移植文件 API 不能消除“检查后、SQLite 按路径打开前”的全部操作系统级 TOCTOU 竞态，当前以独占存储写锁、打开前后的 inode/目录身份复核和 fail-closed 策略缩小窗口。该机制不能防御拥有当前账户权限、可并发改写全部存储的恶意程序。密钥文件与数据库同处用户目录，SQLite 未启用全盘加密。Diary 的独立密码保护与上游加密格式仍须在业务移植时完整接入。

## 恢复边界

新实例在创建密钥或 SQLite 文件前，使用 create-only 初始化意图记录 application 标记、配对 UUID 和 instance/Data/Vault 的物理目录身份。Data 和 Vault 在建立意图时必须符合空白新实例条件。SQLite 写入 UUID staging 文件，并以临时 `.db.identity` 文件记录该 SQLite 文件的设备号、inode 和创建时间；迁移及 Owner 初始化可重入。配对 Pending、Vault Identity 发布和配对完成沿用现有 pairing 恢复协议。验证通过后 staging DB 原子重命名为 `nuvyn.db`，身份锚点随之验证，最后清理初始化意图和锚点。各中间资源只允许出现在意图预留的文件清单中；未知文件、目录身份变化、密钥绑定不匹配和配对不一致均停止启动，不删除数据库、不清空 Vault、不替换 Owner 或 Key。

SQLite 空文件创建与相邻身份锚点写入不是一个可跨平台原子操作。如果进程恰好在空文件创建成功、身份锚点持久化之前被终止，下次启动会因无法证明文件归属而 fail closed，要求人工检查；不会删除或接管该文件。这个短暂窗口无法通过当前 Node 文件 API 消除。

SQLite 自身负责已提交事务和 WAL 恢复。启动不删除 WAL，不重建损坏的数据库。只有配对一致时才加载实例。待处理的跨存储业务日志会阻止启动。

初始化意图清理前的中断可通过已验证的意图继续恢复；无有效意图的孤立数据库或密钥仍拒绝启动。当前没有 Vault 业务写入和实例导入功能。上游跨文件业务事务与完整前向恢复尚未移植。
