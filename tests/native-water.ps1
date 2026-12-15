param([Parameter(Mandatory=$true)][string]$EditorPath)
$ErrorActionPreference='Stop'
$inc=Join-Path (Split-Path -Parent $EditorPath) 'Data/CGIncludes'
if(!(Test-Path -LiteralPath (Join-Path $inc 'UnityCG.cginc'))){throw 'Unity Built-in includes required'}
$shader=Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot '../src/capture-unity/NativeWater.shader.txt')
$pass=[regex]::Match($shader,'(?s)CGPROGRAM(.*?)ENDCG').Groups[1].Value
if(!$pass){throw 'missing shader pass'}
$pass=[regex]::Replace($pass,'(?m)^\s*#pragma[^\n]*','')
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class WaterProbe {
 [ComImport, Guid("8BA5FB08-5195-40e2-AC58-0D989C3A0102"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
 private interface Blob {
   [PreserveSig] IntPtr GetBufferPointer();
   [PreserveSig] UIntPtr GetBufferSize();
 }
 [DllImport("d3dcompiler_47.dll", CharSet=CharSet.Ansi)]
 private static extern int D3DCompile(byte[] code,UIntPtr size,string path,IntPtr macros,IntPtr includes,
    string entry,string target,uint options,uint flags,out Blob binary,out Blob messages);
 public static string Compile(string source,string path,string entry,string target){
    byte[] bytes=Encoding.UTF8.GetBytes(source);
    Blob binary=null,messages=null;
    try{
      const uint BackwardsCompatibility=1u<<12; // Cg half uniforms on desktop D3D11.
      int hr=D3DCompile(bytes,(UIntPtr)bytes.Length,path,IntPtr.Zero,new IntPtr(1),entry,target,BackwardsCompatibility,0,out binary,out messages);
      string text=messages==null?"":Marshal.PtrToStringAnsi(messages.GetBufferPointer());
      if(hr<0||binary==null)throw new InvalidOperationException(text);
      return entry+" "+target+" "+binary.GetBufferSize()+" bytes "+text;
    }finally{
      if(binary!=null)Marshal.ReleaseComObject(binary);
      if(messages!=null)Marshal.ReleaseComObject(messages);
    }
 }
}
'@
$file=Join-Path $inc 'NativeWater.hlsl'
foreach($fog in '', '#define FOG_EXP2 1'){
 foreach($variant in 'vert,vs_4_0,SHADER_STAGE_VERTEX','frag,ps_4_0,SHADER_STAGE_FRAGMENT'){
    $entry,$target,$stage=$variant.Split(',')
    $src=@"
#define SHADER_API_D3D11 1
#define UNITY_VERSION 202230
#define UNITY_PASS_FORWARDBASE 1
#define DIRECTIONAL 1
#define SHADER_TARGET 30
#define $stage 1
$fog
#include "HLSLSupport.cginc"
$pass
"@
    [WaterProbe]::Compile($src,$file,$entry,$target)
 }
}
