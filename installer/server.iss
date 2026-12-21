; Windows installer for the Job Cards company server. Built by GitHub Actions (see .github/workflows/android.yml).
; Installs for the current user only (no admin rights needed), starts with Windows in the background,
; and puts "Job Cards Server" on the desktop to open its page.
#ifndef Build
  #define Build "0"
#endif
[Setup]
AppName=Job Cards Server
AppVersion=1.0.{#Build}
AppPublisher=Job Cards
DefaultDirName={localappdata}\Programs\Job Cards Server
PrivilegesRequired=lowest
DisableProgramGroupPage=yes
DisableDirPage=yes
DisableReadyPage=yes
OutputDir=..\dist
OutputBaseFilename=JobCardsServerSetup
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
UninstallDisplayName=Job Cards Server
CloseApplications=no

[Files]
Source: "..\dist\JobCardsServer.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\dist\cloudflared.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\dist\Start.vbs"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\dist\public\*"; DestDir: "{app}\public"; Flags: recursesubdirs createallsubdirs ignoreversion

[INI]
Filename: "{userdesktop}\Job Cards Server.url"; Section: "InternetShortcut"; Key: "URL"; String: "http://localhost:8080"

[Icons]
Name: "{userstartup}\Job Cards Server"; Filename: "{sys}\wscript.exe"; Parameters: """{app}\Start.vbs"""; WorkingDir: "{app}"
Name: "{userprograms}\Job Cards Server"; Filename: "{sys}\wscript.exe"; Parameters: """{app}\Start.vbs"""; WorkingDir: "{app}"

[Run]
Filename: "{sys}\wscript.exe"; Parameters: """{app}\Start.vbs"""; WorkingDir: "{app}"; Flags: nowait postinstall; Description: "Start the Job Cards server and open its page"

[UninstallRun]
Filename: "{sys}\taskkill.exe"; Parameters: "/F /IM JobCardsServer.exe"; Flags: runhidden; RunOnceId: "StopServer"
Filename: "{sys}\taskkill.exe"; Parameters: "/F /IM cloudflared.exe"; Flags: runhidden; RunOnceId: "StopLink"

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
