#ifndef ReleaseVersion
  #error ReleaseVersion is required
#endif
#ifndef PublishDir
  #error PublishDir is required
#endif
#ifndef InstallerOutput
  #error InstallerOutput is required
#endif

[Setup]
AppId={{A1744CC1-8080-4BA6-A70A-8FEE126E7672}
AppName=Orange Remote
AppVersion={#ReleaseVersion}
AppPublisher=Orange Remote
AppSupportURL=https://music.orangestar.asia/
DefaultDirName={localappdata}\Programs\Orange Remote
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.19041
AppMutex=NmrcRemoteControlSingleton
SetupMutex=OrangeRemoteInstaller
UninstallDisplayIcon={app}\Nmrc.Desktop.exe
SetupIconFile=..\apps\desktop\Assets\OrangeRemote.ico
OutputDir={#InstallerOutput}
OutputBaseFilename=OrangeRemote-Setup-{#ReleaseVersion}
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
DisableProgramGroupPage=yes
CloseApplications=no
RestartApplications=no
UninstallDisplayName=Orange Remote
VersionInfoVersion={#ReleaseVersion}
WizardSizePercent=110
LicenseFile=..\LICENSE

[Languages]
Name: "chinesesimp"; MessagesFile: "compiler:Languages\ChineseSimplified.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "创建桌面快捷方式"; GroupDescription: "快捷方式："
Name: "restore"; Description: "安装后从已有授权文件恢复（仅限原电脑）"; GroupDescription: "已有授权文件？新电脑无需勾选。"; Flags: unchecked checkedonce

[Files]
Source: "{#PublishDir}\Nmrc.Desktop.exe"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{autoprograms}\Orange Remote"; Filename: "{app}\Nmrc.Desktop.exe"
Name: "{autodesktop}\Orange Remote"; Filename: "{app}\Nmrc.Desktop.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\Nmrc.Desktop.exe"; Description: "打开 Orange Remote"; Tasks: not restore; Flags: nowait postinstall skipifsilent
Filename: "{app}\Nmrc.Desktop.exe"; Parameters: "--restore"; Description: "打开 Orange Remote 恢复已有授权"; Tasks: restore; Flags: nowait postinstall skipifsilent

[UninstallDelete]
Type: files; Name: "{app}\Nmrc.Desktop.exe.previous-*"
Type: files; Name: "{app}\Nmrc.Desktop.exe.incoming-*"

[Code]
procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  Command: String;
begin
  // 只移除指向本安装目录的自启项，保留用户配置、授权及其他安装路径。
  if CurUninstallStep = usUninstall then
    if RegQueryStringValue(HKCU, 'Software\Microsoft\Windows\CurrentVersion\Run',
      'NmrcRemoteControl', Command) then
      if CompareText(Command, '"' + ExpandConstant('{app}\Nmrc.Desktop.exe') + '"') = 0 then
        RegDeleteValue(HKCU, 'Software\Microsoft\Windows\CurrentVersion\Run', 'NmrcRemoteControl');
end;
