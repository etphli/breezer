$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
if ((Get-Volume -DriveLetter B).FileSystemLabel -ne 'BreezerBuild') {
    throw 'Build drive identity changed'
}
$runner = 'B:\BreezerBuild\setup\unattended_build.py'
if (-not (Test-Path -LiteralPath $runner -PathType Leaf)) { throw 'Unattended runner missing' }
# Resolve WSL while errors still stop the script; a missing wsl.exe must not exit 0.
$wsl = (Get-Command -Name wsl.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
$global:LASTEXITCODE = $null
$ErrorActionPreference = 'Continue'
& $wsl -d BreezerBuild -u breezer --exec python3 /mnt/b/BreezerBuild/setup/unattended_build.py `
    --worker /mnt/b/BreezerBuild/setup/pc-browser-build.py `
    --worker-state /mnt/b/BreezerBuild/logs/pc-browser-build-state.json `
    --output /home/breezer/builds/breezer-1.2.0-pc/src/out/PCMacPerformance `
    >> 'B:\BreezerBuild\logs\pc-browser-build.log' 2>&1
# A launch failure leaves no exit code; report it as a failure.
if ($null -eq $LASTEXITCODE) { exit 1 }
exit $LASTEXITCODE
