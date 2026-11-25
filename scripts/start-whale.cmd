@echo off
setlocal
rem ============================================================
rem Whale Girl dedicated DSH host launcher (Windows dev box / WinServer).
rem DSH_HOME dual-home isolation (design D14 / 2026-11-25):
rem   data root = %USERPROFILE%\.dsh-whale (sessions/storages/credentials/pet-suite)
rem   fully isolated from %USERPROFILE%\.dsh (personal DSH desktop data).
rem   If DSH_HOME is already set explicitly (WinServer custom root), keep it.
rem Profile is always web (the default profile of dsh web); plugin config:
rem   <DSH_HOME>\profiles\web\cordis.patch.yml
rem Port 3080 = dsh web native default = pet default base_url/probe candidate
rem   (vendor pet/chat/models.py, pet/agent_link/dsh_state.py), zero-config.
rem For LAN/cross-machine use a concrete local IP and add --trusted-host:
rem   npx -y @deepseek-ai/dsh@0.2.2-rc.5 web --host 192.168.x.x --trusted-host 192.168.x.x --port 3080 --no-open
rem   (0.0.0.0 is rejected by dsh web; see docs/服务器部署教程.md section 5)
rem Version pinned to 0.2.2-rc.5 = project baseline; sync DEVELOPMENT.md section 3 on upgrade.
rem NOTE: keep this file ASCII-only + CRLF; non-ASCII comments break cmd parsing.
rem ============================================================
if not defined DSH_HOME set "DSH_HOME=%USERPROFILE%\.dsh-whale"
echo [start-whale] DSH_HOME=%DSH_HOME%
npx -y @deepseek-ai/dsh@0.2.2-rc.5 web --host 127.0.0.1 --port 3080 --no-open
endlocal
