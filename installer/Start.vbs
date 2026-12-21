' Starts the Job Cards server in the background (no window). If it's already running, it opens its page instead.
Set sh = CreateObject("WScript.Shell")
dir = CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName)
sh.CurrentDirectory = dir
sh.Run """" & dir & "\JobCardsServer.exe""", 0, False
