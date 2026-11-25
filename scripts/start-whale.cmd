@echo off
rem ============================================================
rem 鲸鱼娘专用 DSH 宿主启动（Windows 开发机 / WinServer 同款）
rem DSH_HOME 双 home 隔离（设计稿 D14 / 2026-11-25）：
rem   数据根 = %USERPROFILE%\.dsh-whale（sessions / storages / 凭据 / pet-suite 全套）
rem   与 %USERPROFILE%\.dsh（DSH 桌面版个人数据）完全隔离，互不读写。
rem   若已显式设置 DSH_HOME（WinServer 自定义数据根），尊重外部值不覆盖。
rem profile 固定为 web（`dsh web` 的默认 profile，插件配置在
rem   <DSH_HOME>\profiles\web\cordis.patch.yml）。
rem 端口 3080 = dsh web 原生默认，也是桌宠 DshSettings 的默认 base_url 与探活候选之一
rem   （pet/chat/models.py: DEFAULT_DSH_BASE_URL；pet/agent_link/dsh_state.py: {3080,38080}），
rem   双方零配置即可互通。跨机/局域网部署时把下面这行改成具体内网 IP 并补 --trusted-host：
rem   npx -y @deepseek-ai/dsh@0.2.2-rc.5 web --host 192.168.x.x --trusted-host 192.168.x.x --port 3080 --no-open
rem   （--host 只收具体网卡地址，0.0.0.0 会被拒绝；详见 docs/服务器部署教程.md §5）
rem 版本钉 0.2.2-rc.5 = 项目实测基线；升级 DSH 时同步 DEVELOPMENT.md §3 与本行。
rem ============================================================
if not defined DSH_HOME set "DSH_HOME=%USERPROFILE%\.dsh-whale"
npx -y @deepseek-ai/dsh@0.2.2-rc.5 web --host 127.0.0.1 --port 3080 --no-open