# Windows PowerShell 5.1. Operate on the App's chrome only, never on page content.
param(
    [switch] $AppOnly,
    [switch] $ReuseTab,
    [string] $ProjectName,
    [ValidateRange(0,65535)] [int] $SmokePort = 0
)
$ErrorActionPreference = 'Stop'
function Finish([string] $status) {
    [Console]::WriteLine($status)
    exit 0
}
$exe = Join-Path $env:LOCALAPPDATA 'Programs\antigravity\Antigravity.exe'
if (!(Test-Path -LiteralPath $exe -PathType Leaf)) { Finish 'missing' }
$sig = Get-AuthenticodeSignature -LiteralPath $exe
if ((Get-Item -LiteralPath $exe).VersionInfo.ProductName -ne 'Antigravity' -or $sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notmatch '^CN=Google LLC,') { Finish 'unverified' }

Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class OrbitWindow {
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr w);
    [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr w, int n);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr w);
}
"@
$children = [Windows.Automation.TreeScope]::Children
$descendants = [Windows.Automation.TreeScope]::Descendants
$walker = [Windows.Automation.TreeWalker]::ControlViewWalker
function Find-UI($element, $scope, [string]$type, [string]$name = '') {
    if (!$element) { return }
    $cond = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::$type)
    if ($name) {
        $label = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty, $name)
        $cond = [Windows.Automation.AndCondition]::new($cond, $label)
    }
    $element.FindAll($scope, $cond) | Where-Object { !$_.Current.IsOffscreen }
}
function Wait-For($query, $seconds = 4) {
    $deadline = [DateTime]::UtcNow.AddSeconds($seconds)
    do {
        $result = & $query
        if ($result) { return $result }
        Start-Sleep -Milliseconds 150
    } while ([DateTime]::UtcNow -lt $deadline)
}
function Get-Window {
    $apps = @(Get-Process -Name Antigravity -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 -and $_.Path -eq $exe })
    if ($apps.Count -gt 1) { Finish 'ambiguous' }
    if ($apps.Count) {
        # Electron can own multiple top-level windows in one process.
        $filter = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ProcessIdProperty, [int]$apps[0].Id)
        $windows = @([Windows.Automation.AutomationElement]::RootElement.FindAll($children, $filter) | Where-Object { $_.Current.ClassName -eq 'Chrome_WidgetWin_1' })
        if ($windows.Count -gt 1) { Finish 'ambiguous' }
        if ($windows.Count -and $windows[0].Current.NativeWindowHandle -eq $apps[0].MainWindowHandle.ToInt32()) { return $apps[0].MainWindowHandle }
    }
}
function Get-Toolbar {
    $win = [Windows.Automation.AutomationElement]::FromHandle($hwnd)
    foreach ($menu in (Find-UI $win $descendants Button 'Application Menu')) {
        $bar = $walker.GetParent($menu)
        if ($bar.Current.AutomationId -ne 'root') { continue }
        $doc = $walker.GetParent($walker.GetParent($bar))
        if ($doc.Current.ControlType -ne [Windows.Automation.ControlType]::Document) { continue }
        $origin = [uri]$doc.GetCurrentPropertyValue([Windows.Automation.ValuePattern]::ValueProperty)
        if ($origin.Host -eq '127.0.0.1' -and (Find-UI $bar $children Button 'Toggle Side Panel')) { return $bar }
    }
}
function Invoke-Button($button) {
    if (!$button -or $button.Count -gt 1) { Finish 'unsupported' }
    $button.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
}
function Get-Address {
    foreach ($box in (Find-UI $bar $descendants ComboBox 'Address bar')) {
        $strip = $walker.GetParent($box)
        if ((Find-UI $strip $children Button 'Open in external browser') -and (Find-UI $strip $children Button 'Back')) { return $box }
    }
}
function Get-BrowserButton {
    foreach ($button in (Find-UI $bar $descendants Button 'Browser')) {
        $group = $walker.GetParent($button)
        if ((Find-UI $group $children Button 'Review') -and (Find-UI $group $children Button 'Terminal')) { return $button }
    }
}
function Is-Target($box) {
    if (!$box) { return $false }
    $url = $box.GetCurrentPropertyValue([Windows.Automation.ValuePattern]::ValueProperty)
    if ($SmokePort) { return $url -ceq $target }
    if (Find-UI ($walker.GetParent($box)) $descendants ListItem | Where-Object { $_.Current.HasKeyboardFocus }) { return $false }
    return $url -cmatch '^https://gemini\.google\.com(?:/|$)'
}
function Select-Project {
    # Never open a conversation or create a project to force a match.
    $picker = @(Find-UI $bar $descendants Button | Where-Object { $_.Current.Name.StartsWith('Select project, current: ') })
    if ($picker.Count -ne 1) { Finish 'project' }
    if ($picker[0].Current.Name -ceq "Select project, current: $ProjectName") { return }
    $picker[0].GetCurrentPattern([Windows.Automation.ExpandCollapsePattern]::Pattern).Expand()
    $items = @(Wait-For {
        Find-UI $bar $descendants MenuItem $ProjectName
        Find-UI $bar $descendants ListItem $ProjectName
    })
    if ($items.Count -ne 1) {
        $picker[0].GetCurrentPattern([Windows.Automation.ExpandCollapsePattern]::Pattern).Collapse()
        Finish 'project'
    }
    Invoke-Button $items[0]
    if (!(Wait-For { Find-UI $bar $descendants Button "Select project, current: $ProjectName" })) { Finish 'project' }
}
function Open-Browser {
    $hwnd = Get-Window
    if (!$hwnd) {
        # Visible on purpose: the local user requested this interactive application.
        Start-Process -FilePath $exe -WorkingDirectory (Split-Path $exe)
        $hwnd = Wait-For { Get-Window } 24
    }
    if (!$hwnd) { Finish 'timeout' }
    if ([OrbitWindow]::IsIconic($hwnd)) { $null = [OrbitWindow]::ShowWindowAsync($hwnd, 9) }
    $null = [OrbitWindow]::SetForegroundWindow($hwnd)
    if ($AppOnly -and !$ProjectName) { Finish 'app' }
    $bar = Wait-For { Get-Toolbar } 16
    if (!$bar) { Finish 'unsupported' }
    if ($ProjectName) { Select-Project }
    if ($AppOnly) { Finish 'app' }
    $target = 'https://gemini.google.com/app'
    $title = '^(?:Google Gemini|Gemini)(?:$| [-|])'
    if ($SmokePort) {
        if ($SmokePort -lt 1024 -or $SmokePort -in 4317,4318) { Finish 'unsupported' }
        $target = "http://127.0.0.1:$SmokePort/orbit-browser-check"
        $title = '^Orbit Browser Check$'
    }
    $panel = Find-UI $bar $children Button 'Toggle Side Panel'
    $toggle = $panel.GetCurrentPattern([Windows.Automation.ExpandCollapsePattern]::Pattern)
    if ($toggle.Current.ExpandCollapseState -eq 'Collapsed') {
        $toggle.Expand()
        $null = Wait-For { (Find-UI $bar $children Button 'New Tab') -or (Get-BrowserButton) }
    }
    if ($ReuseTab) {
        if (Is-Target (Get-Address)) { Finish 'reused' }
        foreach ($tab in (Find-UI $bar $children Button)) {
            if ($tab.Current.Name -cnotmatch $title) { continue }
            if (!(Find-UI $bar $children Button ('Close ' + $tab.Current.Name))) { continue }
            Invoke-Button $tab
            if (Wait-For { Is-Target (Get-Address) } 2) { Finish 'reused' }
        }
    }
    $button = Get-BrowserButton
    if (!$button) {
        Invoke-Button (Find-UI $bar $children Button 'New Tab')
        $button = Wait-For { Get-BrowserButton }
    }
    Invoke-Button $button
    $box = Wait-For { Get-Address }
    if (!$box) { Finish 'unsupported' }
    $value = $box.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern)
    # The default page can briefly reclaim focus during the first navigation.
    $focused = Wait-For {
        if ($value.Current.Value -notmatch '^(?:https://(?:www\.)?google\.com/?|about:blank)?$') { Finish 'manual' }
        if (!$box.Current.HasKeyboardFocus) { $box.SetFocus() }
        $box.Current.HasKeyboardFocus
    }
    if (!$focused) { Finish 'focus' }
    $value.SetValue($target)
    if (!(Wait-For { $value.Current.Value -ceq $target } 2)) { Finish 'manual' }
    # The App moves accessibility focus to its first autocomplete option.
    # Invoke the exact URL within this control's toolbar. Never send global keys.
    $strip = $walker.GetParent($box)
    $labels = @($target, ('Google Gemini ' + [char]0x2014 + ' ' + $target), ('Gemini ' + [char]0x2014 + ' ' + $target))
    $choice = Wait-For {
        Find-UI $strip $descendants ListItem | Where-Object { $_.Current.HasKeyboardFocus -and $labels -ccontains $_.Current.Name }
    }
    if (!$choice -or $value.Current.Value -cne $target) { Finish 'manual' }
    Invoke-Button $choice
    # A typed URL alone is not a successful navigation: require a matching tab title too.
    $opened = Wait-For {
        if (!(Is-Target (Get-Address))) { return }
        Find-UI $bar $children Button | Where-Object { $_.Current.Name -cmatch $title }
    } 10
    if ($opened) { Finish 'opened' }
    Finish 'manual'
}
$mutex = [Threading.Mutex]::new($false, 'Local\OrbitAntigravityLauncher')
try {
    try { if (!$mutex.WaitOne(0)) { Finish 'busy' } } catch [Threading.AbandonedMutexException] {}
    try { Open-Browser } finally { $mutex.ReleaseMutex() }
} catch { Finish 'unsupported' } finally { $mutex.Dispose() }