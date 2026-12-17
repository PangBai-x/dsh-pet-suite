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
rem Port 3001 = project default (D78) = pet default base_url/probe candidate
rem   (vendor pet/chat/models.py, pet/agent_link/dsh_state.py), zero-config.
rem   3080 = upstream dsh web native default; left to desktop client / other
rem   services (a listener there is NOT our instance - never reuse it).
rem For LAN/cross-machine use a concrete local IP and add --trusted-host:
rem   npx -y @deepseek-ai/dsh@0.3.0-rc.3 web --host 192.168.x.x --trusted-host 192.168.x.x --port 3001 --no-open
rem   (0.0.0.0 is rejected by dsh web; see docs/server-deployment-tutorial section 5)
rem Version pinned to 0.3.0-rc.3 (switched from 0.3.0-rc.2 on 2026-12-17; pet-suite compatible,
rem   see ledger R24 addendum). Node baseline >= 26.13.1 (0.3.0 engines: ^24.22.3 || >=26.13.1).
rem   Sync DEVELOPMENT.md section 3 on upgrade.
rem NOTE: keep this file ASCII-only + CRLF; non-ASCII comments break cmd parsing.
rem ============================================================
if not defined DSH_HOME set "DSH_HOME=%USERPROFILE%\.dsh-whale"
echo [start-whale] DSH_HOME=%DSH_HOME%
npx -y @deepseek-ai/dsh@0.3.0-rc.3 web --host 127.0.0.1 --port 3001 --no-open
endlocal
