# 下载 Chrome for Testing 到工具目录的 chrome-for-testing（归仓直接通过浏览器自带的调试通道控制它，不需要 ChromeDriver）。
# 先用 Google 官方地址；国内连不上时改用 npmmirror 镜像（同一个文件）。
# 下载和解压都用 .NET，不用 curl.exe / tar.exe：后两者处理不了「归仓」这类中文路径。
# 归仓 点「Chrome for Testing（点击下载）」时会在后台运行本脚本，输出的每一行显示为进度。
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
Add-Type -AssemblyName System.IO.Compression.FileSystem

$platform = if ([Environment]::Is64BitOperatingSystem) { 'win64' } else { 'win32' }
$runtime = Join-Path $PSScriptRoot 'chrome-for-testing'
$browserFolder = "chrome-$platform"
$browser = Join-Path $runtime "$browserFolder\chrome.exe"
if (Test-Path -LiteralPath $browser -PathType Leaf) {
    Write-Output "Chrome for Testing 已安装：$browser"
    return
}

$official = 'https://storage.googleapis.com/chrome-for-testing-public/'
$mirror = 'https://cdn.npmmirror.com/binaries/chrome-for-testing/'

function Test-Url($url) {
    try {
        $request = [Net.WebRequest]::Create($url)
        $request.Method = 'HEAD'
        $request.Timeout = 15000
        $response = $request.GetResponse()
        $response.Close()
        return $true
    } catch { return $false }
}

# 版本号：先读官方清单，读不到时从镜像目录里取最新的、已有本平台文件的版本。
$version = $null
try {
    $manifest = Invoke-RestMethod -Uri 'https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions.json' -TimeoutSec 30
    $version = $manifest.channels.Stable.version
} catch { }
if (!$version) {
    Write-Output '官方版本清单读取失败，改用国内镜像…'
    $listing = Invoke-RestMethod -Uri 'https://registry.npmmirror.com/-/binary/chrome-for-testing/' -TimeoutSec 30
    $candidates = $listing | ForEach-Object { $_.name.TrimEnd('/') } | Where-Object { $_ -match '^\d+\.\d+\.\d+\.\d+$' } |
        Sort-Object { [version]$_ } -Descending | Select-Object -First 8
    foreach ($candidate in $candidates) {
        if (Test-Url "$mirror$candidate/$platform/chrome-$platform.zip") { $version = $candidate; break }
    }
    if (!$version) { throw '没有找到可下载的 Chrome for Testing 版本。' }
}

New-Item -ItemType Directory -Path $runtime -Force | Out-Null
$staging = Join-Path $runtime ('download-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $staging -Force | Out-Null
$target = Join-Path $runtime $browserFolder
$backup = $null
try {
    $zip = Join-Path $staging 'chrome.zip'
    $relative = "$version/$platform/chrome-$platform.zip"
    $ok = $false
    foreach ($base in $official, $mirror) {
        Write-Output "正在下载 Chrome 浏览器 $version（约 150 MB）$(if ($base -eq $mirror) { '（国内镜像）' })…"
        # 先探测地址是否可达，避免在连不上的地址上卡很久。
        if (!(Test-Url "$base$relative")) { continue }
        try {
            $client = New-Object Net.WebClient
            $client.DownloadFile("$base$relative", $zip)
            $ok = $true
            break
        } catch {
            Remove-Item -LiteralPath $zip -Force -ErrorAction SilentlyContinue
        }
    }
    if (!$ok) { throw 'Chrome 浏览器下载失败，请检查网络后重试。' }
    Write-Output '正在解压 Chrome 浏览器…'
    [IO.Compression.ZipFile]::ExtractToDirectory($zip, $staging)
    Remove-Item -LiteralPath $zip -Force
    if (!(Test-Path -LiteralPath (Join-Path $staging "$browserFolder\chrome.exe") -PathType Leaf)) {
        throw 'Chrome 浏览器安装包不完整。'
    }
    if (Test-Path -LiteralPath $target) {
        $backup = Join-Path $staging "$browserFolder.previous"
        Move-Item -LiteralPath $target -Destination $backup
    }
    Move-Item -LiteralPath (Join-Path $staging $browserFolder) -Destination $target
    $backup = $null
} catch {
    if ($backup -and (Test-Path -LiteralPath $backup)) { Move-Item -LiteralPath $backup -Destination $target }
    throw
} finally {
    $resolved = (Resolve-Path -LiteralPath $staging).ProviderPath
    if ([IO.Path]::GetDirectoryName($resolved) -eq (Resolve-Path -LiteralPath $runtime).ProviderPath) {
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}
Write-Output "Chrome for Testing $version 已安装。"
