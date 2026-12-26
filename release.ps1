# 打 Windows 安装包：编译 归仓.exe → 安装运行时依赖 → 用 Inno Setup 打出 dist\guicang-setup-版本号.exe。
# 版本号来自 Updater.cs 里的 Current。GitHub Actions 发布时也调用这个脚本。
# 用法：powershell -ExecutionPolicy Bypass -File .\release.ps1
# 发布到官网（签名 update.json）用 publish-site.ps1，不在这里做。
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

# 按 package-lock.json 安装机器人运行时依赖，再打进安装包。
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

Write-Host "已生成 $name（$([math]::Round($item.Length / 1MB, 1)) MB）"
Write-Host "SHA-256 $hash"
