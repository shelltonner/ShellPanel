[CmdletBinding()]
param([string]$Jdk=$env:JAVA_HOME)
$ErrorActionPreference='Stop'
Set-Location (Split-Path $PSScriptRoot)
$work=Join-Path $PWD.ProviderPath ('build\test-'+[guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory $work | Out-Null
function Confirm-ExitCode { if($LASTEXITCODE -ne 0){throw "Test failed ($LASTEXITCODE)"} }
& .\build.ps1 -Target Test
$csc=Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
& $csc /nologo /codepage:65001 "/out:$work\Embedded.exe" tests\Embedded.cs
Confirm-ExitCode
& "$work\Embedded.exe" "$work\profile"
Confirm-ExitCode
$bin=Join-Path $Jdk 'bin'
$core=(Resolve-Path build\deps\zxing.jar).ProviderPath
& "$bin\javac.exe" -encoding UTF-8 -Xlint:-options --release 8 -cp $core -d $work android\Peer.java android\TalkGate.java android\PowerPolicy.java android\LineReader.java android\LocalAssets.java tests\AndroidPolicyTest.java tests\Decode.java
Confirm-ExitCode
& "$bin\java.exe" -cp "$work;$core" io.shellpanel.monitor.AndroidPolicyTest
Confirm-ExitCode
& "$bin\java.exe" -cp "$work;$core" io.shellpanel.monitor.Decode "$work\profile\sample.png"
Confirm-ExitCode
foreach($test in 'panel','preview','editor'){
    node "tests\$test.cjs"
    Confirm-ExitCode
}
