$ErrorActionPreference='Stop'
$code=Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot '../src/capture-unity/NativePostChain.cs.txt')
$a=$code.IndexOf('static bool Prepare(Pass[] chain)')
$b=$code.IndexOf('static void ReturnBuffer(',$a)
if($a -lt 0 -or $b -lt $a){throw 'Missing graph validation function'}
$prepare=$code.Substring($a,$b-$a)
Add-Type -TypeDefinition @"
using System;
public static class PassTest {
    class Binding { public string property="_Test"; public int source; }
    class Shader { public bool isSupported=true; public static bool operator !(Shader shader){return shader==null;} }
    class Material { public Shader shader=new Shader(); public static bool operator !(Material m){return m==null;} }
    class Pass {
      public Material material=new Material(); public bool history; public int lastReader;
      public Binding[] inputs;
      public Pass(params int[] sources){inputs=Array.ConvertAll(sources,x=>new Binding{source=x});}
    }
    $prepare
    public static void Verify(){
      var chain=new[]{new Pass(-1),new Pass(0,-2){history=true},new Pass(0,1),new Pass(0,2)};
      if(!Prepare(chain)||chain[0].lastReader!=3||chain[1].lastReader!=2||chain[2].lastReader!=3)
        throw new Exception("Buffer released before last reader");
      chain[3].inputs=new[]{new Binding{source=2}};
      if(!Prepare(chain)||chain[0].lastReader!=2)throw new Exception("Rewired graph was not recalculated");
      chain[1].history=false;
      if(Prepare(chain))throw new Exception("History without persistence");
      chain[1]=new Pass(2);
      if(Prepare(chain))throw new Exception("Future pass reference");
      chain[1]=new Pass(0);
      chain[3].history=true;
      if(Prepare(chain))throw new Exception("Unexpected history on final direct output");
    }
}
"@
[PassTest]::Verify()
'PASS post-chain fanout, rewiring, feedback validation, forward dependency and direct output guard'
