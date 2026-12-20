$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$PluginRoot = Join-Path $env:USERPROFILE ".gemini\config\plugins\ai-reader"

Write-Host "==> Building single-file frontend..."
Push-Location (Join-Path $RepoRoot "web")
try {
    npm run build
} finally {
    Pop-Location
}

Write-Host "==> Syncing server, themes, and dist to $PluginRoot ..."
New-Item -ItemType Directory -Force -Path (Join-Path $PluginRoot "server") | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $PluginRoot "dist") | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $PluginRoot "themes") | Out-Null

Copy-Item -Force (Join-Path $RepoRoot "server\*.py") (Join-Path $PluginRoot "server\")
Copy-Item -Force (Join-Path $RepoRoot "dist\app.html") (Join-Path $PluginRoot "dist\app.html")
if (Test-Path (Join-Path $RepoRoot "themes\*.json")) {
    Copy-Item -Force (Join-Path $RepoRoot "themes\*.json") (Join-Path $PluginRoot "themes\")
}

if ($env:ANTIGRAVITY_LS_ADDRESS -and $env:ANTIGRAVITY_CSRF_TOKEN) {
    Write-Host "==> Refreshing Antigravity MCP server ai-reader_ai-reader ..."
    $headers = @{
        "Content-Type" = "application/json"
        "x-codeium-csrf-token" = $env:ANTIGRAVITY_CSRF_TOKEN
    }
    try {
        Invoke-RestMethod -Uri "http://$($env:ANTIGRAVITY_LS_ADDRESS)/exa.language_server_pb.LanguageServerService/RefreshMcpServers" `
            -Method Post -Headers $headers -Body '{"serverName":"ai-reader_ai-reader"}' | Out-Null
        Write-Host "==> MCP server refreshed!"
    } catch {
        Write-Warning "RefreshMcpServers returned: $_"
    }
}

Write-Host "==> Done!"
