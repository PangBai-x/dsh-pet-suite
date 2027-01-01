# Windows Server 部署教程（鲸鱼娘 × DSH 多通道）

> 状态：**v2.0（2026-12-08：跨机改为 Nginx 反代 `127.0.0.1:3080` + 域名 + SSL；彻底移除 Tailscale；2026-12-18：Node 26.15.1 / DSH 0.3.0-rc.3 engines 口径同步；2026-12-28：DSH 钉 0.4.0-rc.1；2027-01-02：钉 0.4.0-rc.2）**。
> 权威来源：部署决策 = [设计稿 D14](./DSH原生人格与多通道-设计稿-v1.0.md)（D177 推翻 D176 的 Tailscale 直连）；部署待验证 = 设计稿 §17-19；host 形态实证 = 设计稿 §17-17/§17-18。本文与它们冲突时以设计稿为准。
> Linux 部署见 [Linux部署教程](./Linux部署教程.txt)。两平台共用的索引页 = [服务器部署教程](./服务器部署教程.md)。

## 0. 适用范围

- 宿主 = **`dsh web`**（web profile）+ 常驻服务（宝塔 Node 项目 / NSSM / 任务计划），**pet-suite 装进该 web profile**。
- **DSH 桌面端不纳入本项目**：即使机器上装了 DeepSeek Harness 桌面版，也不作为宿主、不装 pet-suite、不探测其端口。`dsh web` 不能服务 desktop profile（§17-18 实测）。
- **单 home**：服务器专用，DSH 数据落在默认 `%USERPROFILE%\.dsh`（服务化时以运行用户为准，如用 root/管理员跑即该用户 home）。**不设 `DSH_HOME` 双 home 隔离**（D177：服务器是专用机，不存在个人数据污染；这与开发本机 `~/.dsh-whale` 的做法不同）。profile 固定 `web`。
- **本地 STT（VibeASR.cpp）不在服务器**（D18）：候选宿主 = 桌宠侧个人电脑，启用时再定调用形态。
- **桌宠不在服务器上**：桌宠永远跑在个人电脑，是渲染/播放/触发的"壳"；服务器只跑"大脑"。两者经**公网域名 + HTTPS**（Nginx 反代）互联（见 §3）。

## 1. 运行时硬基线

### 1.1 操作系统

| 系统 | 最低 | 推荐 | 备注 |
|---|---|---|---|
| **Windows Server** | **Server 2016**（Node 26 LTS 基线） | **Server 2019 / 2022** | 统一 `dsh web`，无图形会话要求（桌面端不纳入） |

- Server 2016 是能跑的最低版本，但已接近生命周期末，长期常开建议 **Server 2019 / 2022**。
- 若只是本机开发/验收，用 Win10 亦可；生产常开用 Server。

### 1.2 Node.js

- `@deepseek-ai/dsh@0.4.0-rc.2` engines = **`^24.22.3 || >=26.13.1`**（rc.2 安装树 package.json 实查 2027-01-02，与 rc.1 相同）——Node 24 线需 ≥ 24.22.3，Node 26 线需 ≥ 26.13.1。
- 推荐锁 **Node 26 LTS 线**（Active LTS，当前 26.15.1，官方支持至 2029-04）；Node 24 LTS（≥ 24.22.3）仍可作为已验证的回退线。不要用非 LTS 奇数版本（25.x / 27.x）做生产常驻。
- 安装建议：宝塔 Node.js 版本管理器或 nvm-windows，装完确认 `node -v` = `v26.15.1`（或同线更高版本）。

### 1.3 硬件预算（本地 STT 已移出服务器）

| 档位 | CPU | RAM | 磁盘 |
|---|---|---|---|
| 最低 | 2 核 | 2 GB | 20 GB |
| 舒适 | 2–4 核 | **4 GB** | **40 GB SSD** |
| 含 NotRainMeow 自托管（与 DSH 同机） | — | 再 +1 GB | — |

