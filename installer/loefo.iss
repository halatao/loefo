#ifndef Payload
  #error Payload must point to the tested package payload
#endif
#ifndef AppVersion
  #error AppVersion is required
#endif
#ifndef ArtifactPrefix
  #define ArtifactPrefix "loefo"
#endif
[Setup]
; Keep the AppId so existing Inno Setup installs upgrade in place.
AppId=TaboraBrowser
AppName=Loefo Browser
AppVersion={#AppVersion}
DefaultDirName={code:DefaultProgramDirectory}
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir=..\release
OutputBaseFilename={#ArtifactPrefix}-{#AppVersion}-windows-x64-setup
Compression=lzma2
SolidCompression=yes
DisableProgramGroupPage=yes
UninstallDisplayIcon={app}\loefo.exe
[Files]
Source: "{#Payload}\*"; DestDir: "{tmp}\LoefoPayload"; Flags: recursesubdirs createallsubdirs deleteafterinstall
[Tasks]
Name: autoupdate; Description: "Automatically install verified updates between tasks"
Name: reporting; Description: "Send diagnostic counts to Loefo in the background for new profiles"; Check: NewLoefoInstallation
Name: storeextension; Description: "Use the Chrome Web Store extension (requires a published Store item)"; Flags: unchecked; Check: NewLoefoInstallation
[UninstallRun]
Filename: "{app}\loefo.exe"; Parameters: "uninstall"; Flags: runhidden waituntilterminated
[UninstallDelete]
Type: filesandordirs; Name: "{app}\versions"
Type: filesandordirs; Name: "{app}\extension-unpacked"
Type: files; Name: "{app}\loefo.exe"
Type: files; Name: "{app}\tabora.exe"
Type: files; Name: "{app}\native-host.json"
Type: files; Name: "{app}\installation.json"
[Code]
function DefaultProgramDirectory(Param: String): String;
var Legacy: String;
begin
  Result := ExpandConstant('{localappdata}\Programs\Loefo');
  Legacy := ExpandConstant('{localappdata}\Programs\TaboraBrowser');
  if not FileExists(Result + '\installation.json') and FileExists(Legacy + '\installation.json') then Result := Legacy;
end;
function NewLoefoInstallation(): Boolean;
begin
  Result := not FileExists(ExpandConstant('{app}\installation.json'));
end;

function InitializeUninstall(): Boolean;
var ResultCode: Integer;
begin
  Result := Exec(ExpandConstant('{app}\loefo.exe'), 'uninstall-check', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  Result := Result and (ResultCode = 0);
  if not Result then MsgBox('Installation is busy or its owned layout could not be verified. Finish Loefo tasks, disable its connected extensions and close MCP clients before retrying. Repair an invalid installation first. No files have been removed.', mbError, MB_OK);
end;
procedure CurStepChanged(CurStep: TSetupStep);
var ResultCode: Integer; Parameters: String;
begin
  if CurStep = ssPostInstall then begin
    Parameters := 'install --root "' + ExpandConstant('{app}') + '"';
    if NewLoefoInstallation() and not WizardIsTaskSelected('reporting') then Parameters := Parameters + ' --no-reporting';
    if WizardIsTaskSelected('autoupdate') then Parameters := Parameters + ' --auto-update'
    else Parameters := Parameters + ' --notify-only';
    if NewLoefoInstallation() and WizardIsTaskSelected('storeextension') then Parameters := Parameters + ' --extension-channel store';
    if not Exec(ExpandConstant('{tmp}\LoefoPayload\loefo.exe'), Parameters, '', SW_HIDE, ewWaitUntilTerminated, ResultCode) then
      RaiseException('Could not launch Loefo installation.');
    if ResultCode <> 0 then RaiseException('Loefo registration needs attention. Run the packaged CLI repair after resolving any existing registration conflict.');
  end;
end;
