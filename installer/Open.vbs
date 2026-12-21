' Opens Workforce on this PC in its own window (like a normal program), starting the server first if it isn't running.
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
sh.CurrentDirectory = dir
sh.Run """" & dir & "\JobCardsServer.exe""", 0, False
WScript.Sleep 1500
url = "http://localhost:8080"
On Error Resume Next
Err.Clear
sh.Run "msedge --app=" & url & " --window-size=1200,860", 1, False
If Err.Number <> 0 Then
  Err.Clear
  sh.Run "chrome --app=" & url & " --window-size=1200,860", 1, False
  If Err.Number <> 0 Then sh.Run url, 1, False
End If
