$ErrorActionPreference='Stop'
$code=Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot '../src/capture-unity/NativeStreamInstances.cs.txt')
$a=$code.IndexOf('static int Spread(')
$b=$code.IndexOf('void Draw(Camera eye)',$a)
if($a -lt 0 -or $b -lt $a){throw 'Missing vector packing code'}
$logic=$code.Substring($a,$b-$a)
Add-Type -TypeDefinition @"
using System;
public static class StreamPacking {
    struct Vector4{
        public float x,y,z,w;
        public Vector4(float a,float b,float c,float d){x=a;y=b;z=c;w=d;}
    }
    static class Mathf{
        public static int Clamp(int x,int low,int high){return Math.Max(low,Math.Min(high,x));}
    }
    $logic
    public static void Verify(){
        const int n=131072;
        var source=new float[4*n];
        var rng=new Random(4127);
        for(int i=0;i<n;i++){
            source[i*4]=rng.Next(-4000,4000);
            source[i*4+1]=rng.Next(-3200,3200);
            source[i*4+2]=i;
            source[i*4+3]=(float)rng.NextDouble();
        }
        var raw=Vectors(source,false);
        var sorted=Vectors(source,true);
        var seen=new bool[n];
        int moved=0;
        double before=0,after=0;
        for(int i=0;i<n;i++){
            var v=sorted[i]; int id=(int)v.z;
            if(raw[i].z!=i||seen[id]||v.x!=source[4*id]||v.y!=source[4*id+1]||v.w!=source[4*id+3])
                throw new Exception("Stream association lost");
            seen[id]=true;
            if(id!=i)moved++;
            if(i==0)continue;
            before+=Math.Abs(raw[i].x-raw[i-1].x)+Math.Abs(raw[i].y-raw[i-1].y);
            after+=Math.Abs(v.x-sorted[i-1].x)+Math.Abs(v.y-sorted[i-1].y);
        }
        if(moved<n/2||after>=before*.1)throw new Exception("No locality improvement");
        for(int i=0;i<n;i++)source[i*4]=1;
        var flat=Vectors(source,true);
        for(int i=0;i<n;i++)if(flat[i].z!=i)throw new Exception("Degenerate stream reordered");
    }
}
"@
[StreamPacking]::Verify()
'PASS 131072 vec4 records kept, source ordering, locality and constant-axis fallback'