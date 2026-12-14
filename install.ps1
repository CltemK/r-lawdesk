<#
.SYNOPSIS
  律所工作台一键安装（Windows）：把本目录注册为 ZCode 本地插件市场并安装 r-lawdesk，再创建「ZCode 律所版」快捷方式。
.DESCRIPTION
  1. 用 ZCode 自带 CLI（resources\glm\zcode.cjs）把本目录注册为本地插件市场（directory 源），
     并从该市场安装 r-lawdesk（插件 ID r-lawdesk@r-lawdesk-market，安装即启用）。
     注意：内置插件清单编译在 zcode.cjs / app.asar 里，把目录 seed 进 resources\glm\packages
     不会被加载（2026-11-07 真机证实），本地市场是第三方插件的正确装法。
  2. 创建开始菜单（-Desktop 时加桌面）快捷方式「ZCode 律所版」：用它打开 ZCode，侧栏增强随之生效
     （同 duanluan/zcode-pro：经调试端口注入界面脚本，不改 ZCode 文件）。
  更新插件：改完 r-lawdesk\ 并升版本号后重跑本脚本即可（幂等）。
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\install.ps1
  powershell -ExecutionPolicy Bypass -File .\install.ps1 -Desktop
  powershell -ExecutionPolicy Bypass -File .\install.ps1 -Antigravity
  powershell -ExecutionPolicy Bypass -File .\install.ps1 -AntigravityOnly
  powershell -ExecutionPolicy Bypass -File .\install.ps1 -InstallDir "D:\Program Files\ZCode"
  powershell -ExecutionPolicy Bypass -File .\install.ps1 -Uninstall
  powershell -ExecutionPolicy Bypass -File .\install.ps1 -ZCodeAumid "<ZCode 的 AppUserModelID>"   # 自动识别失败时手动指定
.NOTES
  任务栏归组：快捷方式指向 wscript.exe（静默启动器），默认身份与 ZCode 窗口不同，固定到任务栏后打开会出现两个图标。
  脚本把 ZCode 的 AppUserModelID 写进「ZCode 律所版」快捷方式（含已固定在任务栏的副本），窗口即归到固定图标下。
  Antigravity 支持：检测到本机存在 ~\.gemini\config 或传入 -Antigravity / -AntigravityOnly 时，自动部署为
  Antigravity 原生插件（MCP 侧栏/全页看板 + PreInvocation/Stop 运行态同步 + PreToolUse 底层代码只读护栏）。
#>
param(
  [string]$InstallDir,
  [switch]$Desktop,
  [switch]$Antigravity,
  [switch]$AntigravityOnly,
  [switch]$SkipBundledSkills,
  [switch]$ForceBundledSkills,
  [switch]$Uninstall,
  [string]$ZCodeAumid
)
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$launcherVbs = Join-Path $here 'lawdesk-pro\start.vbs'
$pluginDirName = 'r-lawdesk'
$pluginId = 'r-lawdesk@r-lawdesk-market'
$marketplaceId = 'r-lawdesk-market'
$shortcutName = 'ZCode 律所版.lnk'
$agConfigRoot = Join-Path $env:USERPROFILE '.gemini\config'
$agPluginDir = Join-Path $agConfigRoot "plugins\$pluginDirName"

function Write-Utf8NoBom([string]$Path, [string]$Text) {
  [System.IO.File]::WriteAllText($Path, $Text, [System.Text.UTF8Encoding]::new($false))
}

