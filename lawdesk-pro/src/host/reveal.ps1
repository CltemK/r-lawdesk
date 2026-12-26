# Reveal a file/folder in Windows Explorer and bring the window to the FRONT.
# Spawned by helper.mjs /api/reveal (hidden child process). Background processes
# cannot steal foreground (Windows foreground lock), so the Explorer window just
# opened or reused stays BEHIND the fullscreen ZCode app - users reported "the
# button never works" while the windows kept piling up unseen.
# Activation uses two stackable tricks, both verified on this machine (2026-11-20):
#   1. Alt key          - keybd_event ALT down/up around SetForegroundWindow makes
#                         the switch look user-initiated (classic bypass);
#   2. AttachThreadInput- binding our input queue to the foreground window's
#                         thread legalizes SetForegroundWindow regardless of who
#                         is foreground. Fixes activation of already-existing
#                         windows, where the Alt trick alone proved flaky.
# Window matching goes through Document.Folder.Self.Path (plain filesystem path),
# NOT LocationURL (its encoding is inconsistent: raw vs percent-encoded).
# NOTE: full-type source must go through a here-string WITHOUT -Namespace/-Name
# (mixing them nests the source inside a generated shell class -> compile error).
# ASCII-only on purpose: this file must survive editors without BOM.

param([Parameter(Mandatory = $true)][string]$Target, [switch]$Open)

$ErrorActionPreference = 'SilentlyContinue'
# Diagnostic transcript (ASCII, appended): read %TEMP%\lawdesk-reveal.log when
# someone reports "still nothing shows up".
$log = Join-Path $env:TEMP 'lawdesk-reveal.log'
function Log([string]$m) {
  try { Add-Content -LiteralPath $log -Value ((Get-Date -Format 'MM-dd HH:mm:ss.fff') + ' pid=' + $PID + ' ' + $m) } catch { }
}
Log ("start target=" + $Target)
if (-not $Target) { exit 1 }
$item = Get-Item -LiteralPath $Target
if (-not $item) { Log 'no-target'; exit 1 }

# -Open: open a FILE with its default app (Word etc.); the app brings itself to front.
# Block executable/script/shortcut extensions as defense-in-depth (reveal only, never execute).
$blockedExts = @('.exe','.bat','.cmd','.ps1','.psm1','.vbs','.vbe','.js','.jse','.wsf','.wsh','.hta','.lnk','.url','.msi','.msp','.scr','.com','.pif','.reg','.cpl','.jar','.chm')
if ($Open -and -not $item.PSIsContainer) {
  $ext = $item.Extension.ToLowerInvariant()
  if ($blockedExts -contains $ext) {
    Log ('blocked-ext ' + $ext)
  } else {
    Start-Process -FilePath $item.FullName
    Log 'opened'
    exit 0
  }
}

$dir = if ($item.PSIsContainer) { $item.FullName } else { $item.DirectoryName }
if (-not $dir) { exit 1 }
$dir = $dir.TrimEnd('\')

# Open (folder) or locate (file): same args as the old inline spawn.
if ($item.PSIsContainer) {
  Start-Process explorer.exe -ArgumentList @($item.FullName)
} else {
  Start-Process explorer.exe -ArgumentList @('/select,' + $item.FullName)
}

# Find the Explorer window showing $dir (last match wins: freshly opened
# windows are usually appended last to the Shell windows collection).
$sh = New-Object -ComObject Shell.Application
$hwnd = [IntPtr]::Zero
foreach ($attempt in 1..16) {
  Start-Sleep -Milliseconds 250
  foreach ($w in $sh.Windows()) {
    if (-not $w -or -not $w.HWND) { continue }
    $p = $w.Document.Folder.Self.Path
    if ($p -and ($p.TrimEnd('\') -ieq $dir)) { $hwnd = [IntPtr]$w.HWND }
  }
  if ($hwnd -ne [IntPtr]::Zero) { break }
}
if ($hwnd -eq [IntPtr]::Zero) { Log 'no-window'; exit 0 }
Log ("hwnd=" + $hwnd)

try {
  Add-Type `
    'using System; using System.Runtime.InteropServices;
     namespace Native {
       public class W {
         [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
         [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int n);
         [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
         [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
         [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
         [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
         [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool attach);
         [DllImport("user32.dll")] public static extern void keybd_event(byte b, byte s, uint f, IntPtr p);
       }
     }'
  Log ("addtype-ok " + [bool]([Native.W]::GetForegroundWindow()))
} catch {
  Log ("addtype-fail " + $_.Exception.Message.Split("`n")[0])
  exit 0
}

function Activate([IntPtr]$h) {
  [Native.W]::ShowWindow($h, 9) | Out-Null        # SW_RESTORE (un-minimize)
  [Native.W]::BringWindowToTop($h) | Out-Null
  # Trick 1 - Alt key: a synthetic ALT press makes the system treat the next
  # SetForegroundWindow as user-initiated (classic foreground-lock bypass).
  [Native.W]::keybd_event(0x12, 0, 0, [IntPtr]::Zero)   # ALT down
  [Native.W]::SetForegroundWindow($h) | Out-Null
  [Native.W]::keybd_event(0x12, 0, 2, [IntPtr]::Zero)   # ALT up
  # Trick 2 - AttachThreadInput: binding our input queue to the foreground
  # window's thread makes SetForegroundWindow legal regardless of who is
  # foreground. Fixes activation of already-existing windows, where the Alt
  # trick alone proved flaky (2026-11-20 live test).
  $fg = [Native.W]::GetForegroundWindow()
  if ($fg -and ($fg -ne $h)) {
    $fgPid = 0
    $fgTid = [Native.W]::GetWindowThreadProcessId($fg, [ref]$fgPid)
    $me = [Native.W]::GetCurrentThreadId()
    if ($fgTid -and ($fgTid -ne $me)) {
      [Native.W]::AttachThreadInput($me, $fgTid, $true) | Out-Null
      [Native.W]::BringWindowToTop($h) | Out-Null
      [Native.W]::SetForegroundWindow($h) | Out-Null
      [Native.W]::AttachThreadInput($me, $fgTid, $false) | Out-Null
    }
  }
}

# Retry a few times: explorer can take a moment before the window accepts
# activation (fresh windows animate in; reused ones wake up).
foreach ($try in 1..4) {
  Activate $hwnd
  Start-Sleep -Milliseconds 300
  $now = [Native.W]::GetForegroundWindow()
  $hitStr = ''; if ($now -eq $hwnd) { $hitStr = ' HIT' }
  Log ("try" + $try + " fg=" + $now + $hitStr)
  if ($now -eq $hwnd) { break }
}
exit 0
