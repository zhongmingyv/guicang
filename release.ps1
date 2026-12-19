# 发布新版本：编译 归仓.exe → 打安装包 → 写 update.json，并复制到官网仓库的 guicang 目录。
# 用法：先把 Updater.cs 里的 Current 改成新版本号，然后
#   powershell -ExecutionPolicy Bypass -File .\release.ps1 -Notes "本次更新内容"
# 完成后到官网仓库提交并推送（GitHub Pages 发布后，已安装的归仓会在 24 小时内提示更新）。
param(
    [string]$Notes = '',
    [string]$Site = (Join-Path $PSScriptRoot '..\echoshorts_page\guicang'),
    [int]$Keep = 1
)
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

$version = [regex]::Match((Get-Content -Raw -Encoding UTF8 'Updater.cs'), 'const string Current = "(\d+\.\d+\.\d+)"').Groups[1].Value
if (-not $version) { throw '没能从 Updater.cs 读出版本号。' }

$iscc = @(
    (Join-Path $env:LOCALAPPDATA 'Programs\Inno Setup 6\ISCC.exe'),
    (Join-Path ${env:ProgramFiles(x86)} 'Inno Setup 6\ISCC.exe'),
    (Join-Path $env:ProgramFiles 'Inno Setup 6\ISCC.exe')
) | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
if (-not $iscc) { throw '没有找到 Inno Setup 6，请先安装：winget install JRSoftware.InnoSetup' }

$node = (Get-Command node.exe -ErrorAction Stop).Source
$nodeVersion = (& $node --version).TrimStart('v')
if ([version]$nodeVersion -lt [version]'22.13.0') { throw "需要 Node 22.13 或更高版本来打包（当前 $nodeVersion）。" }

& (Join-Path $PSScriptRoot 'build.ps1')

# 运行时依赖（ClawBot 的二维码和语音解码）按 package-lock.json 装好，再打进安装包。
Push-Location $PSScriptRoot
try {
  & npm.cmd ci --omit=dev --no-audit --no-fund
  if ($LASTEXITCODE -ne 0) { throw 'npm ci 失败，无法准备运行时依赖。' }
} finally { Pop-Location }

$dist = Join-Path $PSScriptRoot 'dist'
New-Item -ItemType Directory -Force $dist | Out-Null
& $iscc /Q "/DAppVersion=$version" "/DNodeDir=$(Split-Path $node)" "/DOutputDir=$dist" 'installer.iss'
if ($LASTEXITCODE -ne 0) { throw '安装包编译失败。' }

$name = "guicang-setup-$version.exe"
$setup = Join-Path $dist $name
$item = Get-Item $setup
if ($item.Length -gt 95MB) { throw "安装包 $([math]::Round($item.Length / 1MB)) MB，超过 GitHub 单文件 100 MB 的限制。" }
$hash = (Get-FileHash $setup -Algorithm SHA256).Hash.ToLowerInvariant()

New-Item -ItemType Directory -Force $Site | Out-Null
# 只保留最近 $Keep 个旧安装包，避免官网仓库越来越大。
Get-ChildItem $Site -Filter 'guicang-setup-*.exe' | Where-Object Name -ne $name |
    Sort-Object LastWriteTime -Descending | Select-Object -Skip $Keep | Remove-Item -Force
Copy-Item $setup (Join-Path $Site $name) -Force
# 固定名称的最新版，供官网“下载”按钮使用。
Copy-Item $setup (Join-Path $Site 'guicang-setup.exe') -Force

$manifest = [ordered]@{
    version = $version
    url = "https://echoshorts.win/guicang/$name"
    sha256 = $hash
    size = $item.Length
    notes = $Notes
    published = (Get-Date).ToString('yyyy-MM-dd')
}
$json = $manifest | ConvertTo-Json
[IO.File]::WriteAllText((Join-Path $Site 'update.json'), $json, (New-Object Text.UTF8Encoding $false))

Write-Host "已生成 $name（$([math]::Round($item.Length / 1MB, 1)) MB）"
Write-Host "SHA-256 $hash"
Write-Host "已写入 $Site，请到官网仓库提交并推送。"
