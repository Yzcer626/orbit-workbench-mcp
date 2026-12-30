# Windows PowerShell 5.1. Operate on the App's chrome only, never on page content.
param(
    [switch] $AppOnly,
    [switch] $PanelContext,
    [switch] $OrbitPanel,
    [switch] $ReuseTab,
    [string] $ProjectName,
    [ValidateRange(0,65535)] [int] $SmokePort = 0
)
$ErrorActionPreference = 'Stop'
$script:orbit = 'missing'
function Finish([string] $status) {
    if ($OrbitPanel) {
        if ($script:orbit -ne 'missing' -and $status -in 'opened','reused') {
            # Leave the console visible, with the verified Gemini tab beside it.
            try {
                $tab = Get-OrbitTab
                if ($tab) { $tab.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke() }
                else { $script:orbit = 'missing' }
            } catch { $script:orbit = 'missing' }
        }
        $status += '|' + $script:orbit
    }
    [Console]::OutputEncoding = [Text.Encoding]::UTF8
    [Console]::WriteLine($status)
    exit 0
}
$sessionId = [Diagnostics.Process]::GetCurrentProcess().SessionId
$exe = Join-Path $env:LOCALAPPDATA 'Programs\antigravity\Antigravity.exe'
if (!(Test-Path -LiteralPath $exe -PathType Leaf)) { Finish 'missing' }
# Load UI Automation while Windows validates the signature. No window is touched
# and no executable is started until the result has been checked.
$verify = [PowerShell]::Create()
$null = $verify.AddCommand('Get-AuthenticodeSignature').AddParameter('LiteralPath', $exe)
$check = $verify.BeginInvoke()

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
try { $sig = $verify.EndInvoke($check) } finally { $verify.Dispose() }
if ($sig.Count -ne 1 -or (Get-Item -LiteralPath $exe).VersionInfo.ProductName -ne 'Antigravity' -or $sig[0].Status -ne 'Valid' -or $sig[0].SignerCertificate.Subject -notmatch '^CN=Google LLC,') { Finish 'unverified' }
$children = [Windows.Automation.TreeScope]::Children
$descendants = [Windows.Automation.TreeScope]::Descendants
$walker = [Windows.Automation.TreeWalker]::ControlViewWalker
$visible = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::IsOffscreenProperty, $false)
function Find-UI($element, $scope, [string]$type, [string]$name = '') {
    if (!$element) { return }
    $cond = [Windows.Automation.AndCondition]::new(
        [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::$type),
        $visible
    )
    if ($name) {
        $label = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty, $name)
        $cond = [Windows.Automation.AndCondition]::new($cond, $label)
    }
    $found = $element.FindAll($scope, $cond)
    if ($found.Count -eq 0) { return }
    if ($found.Count -eq 1) { return $found[0] }
    return @($found)
}
function Find-ShallowGroups($root, [int]$maxDepth = 3) {
    if (!$root) { return }
    $skip = @('Sidebar', 'Breadcrumb', 'Response actions')
    $queue = [Collections.Generic.Queue[object]]::new()
    $queue.Enqueue(@($root, 0))
    while ($queue.Count) {
        $item = $queue.Dequeue()
        $node = $item[0]
        $depth = $item[1]
        $kids = @(Find-UI $node $children Group)
        # Side panel is the last top-level group under root; walk top level in reverse to hit it first.
        if ($depth -eq 0 -and $kids.Count -gt 1) { [Array]::Reverse($kids) }
        foreach ($child in $kids) {
            if ($skip -contains $child.Current.Name) { continue }
            $child
            if ($depth + 1 -lt $maxDepth) { $queue.Enqueue(@($child, $depth + 1)) }
        }
    }
}
function Wait-For($query, $seconds = 2) {
    $deadline = [DateTime]::UtcNow.AddSeconds($seconds)
    do {
        try { $result = & $query } catch [Windows.Automation.ElementNotAvailableException], [UriFormatException] { $result = $null }
        if ($result) { return $result }
        Start-Sleep -Milliseconds 55
    } while ([DateTime]::UtcNow -lt $deadline)
}
function Get-AppProcesses {
    Get-Process -Name Antigravity -ErrorAction SilentlyContinue | Where-Object { $_.SessionId -eq $sessionId -and $_.Path -eq $exe }
}
function Get-Window {
    $apps = @(Get-AppProcesses | Where-Object { $_.MainWindowHandle -ne 0 })
    if ($apps.Count -gt 1) { Finish 'ambiguous' }
    if ($apps.Count) {
        # Electron can own multiple top-level windows in one process.
        $filter = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ProcessIdProperty, [int]$apps[0].Id)
        # Electron tooltips share the App's window class and can even become
        # MainWindowHandle, but are UIA panes, not independent App windows.
        $windows = @([Windows.Automation.AutomationElement]::RootElement.FindAll($children, $filter) | Where-Object {
            $_.Current.ClassName -eq 'Chrome_WidgetWin_1' -and $_.Current.ControlType -eq [Windows.Automation.ControlType]::Window
        })
        if ($windows.Count -gt 1) { Finish 'ambiguous' }
        if ($windows.Count) { return [IntPtr]$windows[0].Current.NativeWindowHandle }
    }
}
function Test-AppRunning {
    # The App can be running before its window is ready. Electron workers and
    # agy-node sidecars use the same executable and can outlive the App.
    $apps = @(Get-AppProcesses)
    if (!$apps.Count) { return $false }
    try {
        $filter = "Name = 'Antigravity.exe' AND SessionId = $sessionId"
        $processes = Get-CimInstance Win32_Process -Filter $filter -Property ProcessId,CommandLine -ErrorAction Stop
        $workers = @($processes | Where-Object {
            $_.CommandLine -match '\s--type=|\s--import=\S*[/\\]sidecar_sdk[/\\]|\s"?sidecars[/\\]'
        })
        return [bool]($apps | Where-Object { !$_.HasExited -and $_.Id -notin $workers.ProcessId })
    } catch {
        # If process details are unavailable, wait rather than launch twice.
        return $true
    }
}
function Get-OrStartWindow {
    $hwnd = Get-Window
    if ($hwnd) { return $hwnd }
    if (!(Test-AppRunning)) {
        # Visible on purpose: the local user requested this interactive application.
        Start-Process -FilePath $exe -WorkingDirectory (Split-Path $exe)
    }
    return Wait-For { Get-Window } 24
}
function Get-Toolbar {
    $win = [Windows.Automation.AutomationElement]::FromHandle($hwnd)
    # Find the shell root first; scanning all descendants of a long conversation
    # or a loaded web page for each poll can take seconds over UI Automation.
    $condition = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::AutomationIdProperty, 'root')
    $bar = $win.FindFirst($descendants, $condition)
    if (!$bar -or !(Find-UI $bar $children Button 'Application Menu')) { return }
    $doc = $walker.GetParent($walker.GetParent($bar))
    if ($doc.Current.ControlType -ne [Windows.Automation.ControlType]::Document) { return }
    $origin = [uri]$doc.GetCurrentPropertyValue([Windows.Automation.ValuePattern]::ValueProperty)
    if ($origin.Host -eq '127.0.0.1' -and (Find-UI $bar $children Button 'Toggle Sidebar')) { return $bar }
}
function Find-ProjectPicker([string]$exact = '') {
    $candidates = @()
    foreach ($container in (@($bar) + @(Find-ShallowGroups $bar 4))) {
        foreach ($btn in @(Find-UI $container $children Button $exact)) {
            if ($exact -or $btn.Current.Name.StartsWith('Select project, current: ')) { $candidates += $btn }
        }
    }
    return $candidates
}
# Read only the signed App's outer route (and the home screen's selected project).
# A history click need not emit a lifecycle hook. Never start, focus or navigate a window.
if ($PanelContext) {
    try {
        $hwnd = Get-Window
        if (!$hwnd) { Finish 'missing' }
        $bar = Get-Toolbar
        if (!$bar) { Finish 'unsupported' }
        $doc = $walker.GetParent($walker.GetParent($bar))
        $url = [uri]$doc.GetCurrentPropertyValue([Windows.Automation.ValuePattern]::ValueProperty)
        if ($url.AbsolutePath -match '^/c/([0-9a-fA-F-]{36})/?$') { Finish $Matches[1] }
        if ($url.AbsolutePath -eq '/') {
            $picker = @(Find-ProjectPicker)
            if ($picker.Count -eq 1) {
                $selected = $picker[0].Current.Name.Substring('Select project, current: '.Length).Trim()
                if ($selected) { Finish ('project:' + $selected) }
            }
            Finish 'global'
        }
        if ($url.AbsolutePath.StartsWith('/view/')) { Finish 'global' }
    } catch {}
    Finish 'unsupported'
}
function Invoke-Button($button) {
    if (!$button -or $button.Count -gt 1) { Finish 'unsupported' }
    $button.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
}
function Get-Address {
    # Address bar: root > side pane > browser groups > toolbar. Never enter
    # nested documents (including a page which imitates the browser controls).
    $skip = @('Sidebar', 'Breadcrumb')
    $panes = @(Find-UI $bar $children Group)
    if ($panes.Count -gt 1) { [Array]::Reverse($panes) }
    foreach ($pane in $panes) {
        if ($skip -contains $pane.Current.Name) { continue }
        foreach ($browser in @(Find-UI $pane $children Group)) {
            foreach ($strip in @(Find-UI $browser $children Group)) {
                $box = Find-UI $strip $children ComboBox 'Address bar'
                if ($box -and (Find-UI $strip $children Button 'Open in external browser') -and (Find-UI $strip $children Button 'Back')) { return $box }
            }
        }
    }
}
function Get-LaunchGroup {
    # Walk only shallow chrome groups so long conversations and loaded pages are never scanned.
    foreach ($group in (Find-ShallowGroups $bar 4)) {
        if (!(Find-UI $group $children Button 'Browser')) { continue }
        # Overview has Review; the 2.43 new-tab chooser has Open File instead.
        if (!(Find-UI $group $children Button 'Terminal')) { continue }
        if (!(Find-UI $group $children Button 'Open File') -and !(Find-UI $group $children Button 'Review')) { continue }
        return $group
    }
}
function Find-PluginsMenu {
    $menu = Find-UI $bar $children Menu 'Plugins'
    if ($menu) { return $menu }
    foreach ($group in (Find-ShallowGroups $bar 6)) {
        $menu = Find-UI $group $children Menu 'Plugins'
        if ($menu) { return $menu }
    }
    $doc = $walker.GetParent($walker.GetParent($bar))
    if ($doc) {
        $menu = Find-UI $doc $children Menu 'Plugins'
        if ($menu) { return $menu }
    }
    $cond = [Windows.Automation.AndCondition]::new(
        [Windows.Automation.AndCondition]::new(
            [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::Menu),
            [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty, 'Plugins')
        ),
        $visible
    )
    return $bar.FindFirst($descendants, $cond)
}
function Open-Chooser {
    $new = Find-UI $bar $children Button 'New Tab'
    if ($new) { Invoke-Button $new }
    return Wait-For { Get-LaunchGroup }
}
function Get-OrbitTab {
    if (Find-UI $bar $children Button 'Close Orbit Workbench') {
        $tabs = @(Find-UI $bar $children Button 'Orbit Workbench')
        if ($tabs.Count -eq 1) { return $tabs[0] }
    }
}
function Open-Orbit {
    $tab = Get-OrbitTab
    if ($tab) {
        $script:orbit = 'reused'
        if ($AppOnly) { Invoke-Button $tab }
        return
    }
    $group = Open-Chooser
    $plugins = Find-UI $group $children Button 'Plugins'
    if (!$plugins -or $plugins.Count -gt 1) { return }
    $popup = $plugins.GetCurrentPattern([Windows.Automation.ExpandCollapsePattern]::Pattern)
    $popup.Expand()
    try {
        $menu = Wait-For { Find-PluginsMenu } 2
        if (!$menu -or $menu.Count -gt 1) { return }
        $entry = @(Find-UI $menu $descendants MenuItem 'Orbit Workbench')
        if ($entry.Count -ne 1) { return }
        Invoke-Button $entry[0]
        if (Wait-For { Get-OrbitTab } 4) { $script:orbit = 'opened' }
    } finally {
        try { if ($popup.Current.ExpandCollapseState -eq 'Expanded') { $popup.Collapse() } } catch {}
    }
}
function Get-SidePanel {
    $toggle = Find-UI $bar $children Button 'Toggle Side Panel'
    if ($toggle) { return $toggle }
    # Global plugin/marketplace views do not have a browser pane. Navigate only
    # to the App's empty home route, never to an existing conversation.
    $sidebar = Find-UI $bar $children Button 'Toggle Sidebar'
    $state = $sidebar.GetCurrentPattern([Windows.Automation.ExpandCollapsePattern]::Pattern)
    if ($state.Current.ExpandCollapseState -eq 'Collapsed') { $state.Expand() }
    $link = Wait-For {
        $matches = @()
        foreach ($parent in @(Find-UI $bar $children Group)) {
            $found = @(Find-UI $parent $children Hyperlink 'New Conversation')
            if ($found.Count -eq 1 -and (Find-UI $parent $children Hyperlink 'Plugins')) { $matches += $found[0] }
        }
        if ($matches.Count -eq 1) { return $matches[0] }
    } 1
    if (!$link) { return }
    $doc = $walker.GetParent($walker.GetParent($bar))
    $origin = [uri]$doc.GetCurrentPropertyValue([Windows.Automation.ValuePattern]::ValueProperty)
    $href = [uri]$link.GetCurrentPropertyValue([Windows.Automation.ValuePattern]::ValueProperty)
    if ($href.AbsoluteUri -ne ($origin.GetLeftPart([UriPartial]::Authority) + '/')) { return }
    Invoke-Button $link
    return Wait-For { Find-UI $bar $children Button 'Toggle Side Panel' }
}
function Is-Target($box) {
    if (!$box) { return $false }
    $url = $box.GetCurrentPropertyValue([Windows.Automation.ValuePattern]::ValueProperty)
    if ($SmokePort) { return $url -ceq $target }
    $focus = [Windows.Automation.AutomationElement]::FocusedElement
    if ($focus -and $focus.Current.ControlType -eq [Windows.Automation.ControlType]::ListItem) { return $false }
    return $url -imatch '^(?:https://)?gemini\.google\.com(?:/|$)'
}
function Select-Project {
    # Never open a conversation or create a project to force a match.
    $picker = @(Find-ProjectPicker)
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
    if (!(Wait-For { Find-ProjectPicker "Select project, current: $ProjectName" })) { Finish 'project' }
}
function Find-ExistingTargetTab {
    $tabs = @(Find-UI $bar $children Button)
    $names = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    foreach ($tab in $tabs) {
        $n = $tab.Current.Name
        if ($n) { $null = $names.Add($n) }
    }
    $closeable = @()
    foreach ($tab in $tabs) {
        $name = $tab.Current.Name
        if (!$name -or $name -ceq 'Orbit Workbench') { continue }
        if ($names.Contains('Close ' + $name)) { $closeable += $tab }
    }
    $checked = @{}
    foreach ($tab in $closeable) {
        if ($tab.Current.Name -notmatch $title) { continue }
        $checked[$tab.Current.Name] = $true
        # When keeping the Orbit panel visible, a title-matched Gemini tab already exists;
        # avoid switching away and flashing tabs just to re-check it.
        if (!$SmokePort -and $OrbitPanel -and $script:orbit -ne 'missing') { return $true }
        Invoke-Button $tab
        if (Wait-For { Is-Target (Get-Address) } 2) { return $true }
    }
    if ($SmokePort) { return $false }
    $nonBrowser = @('Terminal', 'Review', 'Open File', 'Browser', 'Artifacts', 'Files')
    foreach ($tab in $closeable) {
        $name = $tab.Current.Name
        if ($checked[$name] -or $nonBrowser -contains $name) { continue }
        Invoke-Button $tab
        $box = Wait-For { Get-Address } 0.6
        if (Is-Target $box) { return $true }
    }
    return $false
}
function Open-Browser {
    $hwnd = Get-OrStartWindow
    if (!$hwnd) { Finish 'timeout' }
    if ([OrbitWindow]::IsIconic($hwnd)) { $null = [OrbitWindow]::ShowWindowAsync($hwnd, 9) }
    $null = [OrbitWindow]::SetForegroundWindow($hwnd)
    if ($AppOnly -and !$ProjectName -and !$OrbitPanel) { Finish 'app' }
    $bar = Wait-For { Get-Toolbar } 8
    if (!$bar) { Finish 'unsupported' }
    $panel = Get-SidePanel
    if (!$panel) { Finish 'unsupported' }
    if ($ProjectName) { Select-Project }
    if ($AppOnly -and !$OrbitPanel) { Finish 'app' }
    $target = 'https://gemini.google.com/app'
    $title = '(?i)(?:^|[\s\-|\u00B7\u2014\u2013])(?:Google\s+)?Gemini(?:$|[\s\-|\u00B7\u2014\u2013])|gemini\.google\.com'
    if ($SmokePort) {
        if ($SmokePort -lt 1024 -or $SmokePort -in 4317,4318) { Finish 'unsupported' }
        $target = "http://127.0.0.1:$SmokePort/orbit-browser-check"
        $title = '^Orbit Browser Check$'
    }
    $toggle = $panel.GetCurrentPattern([Windows.Automation.ExpandCollapsePattern]::Pattern)
    if ($toggle.Current.ExpandCollapseState -eq 'Collapsed') {
        $toggle.Expand()
        $null = Wait-For { (Find-UI $bar $children Button 'New Tab') -or (Get-LaunchGroup) }
    }
    $active = !$AppOnly -and $ReuseTab -and (Is-Target (Get-Address))
    if ($OrbitPanel) {
        try { Open-Orbit } catch { $script:orbit = 'missing' }
    }
    if ($AppOnly) { Finish 'app' }
    if ($active) { Finish 'reused' }
    if ($ReuseTab -and (Find-ExistingTargetTab)) { Finish 'reused' }
    $group = Open-Chooser
    Invoke-Button (Find-UI $group $children Button 'Browser')
    $box = Wait-For { Get-Address }
    if (!$box) { Finish 'unsupported' }
    $value = $box.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern)
    # The default page can briefly reclaim focus during the first navigation.
    $focused = Wait-For {
        if ($value.Current.Value -notmatch '^(?:https://(?:www\.)?google\.com/?(?:\?zx=[a-zA-Z0-9_-]+)?|about:blank)?$') { Finish 'manual' }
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
    } 6
    if ($opened) { Finish 'opened' }
    Finish 'manual'
}
$mutex = [Threading.Mutex]::new($false, 'Local\OrbitAntigravityLauncher')
try {
    try { if (!$mutex.WaitOne(0)) { Finish 'busy' } } catch [Threading.AbandonedMutexException] {}
    try { Open-Browser } finally { $mutex.ReleaseMutex() }
} catch { Finish 'unsupported' } finally { $mutex.Dispose() }