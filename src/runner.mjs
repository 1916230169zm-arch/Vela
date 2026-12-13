import * as std from "qjs:std";

// These functions contain only the source parser and this application's interpreter.
// Project files are supplied as JSON strings to convert().
const babel = { exports: {} };
(function (exports, module, process) {
/*__BABEL_PARSER__*/
})(babel.exports, babel, { env: {} });

const engine = { exports: {} };
(function (module, exports, require) {
/*__CONVERTER__*/
})(engine, engine.exports, name => {
    if (name === "@babel/parser") return babel.exports;
    throw new Error("Unknown converter dependency: " + name);
});

/*__SOURCE_ACTIONS__*/
/*__UI_ACTIONS__*/
/*__RULES__*/
// esbuild merges modules into their entry directory. Preserve the declaring
// module as the base, including paths constructed from variables at runtime.
function assetBases(parser,s){
    if(!s.code.includes("import.meta") || /\.html?$/i.test(s.name))return [];
    const edits=[];
    try{
        const tree=parser.parse(s.code,{sourceType:"module",plugins:["jsx","typescript"]});
        function visit(n){
            if(!n?.type)return;
            // Literal URLs and module worker entries are handled by the
            // bundler's existing resolver and must stay recognizable to it.
            if(n.type==="NewExpression" && n.callee?.name==="URL" && n.arguments[0]?.type!=="StringLiteral"){
                const base=n.arguments[1];
                if(base?.type==="MemberExpression" && base.object?.type==="MetaProperty" &&
                    base.object.meta.name==="import" && base.object.property.name==="meta" && base.property?.name==="url")
                    edits.push({start:base.start,end:base.end});
            }
            for(const [k,v] of Object.entries(n)){
                if(k==="loc"||k==="extra"||k==="tokens")continue;
                if(Array.isArray(v))v.forEach(visit);
                else if(v?.type)visit(v);
            }
        }
        visit(tree.program);
    }catch{}
    return edits;
}
const files = JSON.parse(std.loadFile("input.json"));
const result = files.mode === "native-actions" ? files.scripts.map(s => {
    const objects = analyzeObjectActions(babel.exports, s);
    return {...objects, assetBases:assetBases(babel.exports,s), controllers:analyzeControllers(babel.exports,s), ...analyzeUiActions(babel.exports, s, objects)};
}) : engine.exports.convert(files);
const stream = std.open("output.json", "wb");
if (!stream) throw new Error("Cannot create analysis output.");
try {
    stream.puts(JSON.stringify(result));
} finally {
    stream.close();
}
