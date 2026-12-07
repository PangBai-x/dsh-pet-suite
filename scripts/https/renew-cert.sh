#!/usr/bin/env sh
# 鲸鱼娘 HTTPS 证书续期（Linux）
# tailscale cert 每次执行会检查并续期；本脚本供 cron 每 30 天调用，续期后 reload Nginx。
# 用法：renew-cert.sh <MagicDNS域名> [证书目录] [nginx可执行文件]
#   ./renew-cert.sh whale-server.my-tailnet.ts.net /etc/nginx/certs nginx
set -eu

DOMAIN="${1:-}"
CERT_DIR="${2:-/etc/nginx/certs}"
NGINX_BIN="${3:-nginx}"

if [ -z "$DOMAIN" ]; then
    echo "用法: $0 <MagicDNS域名> [证书目录] [nginx可执行文件]" >&2
    exit 2
fi
if ! command -v tailscale >/dev/null 2>&1; then
    echo "错误: tailscale 不在 PATH，无法续期证书" >&2
    exit 3
fi
if [ ! -d "$CERT_DIR" ]; then
    echo "错误: 证书目录不存在: $CERT_DIR" >&2
    exit 4
fi

cd "$CERT_DIR"
tailscale cert "$DOMAIN"

if ! command -v "$NGINX_BIN" >/dev/null 2>&1; then
    echo "警告: $NGINX_BIN 不在 PATH，跳过 reload（需手动 nginx -s reload）" >&2
    exit 0
fi
"$NGINX_BIN" -t && "$NGINX_BIN" -s reload
echo "证书已续期并 reload: $DOMAIN"
