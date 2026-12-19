@echo off
setlocal
pushd "%~dp0" || exit /b 1

for %%T in (node.exe npm.cmd go.exe) do (
    where %%T >nul 2>&1 || (
        echo Missing %%T. Install Node.js 24 with npm and Go 1.25.1 or newer.
        goto failed
    )
)

if not exist "node_modules\electron\dist\electron.exe" goto install
if not exist "node_modules\.bin\vite.cmd" goto install
goto run

:install
echo Installing project dependencies...
call npm.cmd ci || goto failed

:run
if /i "%~1"=="--check" (
    call npm.cmd run build || goto failed
) else (
    call npm.cmd start || goto failed
)
popd
exit /b 0

:failed
popd
echo Wraeclast Lens failed. See the error above.
if /i not "%~1"=="--check" pause
exit /b 1
