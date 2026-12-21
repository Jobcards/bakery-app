; Windows installer for the Job Cards company server. Built by GitHub Actions (see .github/workflows/android.yml).
; Installs for the current user only (no admin rights needed), starts with Windows in the background,
; and puts "Workforce" on the desktop: it opens the app in its own window.
#ifndef Build
  #define Build "0"
#endif
[Setup]
AppName=Workforce Server
AppVersion=1.0.{#Build}
AppPublisher=Job Cards
DefaultDirName={localappdata}\Programs\Job Cards Server
SetupIconFile=workforce.ico
UninstallDisplayIcon={app}\workforce.ico
PrivilegesRequired=lowest
DisableProgramGroupPage=yes
DisableDirPage=yes
DisableReadyPage=yes
OutputDir=..\dist
OutputBaseFilename=JobCardsServerSetup
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
UninstallDisplayName=Workforce Server
CloseApplications=no

[Files]
Source: "..\dist\JobCardsServer.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\dist\cloudflared.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\dist\Start.vbs"; DestDir: "{app}"; Flags: ignoreversion
Source: "Open.vbs"; DestDir: "{app}"; Flags: ignoreversion
Source: "workforce.ico"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\dist\public\*"; DestDir: "{app}\public"; Flags: recursesubdirs createallsubdirs ignoreversion

[Icons]
Name: "{userstartup}\Job Cards Server"; Filename: "{sys}\wscript.exe"; Parameters: """{app}\Start.vbs"""; WorkingDir: "{app}"
Name: "{userdesktop}\Workforce"; Filename: "{sys}\wscript.exe"; Parameters: """{app}\Open.vbs"""; WorkingDir: "{app}"; IconFilename: "{app}\workforce.ico"
Name: "{userprograms}\Workforce"; Filename: "{sys}\wscript.exe"; Parameters: """{app}\Open.vbs"""; WorkingDir: "{app}"; IconFilename: "{app}\workforce.ico"

[Run]
Filename: "{sys}\wscript.exe"; Parameters: """{app}\Open.vbs"""; WorkingDir: "{app}"; Flags: nowait postinstall skipifsilent; Description: "Open Workforce"
; after a quiet update (done by the server itself): start the server again, no window
Filename: "{sys}\wscript.exe"; Parameters: """{app}\Start.vbs"""; WorkingDir: "{app}"; Flags: nowait runhidden skipifnotsilent

[UninstallRun]
Filename: "{sys}\taskkill.exe"; Parameters: "/F /IM JobCardsServer.exe"; Flags: runhidden; RunOnceId: "StopServer"
Filename: "{sys}\taskkill.exe"; Parameters: "/F /IM cloudflared.exe"; Flags: runhidden; RunOnceId: "StopLink"

[InstallDelete]
; the old browser shortcut from the first version
Type: files; Name: "{userdesktop}\Job Cards Server.url"

[UninstallDelete]
Type: files; Name: "{userdesktop}\Job Cards Server.url"

[Code]
procedure CurStepChanged(CurStep: TSetupStep);
var R: Integer;
begin
  if CurStep = ssInstall then begin
    { updating: stop the running server first. Its data folder is kept. }
    Exec(ExpandConstant('{sys}\taskkill.exe'), '/F /IM JobCardsServer.exe', '', SW_HIDE, ewWaitUntilTerminated, R);
    Exec(ExpandConstant('{sys}\taskkill.exe'), '/F /IM cloudflared.exe', '', SW_HIDE, ewWaitUntilTerminated, R);
    Sleep(800);
  end;
end;
