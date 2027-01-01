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
rem Port 3001 = project default (D78) = the desktop pet's default DSH base_url and
rem   probe candidate (dsh-pet-desktop-cpp), zero-config on both sides.
rem   3080 = upstream dsh web native default; left to desktop client / other
rem   services (a listener there is NOT our instance - never reuse it).
rem LAN mode (2026-12-19; reworked 2026-12-21): bind to this machine's LAN IPv4
rem   address so a second desktop pet on the same subnet can reach
rem   http://<LAN IP>:3001. The address is auto-detected on every run: the IPv4
rem   address of the interface that owns the default route. It used to be
rem   hardcoded (192.168.1.166); DHCP renewed it and dsh web failed with
rem   "listen EADDRNOTAVAIL: address not available 192.168.1.166:3001".
rem   Override with: set WHALE_HOST=<other LAN IP> before running this script.
rem   An explicit WHALE_HOST is checked against this machine's addresses first,
rem   so a stale address fails with a readable message instead of EADDRNOTAVAIL.
rem   dsh web rejects wildcard 0.0.0.0: --host must be one concrete local IP.
rem   --trusted-host declares the authority accepted by /api browser-trust fence.
rem   Client side: set pet DSH base_url to http://<this IP>:3001 (default is loopback).
rem   DHCP can change the address again: a pet on another machine must follow
rem   (or reserve this machine's address in the router).
rem   Windows firewall must allow inbound TCP 3001.
rem Diagnostics only (no host started):  start-whale.cmd --check
rem   prints the address that would be used and verifies it; exit code 1 on error.
rem Version pinned to 0.4.0-rc.2 (switched from 0.4.0-rc.1 on 2027-01-02; plugin code unchanged:
rem   every host package the plugin calls on the server side is byte-identical apart from its version string,
rem   see DEVELOPMENT.md section 9 rows 76-77). Node baseline >= 26.13.1 (DSH engines: ^24.22.3 || >=26.13.1).
rem   Sync DEVELOPMENT.md section 3 on upgrade.
rem NOTE: keep this file ASCII-only + CRLF; non-ASCII comments break cmd parsing.
rem ============================================================
if not defined DSH_HOME set "DSH_HOME=%USERPROFILE%\.dsh-whale"
if defined WHALE_HOST goto host_verify
for /f "usebackq delims=" %%i in (`powershell -NoProfile -Command "$r = Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue | Sort-Object RouteMetric, InterfaceMetric | Select-Object -First 1; if ($r) { (Get-NetIPAddress -InterfaceIndex $r.InterfaceIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue | Select-Object -First 1).IPAddress }"`) do set "WHALE_HOST=%%i"
if defined WHALE_HOST goto host_autodetected
echo [start-whale] WARNING: no LAN IPv4 address with a default route was found.
echo [start-whale]          Falling back to loopback 127.0.0.1 - only a pet on this PC can connect.
set "WHALE_HOST=127.0.0.1"
goto host_verified
:host_autodetected
echo [start-whale] LAN host auto-detected: %WHALE_HOST%  (override: set WHALE_HOST=^<other LAN IP^>)
goto host_verified
:host_verify
powershell -NoProfile -Command "$ip = $env:WHALE_HOST; if (-not (Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object { $_.IPAddress -eq $ip })) { exit 1 }"
if not errorlevel 1 goto host_verified
echo [start-whale] ERROR: WHALE_HOST=%WHALE_HOST% is not an address of this machine.
echo [start-whale]        IPv4 addresses of this machine right now:
powershell -NoProfile -Command "Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' } | ForEach-Object { '                  ' + $_.IPAddress + '  ' + $_.InterfaceAlias }"
echo [start-whale]        Unset WHALE_HOST to auto-detect, or set it to one of the addresses above.
echo [start-whale]        dsh web was NOT started. This window closes in 15 seconds.
rem (ping is used as the delay because timeout.exe quits when stdin is redirected)
endlocal
%SystemRoot%\System32\ping.exe -n 16 127.0.0.1 >nul
exit /b 1
:host_verified
if /i "%~1"=="--check" goto host_check_only
echo [start-whale] DSH_HOME=%DSH_HOME%  HOST=%WHALE_HOST%  PORT=3001
npx -y @deepseek-ai/dsh@0.4.0-rc.2 web --host %WHALE_HOST% --trusted-host %WHALE_HOST% --port 3001 --no-open
endlocal
goto :eof
:host_check_only
echo [start-whale] check OK: dsh web would bind %WHALE_HOST%:3001  (DSH_HOME=%DSH_HOME%)
endlocal
exit /b 0
