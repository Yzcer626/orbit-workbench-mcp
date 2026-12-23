# Windows PowerShell 5.1, STA. Return just the selected path, never a listing.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Windows.Forms
[Windows.Forms.Application]::EnableVisualStyles()
$owner = [Windows.Forms.Form]::new()
$picker = [Windows.Forms.FolderBrowserDialog]::new()
try {
    # The service has no visible console to own the modal window.
    $owner.ShowInTaskbar = $false
    $owner.Opacity = 0
    $owner.TopMost = $true
    $owner.Show()
    $picker.Description = $env:ORBIT_PICK_TITLE
    $picker.ShowNewFolderButton = $false
    if ($picker.ShowDialog($owner) -eq [Windows.Forms.DialogResult]::OK) {
        [Console]::Write($picker.SelectedPath)
    }
} finally {
    $picker.Dispose()
    $owner.Dispose()
}
