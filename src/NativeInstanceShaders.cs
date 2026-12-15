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
                {"tuBlock_tuInverseVP","transpose(_TuSourceInverseVP)"},
                {"tuBlock_tuView","transpose(mul(UNITY_MATRIX_V,tuFlipZ))"},
                {"tuBlock_tuModel","transpose(mul(mul(tuFlipZ,unity_ObjectToWorld),tuFlipZ))"},
                {"tuBlock_tuEye","float4(_WorldSpaceCameraPos*float3(1,1,-1),1)"},
                {"tuBlock_tuZ","_ZBufferParams"},{"tuBlock_tuScreen","_ScreenParams"},
                {"tuBlock_tuTime","(_SourceTime*_Speed)"}
            };
            var shader=new StringBuilder();
            var inputs=new StringBuilder();
            bool lit=ShaderFlag(program,"litPatch");
            var layout=Field(program,"gpuLayout");
            bool procedural=lit&&!String.IsNullOrEmpty(layout);
            if(procedural){
                if(!Regex.IsMatch(layout,@"\A[1-4]{1,7}\z"))throw new InvalidDataException("Invalid GPU stream layout");
                symbols["tuBlock_tuModel"]="transpose(mul(mul(tuFlipZ,_TuObjectToWorld),tuFlipZ))";
                inputs.AppendLine("float4x4 _TuObjectToWorld;");
            }
            bool shadows=lit&&ShaderFlag(program,"receiveShadow");
            // Only an undeformed world-space patch exposes the source world
            // point and geometric normal needed by the light's depth camera.
            var scope=Regex.Match(name,@"\AThreeNative/([A-Za-z_][A-Za-z_0-9]*)/");
            bool sourceSun=lit&&!procedural&&scope.Success&&
                Regex.IsMatch(fragment,@"\bfloat3\s+tuP\s*:\s*TEXCOORD\d+")&&
                Regex.IsMatch(fragment,@"\bfloat3\s+tuNormalWorld\s*:\s*TEXCOORD\d+");
            if(lit){
                // Built-in encodes directional intensity divided by pi.
                symbols.Add("tuBlock_tuSunVector","float4("+(sourceSun?"TU_SUN_AXIS":"_WorldSpaceLightPos0.xyz")+"*float3(1,1,-1),0)");
                symbols.Add("tuBlock_tuSunColor","float4("+(sourceSun?"TU_SUN_RGB":"_LightColor0.rgb")+"*UNITY_PI,1)");
                symbols.Add("tuBlock_tuAttenuation",shadows?"tuShadowValue":"1.0f");
            }
            shader.AppendLine("Shader \""+Regex.Replace(name,@"[^a-zA-Z0-9 _./-]","_")+"\" {");
            shader.AppendLine("Properties {");
            shader.AppendLine("_SourceTime (\"Time\", Float) = 0");
            shader.AppendLine("_Speed (\"Speed\", Float) = 1");
            if(lit)shader.AppendLine("[HideInInspector]_TuLitPatch (\"Live diffuse shading\", Float) = 1");
            if(sourceSun){
                shader.AppendLine("[HideInInspector]_SunReceiver (\"Receive directional shadows\", Float) = "+(shadows?"1":"0"));
                shader.AppendLine("[HideInInspector]_ShadowCull (\"Shadow culling\", Float) = 1");
            }
            inputs.AppendLine("float _SourceTime, _Speed;");
            if(ShaderFlag(program,"postGraph")){
                inputs.AppendLine("float4 _TuFrameSize; float _TuDeltaTime;");
                symbols["tuBlock_tuScreen"]="_TuFrameSize";
                symbols.Add("tuBlock_tuDeltaTime","_TuDeltaTime");
            }
            // The translated shader constructs rays at the original -1 and +1
            // clip planes. Unity's GPU projection may have reversed depth or
            // a flipped render target. Bind the original camera basis per draw.
            if(vertex.Contains("tuBlock_tuInverseVP")||fragment.Contains("tuBlock_tuInverseVP")){
                shader.AppendLine("[HideInInspector]_TuUseSourceVP (\"Camera rays\", Float) = 1");
                inputs.AppendLine("float4x4 _TuSourceInverseVP;");
            }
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
                    string kind=Field(uniform,"dimension");
                    string dimension=kind=="Cube"?"Cube":kind=="3D"?"3D":"2D";
                    if(!string.IsNullOrEmpty(Field(uniform,"shadowLight")))
                    {
                        var slot=Count(uniform,"shadowSlot").ToString(System.Globalization.CultureInfo.InvariantCulture);
                        inputs.AppendLine("float4x4 _LightVP"+slot+";");
                        symbols.Add("tuBlock_tuShadow"+slot,"transpose(_LightVP"+slot+")");
                    }
                    if(planar&&Field(uniform,"buffer")=="reflection")property="_PlanarReflectionTex";
                    else if(planar&&Field(uniform,"buffer")=="scene"){property="_TuCapturedScene";grab=true;}
                    else if(ShaderFlag(uniform,"depth"))property="_CameraDepthTexture";
                    else shader.AppendLine(property+" (\""+label+"\", "+dimension+") = "+(dimension=="2D"?"\"white\"":"\"\"")+" {}");
                    if(textures.Add(property))
                    {
                        inputs.AppendLine("Texture"+dimension+"<float4> "+property+";");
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
            if(lit)shader.AppendLine("Tags { \"LightMode\"=\"ForwardBase\" }");
            shader.AppendLine("Cull "+(side==2?"Off":side==1?"Front":"Back"));
            shader.AppendLine("ZWrite "+(ShaderFlag(program,"depthWrite")?"On":"Off"));
            if(ShaderFlag(program,"noColorWrite"))shader.AppendLine("ColorMask 0");
            shader.AppendLine("ZTest "+(ShaderFlag(program,"depthTest")?"LEqual":"Always"));
            if(blend)shader.AppendLine(additive?"Blend SrcAlpha One":"Blend SrcAlpha OneMinusSrcAlpha, One OneMinusSrcAlpha");
            shader.AppendLine("HLSLPROGRAM");
            shader.AppendLine("#pragma target 4.5");
            shader.AppendLine("#pragma vertex tuVertex");
            shader.AppendLine("#pragma fragment tuFragment");
            if(procedural){
                shader.AppendLine("#pragma multi_compile_instancing");
                shader.AppendLine("#pragma instancing_options procedural:tuSetup");
                shader.AppendLine("void tuSetup() {}");
            }
            shader.AppendLine("#include \"UnityCG.cginc\"");
            if(lit){
                shader.AppendLine("#pragma multi_compile_fwdbase nolightmap nodirlightmap nodynlightmap novertexlight");
                shader.AppendLine("#include \"Lighting.cginc\"");
                if(sourceSun){
                    string prefix="_SourceSun_"+scope.Groups[1].Value;
                    shader.AppendLine("#pragma shader_feature_local __ THREE_NATIVE_SUN");
                    shader.AppendLine("#if defined(THREE_NATIVE_SUN)\n#define TU_PATCH_DEPTH");
                    using(var reader=new StreamReader(Resource("capture-unity/NativeSun.cginc.txt"),Encoding.UTF8))
                        shader.AppendLine(reader.ReadToEnd().Replace("__IMPORT_ID__",scope.Groups[1].Value));
                    shader.AppendLine("#define TU_SUN_AXIS "+prefix+"Dir.xyz\n#define TU_SUN_RGB "+prefix+"Color.rgb");
                    shader.AppendLine("#else\n#define TU_SUN_AXIS _WorldSpaceLightPos0.xyz\n#define TU_SUN_RGB _LightColor0.rgb\n#endif");
                }
                if(shadows){
                    shader.AppendLine("#include \"AutoLight.cginc\"");
                    shader.AppendLine("static float tuShadowValue;");
                }
            }
            shader.AppendLine("static const float4x4 tuFlipZ=float4x4(1,0,0,0, 0,1,0,0, 0,0,-1,0, 0,0,0,1);");
            shader.Append(inputs);
            shader.AppendLine("#if defined(SHADER_STAGE_VERTEX)");
            string vertexStage=InstanceStage(vertex,symbols,true,false);
            string fragmentStage=InstanceStage(fragment,symbols,false,ShaderFlag(program,"composite"));
            string casterStage=vertexStage;
            if(procedural){
                vertexStage=BindGpuChannels(vertexStage,layout);
                casterStage=vertexStage;
                shader.AppendLine(layout=="4"?"StructuredBuffer<float4> _TuData;":"StructuredBuffer<float> _TuData;");
            }
            var cutoutStage=procedural?DepthBoundaryStage(fragmentStage,Field(program,"depthBoundary")):fragmentStage;
            if(shadows){
                // Carry projected coordinates after the original vertex
                // displacement, just as a native ForwardBase pass would.
                if(!vertexStage.Contains("struct SPIRV_Cross_Output")||!fragmentStage.Contains("struct SPIRV_Cross_Input")||
                   !fragmentStage.Contains("frag_main();")||!fragmentStage.Contains("SPIRV_Cross_Input stage_input"))
                    throw new InvalidDataException("Missing forward lighting inputs.");
                vertexStage=Regex.Replace(vertexStage,@"struct SPIRV_Cross_Output\s*\{","$0\n    float4 tuShadowCoord : TEXCOORD14;");
                fragmentStage=Regex.Replace(fragmentStage,@"struct SPIRV_Cross_Input\s*\{","$0\n    float4 tuShadowCoord : TEXCOORD14;");
                vertexStage=vertexStage.Replace("return stage_output;","stage_output.tuShadowCoord = ComputeScreenPos(stage_output.gl_Position);\n    return stage_output;");
                fragmentStage=fragmentStage.Replace("frag_main();",
                    (sourceSun?"\n#if defined(THREE_NATIVE_SUN)\n    tuShadowValue = visibility(stage_input.tuP*float3(1,1,-1),normalize(stage_input.tuNormalWorld)*float3(1,1,-1));\n#elif ":"\n#if ")+
                    "defined(SHADOWS_SCREEN) && !defined(UNITY_NO_SCREENSPACE_SHADOWS)\n"+
                    "    tuShadowValue = unitySampleShadow(stage_input.tuShadowCoord);\n#else\n"+
                    "    tuShadowValue = 1.0;\n#endif\n    frag_main();");
            }
            if(ShaderFlag(program,"farBackdrop"))
            {
                // GLSL xyww pins the sky to the far plane. The target may use reversed Z.
                vertexStage=vertexStage.Replace("return stage_output;","\n#if defined(UNITY_REVERSED_Z)\n    stage_output.gl_Position.z = 0.0;\n#else\n    stage_output.gl_Position.z = stage_output.gl_Position.w;\n#endif\n    return stage_output;");
            }
            else if(ShaderFlag(program,"screenBackdrop"))
            {
                // A clip-space quad bypasses UNITY_MATRIX_P's render-target flip.
                if(!vertexStage.Contains("stage_output.gl_Position") || !vertexStage.Contains("return stage_output;"))
                    throw new InvalidDataException("Missing clip-space background position.");
                vertexStage=vertexStage.Replace("return stage_output;","stage_output.gl_Position.y *= _ProjectionParams.x;\n"+
                    "    stage_output.gl_Position.z = 0.5 * (stage_output.gl_Position.z + stage_output.gl_Position.w);\n    return stage_output;");
            }
            shader.AppendLine(vertexStage);
            shader.AppendLine("#else");
            shader.AppendLine(fragmentStage);
            shader.AppendLine("#endif");
            shader.AppendLine("ENDHLSL");
            bool opaqueDepth=!blend&&ShaderFlag(program,"depthWrite")&&ShaderFlag(program,"depthTest")&&
                !ShaderFlag(program,"screenBackdrop")&&casterStage.Contains("SPIRV_Cross_Input stage_input");
            if(procedural?ShaderFlag(program,"gpuCaster"):(lit||opaqueDepth)){
                // Camera depth in Built-in comes from the ShadowCaster pass.
                // Keep the original deformation and the fragment cutout when
                // present. Depth-only draws can skip the lighting calculation.
                bool cutout=(!lit||procedural)&&cutoutStage.Contains("SPIRV_Cross_Input stage_input")&&
                    Regex.IsMatch(cutoutStage,@"\b(?:discard\b|clip\s*\()");
                shader.AppendLine("} Pass { Tags { \"LightMode\"=\"ShadowCaster\" }");
                shader.AppendLine("Cull "+(side==2?"Off":side==1?"Front":"Back")+" ZWrite On ZTest LEqual");
                shader.AppendLine("HLSLPROGRAM\n#pragma target 4.5\n#pragma vertex tuCaster\n#pragma fragment tuDepth\n#pragma multi_compile_shadowcaster");
                if(procedural)shader.AppendLine("#pragma multi_compile_instancing\n#pragma instancing_options procedural:tuSetup\nvoid tuSetup(){}");
                shader.AppendLine("#include \"UnityCG.cginc\"");
                if(procedural)shader.AppendLine("#include \"Lighting.cginc\"\nstatic const float tuShadowValue=1.0;");
                shader.AppendLine("static const float4x4 tuFlipZ=float4x4(1,0,0,0, 0,1,0,0, 0,0,-1,0, 0,0,0,1);");
                shader.Append(inputs);
                shader.AppendLine("#if defined(SHADER_STAGE_VERTEX)");
                if(procedural)shader.AppendLine(layout=="4"?"StructuredBuffer<float4> _TuData;":"StructuredBuffer<float> _TuData;");
                shader.AppendLine(casterStage);
                if(cutout){
                    shader.AppendLine("SPIRV_Cross_Output tuCaster(SPIRV_Cross_Input v){ SPIRV_Cross_Output o=tuVertex(v); o.gl_Position=UnityApplyLinearShadowBias(o.gl_Position); return o; }");
                    shader.AppendLine("#else");
                    shader.AppendLine(cutoutStage);
                    shader.AppendLine("float4 tuDepth(SPIRV_Cross_Input i):SV_Target { tuFragment(i); return 0; }");
                }else{
                    shader.AppendLine("float4 tuCaster(SPIRV_Cross_Input v):SV_POSITION { return UnityApplyLinearShadowBias(tuVertex(v).gl_Position); }");
                    shader.AppendLine("#else\nfloat4 tuDepth():SV_Target { return 0; }");
                }
                shader.AppendLine("#endif\nENDHLSL");
            }
            shader.AppendLine(opaqueMirror?"} } FallBack \"Diffuse\" }":"} } }");
            return shader.ToString().Replace("\r\n","\n");
        }

        // Only specialize a validated, top-level scalar preserved by the
        // cross compiler. Renamed fields and nested scopes keep the old path.
        private static string DepthBoundaryStage(string stage,string boundary)
        {
            if(String.IsNullOrEmpty(boundary)||boundary.Length>100)return stage;
            var test=Regex.Match(boundary,@"\A([A-Za-z_]\w*)([<>])(-?(?:\d+(?:\.\d*)?|\.\d+))\z");
            if(!test.Success)return stage;
            var field=test.Groups[1].Value;
            var main=Regex.Match(stage,@"\bvoid\s+frag_main\(\)\s*\{");
            if(!main.Success)return stage;
            int start=main.Index+main.Length;
            var width=new Regex(@"\bfloat\s+\w+\s*=\s*fwidth\(\s*"+field+@"\s*\)").Match(stage,start);
            if(!width.Success)return stage;
            var prefix=stage.Substring(start,width.Index-start);
            int level=0;
            foreach(char c in prefix){if(c=='{')level++;else if(c=='}'&&--level<0)return stage;}
            if(level!=0||!Regex.IsMatch(prefix,@"(?m)^    float "+field+@"\s*="))return stage;
            var end=new Regex(@"\}\s*SPIRV_Cross_Output\s+tuFragment\(").Match(stage,width.Index);
            if(!end.Success||!stage.Contains("static float4 tuResult;"))return stage;
            return stage.Substring(0,width.Index)+"if ("+boundary+") discard;\n    tuResult = float4(0,0,0,0);\n"+stage.Substring(end.Index);
        }

        private static string BindGpuChannels(string stage,string layout)
        {
            // SPIRV-Cross may optimize away unused attributes. Keep offsets
            // identical to the serialized interleaved stream in either case.
            if(!stage.Contains("SPIRV_Cross_Input stage_input"))
                throw new InvalidDataException("Missing procedural vertex input");
            int stride=0,offset=0;
            foreach(char c in layout)stride+=c-'0';
            stage=Regex.Replace(stage,@"struct SPIRV_Cross_Input\s*\{","$0\n    uint tuIndex : SV_InstanceID;");
            for(int i=0;i<layout.Length;i++){
                int size=layout[i]-'0';
                string attr="tuAttr"+(i+1);
                string type=size==1?"float":"float"+size;
                var values=new string[size];
                for(int k=0;k<size;k++)values[k]="_TuData[stage_input.tuIndex*"+stride+"u+"+(offset++)+"u]";
                stage=Regex.Replace(stage,@"\b"+type+@"\s+"+attr+@"\s*:\s*TEXCOORD\d+\s*;","");
                stage=Regex.Replace(stage,@"\bstage_input\."+attr+@"\b",layout=="4"?"_TuData[stage_input.tuIndex]":size==1?values[0]:type+"("+String.Join(",",values)+")");
            }
            if(Regex.IsMatch(stage,@"\btuAttr\d+\s*:\s*TEXCOORD"))
                throw new InvalidDataException("Unexpected procedural attribute format");
            return stage;
        }

        private static string SignedQuotient(string key,string op,string d)
        {
            string abs="("+key+" < 0 ? 0u - (uint)"+key+" : (uint)"+key+")";
            return "float(("+key+" < 0 ? -1 : 1) * int("+abs+" "+op+" "+d+"u))";
        }

        // Lower only unambiguous scalar signed integer operations from the
        // SPIRV-Cross output. Unsigned constant division is strength-reduced by
        // D3D. Work on the magnitude and restore the sign, also for INT_MIN.
        internal static string OptimizeConstantDivision(string code)
        {
            if(!code.Contains(" / ")&&!code.Contains(" % "))return code;
            // A loop-local integer may share a name with a float in a different
            // function. A brace-free body cannot introduce an inner shadow.
            code=Regex.Replace(code,@"\bfor\s*\(int\s+([A-Za-z_]\w*)\s*=\s*0;\s*\1\s*<\s*\d{1,8};\s*\1\+\+\)\s*\{[^{}]*\}",loop=>{
                string counter=loop.Groups[1].Value;
                string body=loop.Value.Substring(loop.Value.IndexOf('{'));
                if(Regex.IsMatch(body,@"\b\w+\s+"+counter+@"\s*(?=[,;:=)])"))return loop.Value;
                // Preserve signed arithmetic even if the body modifies the counter.
                return Regex.Replace(loop.Value,@"\bfloat\("+counter+@" ([/%]) ([1-9]\d{0,8})\)",m=>
                    m.Groups[2].Value=="1"?m.Value:SignedQuotient(counter,m.Groups[1].Value,m.Groups[2].Value));
            });
            var signed=new Dictionary<string,bool>(StringComparer.Ordinal);
            return Regex.Replace(code,@"\bfloat\(([A-Za-z_]\w*) ([/%]) ([1-9]\d{0,8})\)",m=>{
                string key=m.Groups[1].Value,d=m.Groups[3].Value;
                if(d=="1")return m.Value;
                bool valid;
                if(!signed.TryGetValue(key,out valid)){
                    if(signed.Count>=128)return m.Value;
                    var declarations=Regex.Matches(code,@"\b(\w+)\s+"+key+@"\s*(?=[,;:=)])");
                    valid=declarations.Count!=0;
                    foreach(Match decl in declarations)if(decl.Groups[1].Value!="int")valid=false;
                    signed.Add(key,valid);
                }
                if(!valid)return m.Value;
                return SignedQuotient(key,m.Groups[2].Value,d);
            });
        }

        private static string InstanceStage(string code,Dictionary<string,string> symbols,bool vertex,bool composite)
        {
            if(String.IsNullOrWhiteSpace(code) || Regex.IsMatch(code,@"[#""'\\]|\b(?:ENDHLSL|ENDCG|CGPROGRAM|HLSLPROGRAM|CGINCLUDE|HLSLINCLUDE)\b",RegexOptions.IgnoreCase))
                throw new InvalidDataException("SPIRV-Cross 输出包含不支持的指令。");
            code=Regex.Replace(code,@"\bcbuffer\s+\w+\s*:\s*register\(b\d+\)\s*\{[^}]*\}\s*;","");
            code=Regex.Replace(code,@"\b(?:Texture(?:2D|3D|Cube)<\w+>|SamplerState)\s+\w+\s*:\s*register\([ts]\d+\)\s*;","");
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
            return OptimizeConstantDivision(code);
        }
    }
}