- NotRainMeow 可**不与 DSH 同机**：小号 + NotRainMeow 放个人电脑连回来（走公网域名或内网），服务器就不用背这 +1GB，且小号用家宽 IP 更不易风控；代价是该机必须在线。
- 负载特征：单用户低 QPS；**全云 API 出站**（无本地推理）；直播只收弹幕不碰推流。
- **带宽**：上行 1 Mbps 即可跑，推荐 5 Mbps 留余量；下行 2/10 Mbps。别为带宽多花钱。
- **不需要**：GPU、本地模型内存、大硬盘放桌宠素材（1.5GB webm 在桌宠侧）。

## 2. 网络要求

### 2.1 出站（服务器 → 云）——通常全放

| 目标 | 用途 |
|---|---|
| `api.deepseek.com` | 聊天模型 |
| `api.xiaomimimo.com` | STT 主（MiMo ASR，D19 链首） |
| `dashscope.aliyuncs.com` | STT 备（Qwen-Audio-3.1-ASR，可选环 D39；需 `DASHSCOPE_API_KEY`） |
| 翻译 API（百度 / 阿里，按 D15 配置） | OCR 翻译兜底 |
| TTS 各云渠道（按插件配置的 base_url，如火山） | 语音生成 |
| B 站直播弹幕 wss | 直播通道 |
| QQ（官方 Bot API / OneBot 上行） | QQ 通道 |
| 出站 TCP 443 | ACME 证书申请/续期（如用 Let's Encrypt）、全链路依赖 |

### 2.2 入站（Nginx 反代，D14 禁裸 HTTP 公网）

公网域名 + SSL 是 D14 允许的"TLS 反代 + 每客户端 token"路径（D177 恢复）。DSH 本体始终只绑 `127.0.0.1`，不直接暴露公网。

| 端口 | 协议 | 是否开放 | 用途 |
|---|---|---|---|
| 公网入站 **443** | **TCP** | ✅ 必开 | HTTPS（Nginx 监听，反代到本机 3080） |
| 公网入站 80 | TCP | 可选 | HTTP→HTTPS 跳转 / ACME HTTP 验证 |
| UDP 80 / 443 | UDP | ❌ 不开 | HTTP/3 QUIC，与本项目无关 |
| 入站 **3080** | — | ❌ **不对公网开放** | DSH 只绑 `127.0.0.1:3080`，仅 Nginx 本机回环访问 |

> 关键：**任何 UDP 端口都不用开**。项目里唯一的 UDP 需求（Tailscale 打洞 41641）已随 Tailscale 一并移除。

### 2.3 端口清单

- `dsh web` **默认 3080**（裸命令 `npx @deepseek-ai/dsh web` 的原生默认）。D177 起服务器部署回到这个值——不再用开发本机的 3001（D78 那个值只为桌宠零配置互通，服务器走域名反代，端口对客户端不可见，用默认即可）。
- `/pet/v1`（pet-suite 提供）随宿主端口，经 Nginx 同域反代。
- **mobile 插件（18787）不纳入本方案**——手机走 Web GUI（D14/D26）。

## 3. 跨机访问：Nginx 反代 + 域名 + SSL（Windows 版）

> 设计权威 = D14 + D177。用户裁定（2026-12-08）：跨机走**公网域名 + Nginx 反代 `127.0.0.1:3080` + SSL**，不再使用 Tailscale。理由：公网域名 + SSL 更符合合规/开发规范，客户端（桌宠/手机）只认一个域名，DSH 本体不暴露公网。

### 3.1 分层

| 层 | 机制 | 作用 |
|---|---|---|
| 传输层 | 公网域名 + SSL（Let's Encrypt 等合法证书） | 公网可达，TLS 加密；自签会让桌宠 `urlopen` 报 `CERTIFICATE_VERIFY_FAILED` |
| 网络层 | DSH 只绑 `127.0.0.1:3080` | 公网无 3080 入口，只有 Nginx 本机回环能到 DSH |
| 应用层 | DSH token 栅栏 | URL 必须带 token，公网其他设备无 token 也用不了 |

