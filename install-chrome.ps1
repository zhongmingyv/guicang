$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$platform = if ([Environment]::Is64BitOperatingSystem) { 'win64' } else { 'win32' }
$runtime = Join-Path $PSScriptRoot 'chrome-for-testing'
$browserFolder = "chrome-$platform"
$driverFolder = "chromedriver-$platform"
$browser = Join-Path $runtime "$browserFolder\chrome.exe"
$driver = Join-Path $runtime "$driverFolder\chromedriver.exe"
if ((Test-Path -LiteralPath $browser -PathType Leaf) -and (Test-Path -LiteralPath $driver -PathType Leaf)) {
    Write-Output "Chrome for Testing is available at $browser"
    return
}

$manifestUrl = 'https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions-with-downloads.json'
$stable = (Invoke-RestMethod -Uri $manifestUrl -TimeoutSec 45).channels.Stable
$staging = Join-Path $runtime ('download-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $staging -Force | Out-Null

$installed = @()
$backups = @{}
try {
    foreach ($asset in 'chrome', 'chromedriver') {
        $download = $stable.downloads.$asset | Where-Object platform -EQ $platform
        if (!$download -or $download.url -notmatch '^https://storage\.googleapis\.com/chrome-for-testing-public/') {
            throw "No official $asset download for $platform."
        }
        $zip = Join-Path $staging "$asset.zip"
        Write-Output "Downloading $asset $($stable.version) ($platform)"
        & curl.exe --fail --location --silent --show-error --retry 2 --connect-timeout 30 --max-time 900 --output $zip $download.url
        if ($LASTEXITCODE -ne 0) { throw "Could not download $asset." }
        & tar.exe -xf $zip -C $staging
        if ($LASTEXITCODE -ne 0) { throw "Could not extract $asset." }
        if (!(Test-Path -LiteralPath (Join-Path $staging "$asset-$platform\$asset.exe") -PathType Leaf)) {
            throw "The $asset package is incomplete."
        }
    }
    foreach ($folder in $browserFolder, $driverFolder) {
        $target = Join-Path $runtime $folder
        if (Test-Path -LiteralPath $target) {
            $backup = Join-Path $staging "$folder.previous"
            Move-Item -LiteralPath $target -Destination $backup
            $backups[$target] = $backup
        }
        Move-Item -LiteralPath (Join-Path $staging $folder) -Destination $target
        $installed += $target
    }
} catch {
    foreach ($target in $installed) {
        Move-Item -LiteralPath $target -Destination (Join-Path $staging (Split-Path -Leaf $target))
    }
    foreach ($target in $backups.Keys) {
        Move-Item -LiteralPath $backups[$target] -Destination $target
    }
    throw
} finally {
    $resolved = (Resolve-Path -LiteralPath $staging).ProviderPath
    if ([IO.Path]::GetDirectoryName($resolved) -eq (Resolve-Path -LiteralPath $runtime).ProviderPath) {
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}
Write-Output "Chrome for Testing $($stable.version) is available at $browser"
