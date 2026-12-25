# 编译桌面程序：输出 归仓.exe，文件图标和窗口/托盘图标都来自 guicang.ico。
# 用法：在工具目录运行 powershell -ExecutionPolicy Bypass -File .\build.ps1
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) { $csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe' }
# 只检查本目录的 归仓.exe（已安装的 归仓 在别的目录，可以同时运行）。
$target = Join-Path $PSScriptRoot '归仓.exe'
if (Get-Process -Name '归仓' -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $target }) { throw '本目录的 归仓 正在运行，请先右键托盘图标选择「退出」。' }
# Windows 识别组件独立运行，WinForms 主程序不依赖 WinRT。
$winRefs = @('Foundation','Globalization','Graphics','Media','Storage') | ForEach-Object { '-r:'+(Join-Path "$env:WINDIR\System32\WinMetadata" "Windows.$_.winmd") }
& $csc -nologo -target:exe -codepage:65001 '-out:ocr-windows.exe' @winRefs -r:System.Runtime.dll -r:System.Runtime.WindowsRuntime.dll -r:System.Runtime.InteropServices.WindowsRuntime.dll -r:System.Web.Extensions.dll WindowsOcr.cs
if ($LASTEXITCODE -ne 0) { throw 'OCR 组件编译失败。' }
# 平台按钮的 logo 也嵌入为资源，名字是 logo-<平台键>.png。
$logos = Get-ChildItem (Join-Path $PSScriptRoot 'logos') -Filter *.png | ForEach-Object { '-resource:logos\' + $_.Name + ',logo-' + $_.Name }
& $csc -nologo -target:winexe -codepage:65001 '-out:归仓.exe' '-win32icon:guicang.ico' '-resource:guicang.ico,guicang.ico' @logos `
  -r:System.Web.Extensions.dll -r:System.Windows.Forms.dll -r:System.Drawing.dll -r:System.Security.dll `
  DesktopPlatform.cs WindowsPlatform.cs WindowsShell.cs App.cs Clients.cs Notes.cs Bookmarks.cs Updater.cs ClawBot.cs SearchSettings.cs AppBots.cs Ocr.cs
if ($LASTEXITCODE -ne 0) { throw '编译失败。' }
Write-Host '已生成 归仓.exe'
