@echo off
title NOVA Fluid Reveal Launcher
echo Starting server...
start /b node server.js
echo Waiting for server to initialize...
timeout /t 1 /nobreak > nul
echo Opening browser...
start http://localhost:3000/
echo.
echo Server is running in this window. Close this window to stop the server.
echo.
cmd /k
