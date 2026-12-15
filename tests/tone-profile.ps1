$ErrorActionPreference='Stop'
$file=Get-Content (Join-Path $PSScriptRoot '../src/capture-unity/NativeComposite.cs.txt') -Raw
$i=$file.IndexOf('internal static byte[] FitChannels(')
$j=$file.IndexOf('void MatchChannels(',$i)
if($i -lt 0 -or $j -lt $i){throw 'missing channel fitter'}
$logic=$file.Substring($i,$j-$i)
Add-Type -TypeDefinition @"
using System;
public static class TestDisplayProfile {
    $logic
    static void Check(bool ok){if(!ok)throw new Exception("Unexpected tonal response");}
    public static void Run(){
        var a=new int[3,256];
        var profile=new byte[195];
        for(int c=0;c<3;c++)for(int x=0;x<256;x++)a[c,x]=10;
        for(int c=0;c<3;c++)for(int i=0;i<65;i++)
            profile[c*65+i]=(byte)((2*i+1)*256/130);
        Check(FitChannels(a,2560,profile)==null);
        Check(FitChannels(new int[3,256],2560,profile)==null);
        Check(FitChannels(a,2560,new byte[192])==null);
        for(int c=0;c<3;c++)for(int i=0;i<65;i++)
            profile[c*65+i]=(byte)Math.Max(0,Math.Min(255,(2*i+1)*256/130+(c-1)*24));
        var t=FitChannels(a,2560,profile);
        Check(t[3*120]<105&&t[3*120+1]==120&&t[3*120+2]>135);
        var rng=new Random(3);
        for(int n=0;n<300;n++){
            for(int c=0;c<3;c++)for(int i=0;i<65;i++)
                profile[c*65+i]=(byte)rng.Next(256);
            for(int c=0;c<3;c++)Array.Sort(profile,c*65,65);
            t=FitChannels(a,2560,profile);
            Check(t!=null);
            for(int c=0;c<3;c++){
                Check(t[c]==0&&t[765+c]==255);
                for(int i=1;i<256;i++){
                    int k=i*3+c;
                    Check(t[k]>=t[k-3]&&t[k]-t[k-3]<=2&&Math.Abs(i-t[k])<=40);
                }
            }
        }
        profile[0]=255;profile[1]=0;
        Check(FitChannels(a,2560,profile)==null);
    }
}
"@
[TestDisplayProfile]::Run()
'PASS 300 RGB distributions, bounded monotone response, endpoint, identity, empty and invalid profile checks'