function Install-AntigravityPlugin {
  $srcPluginDir = Join-Path $here $pluginDirName
  $srcServerMjs = Join-Path $srcPluginDir 'mcp\server.mjs'
  if (-not (Test-Path $srcServerMjs)) {
    Write-Warning "未找到工作台服务脚本：$srcServerMjs，跳过 Antigravity 插件部署。"
    return
  }
  New-Item -ItemType Directory -Path $agPluginDir -Force | Out-Null
  # 将运行时副本拷贝到独立 app/ 目录，与开发仓库彻底隔离（开发期改代码不影响日常办案，重跑安装脚本才刷新）
  $agAppDir = Join-Path $agPluginDir 'app'
  if (Test-Path $agAppDir) { Remove-Item -LiteralPath $agAppDir -Recurse -Force }
  Copy-Item -LiteralPath $srcPluginDir -Destination $agAppDir -Recurse -Force
  Get-ChildItem -LiteralPath $agAppDir -Recurse -Force -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -eq '__pycache__' -or $_.Name -eq '.DS_Store' -or $_.Extension -eq '.pyc' } |
    Remove-Item -Recurse -Force -ErrorAction SilentlyContinue

  $serverMjs = Join-Path $agAppDir 'mcp\server.mjs'
  $runningMjs = Join-Path $agAppDir 'hooks\running.mjs'
  $guardMjs = Join-Path $agAppDir 'hooks\plugin-guard.mjs'

  $pluginMeta = [ordered]@{
    name = $pluginDirName
    description = '律所工作台（案件看板、材料归集、期限管理、收件箱、AI 额度），支持与 ZCode 共享案件库与运行状态'
  }
  $mcpCfg = [ordered]@{
    mcpServers = [ordered]@{
      lawdesk = [ordered]@{
        command = 'node'
        args = @($serverMjs, '--antigravity')
      }
    }
  }
  # 经插件根目录内的极简转发脚本调用真实 hook：避免路径含空格/中文/括号时被 cmd /c 引号转义破坏
  $shimJs = {
    param([string]$TargetPath)
    $j = ConvertTo-Json $TargetPath
    return "import { spawnSync } from 'node:child_process';`nconst r = spawnSync(process.execPath, [$j, ...process.argv.slice(2)], { stdio: 'inherit' });`nprocess.exit(r.status ?? 0);`n"
  }
  Write-Utf8NoBom (Join-Path $agPluginDir 'run-hook.mjs') (& $shimJs $runningMjs)
  Write-Utf8NoBom (Join-Path $agPluginDir 'guard-hook.mjs') (& $shimJs $guardMjs)
  $hooksCfg = [ordered]@{
    'lawdesk-runtime' = [ordered]@{
      PreInvocation = @(
        [ordered]@{ type = 'command'; command = 'node run-hook.mjs start --antigravity'; timeout = 5 }
      )
      Stop = @(
        [ordered]@{ type = 'command'; command = 'node run-hook.mjs stop --antigravity'; timeout = 5 }
      )
    }
    'lawdesk-guard' = [ordered]@{
      PreToolUse = @(
        [ordered]@{
          matcher = 'write_file|edit_file|run_command|write_to_file|replace_file_content|multi_replace_file_content'
          hooks = @(
            [ordered]@{ type = 'command'; command = 'node guard-hook.mjs --antigravity'; timeout = 5 }
          )
        }
      )
    }
  }
  Write-Utf8NoBom (Join-Path $agPluginDir 'plugin.json') ($pluginMeta | ConvertTo-Json -Depth 10)
  Write-Utf8NoBom (Join-Path $agPluginDir 'mcp_config.json') ($mcpCfg | ConvertTo-Json -Depth 10)
  Write-Utf8NoBom (Join-Path $agPluginDir 'hooks.json') ($hooksCfg | ConvertTo-Json -Depth 10)
  # 挂载插件自带技能（skills/）到 Antigravity 插件目录：若本机 ~/.agents/skills 已有同名个人版技能则默认跳过，避免重复注入
  $srcSkills = Join-Path $agAppDir 'skills'
  $dstSkills = Join-Path $agPluginDir 'skills'
  if (Test-Path $dstSkills) {
    $item = Get-Item $dstSkills -Force
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
      cmd /c rmdir "$dstSkills" | Out-Null
    } else {
      Remove-Item $dstSkills -Recurse -Force
    }
  }
  $userAgentsSkills = Join-Path $env:USERPROFILE '.agents\skills'
  $hasPersonalCore = $false
  if (Test-Path $srcSkills) {
    foreach ($sd in (Get-ChildItem -LiteralPath $srcSkills -Directory -ErrorAction SilentlyContinue)) {
      if (Test-Path (Join-Path $userAgentsSkills "$($sd.Name)\SKILL.md")) {
        $hasPersonalCore = $true
        break
      }
    }
  }
  $mountBundled = (Test-Path $srcSkills) -and -not $SkipBundledSkills -and ($ForceBundledSkills -or -not $hasPersonalCore)
  if ($mountBundled) {
    try {
      New-Item -ItemType Junction -Path $dstSkills -Target $srcSkills | Out-Null
    } catch {
      Copy-Item -Path $srcSkills -Destination $dstSkills -Recurse -Force
    }
    Write-Host "已部署 Antigravity 插件（独立运行时副本）：$agPluginDir（含自带办案技能）" -ForegroundColor Green
  } else {
    Write-Host "已部署 Antigravity 插件（独立运行时副本）：$agPluginDir（检测到本机已有个人版技能或指定跳过，未重复挂载自带 skills）" -ForegroundColor Green
  }
  Write-Host '  重启 Antigravity（或刷新 MCP 服务）后，可在左侧栏或右侧辅助窗「+」菜单打开「律所工作台」。'
}

