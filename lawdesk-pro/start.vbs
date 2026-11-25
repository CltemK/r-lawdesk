' Silent launcher: runs start-win.cmd without a console window (used by the Start menu / desktop shortcut).
Set sh = CreateObject("WScript.Shell")
here = CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName)
sh.Run "cmd /c """ & here & "\start-win.cmd""", 0, False
