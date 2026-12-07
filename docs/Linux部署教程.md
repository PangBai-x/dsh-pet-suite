# Linux 服务器部署教程（Ubuntu / Debian）

> 状态：**v1.0（2026-12-07：从 [服务器部署教程](./服务器部署教程.md) 拆出，内容按 NAT + HTTPS 场景补全）**。
> 权威来源：部署决策 = [设计稿 D14](./DSH原生人格与多通道-设计稿-v1.0.md)；部署待验证 = 设计稿 §17-19；host 形态实证 = 设计稿 §17-17/§17-18。本文与它们冲突时以设计稿为准。
> Windows Server 部署见 [WindowsServer部署教程](./WindowsServer部署教程.md)。两平台共用的索引页 = [服务器部署教程](./服务器部署教程.md)。

## 0. 适用范围

- 宿主 = **`dsh web`**（web profile）+ 常驻服务（systemd），**pet-suite 装进该 web profile**。
- **DSH 桌面端不纳入本项目**：不作为宿主、不装 pet-suite、不探测其端口；`dsh web` 不能服务 desktop profile（§17-18 实测）。
- **DSH_HOME 双 home 隔离**：独立数据根（推荐 `/opt/whale/.dsh-whale`），与机器上可能存在的 `~/.dsh` 完全隔离——`profiles/`、`sessions/`、`storages/`、pet-suite store、`.credentials.yaml` 全套独立，零会话共享。profile 固定 `web`。
- **本地 STT（VibeASR.cpp）不在服务器**（D18）：候选宿主 = 桌宠侧个人电脑，启用时再定调用形态。
- **桌宠不在服务器上**：桌宠永远跑在个人电脑（Windows），是渲染/播放/触发的"壳"；服务器只跑"大脑"。两者经 Tailscale 虚拟内网互联（见 §3）。

## 1. 运行时硬基线

### 1.1 操作系统

| 系统 | 最低 | 推荐 | 备注 |
|---|---|---|---|
| **Ubuntu** | **20.04 LTS**（glibc ≥ 2.28 可跑） | **22.04 / 24.04 LTS** | 20.04 标准支持已停（2025-04），仅应急 |
| **Debian** | **10**（glibc 2.28 可跑） | **12 (bookworm)** | 10 / 11 已停或临近停支持 |

