param([string] $OutputPath, [switch] $NextPatch)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
$sourceDir = $PSScriptRoot
# A rebuild keeps the release number. Publish the next patch with -NextPatch.
$versionPath=Join-Path $sourceDir 'version.txt'
$release=[IO.File]::ReadAllText($versionPath).Trim()
if($release -notmatch '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'){throw 'Expected MAJOR.MINOR.PATCH in version.txt'}
$current=[version]$release
if($NextPatch){$release=('{0}.{1}.{2}' -f $current.Major,$current.Minor,($current.Build+1))}
$projectDir = [IO.Directory]::GetParent($sourceDir).FullName
$finalPath = if ($OutputPath) { [IO.Path]::GetFullPath($OutputPath) } else { Join-Path $projectDir 'Vela.exe' }
$tempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
$workName = 'three-to-unity-build-' + [Guid]::NewGuid().ToString('N')
$workDir = Join-Path $tempRoot $workName
if (Test-Path -LiteralPath $workDir) { throw 'Build folder already exists.' }
[void][IO.Directory]::CreateDirectory($workDir)
$utf8 = New-Object Text.UTF8Encoding($false)

function Get-BuildFile($url, $name) {
    $outFile = Join-Path $workDir $name
    if ($env:THREEUNITY_BUILD_CACHE) {
        [void][IO.Directory]::CreateDirectory($env:THREEUNITY_BUILD_CACHE)
        $cached = Join-Path $env:THREEUNITY_BUILD_CACHE $name
        if ([IO.File]::Exists($cached)) { [IO.File]::Copy($cached,$outFile); return $outFile }
    }
    try {
        Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $outFile -TimeoutSec 40
    } catch {
        & curl.exe -fsSL --retry 3 --retry-all-errors --connect-timeout 8 --max-time 60 -o $outFile $url
        if ($LASTEXITCODE -ne 0) { throw "Could not retrieve $url" }
    }
    if ($env:THREEUNITY_BUILD_CACHE) { [IO.File]::Copy($outFile,$cached,$true) }
    return $outFile
}

