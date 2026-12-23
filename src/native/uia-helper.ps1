$ErrorActionPreference = 'Stop'
$WarningPreference = 'SilentlyContinue'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

$utf8 = New-Object System.Text.UTF8Encoding($false)
[Console]::InputEncoding = $utf8
[Console]::OutputEncoding = $utf8
$stdout = New-Object System.IO.StreamWriter([Console]::OpenStandardOutput(), $utf8)
$stdout.AutoFlush = $true
$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker

function Send-Response($value) {
  $stdout.WriteLine(($value | ConvertTo-Json -Compress -Depth 6))
}

while (($line = [Console]::In.ReadLine()) -ne $null) {
  $id = $null
  try {
    $request = $line | ConvertFrom-Json
    $id = $request.id
    if ($request.cmd -eq 'ping') {
      Send-Response ([pscustomobject]@{ id = $id; ok = $true; pong = $true })
      continue
    }
    if ($request.cmd -ne 'snapshot') { throw 'unsupported command' }

    $hwnd = [IntPtr]([long]$request.hwnd)
    $budget = if ($request.budgetMs) { [int]$request.budgetMs } else { 220 }
    $maxNodes = if ($request.maxNodes) { [int]$request.maxNodes } else { 350 }
    $maxDepth = if ($request.maxDepth) { [int]$request.maxDepth } else { 14 }
    $stopwatch = [System.Diagnostics.Stopwatch]::StartNew()
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
    $nodes = New-Object System.Collections.ArrayList
    $queue = New-Object System.Collections.Queue

    $first = $walker.GetFirstChild($root)
    while ($null -ne $first -and $queue.Count -lt 2000 -and $stopwatch.ElapsedMilliseconds -lt $budget) {
      $queue.Enqueue([pscustomobject]@{ element = $first; depth = 1 })
      $first = $walker.GetNextSibling($first)
    }

    $depthLimited = $false
    $readFailed = $false
    $visited = 0
    while ($queue.Count -gt 0 -and $nodes.Count -lt $maxNodes -and $visited -lt 2000 -and $stopwatch.ElapsedMilliseconds -lt $budget) {
      $entry = $queue.Dequeue()
      $visited++
      $element = $entry.element
      $tabOwner = $entry.tabOwner
      try {
        $current = $element.Current
        if ($request.tabsOnly -and $current.ControlType -eq [System.Windows.Automation.ControlType]::Document) { continue }
        $name = [string]$current.Name
        if ($request.tabsOnly -and $current.ControlType -eq [System.Windows.Automation.ControlType]::TabItem) { $tabOwner = $visited }
        $rect = $current.BoundingRectangle
        $finite = ($rect.X -eq $rect.X) -and ($rect.Y -eq $rect.Y) -and ($rect.Width -eq $rect.Width) -and ($rect.Height -eq $rect.Height)
        if (($name -or $current.ControlType -eq [System.Windows.Automation.ControlType]::Button -or $current.ControlType -eq [System.Windows.Automation.ControlType]::Slider) -and -not $current.IsOffscreen -and -not $rect.IsEmpty -and $finite -and $rect.Width -gt 0 -and $rect.Height -gt 0) {
          $nodes.Add([pscustomobject]@{
            name = $name
            type = ($current.ControlType.ProgrammaticName -replace '^ControlType\.', '')
            automationId = [string]$current.AutomationId
            x = [int][Math]::Round($rect.X)
            y = [int][Math]::Round($rect.Y)
            w = [int][Math]::Round($rect.Width)
            h = [int][Math]::Round($rect.Height)
            tabOwner = $tabOwner
            focused = [bool]$current.HasKeyboardFocus
            enabled = [bool]$current.IsEnabled
          }) | Out-Null
        }
      } catch { $readFailed = $true }

      if ($entry.depth -ge $maxDepth) { $depthLimited = $true }
      if ($entry.depth -lt $maxDepth -and $stopwatch.ElapsedMilliseconds -lt $budget) {
        try {
          $child = $walker.GetFirstChild($element)
          while ($null -ne $child -and $queue.Count -lt 2000 -and $stopwatch.ElapsedMilliseconds -lt $budget) {
            $queue.Enqueue([pscustomobject]@{ element = $child; depth = $entry.depth + 1; tabOwner = $tabOwner })
            $child = $walker.GetNextSibling($child)
          }
        } catch { $readFailed = $true }
      }
    }

    Send-Response ([pscustomobject]@{
      id = $id
      ok = $true
      nodes = $nodes
      visited = $visited
      elapsedMs = [int]$stopwatch.ElapsedMilliseconds
      depthLimited = $depthLimited
      truncated = [bool](($request.tabsOnly -and $readFailed) -or $depthLimited -or $stopwatch.ElapsedMilliseconds -ge $budget -or $queue.Count -gt 0 -or $visited -ge 2000)
    })
  } catch {
    Send-Response ([pscustomobject]@{ id = $id; ok = $false; error = [string]$_.Exception.Message })
  }
}
