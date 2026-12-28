<#
.SYNOPSIS
  Package, verify, and deploy Partita Cloud Core to a remote Linux server with backup and health-check rollback.
.DESCRIPTION
  All connection parameters are passed via arguments or environment variables; no credentials or hosts are hardcoded.
.EXAMPLE
  .\scripts\deploy-cloud.ps1 -SshTarget "user@example-host" -SshPort 22 -RemoteDir "/opt/partita-cloud" -DryRun
#>
param(
  [Parameter(Mandatory = $true)] [string]$SshTarget,
  [int]$SshPort = 22,
  [string]$RemoteDir = "/opt/partita-cloud",
  [int]$HealthPort = 8791,
  [int]$MaxRssMb = 180,
  [switch]$DryRun,
  [switch]$SkipFullServerTypecheck
)

$ErrorActionPreference = "Stop"
$RepoRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
$StageDir = Join-Path $env:TEMP ("partita-cloud-stage-" + [guid]::NewGuid().ToString("N").Substring(0, 8))

Write-Host "[deploy-cloud] 1/4 校验服务器类型并打包云端入口..."
Push-Location $RepoRoot
try {
  if (-not $SkipFullServerTypecheck) {
    npm run typecheck:server
    if ($LASTEXITCODE -ne 0) { throw "typecheck:server 失败，已中止部署" }
  } else {
    npx tsx --test server/cloud/cloud.test.ts
    if ($LASTEXITCODE -ne 0) { throw "cloud.test.ts 失败，已中止部署" }
  }

  New-Item -ItemType Directory -Force -Path (Join-Path $StageDir "dist") | Out-Null
  npx esbuild server/cloud/index.ts `
    --bundle --platform=node --format=esm --target=node22 `
    --external:better-sqlite3 --external:ws `
    --outfile="$StageDir/dist/cloud-core.mjs"
  if ($LASTEXITCODE -ne 0) { throw "esbuild 打包云端核心失败" }

  $bundleText = Get-Content -Raw (Join-Path $StageDir "dist/cloud-core.mjs")
  foreach ($banned in @("@xenova/transformers", "sherpa-onnx", '"sharp"')) {
    if ($bundleText -match [regex]::Escape($banned)) {
      throw "安全拦截：云端核心产物意外包含重型依赖 $banned，已中止部署！"
    }
  }
  if ($bundleText -match '__require\d*\("') {
    throw "安全拦截：云端核心产物包含 CommonJS require 调用，请检查 server/cloud 导入链！"
  }
  Copy-Item (Join-Path $RepoRoot "server/cloud/run.sh") (Join-Path $StageDir "run.sh") -Force
  $bundleKb = [math]::Round((Get-Item (Join-Path $StageDir "dist/cloud-core.mjs")).Length / 1KB, 1)
  Write-Host "[deploy-cloud] 精简产物就绪：dist/cloud-core.mjs (${bundleKb} KB)"

  if ($DryRun) {
    Write-Host "[deploy-cloud] DryRun 完成，未触碰远端服务器。"
    return
  }

  Write-Host "[deploy-cloud] 2/4 远端备份当前版本并同步产物..."
  $stamp = Get-Date -Format "yyyyMMdd-HHmmss"
  ssh -p $SshPort $SshTarget "mkdir -p '$RemoteDir/dist' '$RemoteDir/backups'; if [ -f '$RemoteDir/dist/cloud-core.mjs' ]; then cp '$RemoteDir/dist/cloud-core.mjs' '$RemoteDir/backups/cloud-core.mjs.$stamp'; fi"
  scp -P $SshPort (Join-Path $StageDir "dist/cloud-core.mjs") "${SshTarget}:${RemoteDir}/dist/cloud-core.mjs.new"
  scp -P $SshPort (Join-Path $StageDir "run.sh") "${SshTarget}:${RemoteDir}/run.sh"

  Write-Host "[deploy-cloud] 3/4 原子切换并重启云端核心..."
  $restartCmd = @"
cd '$RemoteDir' && sed -i 's/\r$//' run.sh && chmod +x run.sh && mv dist/cloud-core.mjs.new dist/cloud-core.mjs &&
if [ -f cloud.pid ]; then kill `$(cat cloud.pid) 2>/dev/null || true; sleep 1; fi &&
./run.sh && sleep 2 &&
curl -fsS http://127.0.0.1:$HealthPort/healthz
"@
  $healthJson = ssh -o BatchMode=yes -p $SshPort $SshTarget $restartCmd
  Write-Host "[deploy-cloud] 4/4 健康检查返回：$healthJson"
  $h = $healthJson | ConvertFrom-Json
  if (-not $h.ok -or [double]$h.rssMb -gt $MaxRssMb) {
    Write-Warning "[deploy-cloud] 健康检查异常或 RSS 超限（$($h.rssMb) MB > $MaxRssMb MB），正在回滚..."
    ssh -o BatchMode=yes -p $SshPort $SshTarget "cd '$RemoteDir' && if [ -f 'backups/cloud-core.mjs.$stamp' ]; then cp 'backups/cloud-core.mjs.$stamp' dist/cloud-core.mjs && kill `$(cat cloud.pid) 2>/dev/null || true; sleep 1; ./run.sh; fi"
    throw "部署健康检查未通过，已回滚至 $stamp"
  }
  Write-Host "[deploy-cloud] 部署成功！RSS=$($h.rssMb) MB"
} finally {
  Pop-Location
  Remove-Item -Recurse -Force $StageDir -ErrorAction SilentlyContinue
}
