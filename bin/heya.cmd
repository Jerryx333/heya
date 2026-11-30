@echo off
setlocal DisableDelayedExpansion
set "heya_boot_node=node.exe"
if exist "%~dp0..\src\platform\legacy-node.cmd" call "%~dp0..\src\platform\legacy-node.cmd"
if defined HEYA_NODE set "heya_boot_node=%HEYA_NODE%"
set "NODE_COMPILE_CACHE="
"%heya_boot_node%" "%~dp0heya-bootstrap.mjs" %*
exit /b %ERRORLEVEL%
