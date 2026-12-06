param(
  [Parameter(Mandatory=$true)][string]$Manifest,
  [switch]$ApplyOnce,
  [switch]$Watch,
  [switch]$ActivateClaude,
  [ValidateRange(10,1800)][int]$WatchSeconds=300,
  [string]$BuildDirectory,
  [int]$ParentProcessId,
  [string]$ParentExecutable,
  [datetime]$ParentStartedBefore,
  [string]$RegistryFile,
  [string]$RegistrySha256,
  [string]$PreferenceFile,
  [string]$PreferenceHash,
  [string]$StopFile,
  [string]$SetupProfileDirectory,
  [string]$SetupStateDirectory,
  [string]$SetupNodeExecutable,
  [string]$SetupCliPath,
  [ValidateRange(0,3155378975999999999)][long]$SkipClaudeStartedThrough=0
)
$ErrorActionPreference='Stop'
if ($ApplyOnce -and $Watch) { throw 'Choose ApplyOnce or Watch.' }
if ($ActivateClaude -and !($ApplyOnce -or $Watch)) { throw 'ActivateClaude requires ApplyOnce or Watch.' }
if ($SkipClaudeStartedThrough -and (!$Watch -or !$ParentProcessId)) { throw 'Preference changes require a parent-bound watcher.' }
if (($PreferenceFile -or $PreferenceHash) -and (!$Watch -or !$ParentProcessId -or !$PreferenceFile -or $PreferenceHash -notmatch '^(missing|[a-f0-9]{64})$')) { throw 'Invalid preference binding.' }
if (($SetupProfileDirectory -or $SetupStateDirectory -or $SetupNodeExecutable -or $SetupCliPath) -and (!$Watch -or !$SetupProfileDirectory -or !$SetupStateDirectory -or !$SetupNodeExecutable -or !$SetupCliPath)) { throw 'First-launch setup requires a complete CLI/profile binding and Watch.' }
if (($ParentProcessId -or $ParentExecutable -or $RegistryFile -or $RegistrySha256) -and (!$Watch -or !$ParentProcessId -or !$ParentExecutable -or !$RegistryFile -or $RegistrySha256 -notmatch '^[a-f0-9]{64}$' -or $ParentStartedBefore -eq [datetime]::MinValue)) { throw 'Parent-bound watch requires a complete owner and registry identity.' }
$repo=Split-Path -Parent $PSScriptRoot
$manifestPath=(Resolve-Path -LiteralPath $Manifest).Path
$bundle=Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
if ($bundle.version -notin @(1,2) -or $bundle.locale -notin @('zh-Hans','zh-Hant') -or $bundle.payloadSha256 -notmatch '^[a-f0-9]{64}$' -or $bundle.successMarker -notmatch '^CLAUDE_ZH_APPLIED_[a-f0-9]{32}$') { throw 'Unsupported runtime bundle.' }
function Get-RuntimeHash([string]$File) {
  $stream=[IO.File]::OpenRead($File); $hasher=[Security.Cryptography.SHA256]::Create()
  try { return [BitConverter]::ToString($hasher.ComputeHash($stream)).Replace('-','').ToLowerInvariant() }
  finally { $stream.Dispose(); $hasher.Dispose() }
}
if ((Get-RuntimeHash $bundle.payload) -ne $bundle.payloadSha256) { throw 'Runtime payload hash mismatch.' }
if ($bundle.version -eq 2 -and ($bundle.catalogSha256 -notmatch '^[a-f0-9]{64}$' -or (Get-RuntimeHash $bundle.catalogFile) -ne $bundle.catalogSha256)) { throw 'Runtime catalog hash mismatch.' }
$parentStartedTicks=0
if ($ParentProcessId) {
  $parent=Get-Process -Id $ParentProcessId -ErrorAction Stop
  if (![string]::Equals([IO.Path]::GetFullPath($parent.Path),[IO.Path]::GetFullPath($ParentExecutable),[StringComparison]::OrdinalIgnoreCase) -or $parent.StartTime.ToUniversalTime() -gt $ParentStartedBefore.ToUniversalTime()) { throw 'Plugin host identity changed before watcher startup.' }
  $parentStartedTicks=$parent.StartTime.ToUniversalTime().Ticks
  if ((Get-Item -LiteralPath $RegistryFile).LastWriteTimeUtc -gt $parent.StartTime.ToUniversalTime()) { throw 'A retired plugin host cannot start a watcher for newer options.' }
}
function Test-Owner {
  if (!$ParentProcessId) { return $true }
  try {
    if ($PreferenceFile) {
      $hash=if (Test-Path -LiteralPath $PreferenceFile) { Get-RuntimeHash $PreferenceFile } else { 'missing' }
      if ($hash -ne $PreferenceHash) { return $false }
    }
    $parent=Get-Process -Id $ParentProcessId -ErrorAction Stop
    return $parent.StartTime.ToUniversalTime().Ticks -eq $parentStartedTicks -and [string]::Equals([IO.Path]::GetFullPath($parent.Path),[IO.Path]::GetFullPath($ParentExecutable),[StringComparison]::OrdinalIgnoreCase) -and (Get-RuntimeHash $RegistryFile) -eq $RegistrySha256
  } catch { return $false }
}
if (!(Test-Owner)) { throw 'Plugin options changed before watcher startup.' }
$mutex=$null
$owned=$false
try {
  if ($Watch) {
    $identity=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $sha=[Security.Cryptography.SHA256]::Create()
    try { $name=[BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($identity+'|'+$bundle.sourceExecutable.ToLowerInvariant()))).Replace('-','') }
    finally { $sha.Dispose() }
    $mutex=[Threading.Mutex]::new($false,('Local\Claude3pZhRuntime-'+$name))
    $lockDeadline=(Get-Date).AddSeconds(6)
    do {
      try { $owned=$mutex.WaitOne(100) } catch [Threading.AbandonedMutexException] { $owned=$true }
    } while (!$owned -and $ParentProcessId -and (Test-Owner) -and (Get-Date) -lt $lockDeadline)
    if (!$owned) { throw 'A runtime localization watcher already owns this application.' }
    if (!(Test-Owner)) { throw 'Plugin options changed before adapter compilation.' }
  }
  if (!$BuildDirectory) { $BuildDirectory=Join-Path $repo '.handoff/runtime-console-bridge' }
  [void][IO.Directory]::CreateDirectory($BuildDirectory)
  $buildRun=Join-Path $BuildDirectory ([guid]::NewGuid().ToString('N'))
  [void][IO.Directory]::CreateDirectory($buildRun)
  $source=Join-Path $buildRun 'RuntimeConsoleBridge.cs'
  [IO.File]::WriteAllBytes($source,[IO.File]::ReadAllBytes((Join-Path $repo 'integrations/windows-runtime/RuntimeConsoleBridge.cs')))
  $compiler=Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
  $gac=Join-Path $env:WINDIR 'Microsoft.NET/assembly/GAC_MSIL'
  $references=@('UIAutomationClient','UIAutomationTypes','WindowsBase') | ForEach-Object {
    $found=@([IO.Directory]::GetFiles((Join-Path $gac $_),($_.ToString()+'.dll'),[IO.SearchOption]::AllDirectories))
    if ($found.Count -ne 1) { throw 'Windows UI Automation reference is missing or ambiguous.' }
    '/reference:'+$found[0]
  }
  $native=Join-Path $buildRun 'RuntimeConsoleBridge.exe'
  & $compiler /nologo /target:exe /platform:x64 /codepage:65001 ('/out:'+$native) @references $source
  if ($LASTEXITCODE -ne 0) { throw 'Runtime console adapter compilation failed.' }
  $selfTest=(& $native --self-test $PID | ConvertFrom-Json)
  if ($LASTEXITCODE -ne 0 -or $selfTest.state -ne 'SelfTestPassed') { throw 'Runtime adapter self-test failed.' }
  $report=@{ startedAt=(Get-Date).ToString('o'); compiled=$true; adapterSourceSha256=(Get-RuntimeHash $source); selfTest=$selfTest; mode='BuildOnly'; events=@(); stopFile=$(if ($StopFile) {[IO.Path]::GetFullPath($StopFile)} else {Join-Path $buildRun 'stop'}); parentBound=[bool]$ParentProcessId }
  $reportFile=Join-Path $buildRun 'result.json'
  function Save-Report { $report | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $reportFile -Encoding UTF8 }
  function Clear-SetupNotice {
    if ($script:setupIcon -and (Get-Date) -ge $script:setupNoticeUntil) { $script:setupIcon.Dispose(); $script:setupIcon=$null }
  }
  function Show-SetupNotice([bool]$Ready) {
    try {
      Add-Type -AssemblyName System.Windows.Forms
      Add-Type -AssemblyName System.Drawing
      if ($script:setupIcon) { $script:setupIcon.Dispose() }
      $script:setupIcon=New-Object System.Windows.Forms.NotifyIcon
      $script:setupIcon.Icon=[System.Drawing.SystemIcons]::Information
      $script:setupIcon.BalloonTipTitle=('"Claude \u4e2d\u6587"' | ConvertFrom-Json)
      $script:setupIcon.Text=$script:setupIcon.BalloonTipTitle
      $script:setupIcon.BalloonTipText=if ($Ready) { ('"\u4e2d\u6587\u5df2\u51c6\u5907\u597d\uff0c\u4ece\u539f\u6765\u7684\u5165\u53e3\u6253\u5f00 Claude \u5373\u53ef\u3002"' | ConvertFrom-Json) } else { ('"\u8bf7\u901a\u8fc7 Claude \u7684\u201c\u6587\u4ef6 \u2192 \u9000\u51fa\u201d\u6b63\u5e38\u9000\u51fa\uff0c\u7b49\u5f85\u4e2d\u6587\u51c6\u5907\u5b8c\u6210\u3002"' | ConvertFrom-Json) }
      $script:setupIcon.Visible=$true
      $script:setupIcon.ShowBalloonTip(6000)
      $script:setupNoticeUntil=(Get-Date).AddSeconds(8)
    } catch { # Notifications are optional; never change Windows notification settings.
      if ($script:setupIcon) { $script:setupIcon.Dispose(); $script:setupIcon=$null }
    }
  }
  function Test-WatchTarget([int]$watchPid,[long]$watchStart) {
    try { return (Get-Process -Id $watchPid -ErrorAction Stop).StartTime.ToUniversalTime().Ticks -eq $watchStart }
    catch { return $false }
  }
  function Invoke-NativeAdapter([string]$exe,[string[]]$arguments,[int]$timeoutMs,[int]$watchPid=0,[long]$watchStart=0) {
    $psi=New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName=$exe
    $psi.Arguments=($arguments | ForEach-Object { if ($_ -match '[ "]' -or $_ -eq '') { '"'+$_+'"' } else { $_ } }) -join ' '
    $psi.UseShellExecute=$false
    $psi.CreateNoWindow=$true
    $psi.RedirectStandardOutput=$true
    $psi.RedirectStandardError=$true
    $proc=[System.Diagnostics.Process]::Start($psi)
    try {
      $outTask=$proc.StandardOutput.ReadToEndAsync()
      $errTask=$proc.StandardError.ReadToEndAsync()
      $clock=[System.Diagnostics.Stopwatch]::StartNew()
      $cancelled=$null
      while (!$proc.HasExited) {
        if ($Watch -and ((Test-Path -LiteralPath $report.stopFile) -or !(Test-Owner))) { $cancelled='OwnerChanged'; break }
        if ($watchPid -and !(Test-WatchTarget $watchPid $watchStart)) { $cancelled='ApplicationExited'; break }
        $remaining=$timeoutMs-$clock.ElapsedMilliseconds
        if ($remaining -le 0) { $cancelled='AdapterTimeout'; break }
        if ($proc.WaitForExit([int][Math]::Min($remaining,250))) { break }
      }
      if ($cancelled) {
        try { $proc.Kill() } catch { }
        $exited=$proc.WaitForExit(5000)
        $submitted=!$exited -or !$errTask.Wait(1000) -or $errTask.Result.Contains('CLAUDE_ZH_SUBMITTING')
        return [pscustomobject]@{ state=$cancelled; errorKind=$cancelled; applicationPid=$watchPid; applicationStartTicks=$watchStart; scriptSubmitted=$submitted }
      }
      if (!$outTask.Wait(1000)) { return [pscustomobject]@{ state='AdapterError'; errorKind='AdapterOutputIncomplete'; applicationPid=$watchPid; applicationStartTicks=$watchStart } }
      $raw=$outTask.Result
      if ([string]::IsNullOrWhiteSpace($raw)) { return [pscustomobject]@{ state='AdapterError'; errorKind='EmptyAdapterOutput'; applicationPid=$watchPid; applicationStartTicks=$watchStart } }
      try { return ($raw | ConvertFrom-Json) } catch { return [pscustomobject]@{ state='AdapterError'; errorKind='InvalidAdapterOutput'; applicationPid=$watchPid; applicationStartTicks=$watchStart } }
    } finally {
      $proc.Dispose()
    }
  }
  function Get-WatchWindowKind([long]$window,$candidate) {
    $arguments=@('--classify-window',$bundle.sourceExecutable,$candidate.pid.ToString(),$candidate.ticks.ToString(),$window.ToString(),$candidate.main.ToString())
    $result=Invoke-NativeAdapter $native $arguments 5000 $candidate.pid $candidate.ticks
    if ($result.state -eq 'WindowClassified') { return $result.kind }
  }
  function Invoke-Adapter([int]$watchPid=0,[long]$watchStart=0,[long]$window=0,[string]$kind) {
    $adapterArgs=@($bundle.sourceExecutable,$bundle.payload,$bundle.payloadSha256,$bundle.successMarker,'25000')
    if ($bundle.version -eq 2) { $adapterArgs+=@($bundle.catalogFile,$bundle.catalogSha256) }
    if ($ParentProcessId) { $adapterArgs+=@('--parent',$ParentProcessId.ToString(),$parentStartedTicks.ToString(),$ParentExecutable,'--registry',$RegistryFile,$RegistrySha256) }
    if ($watchPid) { $adapterArgs+=@('--watch-target',$watchPid.ToString(),$watchStart.ToString()) }
    if ($window) { $adapterArgs+=@('--watch-window',$window.ToString(),$kind) }
    if ($ActivateClaude) { $adapterArgs+=@('--activate-claude') }
    # Frontend focus, DevTools discovery and acknowledgement have independent
    # 25-second budgets. Allow time for the catalog picker and readback too.
    $result=Invoke-NativeAdapter $native $adapterArgs 120000 $watchPid $watchStart
    $event=@{ time=(Get-Date).ToString('o'); state=$result.state; applicationPid=$result.applicationPid; applicationStartTicks=$result.applicationStartTicks }
    if ($window) { $event.windowHandle=$window.ToString(); $event.windowKind=$kind }
    foreach ($count in @('uiNodes','tabItems','editInputs','consoleLabels','promptValueLength','writtenValueLength','filenameCandidates','openCandidates','observedForegroundPid','promptProcessId','focusedProcessId','pickerForegroundPid','pickerOwnerPid','pickerZeroForegroundSamples','pickerIdentityBits','pickerVisibilityWaits')) {
      if ($null -ne $result.$count) { $event[$count]=[int]$result.$count }
    }
    foreach ($field in @('promptReadOnly','promptValueShape','resumedOwnPayload','catalogDialogState','focusStage','foregroundIsDevTools','promptHasFocus','activationRequested','foregroundKind','focusedNameIsPrompt','pickerWindowClass','pickerForegroundKind','scriptSubmitted','errorKind','devToolsOpenMethod')) {
      if ($null -ne $result.$field) { $event[$field]=$result.$field }
    }
    $report.events+=@($event)
    Save-Report
    return $result
  }
  if ($ApplyOnce) {
    $report.mode='ApplyOnce'
    $result=Invoke-Adapter
    Write-Output ($result | ConvertTo-Json -Compress)
  } elseif ($Watch) {
    $report.mode='Watch'
    $setupReady=$true
    if ($SetupProfileDirectory) {
      $setupDeadline=if ($ParentProcessId) {[datetime]::MaxValue} else {(Get-Date).AddSeconds($WatchSeconds)}
      $ownerFile=Join-Path $buildRun 'setup-owner.json'
      if ($ParentProcessId) {
        @{pid=$ParentProcessId;startedTicks=$parentStartedTicks.ToString();executable=$ParentExecutable;registryFile=$RegistryFile;registrySha256=$RegistrySha256;stopFile=$report.stopFile} | ConvertTo-Json | Set-Content -LiteralPath $ownerFile -Encoding UTF8
      }
      $setupStatus=& $SetupNodeExecutable $SetupCliPath runtime-setup-status --profile-dir $SetupProfileDirectory
      if ($LASTEXITCODE -ne 0) { throw 'Cannot read original runtime setup status.' }
      $setup=$setupStatus | ConvertFrom-Json
      $announced=$false
      while ($setup.state -ne 'RuntimeSetupReady' -and (Get-Date) -lt $setupDeadline) {
        Clear-SetupNotice
        if (!(Test-Owner) -or (Test-Path -LiteralPath $report.stopFile)) { break }
        if (@(Get-Process -Name Claude -ErrorAction SilentlyContinue).Count -ne 0) {
          if (!$announced) {
            $report.setup=@{state='WaitingForNormalExit';changed=$false}; Save-Report
            Write-Output ($report.setup | ConvertTo-Json -Compress); $announced=$true
            Show-SetupNotice $false
          }
          Start-Sleep -Seconds 1; continue
        }
        # Require two stopped observations; never close a window or alter data
        # while the original process or any Claude helper is still alive.
        Start-Sleep -Seconds 1
        if (@(Get-Process -Name Claude -ErrorAction SilentlyContinue).Count -ne 0) { continue }
        if (!(Test-Owner) -or (Test-Path -LiteralPath $report.stopFile)) { break }
        $setupArgs=@($SetupCliPath,'runtime-setup','--profile-dir',$SetupProfileDirectory,'--state-dir',$SetupStateDirectory)
        if ($ParentProcessId) { $setupArgs+=@('--runtime-owner',$ownerFile) }
        $setupOutput=& $SetupNodeExecutable @setupArgs
        if ($LASTEXITCODE -ne 0) { throw 'First-launch setup failed; original application was not launched.' }
        $setup=$setupOutput | ConvertFrom-Json
      }
      if ($setup.state -eq 'RuntimeSetupReady') {
        if ($setup.changed -eq $true) { Show-SetupNotice $true }
        $report.setup=$setup; Save-Report
        Write-Output ($setup | ConvertTo-Json -Compress)
      }
      $setupReady=$setup.state -eq 'RuntimeSetupReady'
    }
    $seen=[Collections.Generic.HashSet[string]]::new()
    $timedOut=[Collections.Generic.HashSet[string]]::new()
    $observedProcess=$null
    [void][Reflection.Assembly]::LoadFrom($native)
    $before=0
    if ($ParentProcessId) {
      $before=(Get-Item -LiteralPath $RegistryFile).LastWriteTimeUtc.Ticks
    }
    if ($SkipClaudeStartedThrough -gt 0) { $report.skipClaudeStartedThrough=$SkipClaudeStartedThrough.ToString() }
    $deadline=if ($ParentProcessId) {[datetime]::MaxValue} else {(Get-Date).AddSeconds($WatchSeconds)}
    Save-Report
    if ($setupReady -and (Test-Owner) -and !(Test-Path -LiteralPath $report.stopFile)) { Write-Output ('Watching original Claude'+$(if ($ParentProcessId) {' while plugin host and options are current.'} else {' for '+$WatchSeconds+' seconds.'})+' Stop file: '+$report.stopFile) }
    while ($setupReady -and (Get-Date) -lt $deadline -and !(Test-Path -LiteralPath $report.stopFile) -and (Test-Owner)) {
      Clear-SetupNotice
      $candidates=@(Get-Process -Name Claude -ErrorAction SilentlyContinue | ForEach-Object {
        try {
          if ($_.Path -ne $bundle.sourceExecutable) { return }
          $ticks=$_.StartTime.ToUniversalTime().Ticks
          if ($_.MainWindowHandle -ne 0) {
            @{ pid=$_.Id; ticks=$ticks; main=$_.MainWindowHandle.ToInt64(); fresh=($ticks -ge $before -and $ticks -gt $SkipClaudeStartedThrough) }
          }
        } catch { }
      })
      if ($candidates.Count -eq 1) {
        $candidate=$candidates[0]
        $processKey="$($candidate.pid):$($candidate.ticks)"
        $baseline=!$candidate.fresh -and $observedProcess -ne $processKey
        $observedProcess=$processKey
        $present=[Collections.Generic.HashSet[string]]::new()
        foreach ($window in [RuntimeConsoleBridge]::WindowHandles($candidate.pid)) {
          $key="$($candidate.pid):$($candidate.ticks):$window"
          [void]$present.Add($key)
          # A replacement watcher leaves existing windows alone. A setup window
          # opened later belongs to the new preference even in the same process.
          if ($baseline) { [void]$seen.Add($key); continue }
          if ($seen.Contains($key)) { continue }
          if (!(Test-WatchTarget $candidate.pid $candidate.ticks)) { break }
          $kind=Get-WatchWindowKind $window $candidate
          if (!$candidate.fresh -and $kind -eq 'main') { [void]$seen.Add($key); continue }
          if (!$kind -or ![RuntimeConsoleBridge]::MaySchedule($window,$candidate.pid,$kind,[bool]$ActivateClaude)) { continue }
          if ((Test-Path -LiteralPath $report.stopFile) -or !(Test-Owner)) { break }
          Write-Output (@{state='LoadingLanguage';applicationPid=$candidate.pid;windowKind=$kind} | ConvertTo-Json -Compress)
          $result=Invoke-Adapter $candidate.pid $candidate.ticks $window $kind
          if ($result.state -eq 'AdapterTimeout' -and !$result.scriptSubmitted -and $timedOut.Add($key)) {
            Write-Output ($result | ConvertTo-Json -Compress)
            continue
          }
          if ($result.scriptSubmitted -or $result.state -notin @('DeferredNoForegroundClaude','FocusChanged','FocusChangedBeforeExecute','ForegroundActivationDenied','DevToolsNotForeground','ApplicationExited','WindowNotReady','FrontendFocusNotVerified','ConsoleFocusNotVerified','ApplicationIdentityChanged','ExistingFileDialog')) {
            [void]$seen.Add($key)
            Write-Output ($result | ConvertTo-Json -Compress)
          } else {
            Write-Output (@{state='WaitingForClaude';applicationPid=$candidate.pid} | ConvertTo-Json -Compress)
          }
        }
        $seen.IntersectWith($present)
        $timedOut.IntersectWith($present)
      }
      Start-Sleep -Seconds 2
    }
  }
  $report.finishedAt=(Get-Date).ToString('o')
  Save-Report
  @{report=$reportFile;native=$native;mode=$report.mode;selfTestPassed=$true;uiAttempted=($ApplyOnce -or $Watch)} | ConvertTo-Json -Compress
} finally {
  if ($script:setupIcon) { $script:setupIcon.Dispose() }
  if ($owned) { $mutex.ReleaseMutex() }
  if ($mutex) { $mutex.Dispose() }
}
