$ErrorActionPreference='Stop'
$code=Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot '../src/NativeInstanceShaders.cs')
$a=$code.IndexOf('private static string SignedQuotient(')
$b=$code.IndexOf('private static string InstanceStage(',$a)
if($a -lt 0 -or $b -lt $a){throw 'Missing optimizer'}
$method=$code.Substring($a,$b-$a).Replace('internal static','public static')
Add-Type -TypeDefinition @"
using System;
using System.Text.RegularExpressions;
using System.Collections.Generic;
public static class CheckInteger {
  $method
  public static void Check(int x, int d) {
    uint magnitude = x<0 ? unchecked(0u - (uint)x) : (uint)x;
    int sign = x<0 ? -1 : 1;
    if (sign*(int)(magnitude/(uint)d) != x/d || sign*(int)(magnitude%(uint)d) != x%d)
      throw new Exception("Signed integer behavior changed");
  }
}
"@
$bad=@('float f; float(f / 2)','uint j; float(j % 8)','int a; float a; float(a / 4)',
  'int i; float(i / 0)','int i; float(i / -2)','int i; float(i / 1)','float(x / 3)',
  'int n; float(n / size)','int a; float(a / 4.0f)','int b; float(b++ / 3)')
foreach($s in $bad){if([CheckInteger]::OptimizeConstantDivision($s) -cne $s){throw $s}}
$test='float foo(int q){for (int k = 0; k < 21; k++) sum += float(k % 7);return float(q / 16);}'
$x=[CheckInteger]::OptimizeConstantDivision($test)
if(!$x.Contains('% 7u') -or !$x.Contains('/ 16u')){throw $x}
$loop='float g(){float p = 1;return float(p / 2);} void f(){for (int p = 0; p < 19; p++) {sum+=float(p % 12);}}'
$output=[CheckInteger]::OptimizeConstantDivision($loop)
if(!$output.Contains('% 12u') -or !$output.Contains('float(p / 2)')){throw $output}
$n=0
foreach($d in 2,3,5,7,13,16,64,191,100003,999999999){
  foreach($x in @([int]::MinValue,[int]::MaxValue,-10000019,10000019)+(-1200..1200)){[CheckInteger]::Check($x,$d); $n++}
}
"Integer quotient/remainder checks passed for $n inputs, 10 exclusions and 2 replacement patterns."