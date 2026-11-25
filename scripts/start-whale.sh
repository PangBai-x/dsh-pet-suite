#!/usr/bin/env sh
# ============================================================
# 鲸鱼娘专用 DSH 宿主启动（Linux 服务器；systemd ExecStart 同款）
# DSH_HOME 双 home 隔离（设计稿 D14 / 2026-11-25）：
#   数据根 = ~/.dsh-whale（sessions / storages / 凭据 / pet-suite 全套）
#   与 ~/.dsh（如机器上另有 DSH 桌面版/个人数据）完全隔离。
# profile 固定为 web（`dsh web` 默认 profile；插件配置在
#   ~/.dsh-whale/profiles/web/cordis.patch.yml）。
# 参数透传，服务器常驻示例（见 docs/服务器部署教程.md §5.2）：
#   ./scripts/start-whale.sh --host 0.0.0.0 --port 8080 --no-open
# 前台运行仅用于调试；生产用 systemd 包一层（Restart=always）。
# ============================================================
export DSH_HOME="${DSH_HOME:-$HOME/.dsh-whale}"
exec npx -y @deepseek-ai/dsh web "$@"
