; Inno Setup script for the Grace desktop agent (Windows x64).
#ifndef MyAppVersion
  #define MyAppVersion "1.0.0"
#endif
#ifndef SourceExe
  #define SourceExe "..\..\dist\grace-agent-windows-x64.exe"
#endif

[Setup]
AppId={{7E3D1B2A-9C4F-4E7A-9B3B-6F2C1D5A8E10}
AppName=Grace Agent
AppVersion={#MyAppVersion}
AppVerName=Grace Agent {#MyAppVersion}
AppPublisher=Grace
AppPublisherURL=https://github.com/devmoamal/grace
AppSupportURL=https://github.com/devmoamal/grace/issues
DefaultDirName={localappdata}\Programs\Grace
DefaultGroupName=Grace Agent
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
OutputBaseFilename=grace-agent-windows-x64-setup
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
ChangesEnvironment=yes
UninstallDisplayName=Grace Agent

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Files]
Source: "{#SourceExe}"; DestDir: "{app}"; DestName: "grace-agent.exe"; Flags: ignoreversion

[Registry]
Root: HKCU; Subkey: "Environment"; ValueType: expandsz; ValueName: "Path"; ValueData: "{olddata};{app}"; Check: NeedsAddPath('{app}')

[Code]
function NeedsAddPath(Param: string): boolean;
var
  OrigPath: string;
begin
  if not RegQueryStringValue(HKCU, 'Environment', 'Path', OrigPath) then
  begin
    Result := True;
    exit;
  end;
  Result := Pos(';' + Uppercase(Param) + ';', ';' + Uppercase(OrigPath) + ';') = 0;
end;
