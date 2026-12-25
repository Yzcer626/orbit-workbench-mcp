# Load only the launch decision functions. Never touch the real desktop.
$ErrorActionPreference = 'Stop'
$file = Join-Path $PSScriptRoot '..\platform\windows\antigravity.ps1'
$errors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($file, [ref]$null, [ref]$errors)
if ($errors) { throw $errors[0] }
$ast.FindAll({
    param($node)
    $node -is [Management.Automation.Language.FunctionDefinitionAst] -and
        $node.Name -in 'Get-AppProcesses','Test-AppRunning','Get-OrStartWindow'
}, $false) | ForEach-Object { . ([scriptblock]::Create($_.Extent.Text)) }

$sessionId = 1
$exe = 'C:\App\Antigravity.exe'
function Get-Process { $candidates }
function Get-CimInstance {
    if ($unavailable) { throw 'CIM unavailable' }
    $candidates
}
function Start-Process { $script:starts++ }
function Get-Window { $script:window }
function Wait-For($query, $seconds) {
    if ($seconds -ne 24) { throw 'Expected a bounded wait' }
    $script:waits++
    $script:window = $later
    & $query
}
function Check($case, $candidates, $expectedStarts, $initial = 0, $later = 42, $unavailable = $false) {
    $script:starts = $script:waits = 0
    $script:window = $initial
    $result = Get-OrStartWindow
    if ($script:starts -ne $expectedStarts -or $script:waits -ne [int](!$initial) -or $result -ne $script:window) {
        throw "${case}: starts=$script:starts waits=$script:waits window=$result"
    }
}
function App($id, $argsText, $session = 1, $path = $exe) {
    [pscustomobject]@{ Id = $id; ProcessId = $id; Path = $path; SessionId = $session; CommandLine = $argsText }
}
$main = App 1 $exe
$workers = @(
    App 2 "$exe --type=renderer"
    App 3 "$exe --import=file:///lib/sidecar_sdk/register_loader.js dist/server.cjs"
    App 4 "$exe sidecars/viewer/dist/mcp_entry.cjs"
)
Check 'cold start' @() 1
Check 'existing window' @($main) 0 -initial 17
Check 'starting' ($workers + $main) 0
Check 'timeout' @($main) 0 -later 0
Check 'workers alone' $workers 1
Check 'unknown process details' $workers 0 -unavailable $true
Check 'other session or installation' @((App 5 $exe 2), (App 6 $exe 1 'D:\Other\Antigravity.exe')) 1

$titlePattern = '(?i)(?:^|[\s\-|\u00B7\u2014\u2013])(?:Google\s+)?Gemini(?:$|[\s\-|\u00B7\u2014\u2013])|gemini\.google\.com'
$emDash = [char]0x2014
$midDot = [char]0x00B7
foreach ($good in @('Google Gemini', 'Gemini', 'Gemini - Chat', "Chat Title - Google Gemini", "Google Gemini $emDash Orbit", "Gemini $midDot Chat", 'gemini.google.com/app')) {
    if ($good -notmatch $titlePattern) { throw "Expected title match: $good" }
}
foreach ($bad in @('Orbit Workbench', 'Terminal', 'Review', 'MyGeminiClone')) {
    if ($bad -match $titlePattern) { throw "Unexpected title match: $bad" }
}
$urlPattern = '^(?:https://)?gemini\.google\.com(?:/|$)'
foreach ($good in @('https://gemini.google.com', 'https://gemini.google.com/app', 'https://gemini.google.com/u/1/app/abc', 'gemini.google.com/app')) {
    if ($good -inotmatch $urlPattern) { throw "Expected URL match: $good" }
}
foreach ($bad in @('https://gemini.google.com.evil.com/app', 'https://example.com/gemini.google.com', 'http://gemini.google.com/app')) {
    if ($bad -imatch $urlPattern) { throw "Unexpected URL match: $bad" }
}
