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
    vault/
      .nuvyn/
        storage-identity.json
  backups/
  logs/
```

WAL 和 SHM 由 SQLite 管理，关闭后可能不存在。备份位于实例边界之外。日志目录已预留，当前不写入业务内容。应用资源与用户数据分离。目录不依赖工作目录。启动拒绝指向实例之外的目录链接以及数据库文件链接。

## 数据库

复用上游全部 67 个 SQL migration、版本 68 TypeScript migration 和 Schema 指纹。每个 migration 在事务内执行。启用 WAL、外键和 5000 毫秒 Busy Timeout。启动时验证版本、实际 DDL 指纹、SQLite 完整性与外键。未知版本或结构拒绝启动。历史版本先与迁移重建的参考结构比较，再使用 SQLite backup API 生成一致性快照，验证后才升级。备份失败会阻止升级。快照覆盖 SQLite，尚未覆盖 Vault 与密钥，不能代替完整实例备份。

首次初始化同时写入 `users` 和 `auth_instance` 的本地 Owner，供上游业务外键使用。密码为安全随机值，只保存上游格式的 scrypt 哈希。桌面不提供登录和会话能力。已有实例缺少有效 Owner 时拒绝启动，避免替换业务身份。

## Master Key

沿用上游 32 字节随机密钥的 Base64 文件格式。密钥仅在后端内存和独立文件中使用。首次启动以独占创建方式写入，POSIX 文件权限为 0600，目录权限为 0700。桌面额外保存基于密钥的 HMAC 校验值，避免已有数据库误用缺失或错误密钥。已有数据库缺少密钥或校验值时拒绝启动，等待明确的恢复流程。密钥不会通过 IPC 返回。

Windows 的实际 ACL 依赖用户数据目录的继承规则，仍需实机核验。密钥文件与数据库同处用户目录，拥有当前操作系统账户权限的恶意程序可能读取两者。SQLite 未启用全盘加密。Diary 的独立密码保护与上游加密格式仍须在业务移植时完整接入。

## 恢复边界

SQLite 自身负责已提交事务和 WAL 恢复。启动不删除 WAL，不重建损坏的数据库。沿用上游的数据库与 Vault 配对标识、持久化意图和中断恢复。只有配对一致时才加载实例。待处理的跨存储业务日志会阻止启动。

首次初始化若在数据库创建完成、配对意图提交前中断，后续启动会因未配对而停止。此时需要受控恢复。当前没有 Vault 写入业务和实例导入功能。上游跨文件业务事务与完整前向恢复尚未移植。
