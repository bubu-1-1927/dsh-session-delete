# 安全策略

DSH Session Delete 会**永久删除** DSH 本地会话及其相关记录，操作不可撤销。请特别注意：

- 只删除确定不再需要的会话；删除前可自行备份 `%DSH_HOME%\sessions` 与 `%DSH_HOME%\storages\session_projcache`。
- 插件只允许处理路径安全的 `sessionId`，并将文件操作限制在 `DSH_HOME/sessions` 目录内。
- 提交 Issue 前请先脱敏，不要上传真实会话日志、`session-delete-tombstones.json` 或包含私人信息的内容。

## 报告漏洞

请通过 GitHub 仓库的 **Security → Report a vulnerability**（私密漏洞报告）反馈安全问题，不要在公开 Issue 中披露可利用细节或敏感日志原文。