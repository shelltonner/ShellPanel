[CmdletBinding()]
param(
  [ValidateSet('All','Windows','Android','Test')][string]$Target='All',
  [string]$Jdk=$env:JAVA_HOME,
  [string]$BuildTools,
  [string]$Platform,
  [switch]$WithDriver
)
$ErrorActionPreference='Stop'
Set-Location -LiteralPath $PSScriptRoot
$root=$PWD.ProviderPath
$dist=Join-Path $root 'dist'
$deps=Join-Path $root 'build\deps'
$work=Join-Path $root ('build\run-'+[guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force $dist,$deps,$work | Out-Null
Add-Type -AssemblyName System.IO.Compression.FileSystem
function Check-Tool { if ($LASTEXITCODE -ne 0) {throw "Build step failed with exit code $LASTEXITCODE"} }
function Get-Dependency([string]$Name,[string]$Uri,[string]$Hash) {
  $path=Join-Path $deps $Name
  if(!(Test-Path -LiteralPath $path)){
    $pending=Join-Path $work $Name
    curl.exe --proto '=https' -fSsL --max-time 120 $Uri -o $pending
    Check-Tool
    if((Get-FileHash -LiteralPath $pending).Hash -ne $Hash){ throw "Unexpected download: $Name" }
    Move-Item -LiteralPath $pending -Destination $path
  }
  if((Get-FileHash -LiteralPath $path).Hash -ne $Hash){throw "Invalid dependency: $Name"}
  return $path
}
if ($Target -ne 'Android'){
  $csc=Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
  $package=Get-Dependency 'qrcoder.zip' 'https://api.nuget.org/v3-flatcontainer/qrcoder/1.6.0/qrcoder.1.6.0.nupkg' 'D84BFFE9DECF1FA2B8755610407959F998209029C3B6B95A1B282CEB9983A36F'
  $qr=Join-Path $work 'QRCoder.dll'
  $zip=[IO.Compression.ZipFile]::OpenRead($package)
  try{[IO.Compression.ZipFileExtensions]::ExtractToFile($zip.GetEntry('lib/net40/QRCoder.dll'),$qr)}
  finally{$zip.Dispose()}
  $opts=@('/nologo','/optimize+','/codepage:65001','/r:System.Web.Extensions.dll','/r:System.Security.dll',"/r:$qr","/res:$qr,QRCoder.dll")
  foreach($name in 'index.html','editor.css','editor.js','panel.js','mono.ttf','clock.ttf','han.woff2'){
    $opts+="/res:web\$name,$name"
  }
  $sources=Get-ChildItem windows -Filter '*.cs' -File | Where-Object Name -ne 'Setup.cs' | Select-Object -ExpandProperty FullName
  if($Target -eq 'Test'){
    & $csc @opts '/target:exe' '/main:Checks' "/out:$work\Checks.exe" @sources 'tests\Checks.cs'
    Check-Tool
    & "$work\Checks.exe" "$work\profile"
    Check-Tool
    return
  }
  & ".\windows\Mark.ps1" -Path "$work\app.ico"
  $exe=Join-Path $dist 'ShellPanel.exe'
  & $csc @opts '/target:winexe' "/win32icon:$work\app.ico" "/out:$exe" @sources
  Check-Tool
  $notices=Join-Path $work 'Notices.zip'
  [IO.Compression.ZipFile]::CreateFromDirectory((Join-Path $root 'licenses'),$notices)
  $resources=@("/res:$exe,ShellPanel.exe","/res:$notices,Notices.zip")
  if($WithDriver){
    $cable=Get-Dependency 'cable.zip' 'https://download.vb-audio.com/Download_CABLE/VBCABLE_Driver_Pack46.zip' 'BC44E8974191A5A2427D6C979E2DAB08DBB09925F3F435DFA2F0BA3E45B6EB90'
    $resources+="/res:$cable,VB-CABLE.zip"
  }
  & $csc /nologo /codepage:65001 /optimize+ /target:winexe "/win32icon:$work\app.ico" /r:System.IO.Compression.dll /r:System.IO.Compression.FileSystem.dll @resources "/out:$dist\ShellPanel-Setup.exe" windows\Setup.cs windows\AudioSink.cs
  Check-Tool
}
if ($Target -ne 'Windows'){
  if(!$BuildTools){$BuildTools=Join-Path $env:ANDROID_HOME 'build-tools\34.0.0'}
  if(!$Platform){$Platform=Join-Path $env:ANDROID_HOME 'platforms\android-35\android.jar'}
  $bt=(Resolve-Path -LiteralPath $BuildTools).ProviderPath
  $sdk=(Resolve-Path -LiteralPath $Platform).ProviderPath
  $bin=Join-Path $Jdk 'bin'
  $core=Get-Dependency 'zxing.jar' 'https://repo.maven.apache.org/maven2/com/google/zxing/core/3.5.3/core-3.5.3.jar' '8D8064C1636FDAEF7189DD9055C7D59950A8940A12F2293956446EC3C109FD82'
  $classes=Join-Path $work 'classes'
  $assets=Join-Path $work 'assets'
  $private=Join-Path $root 'local'
  New-Item -ItemType Directory -Force $classes,$assets,$private | Out-Null
  foreach($f in 'phone.html','phone.css','panel.js','clock.ttf','mono.ttf','han.woff2'){ Copy-Item -LiteralPath "web\$f" -Destination $assets }
  Copy-Item -LiteralPath 'android\panel-ui.ttf' -Destination $assets
  Copy-Item -LiteralPath 'licenses' -Destination "$assets\licenses" -Recurse
  $src=Get-ChildItem android -File -Filter '*.java' | Select-Object -ExpandProperty FullName
  & "$bin\javac.exe" -encoding UTF-8 -parameters -Xlint:-options --release 8 -cp "$sdk;$core" -d $classes @src
  Check-Tool
  & "$bin\jar.exe" cf "$work\app.jar" -C $classes .
  Check-Tool
  & "$bin\java.exe" -cp "$bt\lib\d8.jar" com.android.tools.r8.D8 --min-api 27 --lib $sdk --output $work "$work\app.jar" $core
  Check-Tool
  & "$bt\aapt2.exe" compile --dir android\res -o "$work\res.zip"
  Check-Tool
  & "$bt\aapt2.exe" link -o "$work\raw.apk" -I $sdk --manifest android\AndroidManifest.xml -A $assets "$work\res.zip"
  Check-Tool
  Push-Location $work
  $prior=$env:SP_SIGN_PASSWORD
  try{
    & "$bt\aapt.exe" add raw.apk classes.dex
    Check-Tool
    & "$bt\zipalign.exe" -f 4 raw.apk aligned.apk
    Check-Tool
    $ks=Join-Path $private 'preview.p12'
    $pw=Join-Path $private 'preview.key'
    if(!(Test-Path $pw) -and !(Test-Path $ks)){
      $random=New-Object byte[] 32
      [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($random)
      [IO.File]::WriteAllText($pw,[Convert]::ToBase64String($random))
    }
    $env:SP_SIGN_PASSWORD=[IO.File]::ReadAllText($pw)
    if(!(Test-Path $ks)){
      & "$bin\keytool.exe" -genkeypair -keystore $ks -storetype PKCS12 -storepass:env SP_SIGN_PASSWORD -alias preview -dname 'CN=ShellPanel Preview' -keyalg RSA -keysize 3072 -validity 10000
      Check-Tool
    }
    & "$bin\java.exe" -jar "$bt\lib\apksigner.jar" sign --ks $ks --ks-pass env:SP_SIGN_PASSWORD --out "$dist\ShellPanel.apk" aligned.apk
    Check-Tool
    & "$bin\java.exe" -jar "$bt\lib\apksigner.jar" verify --verbose "$dist\ShellPanel.apk"
    Check-Tool
  } finally {
    $env:SP_SIGN_PASSWORD=$prior
    Pop-Location
  }
}
