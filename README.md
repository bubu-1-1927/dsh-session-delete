# DSH Session Delete（会话永久删除）

为 **DeepSeek Harness Desktop（DSH）** 增加真正**永久删除会话**的能力，而不只是归档。

DSH 公开的会话持久化 API 是追加式的，自带会话菜单只提供 **Archive（归档）**。本插件在会话右键菜单加入「删除会话…」，确认后停止该会话正在运行的工作，并删除本地会话日志、归档/置顶记录、Workspace 关联和投影缓存。它同时提供 Host Remote 方法，供 [dsh-mcp-bridge](https://github.com/Bubu-1-1927/dsh-mcp-bridge) 等插件在任务结束后自动清理临时会话。

- 当前版本：`1.3.0` · 包名：`@local/dsh-session-delete`
- 许可证：[MIT](LICENSE)
- 适用：DSH Desktop `^0.3.0-rc.3`（在 `0.3.0-rc.4` 上实测）

## 目录

- [功能概览](#功能概览)
- [安装与启用](#安装与启用)
- [使用教程](#使用教程)
- [删除流程](#删除流程)
- [Host API](#host-api)
- [与 dsh-mcp-bridge 配合](#与-dsh-mcp-bridge-配合)
- [限制与注意事项](#限制与注意事项)
- [常见问题](#常见问题)
- [项目结构](#项目结构)
- [许可证](#许可证)

## 功能概览

- **右键永久删除**：在 DSH Desktop 左侧会话列表右键会话 →「删除会话…」→ 确认对话框 →「删除」。
- **删除前说明后果**：确认对话框会明确告知会停止运行中的工作，并删除本地会话日志、归档/置顶记录和投影缓存；操作不可撤销。
- **彻底清理**：取消活动 Agent 并等待空闲 → 刷新会话写入并关闭持久化写句柄 → 解除 Workspace/归档/置顶关联 → 删除 `DSH_HOME/sessions` 下的会话目录和空项目目录 → 删除投影缓存记录与文件。
- **防止缓存回写**：通过持久化 tombstone（墓碑标记）阻止延迟的投影缓存刷新重新生成已删除文件，启动时自动再次清理。
- **实时更新界面**：删除成功后触发 DSH 原生 `api-session/removed` 事件，侧栏和已打开页面立即移除该会话。
- **Host Remote API**：暴露 `sessionDelete/deleteSession` 与 `sessionDelete/diagnostics`，可供其他插件和诊断工具调用。
- **零运行时依赖**：纯 JavaScript，无 npm 依赖，无需安装第三方包。

## 安装与启用

### 1. 获取代码

```powershell
git clone https://github.com/Bubu-1-1927/dsh-session-delete.git dsh-session-delete
```

本项目没有 npm 依赖，不需要执行 `npm install`。

### 2. 放入 DSH 本地插件包目录

把整个 `dsh-session-delete` 目录放到 DSH 的本地插件包目录（例如 DSH 安装/数据目录下的 `packages\dsh-session-delete`，具体位置取决于你的 DSH 安装布局）。

### 3. 启用插件

在 DSH Desktop 的插件页面启用「会话永久删除」，或在 DSH 内调用插件管理工具：

```text
plugin_manager set_bundle(@local/dsh-session-delete, enabled=true)
```

修改源码或更新版本后，在 DSH 中重载插件即可生效。

### 环境要求

- DSH Desktop 正在运行，版本满足 `^0.3.0-rc.3`。
- Host 进程与 DSH 使用相同的 `DSH_HOME`（默认 `%USERPROFILE%\.dsh`），会话文件位于 `%DSH_HOME%\sessions`。

## 使用教程

### 删除一个会话

1. 在 DSH Desktop 左侧会话列表中，**右键**要删除的会话。
2. 点击菜单里的 **「删除会话…」**（英文界面为 `Delete session…`）。
3. 阅读确认对话框：
   - 标题：永久删除会话？
   - 说明：将永久删除该会话，操作无法撤销。
   - 提示：该会话正在运行的工作会先被停止；本地会话日志、归档/置顶记录和投影缓存都会被删除。
4. 点击 **「删除」**（`Delete`）。按钮期间显示「正在删除…」。
5. 删除成功后提示「已永久删除会话」，侧栏立即移除该会话。
6. 删除失败会显示「删除失败: 原因」，会话不会被伪装成已删除。

### 批量/自动化调用（Host API）

其他插件或脚本可通过 Host 服务调用：

```js
const result = await ctx.sessionDelete.deleteSession({ sessionId: 'session-…' })
if (!result.ok) console.error(result.error)
```

远程端点为 `sessionDelete/deleteSession`。

## 删除流程

1. 校验 `sessionId` 只包含路径安全字符，拒绝其他输入。
2. 在 `DSH_HOME/sessions` 下定位该会话的所有会话目录（兼容 `sessions/<session-id>` 和 `sessions/<project>/<session-id>` 两种布局），并确保解析出的路径始终位于 `DSH_HOME/sessions` 内。
3. 若存在活动 Agent：发送取消信号，等待其空闲（最多 20 秒，超时返回「会话仍在忙碌」错误且不继续删除）；刷新会话写入。
4. 将该会话从所有 Workspace 解除关联，并移出归档（unarchive）和置顶（unpin）记录。
5. 写入持久化 tombstone 到 `DSH_HOME/session-delete-tombstones.json`，防止延迟的投影缓存写入把已删文件写回来。
6. 关闭活动会话的持久化写句柄，删除投影缓存表记录和缓存文件，递归删除会话目录并清理空的项目目录。
7. 触发 `api-session/removed` 事件，界面立即更新。

删除过程中如果文件删除失败，会撤销本次 tombstone 并返回真实错误，不会假装成功。启动时还会根据 tombstone 清理上次异常退出可能残留的文件，并清理已无对应会话的孤立投影缓存。

## Host API

Host 插件通过 `ctx.sessionDelete` 暴露服务，Remote 命名空间为 `sessionDelete`。

### `sessionDelete/deleteSession`

参数：`{ sessionId: string }`（也接受直接传字符串）。

成功返回：

```json
{
  "ok": true,
  "sessionId": "session-…",
  "stopped": false,
  "handleClosed": true,
  "removed": true,
  "removedDirectories": ["C:\\Users\\you\\.dsh\\sessions\\project\\session-…"]
}
```

失败返回（不会删除任何文件）：

```json
{ "ok": false, "error": "…" }
```

常见失败原因：

| 错误信息 | 原因 |
|---|---|
| `Invalid session id` | `sessionId` 为空或包含不安全字符 |
| `Session persistence is unavailable` | DSH 会话持久化服务未加载 |
| `Session not found` | 在 `DSH_HOME/sessions` 下找不到该会话目录 |
| `The session is still busy; try again after it stops` | 活动会话 20 秒内未停下来，稍后重试 |
| `Could not detach the session from its workspace: …` | 解除 Workspace 关联失败 |
| `Could not delete the session files: …` | 删除磁盘文件失败（例如文件被占用） |

### `sessionDelete/diagnostics`

无参数，返回诊断信息：

```json
{
  "ok": true,
  "service": "sessionDelete",
  "version": "1.3.0",
  "dshHome": "C:\\Users\\you\\.dsh",
  "sessionsRoot": "C:\\Users\\you\\.dsh\\sessions",
  "projectionCache": "C:\\Users\\you\\.dsh\\storages\\session_projcache\\sessions",
  "tombstonesFile": "C:\\Users\\you\\.dsh\\session-delete-tombstones.json",
  "tombstones": [],
  "storedSessions": 12,
  "liveAgents": 1,
  "cacheGuardInstalled": true,
  "debug": { "scope": "session-delete", "kitVersion": "1.1.0", "maxEntries": 80, "entries": [] }
}
```

## 与 dsh-mcp-bridge 配合

[dsh-mcp-bridge](https://github.com/Bubu-1-1927/dsh-mcp-bridge) 在每次 `run_dsh` 任务结束后，会先释放自己创建的 Agent/Session，再调用本插件的 `ctx.sessionDelete.deleteSession` 永久删除根会话与子智能体会话。建议两个插件同时启用：

- 已启用本插件：通过公开的 `sessionDelete` 服务完成删除。
- 未启用或服务不可用：dsh-mcp-bridge 会尝试直接清理持久化文件；若仍残留则在 `cleanup.warnings` 中报告，不会静默忽略。

## 限制与注意事项

- **删除不可撤销**：会话日志、归档/置顶记录和投影缓存都会被永久删除，重要会话请先自行备份。
- **活动 Agent 的占位**：DSH 公开 API 无法完全注销内存中的活动 Agent。插件会取消并等待其空闲、关闭持久化写句柄并删除文件，避免文件被重新写回；空闲的内存占位会在 DSH 完全重启后消失。
- **不越界删除**：只处理 `DSH_HOME/sessions` 目录内的会话路径；子智能体会话和其他进程拥有的会话没有特殊路由，需要按各自 `sessionId` 单独调用。
- **运行中的任务**：如果会话正在执行长任务，取消和等待可能超过 20 秒，此时会返回错误，等任务停止后再重试即可。
- **`DSH_HOME` 一致性**：Host 进程读取 `process.env.DSH_HOME || ~/.dsh`，请确保 DSH 启动环境中的 `DSH_HOME` 与实际会话目录一致。

## 常见问题

| 现象 | 处理 |
|---|---|
| 右键菜单没有「删除会话…」 | 确认插件已在 DSH 中启用并重载；确认 DSH 版本满足 `^0.3.0-rc.3` |
| 删除后侧栏还在 | 正常会通过 `api-session/removed` 立即移除；若界面未刷新可切换页面或重启 DSH |
| `Session not found` | 确认 `sessionId` 正确且会话文件确实在 `%DSH_HOME%\sessions` 下；确认 `DSH_HOME` 一致 |
| `The session is still busy` | 会话仍在执行任务，等其停止后重试 |
| `Could not delete the session files` | 检查文件是否被其他程序占用，关闭占用后重试；必要时重启 DSH |
| 删除后仍看到残留文件 | 插件会在下次启动时按 tombstone 再次清理；也可检查 `sessionDelete/diagnostics` 的 `tombstones` |

## 项目结构

```text
dsh-session-delete/
├─ .github/workflows/check.yml   GitHub Actions 语法检查
├─ index.js                      Host 端：会话删除、tombstone、投影缓存保护、Remote 服务
├─ client.js                     Client 端：右键菜单、确认对话框、界面刷新
├─ kit.js                        内置的 DSH 插件辅助工具（来自 DSH Plugin Kit）
├─ cordis.patch.yml              DSH bundle 补丁
├─ locale/zh.json, locale/en.json, icon.svg
├─ package.json
├─ README.md, LICENSE, CONTRIBUTING.md, SECURITY.md
```

## 许可证

本项目采用 [MIT License](LICENSE)。

- 本项目为原创实现，无第三方运行时依赖，未包含 GPL / AGPL / LGPL 等需要相同协议授权的代码，因此采用 MIT 协议。
- `kit.js` 为作者自有 DSH 插件辅助库（DSH Plugin Kit）的内置副本，可按 MIT 协议随本项目分发。
- 参与贡献即表示同意以 MIT 协议授权你的贡献。