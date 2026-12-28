<#
.SYNOPSIS
  Partita — Qwen3-TTS 0.6B 本机音色克隆环境检测与引导脚本
  检测 Python / CUDA / 显存 / 端口 8880 / Ollama 占用，并在显存偏紧时提供一键暂卸 Ollama 建议。
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File server\scripts\setup_qwen3_tts.ps1
  powershell -ExecutionPolicy Bypass -File server\scripts\setup_qwen3_tts.ps1 -UnloadOllama
#>
param(
  [int]$Port = 8880,
  [string]$Model = "Qwen/Qwen3-TTS-12Hz-0.6B-Base",
  [switch]$UnloadOllama
)

$ErrorActionPreference = "SilentlyContinue"

Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host "  Partita · Qwen3-TTS 0.6B 本机克隆语音环境预检" -ForegroundColor Cyan
Write-Host "==========================================================" -ForegroundColor Cyan

# 1. GPU & VRAM check
$gpuLine = nvidia-smi --query-gpu=name,memory.total,memory.free --format=csv,noheader,nounits 2>$null | Select-Object -First 1
if ($gpuLine) {
  $parts = $gpuLine -split ","
  $gpuName = $parts[0].Trim()
  $totalMb = [int]$parts[1].Trim()
  $freeMb = [int]$parts[2].Trim()
  Write-Host "[GPU] $gpuName | 总显存: $([math]::Round($totalMb/1024,1)) GB | 当前空闲: $([math]::Round($freeMb/1024,1)) GB" -ForegroundColor Green
  if ($freeMb -lt 3200) {
    Write-Host "[提示] 当前空闲显存偏紧（Qwen3-TTS 0.6B 约需 2.5~4 GB）。建议先暂停游戏或暂卸 Ollama。" -ForegroundColor Yellow
  }
} else {
  Write-Host "[GPU] 未检测到 NVIDIA CUDA 显卡；可改用纯 CPU 0 显存 MeloTTS，无需额外起服务。" -ForegroundColor Yellow
}

# 2. Ollama resident model check
try {
  $ps = Invoke-RestMethod -Uri "http://127.0.0.1:11434/api/ps" -TimeoutSec 2
  if ($ps.models -and $ps.models.Count -gt 0) {
    $names = ($ps.models | ForEach-Object { $_.name }) -join ", "
    Write-Host "[Ollama] 当前常驻显存模型：$names" -ForegroundColor Yellow
    if ($UnloadOllama) {
      foreach ($m in $ps.models) {
        $body = @{ model = $m.name; keep_alive = 0 } | ConvertTo-Json -Compress
        Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:11434/api/generate" -ContentType "application/json" -Body $body -TimeoutSec 5 | Out-Null
        Write-Host "[Ollama] 已暂卸 $($m.name) 以腾出显存" -ForegroundColor Green
      }
    } else {
      Write-Host "         如需先腾出显存，可加参数 -UnloadOllama 运行本脚本。" -ForegroundColor DarkGray
    }
  } else {
    Write-Host "[Ollama] 当前未占用显存" -ForegroundColor Green
  }
} catch {
  Write-Host "[Ollama] 未运行（零显存占用）" -ForegroundColor Green
}

# 3. Port check
$listening = Get-NetTCPConnection -LocalPort $Port -State Listen 2>$null
if ($listening) {
  Write-Host "[端口] 127.0.0.1:$Port 已在监听，可直接去控制台「语音与音色」点「探活检测」并试听！" -ForegroundColor Green
  exit 0
}

# 4. Python / uv check
$py = (Get-Command python 2>$null).Source
$uv = (Get-Command uv 2>$null).Source
Write-Host "[Python] $(if ($py) { $py } else { '未找到' })"
Write-Host "[uv]     $(if ($uv) { $uv } else { '未找到（可用 pip 替代）' })"

Write-Host ""
Write-Host "下一步启动参考（任意 OpenAI 协议兼容 /v1/audio/speech 服务均可）：" -ForegroundColor Cyan
Write-Host "  1) 安装（建议独立虚拟环境）：" -ForegroundColor White
Write-Host "       pip install -U qwen-tts fastapi uvicorn soundfile" -ForegroundColor Gray
Write-Host "  2) 控制台配置：" -ForegroundColor White
Write-Host "       引擎选「本机离线」→ 勾选「优先走本机 Qwen3-TTS」" -ForegroundColor Gray
Write-Host "       服务地址：http://127.0.0.1:$Port  |  模型名：$Model" -ForegroundColor Gray
Write-Host "  3) 不用时直接关掉该终端即可释放全部显存，桌宠自动无缝退回 0 显存 CPU MeloTTS。" -ForegroundColor White