### 3.2 客户端地址

- 桌宠 `base_url` 填 `https://<你的域名>`，token 填启动日志里的值；手机浏览器同地址。
- 服务端不用改代码：桌宠连接层用 `urllib.request`（`dsh_backend.py:285`），HTTPS 合法证书天然支持。
- **Nginx 必须关 SSE 缓冲**（`proxy_buffering off`）：聊天是流式输出，开着缓冲会让回复一次性蹦出、看起来像卡死。
- 浏览器麦克风在 HTTPS（secure context）下可用——这是改用域名 + SSL 的附带收益（Tailscale 直连 HTTP 时麦克风可能被拒）。

### 3.3 DSH 服务化（宝塔 / NSSM）

**方式 A：宝塔面板 Node 项目（推荐，与 Linux 教程一致）**

建 `/www/wwwroot/dsh-host/package.json`：

```json
{
  "name": "dsh-host",
  "version": "1.0.0",
  "private": true,
  "scripts": {
    "start": "npx -y @deepseek-ai/dsh@0.4.0-rc.2 web --trusted-host <你的域名> --no-open"
  }
}
```

宝塔 → 网站 → Node 项目 → 添加：项目目录填 `/www/wwwroot/dsh-host`、启动选项选 `start`、Node 版本 `v26.15.1`、包管理器 npm 或 pnpm 均可（走 npx，不安装依赖时勾"不安装 node_module"）、项目端口 `3080`、运行用户按实际（root 亦可，权衡见 §6）。

**方式 B：NSSM 服务化（Windows 原生）**

```
nssm install whale-dsh "C:\nginx\..."   # 指向运行 npx 命令的 cmd
nssm set whale-dsh AppRestartDelay 5000
nssm start whale-dsh
```

把 `npx -y @deepseek-ai/dsh@0.4.0-rc.2 web --trusted-host <你的域名> --no-open` 写成独立 cmd 再注册服务。启动时打印的带 token URL 记下 token。

### 3.4 Nginx 反代配置

```nginx
server {
    listen 443 ssl;
    server_name <你的域名>;

    ssl_certificate     <证书目录>/fullchain.pem;
    ssl_certificate_key <证书目录>/privkey.pem;
    ssl_protocols       TLSv1.2 TLSv1.3;

    location / {
        proxy_pass http://127.0.0.1:3080;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        # WebSocket：DSH Web 前端实时通道 /api/remote.mux
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";

        proxy_buffering off;        # 关键：SSE 流式不缓冲
        proxy_cache off;
        proxy_read_timeout 3600s;   # SSE 长连接别被掐断
        proxy_send_timeout 3600s;
    }
}
```

- 证书：Let's Encrypt（宝塔可一键申请并自动续期）或云厂商免费 SSL。**必须合法证书**，自签会让桌宠报证书校验失败。
- `nginx -t` 通过后 reload。

### 3.5 缓存与费用不受影响

