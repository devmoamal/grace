; Inno Setup script for the Grace desktop agent (Windows x64).
#ifndef MyAppVersion
  #define MyAppVersion "1.0.0"
#endif
#ifndef SourceExe
  #define SourceExe "..\..\dist\grace-agent-windows-x64.exe"
#endif

[Setup]
AppId={{7E3D1B2A-9C4F-4E7A-9B3B-6F2C1D5A8E10}
AppName=Grace
AppVersion={#MyAppVersion}
AppVerName=Grace Agent {#MyAppVersion}
AppPublisher=Grace
AppPublisherURL=https://github.com/devmoamal/grace
AppSupportURL=https://github.com/devmoamal/grace/issues
DefaultDirName={autopf}\Grace
DefaultGroupName=Grace
DisableProgramGroupPage=yes
PrivilegesRequired=admin
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputBaseFilename=grace-agent-windows-x64-setup
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
ChangesEnvironment=yes
UninstallDisplayName=Grace Agent

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Files]
Source: "{#SourceExe}"; DestDir: "{app}"; DestName: "grace-agent.exe"; Flags: ignoreversion
Source: "grace-agent-help.cmd"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{autoprograms}\Grace Agent Help"; Filename: "{app}\grace-agent-help.cmd"; Comment: "Grace Agent pairing and usage help"
Name: "{autoprograms}\Uninstall Grace Agent"; Filename: "{uninstallexe}"

[Registry]
Root: HKLM; Subkey: "SYSTEM\CurrentControlSet\Control\Session Manager\Environment"; ValueType: expandsz; ValueName: "Path"; ValueData: "{olddata};{app}"; Check: NeedsAddPath('{app}')

[Code]
function NeedsAddPath(Param: string): boolean;
var
  OrigPath: string;
begin
  if not RegQueryStringValue(HKLM, 'SYSTEM\CurrentControlSet\Control\Session Manager\Environment', 'Path', OrigPath) then
  begin
    Result := True;
    exit;
  end;
  Result := Pos(';' + Uppercase(Param) + ';', ';' + Uppercase(OrigPath) + ';') = 0;
end;
