@echo off
pushd "%~dp0..\output" || exit /b 1
powershell.exe -NoProfile -Command "$ErrorActionPreference='Stop'; $credential=Import-Clixml -LiteralPath (Join-Path (Get-Location) 'AJN-Pilot-Credential.xml'); $credential.GetNetworkCredential().Password | Set-Clipboard; Write-Output ('AJN password copied. Username: ' + $credential.UserName)"
set "AJN_COPY_CODE=%ERRORLEVEL%"
popd
if not "%AJN_COPY_CODE%"=="0" pause
exit /b %AJN_COPY_CODE%