硬下限依据：Node 24 的 Linux 官方二进制维持 **glibc ≥ 2.28**（[Node 22→24 迁移指南](https://github.com/nodejs/node/issues/43246)）——Ubuntu 18.04（glibc 2.27）、CentOS 7（2.17）出局。

**22.04 vs 24.04**：二者对本项目的运行无差别（glibc 2.35 vs 2.39，均满足）。差别只在生命周期——22.04 标准支持到 **2027-04**，24.04 到 **2029-04**。长期常开建议 24.04，省得半年后再迁。

### 1.2 Node.js

- `@deepseek-ai/dsh` engines = **`>= 24.9.0`**（npm view 实查 2026-11-22）——最低要求，`>=` 语义，任何 ≥ 24.9.0 都满足。
- 推荐锁 **Node 24 LTS 线**（官方支持至 2028-04）；不要用非 LTS 奇数版本（25.x）做生产常驻。
- 安装建议：nvm 或 apt.nodesource，便于跟 LTS 线升级。

### 1.3 硬件预算（本地 STT 已移出服务器）

| 档位 | CPU | RAM | 磁盘 |
|---|---|---|---|
| 最低 | 2 vCPU | 2 GB | 20 GB |
| 舒适 | 2–4 vCPU | **4 GB** | **40 GB SSD** |
| 含 NotRainMeow 自托管（与 DSH 同机） | — | 再 +1 GB | — |

- NotRainMeow 可**不与 DSH 同机**：小号 + NotRainMeow 放个人电脑走 Tailscale/WireGuard 连回来，服务器就不用背这 +1GB，且小号用家宽 IP 更不易风控；代价是该机必须在线。
- 负载特征：单用户低 QPS；**全云 API 出站**（无本地推理）；直播只收弹幕不碰推流。
- **带宽**：上行 1 Mbps 即可跑，推荐 5 Mbps 留余量；下行 2/10 Mbps。一次 LLM 往返几 KB，TTS 一条 MP3 约 7KB 起。别为带宽多花钱。
- **不需要**：GPU、本地模型内存、大硬盘放桌宠素材（1.5GB webm 在桌宠侧）。

## 2. 网络要求（NAT 共享 IP 场景）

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
| Tailscale 控制面 / DERP | 组网注册与打洞失败时的中继（走 443） |

### 2.2 入站（仅组网，D14 禁裸公网）

NAT 共享 IP 通常入站 80/443 被禁——**这对本项目零影响**，架构本就不需要公网入站：

| 端口 | 方向 | 是否开放 |
|---|---|---|
| 公网入站 80 / 443 | — | ❌ 不开，也不做端口映射 |
| 入站 3001 | — | ❌ 公网不可达；只绑回环 `127.0.0.1` |
| UDP 41641 | 组网 | ✅ Tailscale 打洞；失败自动降级 DERP（出站 443） |
| 出站 TCP 443 | 出站 | ✅ 必须放行，全链路依赖 |

### 2.3 端口清单

- `dsh web` 项目默认 **3001**（D78：与桌宠 `DshSettings` 默认 base_url、探活候选一致，零配置互通）。3080 = 上游原生默认，让位，不再作为项目默认。
- `/pet/v1`（pet-suite 提供）随宿主端口。
- **mobile 插件（18787）不纳入本方案**——手机走 Web GUI（D14/D26）。

## 3. HTTPS 方案：Tailscale + Nginx

> 设计权威 = D14（禁裸公网、组网优先）。**可拷贝配置资产已落地** [`scripts/https/`](../scripts/https/README.md)：`nginx-whale.conf`（反代模板）、`renew-cert.sh`（续期）、`whale-dsh.service`（systemd unit）。目标机实机命令仍需验证后勾选。

### 3.1 为什么这么分层

| 层 | 机制 | 作用 |
|---|---|---|
| 网络层 | Tailscale 组网 | 只有授权设备能进虚拟内网；公网无端口可扫 |
| 传输层 | Nginx + `tailscale cert` | `*.ts.net` 合法证书（Let's Encrypt），浏览器与 Python `urllib` 都认 |
| 应用层 | DSH token 栅栏 | URL 必须带 token，同组网内的其他设备无 token 也用不了 |

Tailscale 本身已是 WireGuard 加密；再加 HTTPS 不是为了"更加密"，而是**让浏览器把页面当安全上下文**——否则跨机麦克风采集会被拒（§17-7）。

### 3.2 签发证书

前置：Tailscale 已登录、MagicDNS 已开启（管理后台 DNS 页，默认开）。

```bash
tailscale status    # 记下两样：<TAILSCALE_IP>（100.x.y.z）与 <TS_DOMAIN>（whale-server.my-tailnet.ts.net）
sudo mkdir -p /etc/nginx/certs && cd /etc/nginx/certs
sudo tailscale cert <TS_DOMAIN>
# 产出 <TS_DOMAIN>.crt 与 <TS_DOMAIN>.key，Let's Encrypt 签发，90 天有效
```

### 3.3 反代配置（用现成模板）

拷贝 [`scripts/https/nginx-whale.conf`](../scripts/https/nginx-whale.conf) 到 `/etc/nginx/conf.d/whale.conf`，替换三处占位符：

| 占位符 | 替换成 |
|---|---|
| `__TAILSCALE_IP__` | 上一步的 `<TAILSCALE_IP>` |
| `__TS_DOMAIN__` | 上一步的 `<TS_DOMAIN>` |
| `__CERT_DIR__` | `/etc/nginx/certs` |

```bash
sudo nginx -t && sudo systemctl reload nginx
```

模板已内置 `proxy_buffering off`（SSE 流式必须）、Upgrade 头（Web GUI 的 WebSocket）、0.0.0.0 不监听（只绑 `100.x:443`）。

### 3.4 DSH 服务化（用现成 unit）

拷贝 [`scripts/https/whale-dsh.service`](../scripts/https/whale-dsh.service) 到 `/etc/systemd/system/whale-dsh.service`，按本机改 `User` / `Group` / `Environment=DSH_HOME=` / `WorkingDirectory` / `ExecStart` 路径（已预填 `/opt/whale` 示例）：

```bash
sudo systemctl daemon-reload && sudo systemctl enable --now whale-dsh
sudo journalctl -u whale-dsh -f    # 启动时打印带 token 的完整 URL，记下 token
```

unit 的 `ExecStart` 指向 [`scripts/start-whale.sh`](../scripts/start-whale.sh)，它已内置 `--host 127.0.0.1 --port 3001 --no-open`——**只绑回环**，物理网卡和 Tailscale 网卡都不监听 3001；`Restart=always` 保证崩溃自启。`start-whale.sh` 需要落到 unit 里写的路径且可执行。

### 3.5 续期（必须配，否则 90 天后 HTTPS 失效）

用 [`scripts/https/renew-cert.sh`](../scripts/https/renew-cert.sh)（已做 tailscale/目录检查 + `nginx -t` 前置校验）：

```cron
# /etc/cron.d/whale-cert —— 每 30 天续期 + reload
0 3 1 * * root /opt/whale/scripts/https/renew-cert.sh <TS_DOMAIN> /etc/nginx/certs nginx
```

脚本会 `tailscale cert` → `nginx -t` → `nginx -s reload`，任一步失败留日志不静默。

### 3.6 客户端与实测点

- 桌宠 `base_url` 填 `https://<TS_DOMAIN>`，token 填 3.4 启动时打印的值。手机浏览器同地址。
- **服务端不用改代码**：桌宠连接层用 `urllib.request`（`dsh_backend.py:285`），HTTPS 天然支持；`base_url` 是字符串拼接。自签证书会报 `CERTIFICATE_VERIFY_FAILED`，所以必须用 `tailscale cert`。
- **实测点**：若 DSH 校验 Host 头，`127.0.0.1` 在反代下可能被拒（Nginx 把 Host 改成 `xxx.ts.net`）——报错就把 Nginx 的 Host 改回 `127.0.0.1`，或给 `start-whale.sh` 的 `dsh web` 加 `--trusted-host <TS_DOMAIN>`。

### 3.5 缓存与费用不受影响

- TTS 缓存键 = `ring.id + ring.baseUrl + ring.model + voice + speed + pitch + 文本` 的 SHA256（`tts.ts:344`），**不含** `base_url` / Tailscale IP / Nginx 地址 / token → 换 HTTPS 入口后命中率不变。
- 会话映射键 = `entry|slotId`（`model.ts:229`），与网络地址无关 → DeepSeek prompt cache 命中率不变。
- 缓存目录 `$DSH_HOME/pet-suite/tts-cache/` 在服务器本地。**迁移时整份拷贝 `DSH_HOME` 即全部延续**；唯一禁忌是顺手改 TTS 供应商的 `baseUrl`（它进缓存键，改了会全量失效重计费）。

## 4. 磁盘与目录布局

- 数据根 **`DSH_HOME`**（官方开关；不设 = 默认 `~/.dsh`）。鲸鱼娘一律设独立 home，如 `/opt/whale/.dsh-whale`：
  - `profiles/web/`：`cordis.patch.yml`（**pet-suite 插件配置在这里**）+ package.json（bundles + dependencies）+ node_modules
  - `sessions/`（按 workspace 分目录）、`storages/`、`pet-suite/`（插件 store + `tts-cache/`）、`logs/`
  - `.credentials.yaml`：API key 全局层（home 内独立一份，不与 `~/.dsh` 共享）
- 安装插件：`DSH_HOME=<whale home> dsh plugin --profile web add <pkg>`
- 校验配置：`DSH_HOME=<whale home> dsh --profile web --dump-config`（**`--dump-config` 必须带 `--profile`**）

## 5. 安装步骤（骨架，实机命令待部署期补齐）

- [ ] 5.1 装 Node 24 LTS（nvm 或 apt.nodesource）
- [ ] 5.2 `dsh web` + systemd unit；运行 [scripts/start-whale.sh](../scripts/start-whale.sh)（loopback:3001）。**注意**：服务账号可能没有 HOME，unit 里必须显式 `Environment=DSH_HOME=…`，否则回退路径可能落在 `/` 下无权限
- [ ] 5.3 装机组清单：`dsh plugin --profile web add` pet-suite + 用户插件集；凭据写 `<DSH_HOME>/.credentials.yaml`（refs 段）；`cordis.patch.yml` 填 workspacePath / chatChain / sttChain（参考 Windows 本机 `profiles/web/cordis.patch.yml`）
- [ ] 5.4 Tailscale 登录 + MagicDNS + `tailscale cert` + Nginx HTTPS 反代（§3）
- [ ] 5.5 续期 cron + Nginx reload（§3.3）
- [ ] 5.6 防火墙/端口清单落地（§2.2）
- [ ] 5.7 验收：对设计稿 §17-19 全链路（桌宠跨机、手机浏览器、QQ、直播、记忆隔离；**含双 home 隔离验收：会话只落 whale home，旧 `~/.dsh` 零增长**）

## 6. 已知坑（实测记录，部署前必读）

1. **desktop profile 被 Electron 独占**：`dsh --profile desktop web` 直接被拒——浏览器永远无法服务桌面版大脑（§17-18）
2. **`dsh web` 是全新空环境**：插件不会自动出现，需逐个 `dsh plugin add`
3. **web host 的浏览器信任栅栏**：启动时打印带 token 的完整 URL，访问必须带 token（§17-18）
4. **跨机浏览器麦克风**：采集面需要 secure context（HTTPS）；播放面（TTS 朗读）无此依赖（§17-7）
5. **`dsh web` 服务化常驻**：需自行保证开机自启与崩溃重启（systemd `Restart=always`）
6. **patch 只对被加载的 profile 生效**：配置必须写进 `<DSH_HOME>/profiles/web/cordis.patch.yml`——曾实踩写进另一个自建 profile，`--dump-config` 显示正确但运行时读不到（`workspacePath 为空`）
7. **`cordis.patch.yml` 必须单 YAML 文档**：模板自带的 `[]` 占位行与追加条目共存会变成两个文档，loader 只读第一个（空数组）——追加前删掉 `[]` 行
8. **杀宿主进程要杀干净**：`npx` 包装层被终止时 node 子进程残留继续占端口（`EADDRINUSE`）；服务化部署（systemd）无此问题
9. **`--host 0.0.0.0` 会被 DSH 拒绝**：只收具体网卡地址；本方案绑 `127.0.0.1`
10. **证书必须合法**：自签证书会让桌宠 `urlopen` 报 `CERTIFICATE_VERIFY_FAILED`；用 `tailscale cert`

---

*维护纪律：本文的实测结论以设计稿 §17 各条为准出处；新坑追加进 §6 并回链设计稿。平台无关的共用事实若变更，同步 WindowsServer部署教程。*
