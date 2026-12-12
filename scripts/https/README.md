# HTTPS 配置资产（鲸鱼娘 × DSH 多通道，D177）

D177（2026-12-08）推翻 D176 的 Tailscale 直连，改回**公网域名 + Nginx 反代 + SSL**。本目录放可拷贝模板。注意：D176 曾删除过本目录，那是 Tailscale + `tailscale cert` 版本；本版是**普通公网域名 + Let's Encrypt**，无 tailscale 依赖。

**平台文档**：

- [Linux部署教程](../../docs/Linux部署教程.txt) §1/§5
- [WindowsServer部署教程](../../docs/WindowsServer部署教程.md) §3

## 文件清单

| 文件 | 用途 | 平台 |
|---|---|---|
| `nginx-whale.conf` | Nginx 反代模板（`__DOMAIN__` / `__CERT_DIR__` 两处占位符） | 通用 |

> D176 版本里的 `renew-cert.sh` / `renew-cert.cmd` / `whale-dsh.service` 不再提供——证书续期交给宝塔或 certbot 自动完成，服务化用宝塔 Node 项目 / NSSM / systemd（见平台文档），无需本目录再放脚本。

## 三步走（细节见平台文档）

1. **域名 + 证书**：域名解析到服务器 → 申请合法 SSL 证书（宝塔一键 Let's Encrypt，自动续期）。**必须合法证书**，自签会让桌宠 `urlopen` 报 `CERTIFICATE_VERIFY_FAILED`。
2. **反代**：替换 `nginx-whale.conf` 两个占位符 → 放入 Nginx 配置目录 → `nginx -t` 通过后 reload。
3. **防火墙**：只开 TCP 443（可选 80 做跳转/ACME 验证）；**3080 不对公网开放，所有 UDP 端口不开**。

## 不变的部分

- `dsh web` 始终绑 `127.0.0.1:3080`（默认行为，无需 `--host`），不直接监听公网网卡；但**必须带 `--trusted-host <你的域名>`**，否则 Nginx 反代后 WebSocket 会 403（一直「重新连接中」）。
- 桌宠 `base_url` = `https://<你的域名>`，token 填 DSH 启动时打印的值。
- `proxy_buffering off` 必须保留，否则聊天 SSE 流式失效。
- 服务器是专用机，不设 `DSH_HOME` 双 home 隔离（D177），数据落运行用户默认 home。
