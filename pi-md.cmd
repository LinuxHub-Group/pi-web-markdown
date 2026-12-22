@echo off
setlocal
node "%~dp0server.mjs" %*
if errorlevel 1 pause
