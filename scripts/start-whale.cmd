@echo off
rem ============================================================
rem 鲸鱼娘专用 DSH 宿主启动（Windows 开发机 / WinServer 同款）
rem DSH_HOME 双 home 隔离（设计稿 D14 / 2026-11-25）：
rem   数据根 = %USERPROFILE%\.dsh-whale（sessions / storages / 凭据 / pet-suite 全套）
rem   与 %USERPROFILE%\.dsh（DSH 桌面版个人数据）完全隔离，互不读写。
rem profile 固定为 web（`dsh web` 的默认 profile，插件配置在
rem   %USERPROFILE%\.dsh-whale\profiles\web\cordis.patch.yml）。
rem ============================================================
set "DSH_HOME=%USERPROFILE%\.dsh-whale"
npx -y @deepseek-ai/dsh web --host 127.0.0.1 --port 8080 --no-open %*
