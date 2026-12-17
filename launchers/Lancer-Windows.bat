@echo off
cd /d "%~dp0"
node serve.mjs
if errorlevel 1 (
  echo.
  echo Node.js est requis : https://nodejs.org
  pause
)
