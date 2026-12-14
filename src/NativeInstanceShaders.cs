using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;

namespace ThreeToUnity
{
    internal static partial class Exporter
    {
        private static bool ShaderFlag(Dictionary<string,object> fields,string key)
        {
            return String.Equals(Field(fields,key),"true",StringComparison.OrdinalIgnoreCase);
        }

        // SPIRV-Cross emits row-vector products for the column-major GLSL source.
        // Unity already mirrors the authored geometry at import, so only the view
        // and object transforms require a coordinate basis change here.
        internal static string InstanceShader(string name,Dictionary<string,object> program,string vertex,string fragment)
        {
            var symbols=new Dictionary<string,string> {
                {"tuBlock_tuProjection","transpose(UNITY_MATRIX_P)"},
                {"tuBlock_tuInvProjection","transpose(_TuInvProjection)"},
                {"tuBlock_tuCamWorld","transpose(_TuCamWorld)"},
                {"tuBlock_tuInverseVP","transpose(mul(mul(tuFlipZ,unity_CameraToWorld),unity_CameraInvProjection))"},
                {"tuBlock_tuView","transpose(mul(UNITY_MATRIX_V,tuFlipZ))"},
                {"tuBlock_tuModel","transpose(mul(mul(tuFlipZ,unity_ObjectToWorld),tuFlipZ))"},
                {"tuBlock_tuEye","float4(_WorldSpaceCameraPos*float3(1,1,-1),1)"},
                {"tuBlock_tuZ","_ZBufferParams"},{"tuBlock_tuScreen","_ScreenParams"},
                {"tuBlock_tuTime","(_SourceTime*_Speed)"}
            };
            var shader=new StringBuilder();
            var inputs=new StringBuilder();
            shader.AppendLine("Shader \""+Regex.Replace(name,@"[^a-zA-Z0-9 _./-]","_")+"\" {");
            shader.AppendLine("Properties {");
            shader.AppendLine("_SourceTime (\"Time\", Float) = 0");
            shader.AppendLine("_Speed (\"Speed\", Float) = 1");
            inputs.AppendLine("float _SourceTime, _Speed;");
            bool planar=ShaderFlag(program,"planar"),grab=false;
            if(planar){
                shader.AppendLine("[HideInInspector]_PlanarReflectionTex (\"Live reflection\", 2D) = \"black\" {}");
                shader.AppendLine("_PlanarPlane (\"Local plane\", Vector) = (0,1,0,0)");
                shader.AppendLine("_PlanarScale (\"Reflection scale\", Range(0.1,1)) = 0.5");
                int width=Count(program,"mirrorWidth"),height=Count(program,"mirrorHeight");
                if(width>=16&&width<=2048&&height>=16&&height<=2048)
                    shader.AppendLine("[HideInInspector]_SourceMirrorSize (\"Source reflection pixels\", Vector) = ("+width+","+height+",0,0)");
                inputs.AppendLine("float4x4 _TuMirror;");
                symbols.Add("tuBlock_tuMirror","transpose(_TuMirror)");
                inputs.AppendLine("float4x4 _TuAnchorInv; float4 _TuAnchorPose;");
                symbols.Add("tuBlock_tuAnchorInv","transpose(_TuAnchorInv)");
                symbols.Add("tuBlock_tuAnchorPose","_TuAnchorPose");
            }
            if(fragment.Contains("tuBlock_tuInvProjection")||fragment.Contains("tuBlock_tuCamWorld"))
                inputs.AppendLine("float4x4 _TuInvProjection,_TuCamWorld;");
            var textures=new HashSet<string>();
            foreach(var uniform in Rows(program,"uniforms"))
            {
                string property=Field(uniform,"property");
                string label=Regex.Replace(Field(uniform,"label"),@"[^A-Za-z0-9_. \[\]-]","_");
                int size=Count(uniform,"size");
                if(size==0 && Regex.IsMatch(property,@"\A_Tex[0-9]+\z"))
                {
                    string sampler="tu"+property.Substring(1);
                    if(!string.IsNullOrEmpty(Field(uniform,"shadowLight")))
                    {
                        var slot=Count(uniform,"shadowSlot").ToString(System.Globalization.CultureInfo.InvariantCulture);
                        inputs.AppendLine("float4x4 _LightVP"+slot+";");
                        symbols.Add("tuBlock_tuShadow"+slot,"transpose(_LightVP"+slot+")");
                    }
                    if(planar&&Field(uniform,"buffer")=="reflection")property="_PlanarReflectionTex";
                    else if(planar&&Field(uniform,"buffer")=="scene"){property="_TuCapturedScene";grab=true;}
                    else if(ShaderFlag(uniform,"depth"))property="_CameraDepthTexture";
                    else shader.AppendLine(property+" (\""+label+"\", 2D) = \"white\" {}");
                    if(textures.Add(property))
                    {
                        inputs.AppendLine("Texture2D<float4> "+property+";");
                        inputs.AppendLine("SamplerState sampler"+property+";");
                    }
                    symbols.Add(sampler,property);
                    symbols.Add("_"+sampler+"_sampler","sampler"+property);
                }
                else if(size>=1 && size<=4 && Regex.IsMatch(property,@"\A_U[0-9]+\z"))
                {
                    shader.AppendLine(property+" (\""+label+"\", "+(size==1?"Float) = 0":"Vector) = (0,0,0,0)"));
                    inputs.AppendLine((size==1?"float ":"float4 ")+property+";");
                    symbols.Add("tuBlock_tu"+property.Substring(2),property);
                }
                else throw new InvalidDataException("实例着色器参数无效。");
            }
            bool additive=ShaderFlag(program,"additive");
            bool blend=additive || ShaderFlag(program,"transparent");
            int side=Count(program,"side");
            shader.AppendLine("}");
            shader.AppendLine("SubShader {");
            bool opaqueMirror=planar&&ShaderFlag(program,"opaqueMirror");
            shader.AppendLine(planar&&!opaqueMirror?"Tags { \"Queue\"=\"Transparent-50\" \"RenderType\"=\"Transparent\" }":
                blend?"Tags { \"Queue\"=\"Transparent\" \"RenderType\"=\"Transparent\" }":
                "Tags { \"Queue\"=\"Geometry\" \"RenderType\"=\"Opaque\" }");
            if(grab)shader.AppendLine("GrabPass { \"_TuCapturedScene\" }");
            shader.AppendLine("Pass {");
            shader.AppendLine("Cull "+(side==2?"Off":side==1?"Front":"Back"));
            shader.AppendLine("ZWrite "+(ShaderFlag(program,"depthWrite")?"On":"Off"));
            if(ShaderFlag(program,"noColorWrite"))shader.AppendLine("ColorMask 0");
            shader.AppendLine("ZTest "+(ShaderFlag(program,"depthTest")?"LEqual":"Always"));
            if(blend)shader.AppendLine(additive?"Blend SrcAlpha One":"Blend SrcAlpha OneMinusSrcAlpha, One OneMinusSrcAlpha");
            shader.AppendLine("HLSLPROGRAM");
            shader.AppendLine("#pragma target 4.5");
            shader.AppendLine("#pragma vertex tuVertex");
            shader.AppendLine("#pragma fragment tuFragment");
            shader.AppendLine("#include \"UnityCG.cginc\"");
            shader.AppendLine("static const float4x4 tuFlipZ=float4x4(1,0,0,0, 0,1,0,0, 0,0,-1,0, 0,0,0,1);");
            shader.Append(inputs);
            shader.AppendLine("#if defined(SHADER_STAGE_VERTEX)");
            string vertexStage=InstanceStage(vertex,symbols,true,false);
            if(ShaderFlag(program,"screenBackdrop"))
            {
                // A clip-space quad bypasses UNITY_MATRIX_P's render-target flip.
                if(!vertexStage.Contains("stage_output.gl_Position") || !vertexStage.Contains("return stage_output;"))
                    throw new InvalidDataException("Missing clip-space background position.");
                vertexStage=vertexStage.Replace("return stage_output;","stage_output.gl_Position.y *= _ProjectionParams.x;\n"+
                    "    stage_output.gl_Position.z = 0.5 * (stage_output.gl_Position.z + stage_output.gl_Position.w);\n    return stage_output;");
            }
            shader.AppendLine(vertexStage);
            shader.AppendLine("#else");
            shader.AppendLine(InstanceStage(fragment,symbols,false,ShaderFlag(program,"composite")));
            shader.AppendLine("#endif");
            shader.AppendLine("ENDHLSL");
            shader.AppendLine(opaqueMirror?"} } FallBack \"Diffuse\" }":"} } }");
            return shader.ToString().Replace("\r\n","\n");
        }

