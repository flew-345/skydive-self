$ErrorActionPreference = 'Stop'
$WarningPreference = 'SilentlyContinue'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName WindowsBase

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
    if ($request.cmd -eq 'focus') {
      # Read focus metadata only; never read or return field values.
      $focused = [System.Windows.Automation.AutomationElement]::FocusedElement
      if ($null -eq $focused) {
        Send-Response ([pscustomobject]@{ id = $id; ok = $true; found = $false })
        continue
      }
      $current = $focused.Current
      $rect = $current.BoundingRectangle
      $finite = ($rect.X -eq $rect.X) -and ($rect.Y -eq $rect.Y) -and ($rect.Width -eq $rect.Width) -and ($rect.Height -eq $rect.Height)
      $isPassword = $false
      try { $isPassword = [bool]$current.IsPassword } catch {}
      $readOnly = $null
      try {
        $pattern = $null
        if ($focused.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$pattern) -and $null -ne $pattern) {
          $readOnly = [bool]$pattern.Current.IsReadOnly
        }
      } catch {}
      $control = [pscustomobject]@{
        type = ($current.ControlType.ProgrammaticName -replace '^ControlType\.', '')
        name = [string]$current.Name
        automationId = [string]$current.AutomationId
        x = if ($finite) { [int][Math]::Round($rect.X) } else { $null }
        y = if ($finite) { [int][Math]::Round($rect.Y) } else { $null }
        w = if ($finite) { [int][Math]::Round($rect.Width) } else { $null }
        h = if ($finite) { [int][Math]::Round($rect.Height) } else { $null }
        enabled = [bool]$current.IsEnabled
        hasKeyboardFocus = [bool]$current.HasKeyboardFocus
        isPassword = $isPassword
        readOnly = $readOnly
        offscreen = [bool]$current.IsOffscreen
      }
      Send-Response ([pscustomobject]@{ id = $id; ok = $true; found = $true; control = $control })
      continue
    }
    if ($request.cmd -eq 'point') {
      $pt = [System.Windows.Point]::new([double]$request.x,[double]$request.y)
      $element = [System.Windows.Automation.AutomationElement]::FromPoint($pt)
      $found = $null
      for ($depth=0; $depth -lt 6 -and $element; $depth++) {
        $c = $element.Current
        $kind = $c.ControlType.ProgrammaticName -replace '^ControlType\.', ''
        $r = $c.BoundingRectangle
        if (!$r.IsEmpty -and !$c.IsOffscreen) {
          $clickable = $kind -match '^(Button|Hyperlink|MenuItem|TabItem|ListItem|TreeItem|CheckBox|RadioButton|Edit|ComboBox|SplitButton|Slider|Spinner)$'
          if (!$found -or $clickable) {
            $found = [pscustomobject]@{
              type=$kind; enabled=[bool]$c.IsEnabled; password=[bool]$c.IsPassword
              name=if (!$c.IsPassword -and $kind -notin @('Edit','Document','ComboBox','Pane','Window')) { [string]$c.Name } else { '' }
              x=[int]$r.X; y=[int]$r.Y; w=[int]$r.Width; h=[int]$r.Height
            }
          }
          if ($clickable) { break }
        }
        $element=$walker.GetParent($element)
      }
      Send-Response ([pscustomobject]@{id=$id;ok=$true;control=$found})
      continue
    }
    if ($request.cmd -eq 'windows') {
      $list = @()
      foreach ($process in Get-Process) {
        try {
          if ($process.MainWindowHandle -ne 0 -and $process.MainWindowTitle) {
            $list += [pscustomobject]@{
              handle = [int64]$process.MainWindowHandle
              id = [int]$process.Id
              exe = [string]$process.ProcessName
              title = [string]$process.MainWindowTitle
            }
          }
        } catch {}
      }
      Send-Response ([pscustomobject]@{ id = $id; ok = $true; windows = @($list) })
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
    $visited = 0
    while ($queue.Count -gt 0 -and $nodes.Count -lt $maxNodes -and $visited -lt 2000 -and $stopwatch.ElapsedMilliseconds -lt $budget) {
      $entry = $queue.Dequeue()
      $visited++
      $element = $entry.element
      try {
        $current = $element.Current
        $name = [string]$current.Name
        $rect = $current.BoundingRectangle
        $finite = ($rect.X -eq $rect.X) -and ($rect.Y -eq $rect.Y) -and ($rect.Width -eq $rect.Width) -and ($rect.Height -eq $rect.Height)
        if (($name -or $current.ControlType -eq [System.Windows.Automation.ControlType]::Button) -and -not $current.IsOffscreen -and -not $rect.IsEmpty -and $finite -and $rect.Width -gt 0 -and $rect.Height -gt 0) {
          $nodes.Add([pscustomobject]@{
            name = $name
            password = [bool]$current.IsPassword
            type = ($current.ControlType.ProgrammaticName -replace '^ControlType\.', '')
            automationId = [string]$current.AutomationId
            x = [int][Math]::Round($rect.X)
            y = [int][Math]::Round($rect.Y)
            w = [int][Math]::Round($rect.Width)
            h = [int][Math]::Round($rect.Height)
            enabled = [bool]$current.IsEnabled
          }) | Out-Null
        }
      } catch {}

      if ($entry.depth -ge $maxDepth) { $depthLimited = $true }
      if ($entry.depth -lt $maxDepth -and $stopwatch.ElapsedMilliseconds -lt $budget) {
        try {
          $child = $walker.GetFirstChild($element)
          while ($null -ne $child -and $queue.Count -lt 2000 -and $stopwatch.ElapsedMilliseconds -lt $budget) {
            $queue.Enqueue([pscustomobject]@{ element = $child; depth = $entry.depth + 1 })
            $child = $walker.GetNextSibling($child)
          }
        } catch {}
      }
    }

    Send-Response ([pscustomobject]@{
      id = $id
      ok = $true
      nodes = $nodes
      visited = $visited
      elapsedMs = [int]$stopwatch.ElapsedMilliseconds
      depthLimited = $depthLimited
      truncated = [bool]($depthLimited -or $stopwatch.ElapsedMilliseconds -ge $budget -or $queue.Count -gt 0 -or $visited -ge 2000)
    })
  } catch {
    Send-Response ([pscustomobject]@{ id = $id; ok = $false; error = [string]$_.Exception.Message })
  }
}