function Remove-AntigravityPlugin {
  if (-not (Test-Path $agPluginDir)) { return $false }
  $dstSkills = Join-Path $agPluginDir 'skills'
  if (Test-Path $dstSkills) {
    $item = Get-Item $dstSkills -Force
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
      cmd /c rmdir "$dstSkills" | Out-Null
    }
  }
  Remove-Item $agPluginDir -Recurse -Force
  return $true
}

if ($AntigravityOnly) {
  if ($Uninstall) {
    if (Remove-AntigravityPlugin) { Write-Host "已移除 Antigravity 插件：$agPluginDir" -ForegroundColor Green }
    else { Write-Host "未发现已安装的 Antigravity 插件：$agPluginDir" }
    exit 0
  }
  Install-AntigravityPlugin
  exit 0
}

$candidates = @(
  $InstallDir,
  "$env:LOCALAPPDATA\Programs\ZCode",
  "$env:ProgramFiles\ZCode",
  'D:\Program Files\ZCode', 'D:\ZCode', 'C:\ZCode', 'E:\ZCode'
) | Where-Object { $_ }
$install = $null
foreach ($c in $candidates) {
  if (Test-Path (Join-Path $c 'resources\glm\zcode.cjs')) { $install = (Resolve-Path $c).Path; break }
}
if (-not $install) {
  Write-Error "找不到 ZCode 安装目录。请用 -InstallDir 指定包含 resources\glm\zcode.cjs 的目录。"
}
$exe = Join-Path $install 'ZCode.exe'
Write-Host "ZCode 安装目录：$install"

$cli = Join-Path $install 'resources\glm\zcode.cjs'
# 跑 ZCode CLI：优先系统 node；没有就借 ZCode 自带运行时（ELECTRON_RUN_AS_NODE=1），无需另装 Node
function Invoke-ZCli {
  param([Parameter(ValueFromRemainingArguments = $true)][string[]]$CliArgs)
  # CLI 的成败只看 $LASTEXITCODE：Windows PowerShell 5.1 在 EAP=Stop 下，调用方一写 2>$null，
  # 原生命令的 stderr 行就被包成 NativeCommandError 直接终止脚本（重装时 marketplace add 报「已存在」即中断，
  # 走不到下面的 marketplace update）。函数内局部降为 Continue，不影响脚本其余部分。
  $ErrorActionPreference = 'Continue'
  if (Get-Command node -ErrorAction SilentlyContinue) {
    & node $cli @CliArgs
  } else {
    $prev = $env:ELECTRON_RUN_AS_NODE
    $env:ELECTRON_RUN_AS_NODE = '1'
    # ZCode.exe 是 GUI 子系统程序：PowerShell 直接调用不等它退出，$LASTEXITCODE 也不更新；经管道才会等到结束
    try { & $exe $cli @CliArgs | Out-Host } finally { $env:ELECTRON_RUN_AS_NODE = $prev }
  }
}
$startMenu = Join-Path ([Environment]::GetFolderPath('Programs')) $shortcutName
$desktopLnk = Join-Path ([Environment]::GetFolderPath('Desktop')) $shortcutName

