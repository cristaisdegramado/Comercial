@echo off
cd /d "%~dp0"
if not exist node_modules (
  echo Instalando dependencias...
  call npm install
)
if not exist .env copy .env.example .env >nul
echo Abrindo http://localhost:3000
start "" http://localhost:3000
node server.js
pause
