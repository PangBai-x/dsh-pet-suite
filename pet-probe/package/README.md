# dsh-pet-probe

M0 只读探针插件（鲸鱼娘 × DSH 多通道，见 `docs/DEVELOPMENT.md` §8）。
任务：在**桌宠侧零改动**的前提下，坐实设计稿 §17 的两条命门——

1. **SS17-1**：DSH 插件能在 `ctx.webServer` 注册自定义路由；
2. **SS17-3**：插件能读到**真实**会话历史（`ctx.sessionQuery`，dsh-base 内含 session-query-sqlite）。

并顺手完成 §17-18（webserver 绑定 LAN + token 分发）与 D14 跨机验收的实测。

## 端点（全部只读）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/pet/v1/health` | 存活 + 能力自述（非敏感；**不做认证**，供跨机区分「网络不可达」与「认证拒绝」） |
| GET | `/pet/v1/sessions?limit=&client_id=` | 真实会话列表（新→旧，含折叠标题） |
| GET | `/pet/v1/sessions/{id}/messages?before=&limit=&client_id=` | 当前 model surface 的消息页（倒序游标：`before`=排他上界 seq，返回页内升序 + `nextBefore`） |

- 响应失败一律 `{ok:false, error:{code,message}}`（红线 7：显式报错，绝不静默）。
- `client_id` 仅回显到 `x-pet-client-id` 响应头（§6 的完整校验归 M1 core）。
- 会话/消息路由逐请求过 `ctx.connection.requestRejection(req)`（与 dsh-duet 同款）。
- 诊断臂：`GET /pet-probe/debug/services` 只读反射附件服务面（M3.1 结论证据）；`?raw=1` 走 `readSession` 返回完整原始事件（M0 排障用，只读保留）。
- **写入面已收口（2026-11-25）**：M3.1 的 `POST /debug/attach-explore` 最小写入实验通道**已删除**——它原先在认证闸口之前分发，`allowUploadProbe` 打开就能绕过 connection 认证。本包自此只有只读面。

## 配置（cordis.patch.yml insert 段）

| 键 | 默认 | 说明 |
|---|---|---|
| `authMode` | `connection` | `open` 时不做认证——**仅限可信组网内实测，禁止裸 HTTP 公网（D14 红线）** |
| `pageLimit` | `200` | 单次分页上限（请求缺省页大小 50） |
| `textCap` / `toolTextCap` | `4000` / `1000` | 每条消息 / 工具结果文本截断 |
| `legacyRoute` | `true` | 是否注册 `/pet/v1` 旧面；**与 pet-suite 同宿主共存时必须 `false`**（prefix 双注册互相遮蔽） |

## 定位（2026-11-25 双 home 收尾）

> **鲸鱼娘验收宿主 = whale home 的 `web` profile**（`DSH_HOME=%USERPROFILE%\.dsh-whale`，
> 插件 = `pet-suite`，启动 = `scripts/start-whale.cmd/.sh`，见 [服务器部署教程](../../docs/服务器部署教程.md)）。
> 本探针留在**桌面侧** `~/.dsh`（用户裁定「给桌面版的 pet-probe」），只作桌面侧协议验证与
> M0/M3.1 历史证据；**不要装进 `%USERPROFILE%\.dsh-whale`**，也不要再作为鲸鱼娘验收宿主。

## 安装（桌面侧 `~/.dsh` 的历史探针，link 方式，与 `@dsh-pet/bridge` 同款）

1. 桌面侧 profile `package.json`：`dsh.profile.bundles` 追加 `"dsh-pet-probe"`；`dependencies` 追加
   `"dsh-pet-probe": "link:F:/code/鲸鱼娘/pet-probe/package"`；
2. profile 目录 `pnpm install`；
3. 重启该 profile 的宿主（桌面侧 CLI: `dsh --profile <name> web`）。

## 卸载

删除上述两行 + `pnpm install`，重启该 profile 的 `dsh web` 宿主即整体消失；插件不落任何存储、不改 profile 其它行。

## 实测记录（2026-11-22，standalone pet-probe profile，DSH 0.2.2-rc.5 CLI）

