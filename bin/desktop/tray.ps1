param(
  [Parameter(Mandatory=$true)][string]$StateDir,
  [ValidateSet('Install','Show','Remove','Check')][string]$Mode = 'Show'
)
$ErrorActionPreference = 'Stop'
$marker = Join-Path $StateDir '.maestro-tray'
$folder = if ($Mode -eq 'Check') { $StateDir } else { [Environment]::GetFolderPath('DesktopDirectory') }
if (-not $folder) { throw 'Desktop folder unavailable' }
$link = Join-Path $folder 'Kotodama Maestro.lnk'
$icon = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..\docs\brand\icons\favicon.ico')).Path
$exe = Join-Path $PSHOME 'powershell.exe'
$arguments = '-NoProfile -NonInteractive -STA -WindowStyle Hidden -File "{0}" -StateDir "{1}" -Mode Show' -f $PSCommandPath,$StateDir
$shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($link)
$owned = $shortcut.TargetPath -eq $exe -and $shortcut.Arguments -eq $arguments
if ($Mode -eq 'Remove') {
  if ($owned) { Remove-Item -LiteralPath $link }
  Remove-Item -LiteralPath $marker -Force -ErrorAction SilentlyContinue
  return
}

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
if ($Mode -ne 'Show') {
  if ((Test-Path -LiteralPath $link) -and -not $owned) { throw "Shortcut already exists at $link" }
  $shortcut.TargetPath = $exe
  $shortcut.Arguments = $arguments
  $shortcut.WorkingDirectory = $StateDir
  $shortcut.IconLocation = "$icon,0"
  $shortcut.Description = 'Kotodama Maestro'
  $shortcut.Save()
  if ($Mode -eq 'Install') {
    Set-Content -LiteralPath $marker -Value $arguments -Encoding UTF8
    Start-Process -FilePath $link
    return
  }
}

$mutex = [Threading.Mutex]::new($false, 'Local\KotodamaMaestroTray')
if (-not $mutex.WaitOne(0)) { $mutex.Dispose(); return }
# Load into memory so updating the app never has to replace a locked icon.
$stream = [IO.MemoryStream]::new([IO.File]::ReadAllBytes($icon))
$tray = New-Object System.Windows.Forms.NotifyIcon
$menu = New-Object System.Windows.Forms.ContextMenuStrip
$timer = New-Object System.Windows.Forms.Timer
try {
  $tray.Icon = [Drawing.Icon]::new($stream)
  $tray.Text = 'Kotodama Maestro'
  $menu.Items.Add($tray.Text).Enabled = $false
  [void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))
  $menu.Items.Add('打开日志目录').add_Click({ Invoke-Item -LiteralPath (Join-Path $StateDir 'logs') })
  $menu.Items.Add('打开数据目录').add_Click({ Invoke-Item -LiteralPath $StateDir })
  [void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))
  $menu.Items.Add('退出图标（网关继续运行）').add_Click({ [Windows.Forms.Application]::ExitThread() })
  $tray.ContextMenuStrip = $menu
  $tray.add_DoubleClick({ Invoke-Item -LiteralPath (Join-Path $StateDir 'logs') })
  if ($Mode -eq 'Check') {
    $saved = (New-Object -ComObject WScript.Shell).CreateShortcut($link)
    if ($menu.Items.Count -ne 6 -or $saved.Arguments -ne $arguments -or $saved.IconLocation.Split(',')[0] -ne $icon) {
      throw 'Invalid tray menu or shortcut'
    }
    return
  }
  $timer.Interval = 5000
  $timer.add_Tick({ if (-not (Test-Path -LiteralPath $marker)) { [Windows.Forms.Application]::ExitThread() } })
  $timer.Start()
  $tray.Visible = $true
  [Windows.Forms.Application]::Run()
} finally {
  $timer.Dispose()
  $tray.Visible = $false
  if ($tray.Icon) { $tray.Icon.Dispose() }
  $tray.Dispose()
  $menu.Dispose()
  $stream.Dispose()
  $mutex.ReleaseMutex()
  $mutex.Dispose()
}
