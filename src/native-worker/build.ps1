# Rebuild the in-process Windows x64 Worker host. The resulting DLL is embedded
# in the converter. Unity projects run it directly and need no external tools.
param([string]$Archive,[string]$VcVars,[string]$Output=(Join-Path $PSScriptRoot 'ThreeSourceWorker_1.dll'))
$ErrorActionPreference='Stop'
$revision='0.18.0'
$digest='28BCD89AA3683FD2A946537E5CE3F11CC46B5CBF3383C7561AAEF3DF5FF9F1DD'
$tempBase=[IO.Path]::GetFullPath([IO.Path]::GetTempPath())
$stage=Join-Path $tempBase ('three-native-worker-'+[Guid]::NewGuid().ToString('N'))
$destination=[IO.Path]::GetFullPath($Output)
[void][IO.Directory]::CreateDirectory($stage)
try{
    if(!$Archive){
        $Archive=Join-Path $stage 'quickjs.tar.gz'
        Invoke-WebRequest -UseBasicParsing -Uri "https://codeload.github.com/quickjs-ng/quickjs/tar.gz/refs/tags/v$revision" -OutFile $Archive
    }
    if((Get-FileHash -LiteralPath $Archive -Algorithm SHA256).Hash -ne $digest){throw 'QuickJS-NG source archive SHA-256 mismatch'}
    & tar.exe -xzf $Archive -C $stage
    if($LASTEXITCODE){throw 'QuickJS-NG source extraction failed'}
    $source="quickjs-$revision"
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'worker.c') -Destination (Join-Path $stage 'worker.c')
    if(!$VcVars){
        $vswhere=Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
        $vs=& $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
        if(!$vs){throw 'Visual Studio C++ x64 build tools are required'}
        $VcVars=Join-Path $vs 'VC\Auxiliary\Build\vcvars64.bat'
    }
    $compile=@('@chcp 65001 >nul','@echo off',('call "{0}" >nul' -f $VcVars),
        ('cl /nologo /utf-8 /std:c11 /experimental:c11atomics /O2 /MT /DNDEBUG /D_GNU_SOURCE /DWIN32_LEAN_AND_MEAN /D_CRT_SECURE_NO_WARNINGS /D_WIN32_WINNT=0x0601 /I"{0}" "worker.c" "{0}\quickjs.c" "{0}\dtoa.c" "{0}\libregexp.c" "{0}\libunicode.c" /LD /Fe:ThreeSourceWorker_1.dll /link /Brepro' -f $source))
    [IO.File]::WriteAllLines((Join-Path $stage 'compile.cmd'),$compile,(New-Object Text.UTF8Encoding($false)))
    Push-Location -LiteralPath $stage
    try{& cmd.exe /d /c compile.cmd;if($LASTEXITCODE){throw 'Native Worker compilation failed'}}finally{Pop-Location}
    [IO.File]::Copy((Join-Path $stage 'ThreeSourceWorker_1.dll'),$destination,$true)
}finally{
    $verified=[IO.Path]::GetFullPath($stage)
    if([IO.Path]::GetDirectoryName($verified).TrimEnd('\') -eq $tempBase.TrimEnd('\') -and [IO.Path]::GetFileName($verified) -match '^three-native-worker-[0-9a-f]{32}$'){
        Remove-Item -LiteralPath $verified -Recurse -Force
    }
}