if ($Uninstall) {
  Invoke-ZCli plugins uninstall $pluginId
  Invoke-ZCli plugins marketplace remove $marketplaceId
foreach ($l in @($startMenu, $desktopLnk)) { if (Test-Path $l) { Remove-Item $l -Force; Write-Host "已删除快捷方式：$l" } }
[Environment]::SetEnvironmentVariable('LAWDESK_ZCODE_PATH', $null, 'User')
  if (Remove-AntigravityPlugin) {
    Write-Host "已移除 Antigravity 插件：$agPluginDir" -ForegroundColor Green
  }
  Write-Host '卸载完成（案件库数据与 ~\.zcode\r-lawdesk 配置未动）。' -ForegroundColor Green
  exit 0
}

if (Get-Process -Name 'ZCode' -ErrorAction SilentlyContinue) {
  Write-Warning 'ZCode 正在运行：插件会装好，但需要完全退出 ZCode（含托盘图标）后重新打开才会加载。'
}

# ---- Node.js 检查：插件的 MCP 服务由 ZCode 以 `node mcp/server.mjs` 启动（.mcp.json），PATH 上没有 node
# 面板就读不到任何数据。安装照常进行（装 Node 后重开 ZCode 即生效），只在这里和脚本末尾醒目提示。
$nodeMin = 18
$nodeIssue = $null
$nodeCmd = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $nodeCmd) {
  $nodeIssue = '没有找到 Node.js（PATH 上没有 node）。'
} else {
  $nodeVer = $null
  try { $nodeVer = (& $nodeCmd.Source -v 2>$null | Select-Object -First 1) } catch { }
  $nodeMajor = if ("$nodeVer" -match '^v?(\d+)\.') { [int]$Matches[1] } else { 0 }
  if ($nodeMajor -lt $nodeMin) {
    $nodeIssue = "Node.js 版本过低或无法运行（检测到：$(if ($nodeVer) { $nodeVer } else { '无输出' })，需要 v$nodeMin 或更高）。"
  } else {
    Write-Host "Node.js：$nodeVer（$($nodeCmd.Source)）" -ForegroundColor Green
    if ($nodeMajor -lt 22) { Write-Host '  提示：建议用 Node.js 22 LTS 及以上——低版本读不到 ZCode 的会话索引，「正在处理」等会话信息会缺失。' }
  }
}
$nodeHelp = @"
律所工作台的核心功能（看板、建项目、归集、期限）依赖 Node.js，当前机器上不可用：
  $nodeIssue
处理办法：
  1. 到 https://nodejs.org 下载并安装 LTS 版（安装时保持勾选「Add to PATH」）；
  2. 完全退出 ZCode（含托盘图标）后重新打开——不必重跑本脚本。
"@
if ($nodeIssue) { Write-Warning $nodeHelp }

Invoke-ZCli plugins marketplace add $here 2>$null
if ($LASTEXITCODE -ne 0) { Invoke-ZCli plugins marketplace update $marketplaceId }
if ($LASTEXITCODE -eq 0) { Write-Host "已注册本地市场：$marketplaceId -> $here" -ForegroundColor Green }
Invoke-ZCli plugins install $pluginId
if ($LASTEXITCODE -ne 0) { Write-Warning "插件安装失败：$pluginId（查看上方 CLI 输出）" } else { Write-Host "已安装并启用插件：$pluginId" -ForegroundColor Green }

