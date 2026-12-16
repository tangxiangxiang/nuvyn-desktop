# 桌面运行架构

## 进程边界

Renderer 使用 Vue 3、Naive UI 和 Vue Router。界面通过 `window.nuvyn` 调用具体能力。沙箱中的 Preload 只暴露应用信息、运行状态和外观设置方法。

Main 管理窗口、单实例锁、IPC 网关、存储路径和 Utility Process 生命周期。IPC 校验调用窗口、主框架、页面 URL 和参数。Renderer 无 Node、文件、SQL、命令执行或通用 IPC 接口。窗口禁止导航和新窗口，启用上下文隔离、沙箱和 Web 安全。页面采用本地资源与 CSP。

Utility Process 持有 SQLite 和 Vault 写入权，执行迁移、检查和外观设置事务。Main 与 Utility Process 通过私有消息通道传递有限的请求，使用请求 ID 匹配响应。数据库从不进入 Renderer 或 Main。

## 启停

Main 获取单实例锁后启动 Utility Process。后端准备目录，取得 Vault 和 Data 写锁，读取并验证密钥，验证和迁移数据库，初始化或检查本地 Owner，验证存储配对，随后进入 Ready。界面加载实际设置后显示工作区。

停止时 Main 禁止新请求，向后端发送停止消息。后端按序完成已接收操作，关闭 SQLite，清理内存密钥并释放写锁。Main 等待退出。超时后终止子进程，下一次启动由写锁机制判断原进程是否确已退出。后端丢失 Main 心跳后主动停止。启动失败和意外退出进入 Failed，不自动无限重启。

单实例锁负责窗口体验，存储写锁独立保护数据。写锁沿用上游的所有权记录、进程存活检查和独占接管保护。无法证明安全时拒绝启动。进程被强制结束后若留下不完整的接管保护目录，需要人工检查。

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
