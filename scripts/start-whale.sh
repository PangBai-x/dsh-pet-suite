#!/usr/bin/env sh
# ============================================================
# 鲸鱼娘专用 DSH 宿主启动（Linux 服务器；systemd ExecStart 同款）
# DSH_HOME 双 home 隔离（设计稿 D14 / 2026-11-25）：
#   数据根 = ~/.dsh-whale（sessions / storages / 凭据 / pet-suite 全套）
#   与 ~/.dsh（如机器上另有 DSH 桌面版/个人数据）完全隔离。
# 端口 3001 = 项目默认端口（D78，2026-12-01 用户裁定：3080→3001），也是桌宠
#   DshSettings 默认 base_url 与探活候选（vendor pet/chat/models.py +
#   pet/agent_link/dsh_state.py），双方零配置互通。3080 = 上游 dsh web 原生默认，
#   让位给 DSH 桌面端/其他服务——那里有监听不会被当成我们的实例复用。
# 默认只绑 loopback。跨机/局域网部署（固定脚本外的显式命令，见部署教程 §5.2）：
#   DSH_HOME=... npx -y @deepseek-ai/dsh@0.3.0-rc.2 web \
#     --host <本机内网IP> --trusted-host <本机内网IP> --port 3001 --no-open
#   （--host 只收具体网卡地址，0.0.0.0 会被拒绝；本项目跨机走公网域名 + Nginx 反代（D177），不做 Tailscale）
# systemd 注意：服务账号可能没有 HOME，必须在 unit 里显式
#   Environment=DSH_HOME=/path/to/.dsh-whale（否则回退路径可能落在 / 下无权限）。
# 版本钉 0.3.0-rc.2（2026-12-16 由 0.3.0-rc.1 切换，pet-suite 已兼容，见归档卷 R24 追加）；
#   Node 基线 >= 26.13.1（0.3.0 的 engines：^24.22.3 || >=26.13.1）——服务器请装 Node 26 LTS。
#   升级 DSH 时同步 DEVELOPMENT.md §3 与本行。
# ============================================================
export DSH_HOME="${DSH_HOME:-$HOME/.dsh-whale}"
exec npx -y @deepseek-ai/dsh@0.3.0-rc.2 web --host 127.0.0.1 --port 3001 --no-open