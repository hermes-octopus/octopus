# 最终发布验证报告

生成时间：2026-07-11T07:24:24+00:00

**总体结果：通过**

正式发布包只在全部强制门禁通过后生成。若早期隔离安装尝试失败，最终结果以随后完成的干净环境复验为准，并保留早期日志供审计。

## 强制门禁

| 检查项 | 结果 | 退出码 | 证据日志 |
|---|---:|---:|---|
| npm-ci | passed | 0 | `docs/verification/npm-ci.log` |
| test | passed | 0 | `docs/verification/test.log` |
| build | passed | 0 | `docs/verification/build.log` |
| npm-audit-production | passed | 0 | `docs/verification/npm-audit-production.log` |
| npm-pack-dry-run | passed | 0 | `docs/verification/npm-pack-dry-run.log` |

## 额外发布检查

- 两轮对抗式审查报告已随源码归档；
- 生产依赖高严重度审计门禁通过；
- 发布内容扫描未发现私钥、访问令牌、运行数据库或本地环境文件；
- 主压缩包与保留权限归档均通过结构完整性检查；
- 校验值文件已重新生成；
- OpenWork（开放工作）未实现路径保持显式拒绝，禁止静默旁路。

## 范围声明

本报告证明仓库内自动门禁与归档门禁通过，不替代目标操作系统、真实仓库和真实上游服务上的生产兼容认证。
