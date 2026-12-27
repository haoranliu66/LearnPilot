[CmdletBinding()]
param([switch]$Desktop, [switch]$Rebuild, [switch]$BuildOnly, [switch]$StudentLayout)

$ErrorActionPreference = 'Stop'
$initialPath = $env:Path
$initialNode = $env:LEARNPILOT_NODE
Push-Location -LiteralPath $PSScriptRoot
try {
    $env:Path = [Environment]::ExpandEnvironmentVariables(
        [Environment]::GetEnvironmentVariable('Path','Machine') + ';' +
        [Environment]::GetEnvironmentVariable('Path','User') + ';' + $initialPath
    )
    $env:LEARNPILOT_NODE = (Get-Command node.exe).Source
    if ($Rebuild -or $BuildOnly -or !(Test-Path -LiteralPath '.\services\learning-go\learning-go.exe')) {
        go -C services/learning-go build -o learning-go.exe .
        if ($LASTEXITCODE) { throw 'Go build failed' }
    }
    if ($Rebuild -or $BuildOnly -or !(Test-Path -LiteralPath '.\services\compute-rs\target\debug\compute-rs.exe')) {
        cargo build --manifest-path services/compute-rs/Cargo.toml --locked
        if ($LASTEXITCODE) { throw 'Rust build failed' }
    }
    if ($BuildOnly) { return }
    if (!(Test-Path -LiteralPath '.\.venv\Scripts\python.exe') -or !(Test-Path -LiteralPath '.\web\node_modules\next')) {
        throw 'Missing Python or Next dependencies. See LEARNPILOT.md'
    }
    $launcherArgs = @((Join-Path $PSScriptRoot 'scripts\learnpilot.mjs'))
    if ($StudentLayout) { $launcherArgs += '--student-layout' }
    if ($Desktop) {
        $electron = & $env:LEARNPILOT_NODE -p "require('./apps/desktop/node_modules/electron')"
        if ($LASTEXITCODE) { throw 'Electron is unavailable' }
        & $electron @launcherArgs | Out-Host
    } else {
        & $env:LEARNPILOT_NODE @launcherArgs
    }
    if ($LASTEXITCODE) { throw "LearnPilot exited with code $LASTEXITCODE" }
} finally {
    $env:Path = $initialPath
    $env:LEARNPILOT_NODE = $initialNode
    Pop-Location
}
