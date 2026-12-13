@echo off
rem One command to run CreatorFlow locally. Usage: dev start | stop | restart | status | logs [web] | prod | build
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\dev.ps1" %*
