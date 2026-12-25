; 归仓安装程序（Inno Setup 6）。由 release.ps1 调用：ISCC /DAppVersion=1.0.0 /DNodeDir=... /DOutputDir=... installer.iss
; 按用户安装到 %LocalAppData%\Programs\归仓，不需要管理员权限，自动升级时可以静默覆盖安装。
; state 目录（设置、同步记录、浏览器独立配置）不属于安装文件，升级和卸载都不会删除。

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#ifndef OutputDir
  #define OutputDir "dist"
#endif

[Setup]
AppId={{6F0B9A52-3C1E-4D57-9B6A-1E2A0C7D4F31}
AppName=归仓
AppVersion={#AppVersion}
AppVerName=归仓 {#AppVersion}
AppPublisher=echoshorts
AppPublisherURL=https://www.echoshorts.win
AppSupportURL=https://www.echoshorts.win
DefaultDirName={localappdata}\Programs\归仓
DefaultGroupName=归仓
DisableProgramGroupPage=yes
DisableDirPage=yes
PrivilegesRequired=lowest
OutputDir={#OutputDir}
OutputBaseFilename=guicang-setup-{#AppVersion}
SetupIconFile=guicang.ico
UninstallDisplayIcon={app}\归仓.exe
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
CloseApplications=yes
RestartApplications=no
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible

[Languages]
Name: "chs"; MessagesFile: "installer-chs.isl"

[Tasks]
Name: "desktopicon"; Description: "创建桌面快捷方式"; GroupDescription: "快捷方式："

[Files]
Source: "归仓.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "ocr-windows.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "guicang.ico"; DestDir: "{app}"; Flags: ignoreversion
Source: "*.mjs"; DestDir: "{app}"; Flags: ignoreversion
Source: "install-chrome.ps1"; DestDir: "{app}"; Flags: ignoreversion
Source: "README.md"; DestDir: "{app}"; Flags: ignoreversion
Source: "help\*.html"; DestDir: "{app}\help"; Flags: ignoreversion
Source: "help\binding.css"; DestDir: "{app}\help"; Flags: ignoreversion
Source: "logos\clawbot.png"; DestDir: "{app}\logos"; Flags: ignoreversion
Source: "logos\feishu.png"; DestDir: "{app}\logos"; Flags: ignoreversion
Source: "logos\dingtalk.png"; DestDir: "{app}\logos"; Flags: ignoreversion
Source: "logos\qqbot.png"; DestDir: "{app}\logos"; Flags: ignoreversion
Source: "logos\wecom.png"; DestDir: "{app}\logos"; Flags: ignoreversion
Source: "package.json"; DestDir: "{app}"; Flags: ignoreversion
Source: "node_modules\*"; DestDir: "{app}\node_modules"; Flags: ignoreversion recursesubdirs
Source: "extension-common\*"; DestDir: "{app}\extension-common"; Flags: ignoreversion recursesubdirs
Source: "bilibili-extension\*"; DestDir: "{app}\bilibili-extension"; Flags: ignoreversion recursesubdirs; Excludes: "zz-*"
Source: "csdn-extension\*"; DestDir: "{app}\csdn-extension"; Flags: ignoreversion recursesubdirs; Excludes: "zz-*"
Source: "douyin-extension\*"; DestDir: "{app}\douyin-extension"; Flags: ignoreversion recursesubdirs; Excludes: "zz-*"
Source: "tieba-extension\*"; DestDir: "{app}\tieba-extension"; Flags: ignoreversion recursesubdirs; Excludes: "zz-*"
Source: "toutiao-extension\*"; DestDir: "{app}\toutiao-extension"; Flags: ignoreversion recursesubdirs; Excludes: "zz-*"
Source: "wechat-extension\*"; DestDir: "{app}\wechat-extension"; Flags: ignoreversion recursesubdirs; Excludes: "zz-*"
Source: "xhs-extension\*"; DestDir: "{app}\xhs-extension"; Flags: ignoreversion recursesubdirs; Excludes: "zz-*"
Source: "yinxiang-extension\*"; DestDir: "{app}\yinxiang-extension"; Flags: ignoreversion recursesubdirs; Excludes: "zz-*"
Source: "youdao-extension\*"; DestDir: "{app}\youdao-extension"; Flags: ignoreversion recursesubdirs; Excludes: "zz-*"
Source: "yuque-extension\*"; DestDir: "{app}\yuque-extension"; Flags: ignoreversion recursesubdirs; Excludes: "zz-*"
Source: "notion-extension\*"; DestDir: "{app}\notion-extension"; Flags: ignoreversion recursesubdirs; Excludes: "zz-*"
Source: "siyuan-extension\*"; DestDir: "{app}\siyuan-extension"; Flags: ignoreversion recursesubdirs; Excludes: "zz-*"
Source: "zhihu-extension\*"; DestDir: "{app}\zhihu-extension"; Flags: ignoreversion recursesubdirs; Excludes: "zz-*"
Source: "qzone-extension\*"; DestDir: "{app}\qzone-extension"; Flags: ignoreversion recursesubdirs; Excludes: "zz-*"
Source: "weibo-extension\*"; DestDir: "{app}\weibo-extension"; Flags: ignoreversion recursesubdirs; Excludes: "zz-*"
Source: "{#NodeDir}\node.exe"; DestDir: "{app}\node"; Flags: ignoreversion

[Icons]
Name: "{group}\归仓"; Filename: "{app}\归仓.exe"
Name: "{group}\卸载归仓"; Filename: "{uninstallexe}"
Name: "{userdesktop}\归仓"; Filename: "{app}\归仓.exe"; Tasks: desktopicon

[Run]
; 不加 skipifsilent：自动升级（静默安装）结束后也会重新打开归仓。
Filename: "{app}\归仓.exe"; Description: "运行归仓"; Flags: nowait postinstall

[UninstallDelete]
Type: filesandordirs; Name: "{app}\extension-common"

[Code]
procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  Cmd: String;
  Key: String;
begin
  Key := 'Software\Microsoft\Windows\CurrentVersion\Run';
  if (CurUninstallStep = usUninstall) and RegQueryStringValue(HKCU, Key, 'Guicang', Cmd) then
    if CompareText(Cmd, ExpandConstant('"{app}\归仓.exe" --tray')) = 0 then
      RegDeleteValue(HKCU, Key, 'Guicang');
end;