- TTS 缓存键 = `ring.id + ring.baseUrl + ring.model + voice + speed + pitch + 文本` 的 SHA256（`tts.ts:344`），**不含**访问地址 / token → 换域名后命中率不变。
- 会话映射键 = `entry|slotId`（`model.ts:229`），与网络地址无关 → DeepSeek prompt cache 命中率不变。
- 缓存目录 `%USERPROFILE%\.dsh\pet-suite\tts-cache\` 在服务器本地。**迁移时整份拷贝 home 目录即全部延续**；唯一禁忌是顺手改 TTS 供应商的 `baseUrl`（它进缓存键，改了会全量失效重计费）。

## 4. 磁盘与目录布局

- 数据根 = DSH 默认 home（不设 `DSH_HOME`）：
  - `profiles/web/`：`cordis.patch.yml`（**pet-suite 插件配置在这里**）+ package.json（bundles + dependencies）+ node_modules
  - `sessions/`（按 workspace 分目录）、`storages/`、`pet-suite/`（插件 store + `tts-cache/`）、`logs/`
  - `.credentials.yaml`：API key 全局层
- 安装插件：`dsh plugin --profile web add <pkg>`
- 校验配置：`dsh --profile web --dump-config`（**`--dump-config` 必须带 `--profile`**）

## 5. 安装步骤（骨架，实机命令待部署期补齐）

- [ ] 5.1 装 Node 26 LTS（宝塔 Node 版本管理器或 nvm-windows，`node -v` = v26.15.1+）
- [ ] 5.2 DSH 服务化（宝塔 Node 项目 / NSSM）+ pet-suite 装进 web profile；启动命令 = `npx -y @deepseek-ai/dsh@0.4.0-rc.2 web --trusted-host <你的域名> --no-open`，绑 `127.0.0.1:3080`
- [ ] 5.3 装机组清单：`dsh plugin --profile web add` pet-suite（用 GitHub Release 的 tgz 直链或本地 tgz；npm 上还没发布，直接写包名会 404）+ 用户插件集；凭据写 `<home>\.credentials.yaml`（refs 段）；`cordis.patch.yml` 填 workspacePath / chatChain / sttChain（参考本机 `profiles/web/cordis.patch.yml`）
- [ ] 5.4 域名解析到服务器 + Nginx 反代 `127.0.0.1:3080` + 申请合法 SSL 证书（§3.4）
- [ ] 5.5 防火墙/安全组落地（§2.2：只开 TCP 443，可选 80；**3080 与所有 UDP 不开放**）
- [ ] 5.6 验收：对设计稿 §17-19 全链路（桌宠跨机、手机浏览器、QQ、直播、记忆隔离）

## 6. 已知坑（实测记录，部署前必读）

1. **desktop profile 被 Electron 独占**：`dsh --profile desktop web` 直接被拒——浏览器永远无法服务桌面版大脑（§17-18）
2. **`dsh web` 是全新空环境**：插件不会自动出现，需逐个 `dsh plugin add`
3. **web host 的浏览器信任栅栏**：启动时打印带 token 的完整 URL，访问必须带 token（§17-18）
4. **SSE 缓冲**：Nginx 不开 `proxy_buffering off` 会让流式回复一次性蹦出（§3.2）
5. **证书必须合法**：自签证书让桌宠 `urlopen` 报 `CERTIFICATE_VERIFY_FAILED`（§3.1）
6. **patch 只对被加载的 profile 生效**：配置必须写进 `<home>\profiles\web\cordis.patch.yml`——曾实踩写进另一个自建 profile，`--dump-config` 显示正确但运行时读不到（`workspacePath 为空`）
7. **`cordis.patch.yml` 必须单 YAML 文档**：模板自带的 `[]` 占位行与追加条目共存会变成两个文档，loader 只读第一个（空数组）——追加前删掉 `[]` 行
8. **npm 缓存权限（宝塔 EACCES）**：用 www 用户跑时 `/www/server/nodejs/cache` 是 root 拥有会报 EACCES——要么给项目单独 `npm_config_cache`、要么 `chown -R www:www /www/server/nodejs/cache`、要么用 root 跑（权衡见下）
9. **root 运行权衡**：DSH 是带工具执行能力的 agent，root 跑意味着 token 一旦泄露攻击者拿到 root 级 agent。服务器专用 + Nginx 反代 + 3080 不对外 + token 鉴权的前提下攻击面很小，可接受；但不要因为图省事把 3080 也开放到公网
10. **`--host 0.0.0.0` 会被 DSH 拒绝**：只收具体网卡地址；反代场景 DSH 绑 `127.0.0.1` 即可（默认行为，无需显式指定）
11. **杀宿主进程要杀干净**：`npx` 包装层被终止时 node 子进程残留继续占端口（`EADDRINUSE`）——`netstat -ano | findstr :3080` 找 PID 后 `taskkill /F /PID <pid>`；服务化部署无此问题

---

*维护纪律：本文的实测结论以设计稿 §17 各条为准出处；新坑追加进 §6 并回链设计稿。平台无关的共用事实若变更，同步 Linux部署教程。*
