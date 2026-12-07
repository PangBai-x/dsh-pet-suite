@echo off
rem 鲸鱼娘 HTTPS 证书续期（Windows Server，供任务计划程序调用）
rem 用法: renew-cert.cmd <MagicDNS域名>
rem 任务计划操作示例:
rem   程序: C:\whale\scripts\https\renew-cert.cmd
rem   参数: whale-server.my-tailnet.ts.net
rem   触发器: 每 30 天
setlocal
set "DOMAIN=%~1"
set "CERT_DIR=C:\nginx\certs"
set "NGINX_EXE=C:\nginx\nginx.exe"

if "%DOMAIN%"=="" (
    echo 用法: %~nx0 ^<MagicDNS域名^>
    exit /b 2
)
where tailscale >nul 2>&1
if errorlevel 1 (
    echo 错误: tailscale 不在 PATH，无法续期证书
    exit /b 3
)
if not exist "%CERT_DIR%" (
    echo 错误: 证书目录不存在: %CERT_DIR%
    exit /b 4
)

pushd "%CERT_DIR%" || exit /b 4
tailscale cert "%DOMAIN%"
set "RC=%ERRORLEVEL%"
popd
if not "%RC%"=="0" exit /b %RC%

if exist "%NGINX_EXE%" (
    "%NGINX_EXE%" -t && "%NGINX_EXE%" -s reload
    echo 证书已续期并 reload: %DOMAIN%
) else (
    echo 警告: 找不到 %NGINX_EXE%，跳过 reload（需手动 reload）
)
endlocal