- ✅ **SS17-1 路由注册**：插件经 `ctx.webServer.register({kind:'prefix', path:'/pet/v1', handler})` 挂载成功（inject `['webServer','connection','sessionQuery']`，dsh-duet 同款写法）。
- ✅ **SS17-3 会话历史**：`ctx.sessionQuery` 在 standalone 组合可用（health `services.sessionQuery=true`）；`listSessions` 返回 8 条与 `~/.dsh/sessions/` 磁盘 1:1；`readSurface` 对空壳会话（仅 preset/permission 元数据）正确投影空 surface；对真实会话「录音文件处理」读出 232 事件 → 70 surface（16 user / 25 assistant / 26 tool）；`readTitleSnapshots` 折叠出标题「录音文件处理」。
- ✅ **分页**：`limit=3` → `[227,228,230]`，`nextBefore=227` → 下一页 `[215,218,226]`，倒序游标闭环。
- ✅ **错误路径**：非 GET → 405；未知路径 → 404；`before=abc` → 400（显式报错）；不存在会话 → 404（SESSION_QUERY_SESSION_NOT_FOUND 映射）。
- ✅ **§17-18 fence/token**：未认证 curl（loopback 与 LAN IP 均）→ **401**（`ctx.connection.requestRejection` 行为 = Connection 的浏览器会话认证）；`GET /?token=<启动令牌>` → 303 发 cookie（`dsh-auth-*`，HttpOnly）→ 带 cookie 全通。
- ✅ **§17-17 LAN 绑定**：`dsh --profile pet-probe --host 192.168.1.141 --trusted-host 192.168.1.141` 成功监听 LAN，启动行自带明文 HTTP 告警；LAN IP 访问 health 200 / 未认证 401 / 带 cookie 200。**`dsh web` 独立启动**已实证（CLI 直接起，非 Electron 子进程）。
- 已知小瑕疵：`titleSource` 恒 null（`readTitleSnapshots` 返回的快照里未见 `source` 键，待核形状）；不影响功能。
- 注意（历史）：desktop profile 被 Electron 独占（CLI 报 "managed exclusively by the Electron application"），bundle/依赖改动需重启桌面端生效。**2026-11-24 起桌面端出局，此条仅作 §17-18 证据保留。**

## 实测记录（2026-11-22 续：desktop profile + 浏览器验收，**desktop 部分为历史证据**）

> 2026-11-24 最终裁定：Windows/Linux 统一 `dsh web`，DSH 桌面端不纳入本项目。
> 下面的 desktop profile 加载记录只证明 §17-18「dsh web 不能服务 desktop profile」，
> 不再是部署路径。

- ✅ **desktop profile 加载成功**（用户重启桌面端后）：`/pet/v1/health` 在桌面宿主端口应答 200（`sessionQuery:true`，Electron 内嵌 Node v24.21.0）；未认证 `/pet/v1/sessions` → 401，与 standalone 行为一致。注意：桌面宿主单进程（PID 7096）有**三个** webServer 监听口（62082/62084/62085），探针路由在三者上均可访问——cordis fiber 随 webServer 实例 fork，`register` 逐实例生效。
- ✅ **浏览器验收（standalone 宿主，真实浏览器）**：`GET /?token=<启动令牌>` 登录 → 303 → cookie → `/pet/v1/sessions` 列出 8 会话（含标题「录音文件处理」）→ `/sessions/{id}/messages?limit=3` 显示真实对话 JSON（counts total:70 / user:16 / assistant:25 / tool:26）。
- ⚠️ **桌面端形态甲无浏览器登录面**：桌面宿主 `GET /` 未认证即 401，但产品不向用户暴露带 token 的启动 URL（Electron 主进程代码无 `authenticatedUrl` 出口；launchToken 为 BrowserAuth 私有）——形态甲的浏览器口=mobile 插件（设备密钥，非 cookie），与 D14 复审「mobile UI 为甲的浏览器口」一致。跨机浏览器路径在形态乙（`dsh web`）可用；pet 客户端（M2）的远程鉴权按此裁定走组网+形态乙或 mobile 设备密钥面。
- ✅ **跨设备验收（2026-11-22，用户实测）**：第二台设备（手机，同一家庭 LAN）打开 `http://192.168.1.141:3080/?token=…` 登录后访问 `/pet/v1/sessions`，成功返回会话 JSON。**M0 验收清单全部完成**。公网域名 + HTTPS 反代留部署期（§9-19 / D177）。

## 单测

```
node --test pet-probe/test/    # 11 项（投影 / 分页 / 路径 / 配置）
```
