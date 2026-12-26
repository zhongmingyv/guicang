# 发布到官网：从 GitHub Release 下载 Actions 打好的安装包，核对 SHA256SUMS，写 update.json（Windows）和
# update-mac.json（Mac），用本机私钥签名（生成 .sig），然后提交并推送官网仓库。
# 签名私钥只在这台电脑上（见 tools/sign-update.mjs），所以这一步不放在 GitHub Actions 里做。
#
# 用法：先推送版本标签，等 Actions 的「发布」跑完，再运行
#   powershell -ExecutionPolicy Bypass -File .\publish-site.ps1            （发布最新的 Release）
#   powershell -ExecutionPolicy Bypass -File .\publish-site.ps1 -Tag v1.0.7 -NoPush   （指定版本，只提交不推送）
param(
    [string]$Tag = '',
    [string]$Site = (Join-Path $PSScriptRoot '..\echoshorts_page\guicang'),
    [int]$Keep = 1,
    [switch]$NoPush
)
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$repo = 'zhongmingyv/guicang'
$base = 'https://echoshorts.win/guicang/'

foreach ($tool in 'gh', 'git', 'node') {
    if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { throw "缺少 $tool，请先安装。" }
}
& node tools/sign-update.mjs public | Out-Null
if ($LASTEXITCODE -ne 0) { throw '找不到签名私钥（默认在 %USERPROFILE%\.guicang\update-signing-key.pem），请把备份放回原处。' }
if (-not (Test-Path (Join-Path $Site '..\.git'))) { throw "官网仓库不在 $Site 的上一级目录。" }

if (-not $Tag) {
    $Tag = (& gh release view --repo $repo --json tagName --jq .tagName)
    if ($LASTEXITCODE -ne 0 -or -not $Tag) { throw '没有找到 GitHub Release。' }
}
$version = $Tag.TrimStart('v')
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw "标签 $Tag 不是版本号。" }

# 更新内容取标签说明（git tag -a v1.2.3 -m "更新内容"）。本地没有这个标签时从 GitHub 取。
if (-not (& git tag -l $Tag)) { & git fetch --quiet github "refs/tags/${Tag}:refs/tags/${Tag}" }
$notes = ((& git tag -l --format='%(contents)' $Tag) -join "`n")
$notes = ($notes -split '-----BEGIN')[0].Trim()
if ($notes -eq "归仓 $version") { $notes = '' }

$work = Join-Path ([IO.Path]::GetTempPath()) ('guicang-publish-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory $work | Out-Null
try {
    & gh release download $Tag --repo $repo --dir $work --pattern 'guicang-setup-*.exe' --pattern 'guicang-mac-*.dmg' --pattern 'SHA256SUMS'
    if ($LASTEXITCODE -ne 0) { throw "下载 $Tag 的安装包失败。" }
    $sums = @{}
    foreach ($line in Get-Content (Join-Path $work 'SHA256SUMS')) {
        if ($line -match '^([0-9a-f]{64})\s+\*?(\S+)$') { $sums[$Matches[2]] = $Matches[1] }
    }
    function Get-Package([string]$name) {
        $file = Join-Path $work $name
        if (-not (Test-Path $file)) { throw "Release $Tag 里没有 $name。" }
        $hash = (Get-FileHash $file -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($sums[$name] -ne $hash) { throw "$name 和 SHA256SUMS 不符，不发布。" }
        return @{ Name = $name; File = $file; Hash = $hash; Size = (Get-Item $file).Length }
    }
    $exe = Get-Package "guicang-setup-$version.exe"
    $dmg = Get-Package "guicang-mac-$version.dmg"

    New-Item -ItemType Directory -Force $Site | Out-Null
    # 只保留最近 $Keep 个旧安装包，避免官网仓库越来越大。
    foreach ($pattern in 'guicang-setup-*.exe', 'guicang-mac-*.dmg') {
        Get-ChildItem $Site -Filter $pattern | Where-Object { $_.Name -notin @($exe.Name, $dmg.Name) -and $_.Name -notmatch '^guicang-(setup|mac)\.' } |
            Sort-Object LastWriteTime -Descending | Select-Object -Skip $Keep | Remove-Item -Force
    }
    Copy-Item $exe.File (Join-Path $Site $exe.Name) -Force
    Copy-Item $exe.File (Join-Path $Site 'guicang-setup.exe') -Force   # 官网「下载」按钮用的固定名称
    # GitHub Pages 单个文件不能超过 100 MB：DMG 太大时让 Mac 版从 GitHub Release 下载。
    if ($dmg.Size -le 95MB) {
        Copy-Item $dmg.File (Join-Path $Site $dmg.Name) -Force
        Copy-Item $dmg.File (Join-Path $Site 'guicang-mac.dmg') -Force
        $dmgUrl = $base + $dmg.Name
    } else {
        $dmgUrl = "https://github.com/$repo/releases/download/$Tag/$($dmg.Name)"
        Write-Host "DMG $([math]::Round($dmg.Size / 1MB)) MB，超过 95 MB，Mac 版从 GitHub Release 下载。"
    }

    $published = (Get-Date).ToString('yyyy-MM-dd')
    $utf8 = New-Object Text.UTF8Encoding $false
    $manifests = [ordered]@{
        'update.json' = [ordered]@{ version = $version; url = $base + $exe.Name; sha256 = $exe.Hash; size = $exe.Size; notes = $notes; published = $published }
        'update-mac.json' = [ordered]@{ version = $version; url = $dmgUrl; sha256 = $dmg.Hash; size = $dmg.Size; notes = $notes; published = $published }
    }
    foreach ($name in $manifests.Keys) {
        $file = Join-Path $Site $name
        [IO.File]::WriteAllText($file, ($manifests[$name] | ConvertTo-Json), $utf8)
        & node tools/sign-update.mjs sign $file
        if ($LASTEXITCODE -ne 0) { throw "$name 签名失败。" }
    }
} finally {
    Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
}

$siteRepo = (Resolve-Path (Join-Path $Site '..')).Path
& git -C $siteRepo add -A -- (Split-Path $Site -Leaf)
& git -C $siteRepo commit -m "发布归仓 $version"
if ($LASTEXITCODE -ne 0) { throw '官网仓库提交失败（可能没有变化）。' }
if ($NoPush) {
    Write-Host "已提交到官网仓库 $siteRepo，未推送。确认后运行 git -C `"$siteRepo`" push。"
} else {
    & git -C $siteRepo push
    if ($LASTEXITCODE -ne 0) { throw '推送官网仓库失败，可稍后在官网仓库目录手动 git push。' }
    Write-Host "已发布归仓 $version。GitHub Pages 更新后，已安装的归仓会在 24 小时内提示更新。"
}
