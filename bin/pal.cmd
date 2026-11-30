@echo off
setlocal DisableDelayedExpansion
if not defined PAL_NODE set "PAL_NODE=node.exe"
set "NODE_COMPILE_CACHE="
"%PAL_NODE%" "%~dp0pal-bootstrap.mjs" %*
exit /b %ERRORLEVEL%
