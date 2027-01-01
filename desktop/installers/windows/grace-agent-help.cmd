@echo off
title Grace Agent
echo Grace Agent
echo ===========
echo.
"%~dp0grace-agent.exe" --help
echo.
echo Quick start:
echo   1. In the Grace web UI open Devices -^> Pair and copy the code.
echo   2. Pair this PC:
echo        grace-agent pair --server http://SERVER:8790 --code ABCD-EFGH --name "My PC"
echo   3. Start streaming:
echo        grace-agent run
echo.
echo Screen capture and input work from an elevated or normal console; keep this
echo agent running while you connect to this PC.
echo.
pause
