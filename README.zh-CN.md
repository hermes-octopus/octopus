# Hermes Octopus（赫尔墨斯章鱼）

Hermes Octopus 是连接 Hermes 与独立执行后端的任务控制桥。Hermes、OpenCode 和 OpenWork 继续保持独立进程、独立仓库、独立配置与独立发布周期。

> 项目保持独立，任务自由流转。

## 执行路径

```text
直连模式：Hermes -> Octopus -> OpenCode
托管模式：Hermes -> Octopus -> OpenWork -> OpenCode（规划中，目前明确不可用）
```

每个任务只能选择一个后端。Octopus 不会同时直连和通过 OpenWork 控制同一个 OpenCode 会话。

## 当前已经实现

- 对任务、审批、持久化记录、网关请求、MCP 工具参数和 OpenCode 响应执行严格的运行时验证；
- 按身份配置工作区授权、操作作用域和任务所有权，并在每次外部副作用前重新校验工作区身份；
- SQLite 持久化：快照与事件原子提交、记录完整性认证、模式迁移、版本比较交换、跨实例租约和进度事件保留上限；
- 行为一致的内存存储，用于测试和一次性本地运行；
- 幂等任务创建，以及确定性的 OpenCode 会话与消息关联；
- 明确区分分发中、审批响应中、取消中、未知状态和具有证据的终态；
- 有超时、来源限制、响应大小限制、运行时校验和失败关闭语义的 OpenCode HTTP 适配器；
- 强制认证的 Web 标准网关处理器，以及经过参数校验的 Hermes/MCP 工具处理器；
- OpenWork 适配器在正式实现和测试前明确拒绝调用，绝不静默旁路成 OpenCode 直连。

当前仓库**尚未**提供可直接启动的 MCP 服务器、完整 HTTP 服务器进程、沙箱编排或 OpenWork 托管适配器。现有处理器需要挂载到具备认证和网络防护的宿主服务中，不得把规划能力宣传成已完成。

## 开发与验证

要求：Node.js 22 至 26、npm 10 或更高版本。

```bash
npm ci
npm run verify
```

`better-sqlite3` 是原生依赖。CI 验证 Node.js 22 和 24；生产构建应使用受支持的 Node.js 版本，并在目标平台构建或验证安装产物。

## 安全部署要点

- OpenCode 默认只监听回环地址；远程连接必须使用 TLS，适配器会拒绝携带凭据的远程明文 HTTP；
- SQLite 数据库使用绝对规范路径，目录权限必须收紧；`integrityKey` 至少 32 字节并由密钥管理系统注入；
- 每个网关身份使用唯一高熵 Bearer Token、明确任务作用域和独立工作区根目录；
- TLS、限流、并发连接限制和网络访问控制由宿主服务或反向代理实现；
- 并发编码任务使用独立 Git worktree，不共享可写工作区。

详见[安全模型](docs/security-model.md)、[架构说明](docs/architecture.md)和[最终审查报告](docs/reviews/FINAL_REVIEW.md)。

## 上游目标版本

| 项目 | 版本 | 标签 | 状态 |
|---|---:|---|---|
| Hermes | 0.18.2 | `v2026.7.7.2` | 集成目标 |
| OpenCode | 1.17.18 | `v1.17.18` | 直连适配目标，真实环境认证待完成 |
| OpenWork | 0.17.20 | `v0.17.20` | 托管适配目标，尚未实现 |

锁定文件只记录目标，不等同于生产兼容认证。详见 [`upstreams.lock.yaml`](upstreams.lock.yaml)。

## 许可证与独立性

本项目采用 MIT 许可证，并非 Nous Research、OpenCode 或 OpenWork 的官方项目。详见 [`LICENSE`](LICENSE) 与 [`NOTICE.md`](NOTICE.md)。
