# HTTPS 配置资产（鲸鱼娘 × DSH 多通道）

这目录放 `dsh web` 走 HTTPS 所需的可拷贝模板。**平台文档**：

- [Linux部署教程](../../docs/Linux部署教程.md) §3
- [WindowsServer部署教程](../../docs/WindowsServer部署教程.md) §3

## 文件清单

| 文件 | 用途 | 平台 |
|---|---|---|
| `nginx-whale.conf` | Nginx 反代模板（含 `__TAILSCALE_IP__` / `__TS_DOMAIN__` / `__CERT_DIR__` 三处占位符） | 通用 |
| `renew-cert.sh` | 证书续期脚本（供 cron 调用，续期后 `nginx -t && -s reload`） | Linux |
| `renew-cert.cmd` | 证书续期脚本（供任务计划程序调用） | Windows |
| `whale-dsh.service` | systemd unit 模板（`Restart=always` + 显式 `DSH_HOME`） | Linux |

## 三步走（细节见平台文档）

1. **签发**：`tailscale cert <MagicDNS域名>` → 得到 `.crt` / `.key`
2. **反代**：替换 `nginx-whale.conf` 三个占位符 → 放入 Nginx 配置目录 → `nginx -t`
3. **续期**：每 30 天跑一次 `renew-cert.sh` / `renew-cert.cmd`（Linux cron / Windows 任务计划）

## 不变的部分

- `dsh web` 始终绑 `127.0.0.1:3001`（`start-whale.sh` / `start-whale.cmd` 已内置），不直接监听公网或 Tailscale 网卡
- 桌宠 `base_url` = `https://<MagicDNS域名>`，token 填 DSH 启动时打印的值
- 证书必须合法（`tailscale cert` 由 Let's Encrypt 签发），自签会让桌宠 `urlopen` 报 `CERTIFICATE_VERIFY_FAILED`
