@echo off
setlocal
title WordPunch Style Server
cd /d "%~dp0"

echo ================================================
echo   WordPunch - local style server
echo ================================================
echo.

python -c "import socket,sys; s=socket.socket(); r=s.connect_ex(('127.0.0.1',8799)); s.close(); sys.exit(0 if r==0 else 1)"
if %errorlevel%==0 goto already

start "" cmd /c "timeout /t 2 >nul & start http://127.0.0.1:8799"
python "server\wordpunch_server.py"
goto end

:already
echo Server already running on port 8799.
start "" http://127.0.0.1:8799
goto end

:end
echo.
echo Server stopped.
pause