[Environment]::SetEnvironmentVariable('LAWDESK_ZCODE_PATH', $exe, 'User')
$ws = New-Object -ComObject WScript.Shell
$targets = @($startMenu)
if ($Desktop) { $targets += $desktopLnk }
foreach ($l in $targets) {
  $s = $ws.CreateShortcut($l)
  $s.TargetPath = "$env:WINDIR\System32\wscript.exe"
  $s.Arguments = '"' + $launcherVbs + '"'
  $s.WorkingDirectory = Split-Path $launcherVbs
  $s.IconLocation = "$exe,0"
  $s.Description = 'ZCode + 律所工作台界面增强（侧栏分类分区、自动隐藏、运行中高亮、工作台浮层）'
  $s.Save()
  Write-Host "已创建快捷方式：$l" -ForegroundColor Green
}

# ---- 任务栏归组：把 ZCode 的 AppUserModelID 写进「ZCode 律所版」快捷方式 ----
# 快捷方式目标是 wscript.exe，Windows 按目标推导出另一个应用身份，ZCode 窗口不会归到固定的律所版图标下（任务栏出现两个 Z）。
# 写入同一 AUMID 后两者合并为一个按钮。读写 .lnk 的 System.AppUserModel.ID 需要 IPropertyStore，WScript.Shell 做不到。
# Add-Type 编译失败（受限语言模式 / 缺 csc 等）在 EAP=Stop 下会终止整个脚本——插件与快捷方式此时已装好，
# 归组只是锦上添花，降级为警告；类型缺失时下面的 [LawdeskLnk]::Get/Set 各自落进 catch。
if (-not ('LawdeskLnk' -as [type])) { try {
  Add-Type -ErrorAction Stop -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class LawdeskLnk {
  [ComImport, Guid("00021401-0000-0000-C000-000000000046")] class CShellLink {}
  [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("0000010b-0000-0000-C000-000000000046")]
  interface IPersistFile {
    void GetClassID(out Guid c); [PreserveSig] int IsDirty();
    void Load([MarshalAs(UnmanagedType.LPWStr)] string f, uint mode);
    void Save([MarshalAs(UnmanagedType.LPWStr)] string f, [MarshalAs(UnmanagedType.Bool)] bool remember);
    void SaveCompleted([MarshalAs(UnmanagedType.LPWStr)] string f);
    void GetCurFile([MarshalAs(UnmanagedType.LPWStr)] out string f);
  }
  [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99")]
  interface IPropertyStore {
    void GetCount(out uint c); void GetAt(uint i, out PROPERTYKEY k);
    void GetValue(ref PROPERTYKEY k, out PROPVARIANT v); void SetValue(ref PROPERTYKEY k, ref PROPVARIANT v); void Commit();
  }
  [StructLayout(LayoutKind.Sequential, Pack = 4)] struct PROPERTYKEY { public Guid fmtid; public uint pid; }
  [StructLayout(LayoutKind.Explicit, Size = 24)] struct PROPVARIANT { [FieldOffset(0)] public ushort vt; [FieldOffset(8)] public IntPtr p; [FieldOffset(16)] public IntPtr pad; }
  [DllImport("ole32.dll")] static extern int PropVariantClear(ref PROPVARIANT pv);
  static PROPERTYKEY Key() { var k = new PROPERTYKEY(); k.fmtid = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"); k.pid = 5; return k; }
  public static string Get(string path) {
    object link = new CShellLink();
    ((IPersistFile)link).Load(path, 0);
    var k = Key(); PROPVARIANT v;
    ((IPropertyStore)link).GetValue(ref k, out v);
    string s = (v.vt == 31 && v.p != IntPtr.Zero) ? Marshal.PtrToStringUni(v.p) : null;
    PropVariantClear(ref v);
    return s;
  }
  public static void Set(string path, string id) {
    object link = new CShellLink();
    var pf = (IPersistFile)link;
    pf.Load(path, 2);
    var k = Key();
    var v = new PROPVARIANT(); v.vt = 31; v.p = Marshal.StringToCoTaskMemUni(id);
    var ps = (IPropertyStore)link;
    ps.SetValue(ref k, ref v); ps.Commit();
    pf.Save(path, true);
    PropVariantClear(ref v);
  }
}
'@
} catch { Write-Warning "任务栏归组组件加载失败，跳过（$($_.Exception.Message)）" } }
function Find-ZCodeAumid {
  # ① ZCode 官方快捷方式（开始菜单 / 已固定的任务栏图标，目标为 ZCode.exe）上登记的 AUMID
  $dirs = @([Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('CommonPrograms'),
    "$env:APPDATA\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar") | Where-Object { $_ -and (Test-Path $_) }
  foreach ($d in $dirs) {
    foreach ($f in Get-ChildItem $d -Recurse -Filter *.lnk -ErrorAction SilentlyContinue) {
      if ($f.Name -eq $shortcutName) { continue }
      try {
        if ($ws.CreateShortcut($f.FullName).TargetPath -ieq $exe) {
          $id = [LawdeskLnk]::Get($f.FullName)
          if ($id) { return $id }
        }
      } catch { }
    }
  }
  # ② 系统登记的开始菜单应用 ID（显式 AUMID 不含路径分隔符；含路径的是按 exe 推导的隐式身份，不可用）
  try {
    $app = Get-StartApps -ErrorAction Stop | Where-Object { $_.Name -like 'ZCode*' -and $_.Name -notlike '*律所版*' } | Select-Object -First 1
    if ($app -and $app.AppID -and $app.AppID -notmatch '[\\/]') { return $app.AppID }
  } catch { }
  return $null
}
$aumid = if ($ZCodeAumid) { $ZCodeAumid } else { Find-ZCodeAumid }
if ($aumid) {
  $pinDir = "$env:APPDATA\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar"
  $lnks = @($targets)
  if (Test-Path $pinDir) {
    # 已固定在任务栏的「ZCode 律所版」是快捷方式的一份副本，不会随开始菜单那份更新，单独补写；
    # 包一层 @()：无匹配时管道输出 $null，+= 会塞进一个空元素、循环里多打一条空路径警告
    $lnks += @(Get-ChildItem $pinDir -Filter *.lnk -ErrorAction SilentlyContinue |
      Where-Object { try { $ws.CreateShortcut($_.FullName).Arguments -like '*start.vbs*' } catch { $false } } |
      ForEach-Object { $_.FullName })
  }
  foreach ($l in ($lnks | Select-Object -Unique)) {
    try { [LawdeskLnk]::Set($l, $aumid); Write-Host "任务栏归组：$l -> $aumid" -ForegroundColor Green }
    catch { Write-Warning "写入 AppUserModelID 失败：$l（$($_.Exception.Message)）" }
  }
  Write-Host '若任务栏仍显示两个图标：从任务栏取消固定「ZCode 律所版」，再从开始菜单重新固定一次。'
} else {
  Write-Warning '没识别到 ZCode 的 AppUserModelID，任务栏可能出现两个图标。可在 ZCode 运行时执行 Get-StartApps | ? Name -like "ZCode*" 查看，再用 -ZCodeAumid 重跑本脚本。'
}

if ($Antigravity -or (Test-Path $agConfigRoot)) {
  Install-AntigravityPlugin
}

Write-Host ''
Write-Host '下一步：完全退出 ZCode（含托盘），然后用开始菜单里的「ZCode 律所版」打开。' -ForegroundColor Cyan
Write-Host '依赖：本仓库目录需保留在原处（本地市场与快捷方式都指向这里）。'
if ($nodeIssue) {
  # 开头的提示早已滚出屏幕：收尾再说一遍，免得「装好了却打不开面板」
  Write-Host ''
  Write-Host '!! 尚未完成：Node.js 不可用，插件装好了但面板不会有数据 !!' -ForegroundColor Red
  Write-Host $nodeHelp -ForegroundColor Yellow
}