try {
    $tag = 'v0.18.0'
    $workerDll = Join-Path $workDir 'ThreeSourceWorker_1.dll'
    $archive = Get-BuildFile "https://codeload.github.com/quickjs-ng/quickjs/tar.gz/refs/tags/$tag" 'worker-0.18.0.tar.gz'
    & (Join-Path $sourceDir 'native-worker/build.ps1') -Archive $archive -Output $workerDll
    if (!(Test-Path -LiteralPath $workerDll -PathType Leaf)) { throw 'Native Worker build failed.' }
    $quick = Get-BuildFile "https://github.com/quickjs-ng/quickjs/releases/download/$tag/qjs-windows-x86_64.exe" 'qjs.exe'
    if ((Get-FileHash -LiteralPath $quick -Algorithm SHA256).Hash -ne 'ff03398d74ea6e6bd3a8e58058f7003225abcac229d7d57775b7aaae812a49c7') {
        throw 'QuickJS archive checksum mismatch.'
    }
    $babel = Get-BuildFile 'https://registry.npmjs.org/@babel/parser/-/parser-7.28.5.tgz' 'parser.tgz'
    $sha = [Security.Cryptography.SHA512]::Create()
    try { $babelIntegrity = [Convert]::ToBase64String($sha.ComputeHash([IO.File]::ReadAllBytes($babel))) }
    finally { $sha.Dispose() }
    if ($babelIntegrity -cne 'KKBU1VGYR7ORr3At5HAtUQ+TV3SzRCXmA/8OdDZiLDBIZxVyzXuztPjfLd3BV1PRAQGCMWWSHYhL0F8d5uHBDQ==') {
        throw 'Babel archive checksum mismatch.'
    }
    & tar.exe -xzf $babel -C $workDir package/lib/index.js package/LICENSE
    if ($LASTEXITCODE -ne 0) { throw 'Could not unpack the parser.' }
    $parserFile = Join-Path $workDir 'package/lib/index.js'
    $runnerText = [IO.File]::ReadAllText((Join-Path $sourceDir 'runner.mjs'))
    $runnerText = $runnerText.Replace('/*__BABEL_PARSER__*/', [IO.File]::ReadAllText($parserFile))
    $runnerText = $runnerText.Replace('/*__CONVERTER__*/', [IO.File]::ReadAllText((Join-Path $sourceDir 'converter.js')))
    $runnerText = $runnerText.Replace('/*__SOURCE_ACTIONS__*/', [IO.File]::ReadAllText((Join-Path $sourceDir 'native-source-actions.js')))
    $runnerText = $runnerText.Replace('/*__UI_ACTIONS__*/', [IO.File]::ReadAllText((Join-Path $sourceDir 'native-ui-actions.js')))
    $runnerText = $runnerText.Replace('/*__RULES__*/', [IO.File]::ReadAllText((Join-Path $sourceDir 'native-rule-analysis.js')))
    $runner = Join-Path $workDir 'runner.mjs'
    [IO.File]::WriteAllText($runner, $runnerText, $utf8)
    $esbuildArchive = Get-BuildFile 'https://registry.npmjs.org/@esbuild/win32-x64/-/win32-x64-0.25.12.tgz' 'esbuild-win32-x64-0.25.12.tgz'
    $sha = [Security.Cryptography.SHA512]::Create()
    try { $integrity = [Convert]::ToBase64String($sha.ComputeHash([IO.File]::ReadAllBytes($esbuildArchive))) } finally { $sha.Dispose() }
    if ($integrity -cne 'alJC0uCZpTFrSL0CCDjcgleBXPnCrEAhTBILpeAp7M/OFgoqtAetfBzX0xM00MUsVVPpVjlPuMbREqnZCXaTnA==') { throw 'esbuild archive checksum mismatch.' }
    & tar.exe -xzf $esbuildArchive -C $workDir package/esbuild.exe
    if ($LASTEXITCODE -ne 0) { throw 'Could not unpack esbuild.' }
    $esbuild = Join-Path $workDir 'package/esbuild.exe'
    $glslArchive = Get-BuildFile 'https://registry.npmjs.org/@webgpu/glslang/-/glslang-0.0.15.tgz' 'glslang-0.0.15.tgz'
    $hash = [Security.Cryptography.SHA512]::Create()
    try { $integrity = [Convert]::ToBase64String($hash.ComputeHash([IO.File]::ReadAllBytes($glslArchive))) }
    finally { $hash.Dispose() }
    if ($integrity -cne 'niT+Prh3Aff8Uf1MVBVUsaNjFj9rJAKDXuoHIKiQbB+6IUP/3J3JIhBNyZ7lDhytvXxw6ppgnwKZdDJ08UMj4Q==') { throw 'GLSL compiler checksum mismatch.' }
    & tar.exe -xzf $glslArchive -C $workDir package/dist/web-devel-onefile/glslang.js
    if ($LASTEXITCODE -ne 0) { throw 'Could not extract the GLSL compiler.' }
    $glslang = Join-Path $workDir 'package/dist/web-devel-onefile/glslang.js'
    $woff = Get-BuildFile 'https://registry.npmjs.org/wawoff2/-/wawoff2-2.0.1.tgz' 'wawoff2.tgz'
    $hash = [Security.Cryptography.SHA512]::Create()
    try { $integrity = [Convert]::ToBase64String($hash.ComputeHash([IO.File]::ReadAllBytes($woff))) }
    finally { $hash.Dispose() }
    if ($integrity -cne 'r0CEmvpH63r4T15ebFqeOjGqU4+EgTx4I510NtK35EMciSdcTxCw3Byy3JnBonz7iyIFZ0AbVo0bbFpEVuhCYA==') { throw 'WOFF2 checksum mismatch.' }
    & tar.exe -xzf $woff -C $workDir package/build/decompress_binding.js package/LICENSE
    if ($LASTEXITCODE -ne 0) { throw 'Could not unpack WOFF2 decoder.' }
    $decoder = Join-Path $workDir 'woff-decoder.mjs'
    $moduleText = [IO.File]::ReadAllText((Join-Path $workDir 'package/build/decompress_binding.js'))
    # Emscripten's default embind generates JS at runtime. Use static adapters
    # for this pinned decoder so local web projects keep their no-eval CSP.
    $moduleText=[regex]::Replace($moduleText,'function createNamedFunction\(name,body\).*?(?=function extendError\()',
        'function createNamedFunction(name,body){return function(){return body.apply(this,arguments)}}')
    $invoke=@'
function craftInvokerFunction(name,types,cls,invoke,target){
  return function(...args){
    if(args.length!==types.length-2) throwBindingError("invalid WOFF2 invocation");
    const destructors=[], wire=[];
    if(cls&&types[1])wire.push(types[1].toWireType(destructors,this));
    try{
      for(let k=0;k<args.length;k++)wire.push(types[k+2].toWireType(destructors,args[k]));
      const value=invoke(target,...wire);
      if(types[0].name!=="void")return types[0].fromWireType(value);
    }finally{runDestructors(destructors);}
  };
}
'@
    $moduleText=[regex]::Replace($moduleText,'function craftInvokerFunction\(humanName,.*?(?=function ensureOverloadTable\()',$invoke)
    if($moduleText.Contains('new Function(') -or $moduleText.Contains('new_(Function,')){throw 'Unsupported WOFF2 bindings'}
    [IO.File]::WriteAllText($decoder, "let complete;const ready=new Promise(r=>complete=r);var Module={onRuntimeInitialized:()=>complete()};" + $moduleText + "`nexport default async bytes=>{await ready;return Module.decompress(bytes)};", $utf8)
    # Use the audited license texts from this checkout, including transitive dependencies.
    $licenseFiles = @('LICENSE','THIRD_PARTY_NOTICES.md','src/native-worker/LICENSE.txt',
        'src/capture-unity/UI/NativeInterfaceSans-LICENSE.txt.txt')
    $licenseFiles += @(Get-ChildItem -LiteralPath (Join-Path $projectDir 'licenses') -File -Filter '*.txt' |
        Sort-Object Name | ForEach-Object { 'licenses/' + $_.Name })
    $sections = foreach ($entry in $licenseFiles) {
        $entry + [Environment]::NewLine + [IO.File]::ReadAllText((Join-Path $projectDir $entry))
    }
    $noticeText = $sections -join ([Environment]::NewLine + [Environment]::NewLine)
    $notices = Join-Path $workDir 'ThirdPartyNotices.txt'
    [IO.File]::WriteAllText($notices, $noticeText, $utf8)

    $csc = Join-Path ([Environment]::GetFolderPath('Windows')) 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
    $exe = Join-Path $workDir 'Vela.exe'
    $metadata=Join-Path $workDir 'Version.cs'
    $manifest=Join-Path $workDir 'app.manifest'
    $versionSource=@"
using System.Reflection;
[assembly: AssemblyVersion("$release.0")]
[assembly: AssemblyFileVersion("$release")]
[assembly: AssemblyInformationalVersion("$release")]
"@
    [IO.File]::WriteAllText($metadata,$versionSource,$utf8)
    [IO.File]::WriteAllText($manifest,[IO.File]::ReadAllText((Join-Path $sourceDir 'app.manifest')).Replace('__VELA_VERSION__',"$release.0"),$utf8)
    $compileArgs = @('/nologo', '/target:winexe', '/platform:x64', '/optimize+', '/codepage:65001',
        "/out:$exe", "/win32manifest:$manifest", "/win32icon:$sourceDir/app.ico", $metadata,
        '/reference:System.dll', '/reference:System.Core.dll', '/reference:System.Drawing.dll',
        '/reference:System.Windows.Forms.dll', '/reference:System.Web.Extensions.dll', '/reference:System.Xaml.dll',
        "/reference:$(Split-Path $csc)/WPF/PresentationFramework.dll", "/reference:$(Split-Path $csc)/WPF/PresentationCore.dll",
        "/reference:$(Split-Path $csc)/WPF/WindowsBase.dll", "/resource:$sourceDir/Studio.xaml,studio-xaml",
        "/resource:$sourceDir/Sail.png,sail-photo",
        '/reference:System.Web.dll', '/reference:System.Management.dll', '/reference:System.IO.Compression.dll', '/reference:System.IO.Compression.FileSystem.dll',
        "/resource:$sourceDir/BrowserBridge.js,browser-bridge",
        "/resource:$glslang,capture-js/glslang.mjs","/resource:$decoder,capture-js/woff-decoder.mjs",
        "/resource:$sourceDir/ThreeBridge.mjs,three-bridge", "/resource:$sourceDir/AutoSceneBuilder.cs.txt,auto-template",
        "/resource:$quick,qjs", "/resource:$esbuild,web-esbuild", "/resource:$runner,runner", "/resource:$notices,ThirdPartyNotices.txt",
        "/resource:$sourceDir/SceneBuilder.cs.txt,scene-template", "/resource:$sourceDir/Spin.cs.txt,spin-template")
    # Resolve the capture pipeline at build time. A large scene can keep Chromium
    # busy long enough to lose a late dynamic import after writing its textures.
    $captureBundle = Join-Path $workDir 'capture.mjs'
    # esbuild uses its working directory when embedding module names.
    Push-Location -LiteralPath $sourceDir
    try {
        & $esbuild ./capture/capture.mjs --bundle --format=esm --target=es2022 "--outfile=$captureBundle" --log-level=warning
        if ($LASTEXITCODE -ne 0) { throw 'Could not bundle the capture pipeline.' }
    } finally {
        Pop-Location
    }
    foreach ($dir in 'capture','capture-unity') {
        $sourceRoot = Join-Path $sourceDir $dir
        $prefix = if ($dir -eq 'capture') {'capture-js'} else {$dir}
        foreach ($file in Get-ChildItem -LiteralPath $sourceRoot -File -Recurse | Sort-Object FullName) {
            $relative = $file.FullName.Substring($sourceRoot.Length + 1).Replace('\', '/')
            if ($dir -eq 'capture' -and $relative -eq 'capture.mjs') { $file = Get-Item -LiteralPath $captureBundle }
            $compileArgs += "/resource:$($file.FullName),$prefix/$relative"
        }
    }
    $compileArgs += "/resource:$projectDir/LICENSE,Vela-LICENSE.txt","/resource:$workerDll,native-worker-dll","/resource:$sourceDir/native-worker/LICENSE.txt,native-worker-license"
    $compileArgs += @(Get-ChildItem -LiteralPath $sourceDir -Filter '*.cs' -File | ForEach-Object { $_.FullName })
    & $csc @compileArgs
    if ($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath $exe -PathType Leaf)) { throw 'Compilation failed.' }

    # Inspect the package metadata without loading or running the application.
    $assemblyBytes = [IO.File]::ReadAllBytes($exe)
    $buildAssembly = if ($PSVersionTable.PSEdition -eq 'Core') {
        [Reflection.Assembly]::Load($assemblyBytes)
    } else {
        [Reflection.Assembly]::ReflectionOnlyLoad($assemblyBytes)
    }
    $names = $buildAssembly.GetManifestResourceNames()
    if($buildAssembly.GetName().Version.ToString(3) -ne $release -or [Diagnostics.FileVersionInfo]::GetVersionInfo($exe).ProductVersion -ne $release){throw 'Unexpected release version'}
    foreach ($key in 'studio-xaml','sail-photo','qjs','runner','scene-template','spin-template','ThirdPartyNotices.txt','capture-js/capture.mjs','auto-template','native-worker-dll','native-worker-license','Vela-LICENSE.txt','web-esbuild','capture-unity/NativeObjectActions.cs.txt','capture-unity/Editor/CaptureSceneBuilder.cs.txt') {
        if ($key -notin $names) { throw "Missing embedded resource $key" }
    }
    $assetHash = (Get-FileHash -LiteralPath $exe).Hash
    $deliveryTemp = $finalPath + '.' + [Guid]::NewGuid().ToString('N') + '.tmp'
    try {
        [IO.File]::Copy($exe, $deliveryTemp, $false)
        if ([IO.File]::Exists($finalPath)) {
            [IO.File]::Replace($deliveryTemp, $finalPath, [System.Management.Automation.Language.NullString]::Value)
        } else {
            [IO.File]::Move($deliveryTemp, $finalPath)
        }
    } finally {
        if ([IO.File]::Exists($deliveryTemp)) { [IO.File]::Delete($deliveryTemp) }
    }
    if ((Get-FileHash -LiteralPath $finalPath).Hash -ne $assetHash) { throw 'Delivery checksum mismatch.' }
    if($NextPatch){[IO.File]::WriteAllText($versionPath,$release+[Environment]::NewLine,$utf8)}
    Get-Item -LiteralPath $finalPath | Select-Object FullName,Length
} finally {
    $realDir = (Resolve-Path -LiteralPath $workDir).ProviderPath
    $actualParent = [IO.Directory]::GetParent($realDir).FullName.TrimEnd('\')
    if ($actualParent -ne $tempRoot.TrimEnd('\') -or [IO.Path]::GetFileName($realDir) -ne $workName) {
        throw 'Unexpected build folder location.'
    }
    Remove-Item -LiteralPath $realDir -Recurse -Force
}
