# Optional reproducible Windows SDK for a machine with MSVC x64 but no Windows Kits.
# Uses the regular Vela compiler, source archives and all existing checksum checks.
[CmdletBinding()]
param(
    [string]$OutputPath = (Join-Path $PSScriptRoot '..\Vela.exe'),
    [string]$Cache = (Join-Path $PSScriptRoot '..\cache')
)
$ErrorActionPreference='Stop'
$Cache=[IO.Path]::GetFullPath($Cache)
[void][IO.Directory]::CreateDirectory($Cache)
$version='10.0.26100.6901'
$checksums=[ordered]@{
    'microsoft.windows.sdk.cpp'     = 'F1B3E8B6F073A33FA098FD177195B63F235709B94F435970CBB0BDCC3FC1DBC5'
    'microsoft.windows.sdk.cpp.x64' = 'A1964F019DBE55DBB7336D902C7C295DAEECEF23D600673E62DFD5D7A4745EAD'
}
$originalInclude=$env:INCLUDE
$originalLib=$env:LIB
$originalCache=$env:THREEUNITY_BUILD_CACHE
$stageName='VelaSDK-'+[Guid]::NewGuid().ToString('N')
$stage=[IO.Path]::GetFullPath((Join-Path $Cache $stageName))
[void][IO.Directory]::CreateDirectory($stage)
try {
    foreach($id in $checksums.Keys){
        $archive=Join-Path $Cache "$id.$version.nupkg"
        if(!(Test-Path -LiteralPath $archive -PathType Leaf)){
            $file=Join-Path $stage "$id.nupkg"
            & curl.exe -fsSL --retry 3 --connect-timeout 20 --max-time 300 -o $file "https://api.nuget.org/v3-flatcontainer/$id/$version/$id.$version.nupkg"
            if($LASTEXITCODE){throw "NuGet download failed: $id"}
        }else{$file=$archive}
        if((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $checksums[$id]){
            throw "Windows SDK package SHA256 mismatch: $id $version"
        }
        if($file -ne $archive){[IO.File]::Copy($file,$archive)}
        [string[]]$parts=if($id.EndsWith('.x64')){@('c/um/x64','c/ucrt/x64')}else{@('c/Include/10.0.26100.0')}
        & tar.exe -xf $archive -C $stage @parts
        if($LASTEXITCODE){throw "Could not extract SDK: $id"}
    }
    $include=Join-Path $stage 'c\Include\10.0.26100.0'
    $libs=Join-Path $stage 'c'
    foreach($part in @("$include\um\Windows.h","$include\ucrt\stdlib.h","$libs\um\x64\kernel32.lib","$libs\ucrt\x64\libucrt.lib")){
        if(!(Test-Path -LiteralPath $part -PathType Leaf)){throw "Missing SDK component: $part"}
    }
    $env:INCLUDE="$include\ucrt;$include\shared;$include\um;$include\winrt;$originalInclude"
    $env:LIB="$libs\ucrt\x64;$libs\um\x64;$originalLib"
    $env:THREEUNITY_BUILD_CACHE=$Cache
    & (Join-Path $PSScriptRoot '..\src\build.ps1') -OutputPath $OutputPath
}finally{
    $env:INCLUDE=$originalInclude
    $env:LIB=$originalLib
    $env:THREEUNITY_BUILD_CACHE=$originalCache
    if([IO.Path]::GetDirectoryName($stage).TrimEnd('\') -eq $Cache.TrimEnd('\') -and
       [IO.Path]::GetFileName($stage) -eq $stageName -and $stageName -match '^VelaSDK-[0-9a-f]{32}$'){
        Remove-Item -LiteralPath $stage -Recurse -Force
    }
}
