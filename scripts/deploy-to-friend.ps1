# Deploy runtimes/vscode-bot (+ shared code-generator) to a friend Linux PC over one SSH connection.
# Usage:
#   .\scripts\deploy-to-friend.ps1 -FriendHost joel@friend-hostname
#   .\scripts\deploy-to-friend.ps1 -FriendHost joel@192.168.1.20 -Token "my-secret" -RepoRoot "/home/joel/Applications"
#   .\scripts\deploy-to-friend.ps1 -FriendHost joel@192.168.1.20 -BaseUrl "https://api.anthropic.com/v1" -Model "claude-opus-5-5"

param(
  [Parameter(Mandatory = $true)]
  [string]$FriendHost,

  [string]$Token = "change-this-to-a-strong-secret",

  [string]$RepoRoot = "/home/joel/Applications",

  # Optional LLM provider. Leave empty to keep what the friend PC already has.
  # Anthropic example: -BaseUrl "https://api.anthropic.com/v1" -Model "claude-opus-5-5"
  [string]$BaseUrl = "",

  [string]$Model = ""
)

# These values are placed inside one single-quoted remote shell string.
foreach ($value in @($FriendHost, $Token, $RepoRoot, $BaseUrl, $Model)) {
  if ($value -match "['`"`r`n]") { throw "Parameters must not contain quotes or line breaks: $value" }
}

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$ext = Join-Path $root "runtimes\vscode-bot"
$codegen = Join-Path $root "packages\code-generator"
$installScript = Join-Path $PSScriptRoot "install-friend-extension.sh"

foreach ($file in @("package.json", "extension.js", "human-input.js", "toolchains.js", "typing-rhythm.js", "typing-plan.js")) {
  if (-not (Test-Path (Join-Path $ext $file))) {
    throw "runtimes/vscode-bot/$file not found"
  }
}
foreach ($file in @("package.json", "index.js", "prompts.js", "json-plan.js", "llm-client.js", "plan.js")) {
  if (-not (Test-Path (Join-Path $codegen $file))) {
    throw "packages/code-generator/$file not found"
  }
}
if (-not (Test-Path $installScript)) { throw "scripts/install-friend-extension.sh not found" }

# Stage a self-contained extension tree (vscode-bot + vendored code-generator).
$stage = Join-Path ([System.IO.Path]::GetTempPath()) ("remote-typist-stage-" + [guid]::NewGuid().ToString("n"))
$bundle = Join-Path ([System.IO.Path]::GetTempPath()) "remote-typist-deploy.tar"
New-Item -ItemType Directory -Force -Path $stage | Out-Null
try {
  Copy-Item (Join-Path $ext "package.json") $stage
  Copy-Item (Join-Path $ext "extension.js") $stage
  Copy-Item (Join-Path $ext "human-input.js") $stage
  Copy-Item (Join-Path $ext "toolchains.js") $stage
  Copy-Item (Join-Path $ext "typing-rhythm.js") $stage
  Copy-Item (Join-Path $ext "typing-plan.js") $stage
  $vendor = Join-Path $stage "vendor\code-generator"
  New-Item -ItemType Directory -Force -Path $vendor | Out-Null
  foreach ($file in @("package.json", "index.js", "prompts.js", "json-plan.js", "llm-client.js", "plan.js")) {
    Copy-Item (Join-Path $codegen $file) $vendor
  }
  Copy-Item $installScript (Join-Path $stage "install-friend-extension.sh")

  $remote = "set -euo pipefail; mkdir -p ~/remote-typist-ext ~/remote-typist-scripts; tar -xf - -C ~/remote-typist-ext; mv -f ~/remote-typist-ext/install-friend-extension.sh ~/remote-typist-scripts/install-friend-extension.sh; chmod +x ~/remote-typist-scripts/install-friend-extension.sh; REMOTE_TYPIST_TOKEN='$Token' REMOTE_TYPIST_REPO_ROOT='$RepoRoot' REMOTE_TYPIST_BASE_URL='$BaseUrl' REMOTE_TYPIST_MODEL='$Model' bash ~/remote-typist-scripts/install-friend-extension.sh ~/remote-typist-ext"
  Write-Host "Connecting once to ${FriendHost} to copy and install ..."
  if (Test-Path $bundle) { Remove-Item -Force $bundle }
  & tar -cf $bundle -C $stage .
  if ($LASTEXITCODE -ne 0) { throw "tar failed ($LASTEXITCODE)" }
  $remoteForCmd = $remote.Replace("%", "%%")
  cmd.exe /c "ssh `"$FriendHost`" `"$remoteForCmd`" < `"$bundle`""
  if ($LASTEXITCODE -ne 0) { throw "Deploy failed (ssh exit $LASTEXITCODE)" }
} finally {
  if (Test-Path $bundle) { Remove-Item -Force $bundle }
  if (Test-Path $stage) { Remove-Item -Recurse -Force $stage }
}

Write-Host ""
Write-Host "Deploy finished."
Write-Host "On YOUR PC open the tunnel:"
Write-Host "  ssh -L 8787:127.0.0.1:8787 $FriendHost"
Write-Host "Then:"
Write-Host "  npm run ui"
Write-Host "  or: npm run desktop"
Write-Host "Use the same Bearer token: $Token"
