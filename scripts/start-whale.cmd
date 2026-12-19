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
rem LAN mode (2026-12-19): bind to this machine's LAN IP 192.168.1.166 so a
rem   second desktop pet on the same subnet can reach http://192.168.1.166:3001.
rem   Override with: set WHALE_HOST=<other LAN IP> before running this script.
rem   dsh web rejects wildcard 0.0.0.0: --host must be one concrete local IP.
rem   --trusted-host declares the authority accepted by /api browser-trust fence.
rem   Client side: set pet DSH base_url to http://<this IP>:3001 (default is loopback).
rem   Windows firewall must allow inbound TCP 3001; IP is DHCP, recheck after renew.
rem Version pinned to 0.3.0-rc.3 (switched from 0.3.0-rc.2 on 2026-12-17; pet-suite compatible,
rem   see ledger R24 addendum). Node baseline >= 26.13.1 (0.3.0 engines: ^24.22.3 || >=26.13.1).
rem   Sync DEVELOPMENT.md section 3 on upgrade.
rem NOTE: keep this file ASCII-only + CRLF; non-ASCII comments break cmd parsing.
rem ============================================================
if not defined DSH_HOME set "DSH_HOME=%USERPROFILE%\.dsh-whale"
if not defined WHALE_HOST set "WHALE_HOST=192.168.1.166"
echo [start-whale] DSH_HOME=%DSH_HOME%  HOST=%WHALE_HOST%  PORT=3001
npx -y @deepseek-ai/dsh@0.3.0-rc.3 web --host %WHALE_HOST% --trusted-host %WHALE_HOST% --port 3001 --no-open
endlocal