        private static string InstanceStage(string code,Dictionary<string,string> symbols,bool vertex,bool composite)
        {
            if(String.IsNullOrWhiteSpace(code) || Regex.IsMatch(code,@"[#""'\\]|\b(?:ENDHLSL|ENDCG|CGPROGRAM|HLSLPROGRAM|CGINCLUDE|HLSLINCLUDE)\b",RegexOptions.IgnoreCase))
                throw new InvalidDataException("SPIRV-Cross 输出包含不支持的指令。");
            code=Regex.Replace(code,@"\bcbuffer\s+\w+\s*:\s*register\(b\d+\)\s*\{[^}]*\}\s*;","");
            code=Regex.Replace(code,@"\b(?:Texture2D<\w+>|SamplerState)\s+\w+\s*:\s*register\([ts]\d+\)\s*;","");
            code=Regex.Replace(code,@"\b[A-Za-z_]\w*\b",match=>{
                string value;
                if(symbols.TryGetValue(match.Value,out value))return value;
                if(match.Value.StartsWith("tuBlock_",StringComparison.Ordinal))
                    throw new InvalidDataException("实例着色器参数未绑定 "+match.Value);
                return match.Value;
            });
            if(!Regex.IsMatch(code,@"\bSPIRV_Cross_Output\s+main\s*\("))
                throw new InvalidDataException("缺少实例着色器入口。");
            code=Regex.Replace(code,@"\bmain\s*\(",vertex?"tuVertex(":"tuFragment(");
            // GLSL permits locals named after HLSL intrinsics (e.g. the
            // fractional part of a coordinate). Keep function calls intact.
            foreach(string intrinsic in new[]{"frac","lerp","saturate","mul","rsqrt","ddx","ddy","clip","sincos","fmod"}){
                if(Regex.IsMatch(code,@"\b(?:float|int|uint|bool)[1-4]?\s+"+intrinsic+@"\s*(?:[,;=])"))
                    code=Regex.Replace(code,@"\b"+intrinsic+@"\b(?!\s*\()","tuLocal_"+intrinsic);
            }
            if(vertex)
            {
                code=Regex.Replace(code,@"\b(tuPosition|tuNormal|tuUV|tuColor|tuAttr[1-7])\s*:\s*TEXCOORD\d+\b",m=>{
                    string attribute=m.Groups[1].Value;
                    string semantic=attribute=="tuPosition"?"POSITION":attribute=="tuNormal"?"NORMAL":
                        attribute=="tuColor"?"COLOR":attribute=="tuUV"?"TEXCOORD0":"TEXCOORD"+attribute.Substring(6);
                    return attribute+" : "+semantic;
                });
            }
            else
            {
                if(!code.Contains("stage_output.tuResult") || !code.Contains("return stage_output;"))
                    throw new InvalidDataException("缺少实例着色器颜色输出。");
                string transfer=composite?"#if defined(UNITY_COLORSPACE_GAMMA)\n    stage_output.tuResult.rgb = LinearToGammaSpace(stage_output.tuResult.rgb);":
                    "#if !defined(UNITY_COLORSPACE_GAMMA)\n    stage_output.tuResult.rgb = GammaToLinearSpace(stage_output.tuResult.rgb);";
                code=code.Replace("return stage_output;","\n"+transfer+"\n#endif\n    return stage_output;");
            }
            return code;
        }
    }
}
