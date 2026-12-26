# 贡献指南

感谢愿意改进 DSH Session Delete！

## 开发环境

- DSH Desktop 满足 `^0.3.0-rc.3`
- Node.js 22 及以上（仅用于语法检查）

```powershell
node --check index.js
node --check kit.js
node --check client.js
```

## 提交前检查

1. 修改后的 `index.js`、`kit.js`、`client.js` 通过 `node --check`。
2. 不要提交日志、`session-delete-tombstones.json`、API Key 或任何本机私人路径/账号信息。
3. 修改删除流程或 Host API 时，同步更新 `README.md` 和 `locale/*.json`。
4. 测试删除行为时请先备份 `%DSH_HOME%\sessions`，或只用测试会话验证。

## 代码风格

- 使用 2 空格缩进、LF 换行、无分号风格（与现有 `.js` 文件保持一致）。
- 命令行/脚本调用统一通过 `kit.js` 的 `defineRemoteService` 暴露 Host Remote 方法。
- 删除失败的路径必须返回 `{ ok: false, error }`，不要静默吞错或把失败伪装成成功。

## 许可证

提交贡献即表示你同意以 [MIT License](LICENSE) 授权你的贡献。请勿引入与本项目 MIT 协议不兼容的代码。