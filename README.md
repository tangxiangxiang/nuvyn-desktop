# Nuvyn Desktop

独立的本地单用户桌面应用。Phase 0 提供可运行的工作区、外观设置和 SQLite 基础。Phase 0.1 加固首次初始化恢复、SQLite 文件安全、密钥身份绑定、运行时诊断与 IPC 结果语义。Note、Diary、Ledger、Board 的业务界面尚未移植。

## 开发

使用 Node.js 24 和 npm。

```bash
npm ci
npm run dev
npm run typecheck
npm test
npm run build
npm run test:smoke
```

`dev` 构建本地资源后启动 Electron。开发数据使用独立的 `Nuvyn Desktop Development` 用户目录。自动化测试使用系统临时目录。正式应用使用 Electron 的 `userData` 目录。

## 内部打包

```bash
npm run pack
npm run test:smoke -- --packaged
npm run test:smoke -- --packaged --crash
npm run dist
```

目标平台为 macOS ARM64 和 Windows x64。打包命令要求在对应平台和架构上运行，并使用已安装的锁定版本 Electron。产物位于 `release/`。打包命令禁止自动发布。安装包未配置正式签名或公证，系统可能显示安全提示。

烟雾测试使用独立临时目录，验证重复启动、设置持久化和重启。`--crash` 会强制结束本次测试启动的主进程，等待写入者退出后验证恢复。

## 文档

- [运行架构](docs/architecture.md)
- [存储与密钥](docs/storage.md)
- [上游兼容性审计](docs/upstream-compatibility.md)
- [Phase 0 验收报告](docs/desktop-phase0-closure.md)
- [Phase 0.1 Foundation Hardening 验收报告](docs/desktop-phase0.1-closure.md)

本工程不依赖原 Nuvyn 仓库运行，也不启动 HTTP 服务。
