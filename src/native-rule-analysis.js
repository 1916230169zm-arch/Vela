// Lower input-driven update closures into a bounded, data-only expression graph.
// Never evaluate source strings or emit source-controlled identifiers into C#.
function analyzeControllers(parser,script){
    const code=script.code, result=[];
    if(!/\b(?:key|keydown|keyup|update|tick|step|onFrame|onKeyDown|emissiveIntensity|emissive|setAnimationLoop)\b|\breturn\s*\{[\s\S]{0,2048}?\b\w+\s*\([^()]*\)\s*\{/.test(code))return result;
    let tree;
    try{tree=parser.parse(code,{sourceType:'unambiguous',plugins:['jsx','typescript']}).program;}catch{return result;}
    const name=n=>n?.name??n?.value;
    const func=n=>/^(?:ObjectMethod|FunctionDeclaration|FunctionExpression|ArrowFunctionExpression)$/.test(n?.type);
    function children(n,f){
        for(const k in n){
            const v=n[k];
            if(!v||k==='loc'||k==='extra'||k.endsWith('Comments'))continue;
            if(Array.isArray(v)){for(const el of v)if(el?.type)f(el,k);}
            else if(v.type)f(v,k);
        }
    }
    function names(p,s){
        if(!p)return;
        if(p.type==='Identifier')s.add(p.name);
        else if(p.type==='AssignmentPattern')names(p.left,s);
        else if(p.type==='ArrayPattern')p.elements.forEach(v=>names(v,s));
        else if(p.type==='ObjectPattern')p.properties.forEach(v=>names(v.value,s));
    }
    function declarations(body){
        const defs=new Map();
        for(let n of body){
            n=n.declaration||n;
            if(n.type==='FunctionDeclaration'&&n.id)defs.set(n.id.name,n);
            if(n.type==='VariableDeclaration')for(const d of n.declarations){
                const ids=new Set();names(d.id,ids);
                for(const k of ids)defs.set(k,d.id.type==='Identifier'?d.init:null);
            }
        }
        return defs;
    }
    function compile(entries,host,outer,roles){
        const nodes=[],vars=[],keys=new Set(),fns=new Map(),refs=new Set();
        const aliases=new Map();
        const context=roles.keys&&host.params[0]?.type==='Identifier'?host.params[0].name:null;
        function builtinAlias(expression){
            if(expression?.type!=='MemberExpression'||expression.computed)return false;
            const object=expression.object;
            return object.name==='Math'||object.type==='MemberExpression'&&!object.computed&&
                object.property.name==='MathUtils'&&object.object.name===(roles.THREE||'THREE');
        }
        function free(n,scope){
            if(!n)return;
            if(n.type==='Identifier'){if(!scope.has(n.name))refs.add(n.name);return;}
            if(func(n)){
                scope=new Set(scope);
                n.params.forEach(p=>names(p,scope));
            }else if(n.type==='BlockStatement'){
                scope=new Set([...scope,...declarations(n.body).keys()]);
            }else if(n.type==='ForOfStatement'||n.type==='ForStatement'){
                scope=new Set([...scope,...declarations([n.left||n.init||{}]).keys()]);
            }
            children(n,(v,k)=>{
                if(k==='id'||(!n.computed&&(k==='key'||k==='property')))return;
                if(v.type==='StringLiteral'&&/^(?:[a-z0-9]|Key[A-Z]|Digit[0-9]|arrow(?:up|down|left|right)| |space|shift(?:left|right)?|enter|escape)$/i.test(v.value))keys.add(v.value);
                free(v,scope);
            });
        }
        entries.forEach(f=>free(f,new Set()));
        for(const k of refs){
            if(k===context||['Math','Number','undefined','NaN','Infinity','THREE','Boolean','String','Set','isNaN','isFinite'].includes(k)||Object.values(roles).includes(k))continue;
            const f=outer.get(k);
            if(func(f)){fns.set(k,f);free(f,new Set());}
            else if(builtinAlias(f))aliases.set(k,f);
            else vars.push(k);
        }
        if(vars.length>192||fns.size>80)throw Error('complexity');
        let temp=0;
        const tmp=()=>'#'+(temp++);
        function emit(op,a,s,keys,n){
            if(nodes.length>14000)throw Error('budget');
            return nodes.push({op,a,s,keys,n})-1;
        }
        const id=k=>emit('id',undefined,k), str=k=>emit('str',undefined,k),num=n=>emit('num',undefined,undefined,undefined,n);
        const get=(a,b)=>emit('get',[a,b]), decl=(key,v)=>emit('let',[v],key),block=a=>emit('block',a);
        function bind(p,v){
            if(!p)return [];
            if(p.type==='Identifier')return [decl(p.name,v)];
            if(p.type==='AssignmentPattern')return bind(p.left,emit('bin',[v,gen(p.right)],'??'));
            const key=tmp(),out=[decl(key,v)];
            if(p.type==='ObjectPattern')for(const x of p.properties)out.push(...bind(x.value,get(id(key),str(name(x.key)))));
            else if(p.type==='ArrayPattern')p.elements.forEach((x,i)=>out.push(...bind(x,get(id(key),num(i)))));
            else throw Error(p.type);
            return out;
        }
        function fn(n){
            const keys=[],init=[];
            for(const p of n.params){
                if(p.type==='Identifier')keys.push(p.name);
                else{const k=tmp();keys.push(k);init.push(...bind(p,id(k)));}
            }
            const body=n.body.type==='BlockStatement'?gen(n.body):emit('return',[gen(n.body)]);
            return emit('fn',[init.length?block([...init,body]):body],undefined,keys);
        }
        function gen(n){
            if(!n)return -1;
            switch(n.type){
            case 'NumericLiteral':return num(n.value);
            case 'BooleanLiteral':return emit('bool',undefined,undefined,undefined,+n.value);
            case 'StringLiteral':return str(n.value);
            case 'NullLiteral':return emit('null');
            case 'Identifier':return id(n.name);
            case 'ThisExpression':return id('this');
            case 'BlockStatement':case 'Program':return block(n.body.map(gen));
            case 'EmptyStatement':return block([]);
            case 'ExpressionStatement':{
                const expression=gen(n.expression);
                // Only a stand-alone assignment may discard its return value.
                if(n.expression.type==='AssignmentExpression')nodes[expression].op='assign';
                return expression;
            }
            case 'FunctionDeclaration':return decl(n.id.name,fn(n));
            case 'ArrowFunctionExpression':case 'FunctionExpression':case 'ObjectMethod':return fn(n);
            case 'VariableDeclaration':return block(n.declarations.flatMap(d=>bind(d.id,gen(d.init))));
            case 'ReturnStatement':return emit('return',[gen(n.argument)]);
            case 'ArrayExpression':return emit('arr',n.elements.map(gen));
            case 'SpreadElement':return emit('spread',[gen(n.argument)]);
            case 'SequenceExpression':return block(n.expressions.map(gen));
            case 'ObjectExpression':
                if(n.properties.some(x=>x.computed||!x.key))throw Error('object');
                return emit('obj',n.properties.map(x=>gen(x.value||x)),undefined,n.properties.map(p=>String(name(p.key))));
            case 'MemberExpression':case 'OptionalMemberExpression':return get(gen(n.object),n.computed?gen(n.property):str(name(n.property)));
            case 'CallExpression':case 'OptionalCallExpression':case 'NewExpression':return emit('call',[gen(n.callee),...n.arguments.map(gen)]);
            case 'UpdateExpression':return emit(n.prefix?'pre':'post',[gen(n.argument)],n.operator);
            case 'UnaryExpression':return emit('un',[gen(n.argument)],n.operator);
            case 'LogicalExpression':case 'BinaryExpression':case 'AssignmentExpression':
                return emit(n.type==='AssignmentExpression'?'set':'bin',[gen(n.left),gen(n.right)],n.operator);
            case 'ConditionalExpression':case 'IfStatement':return emit('if',[gen(n.test),gen(n.consequent),gen(n.alternate)]);
            case 'ForStatement':return emit('for',[gen(n.init),gen(n.test),gen(n.update),gen(n.body)]);
            case 'ForOfStatement':{
                const k=tmp();
                return emit('of',[gen(n.right),block([...bind(n.left.declarations[0].id,id(k)),gen(n.body)])],k);
            }
            case 'BreakStatement':return emit('break');
            case 'ContinueStatement':return emit('continue');
            case 'TemplateLiteral':{
                let v=str(n.quasis[0].value.cooked);
                n.expressions.forEach((x,i)=>{
                    v=emit('bin',[v,gen(x)],'+');
                    const tail=n.quasis[i+1].value.cooked;
                    if(tail)v=emit('bin',[v,str(tail)],'+');
                });return v;
            }
            default:throw Error(n.type);
            }
        }
        const init=[];
        for(const [k,alias] of Object.entries(roles))if(k!==alias)init.push(decl(alias,id(k)));
        // A factory may destructure only part of its argument, then call a
        // host callback on the original context. Keep browser objects out.
        if(context&&refs.has(context)){
            const props=[...new Set([...Object.keys(roles),'isRunning'])];
            init.push(decl(context,emit('obj',props.map(id),undefined,props)));
        }
        for(const [k,f] of aliases)init.push(decl(k,gen(f)));
        for(const [k,f] of fns)init.push(decl(k,fn(f)));
        const methods=entries.map(fn);
        const methodNames=entries.map(f=>name(f.key));
        if(roles.keys){
            entries.forEach((f,i)=>init.push(decl(methodNames[i],methods[i])));
            // Adapt paired key(code, down) handlers to explicit key press/release callbacks.
            if(methodNames.includes('key'))for(const down of [true,false]){
                const key=down?'keydown':'keyup';
                if(methodNames.includes(key))continue;
                const arg=tmp(),call=emit('call',[id('key'),id(arg),emit('bool',undefined,undefined,undefined,+down)]);
                init.push(decl(key,emit('fn',[call],undefined,[arg])));
            }
        }
        const graph={nodes,root:block(init),vars,methods,methodNames,keys:[...keys]};
        return '{program:'+JSON.stringify(graph)+',data:['+vars.map(k=>'(typeof '+k+'==="undefined"?null:'+k+')').join(',')+']}';
    }
    function eventHandlers(host,outer,roles){
        const callbacks=[],events=[],edits=[];
        const owner=host.params[0].type==='Identifier'?host.params[0].name:roles.keys;
        function visit(c){
            if(func(c))return;
            const member=c.callee;
            if(c.type!=='CallExpression'||member?.object?.type!=='Identifier'||member.property?.name!=='addEventListener'){
                children(c,visit);return;
            }
            const [event,receiver]=c.arguments;
            if(!/^(?:click|pointerdown|pointermove|pointerup|pointercancel|mousemove|mousedown|mouseup)$/.test(event?.value))return;
            const f=receiver?.type==='Identifier'?outer.get(receiver.name):receiver;
            if(!func(f)||f.async||f.generator)return;
            const target=member.object.name;
            if(target===roles.canvas){callbacks.push({...f,key:event});return;}
            if(['window','document','globalThis'].includes(target))return;
            // The target may only exist inside a block. Capture the actual
            // element at registration time without replacing its listener.
            const method='#listener'+c.start;
            callbacks.push({...f,key:{value:method}});
            events.push({type:event.value,method});
            edits.push({start:event.start,end:event.end,prefix:'((__tuType)=>{if(globalThis.__threeUnityStep){'+
                'const __tuMap=(globalThis.__tuTargets??=new WeakMap());if(!__tuMap.has('+owner+'))__tuMap.set('+owner+',new Map());'+
                '__tuMap.get('+owner+').set('+JSON.stringify(method)+','+target+');}return __tuType;})('});
        }
        visit(host.body);
        return {callbacks,events,edits,owner};
    }
    function frameLimits(loop){
        const values={};
        // Recognize an elapsed-milliseconds guard on the same clock pair as
        // the preview's capped delta. Do not throttle unrelated callbacks.
        function elapsed(n){
            return n?.type==='BinaryExpression'&&n.operator==='-'&&n.left?.type==='Identifier'&&n.right?.type==='Identifier'
                ? n.left.name+'-'+n.right.name : null;
        }
        function guards(test,previous){
            if(test?.type==='LogicalExpression'&&test.operator==='&&')return guards(test.right,guards(test.left,previous));
            if(test?.type!=='BinaryExpression'||!['>=','>'].includes(test.operator))return previous;
            const pair=elapsed(test.left),ms=test.right?.type==='NumericLiteral'?test.right.value:0;
            return pair&&ms>0&&ms<=1000?{pair,ms}:previous;
        }
        function visit(n,guard){
            if(func(n))return;
            if(n.type==='IfStatement'){
                visit(n.consequent,guards(n.test,guard));
                if(n.alternate)visit(n.alternate,guard);
                return;
            }
            if(n.type==='CallExpression'&&n.callee?.type==='MemberExpression'){
                const method=n.callee.property?.name,arg=n.arguments[0];
                if((method==='update'||method==='preview')&&arg?.type==='CallExpression'&&
                   arg.callee?.object?.name==='Math'&&arg.callee.property?.name==='min'&&arg.arguments.length===2){
                    const limit=arg.arguments.find(x=>x.type==='NumericLiteral')?.value;
                    if(limit>0&&limit<=1)values[method]=limit;
                    const dt=arg.arguments.find(x=>x.type==='BinaryExpression'&&x.operator==='/'&&x.right?.value===1000);
                    if(method==='preview'&&guard&&elapsed(dt?.left)===guard.pair)values.previewInterval=guard.ms/1000;
                }
            }
            children(n,c=>visit(c,guard));
        }
        visit(loop.body);
        if(values.update)result.push({start:loop.start,end:loop.end,prefix:'((__tuLoop)=>{globalThis.__tuFrameLimits='+JSON.stringify(values)+';return __tuLoop;})('});
    }
    function scan(n,outer,host){
        if(func(n))host=n;
        if(n.type==='BlockStatement'||n.type==='Program')outer=new Map([...outer,...declarations(n.body)]);
        if(n.type==='CallExpression'&&n.callee?.property?.name==='setAnimationLoop'&&func(n.arguments[0]))frameLimits(n.arguments[0]);
        if(n.type==='ReturnStatement'&&n.argument?.type==='ObjectExpression'&&host){
            const o=n.argument,m=[];
            for(const p of o.properties){
                if(p.computed||!p.key||p.kind==='get'||p.kind==='set')continue;
                const fn=p.type==='ObjectMethod'?p:p.value?.type==='Identifier'?outer.get(p.value.name):p.value;
                if(func(fn)&&!fn.async&&!fn.generator)m.push({...fn,key:p.key});
            }
            const entries=m.filter(p=>['key','keydown','keyup','update'].includes(name(p.key)));
            for(const [role,pattern] of Object.entries({update:/^(tick|step|onFrame)$/i,keydown:/^(?:on)?KeyDown$/i,keyup:/^(?:on)?KeyUp$/i})){
                if(entries.some(p=>name(p.key)===role))continue;
                const candidates=m.filter(p=>pattern.test(name(p.key)));
                if(candidates.length===1)entries.push({...candidates[0],key:{type:'Identifier',name:role}});
            }
            const roles={},param=host.params[0];
            function readRoles(pattern){
                for(const p of pattern?.properties||[])if(['keys','hud','setHud','finish','announce','isRunning','THREE','canvas','graphics'].includes(name(p.key))&&p.value?.type==='Identifier')roles[name(p.key)]=p.value.name;
            }
            readRoles(param);
            if(param?.type==='Identifier')for(const stmt of host.body.body||[]){
                if(stmt.type!=='VariableDeclaration')continue;
                for(const d of stmt.declarations)if(d.init?.type==='Identifier'&&d.init.name===param.name)readRoles(d.id);
            }
            const controller=entries.some(f=>name(f.key)==='update')&&entries.some(f=>/^key(?:down)?$/.test(name(f.key)))&&
                roles.keys&&/\.has\s*\(/.test(code.slice(host.start,host.end));
            const effects=m.filter(p=>!['dispose','destroy','release'].includes(name(p.key)));
            if(controller||effects.length)try{
                let action='';
                if(controller){
                    const events=eventHandlers(host,outer,roles);
                    const optional=m.filter(f=>['preview','cancelInput'].includes(name(f.key))).concat(events.callbacks);
                    let graph,used=optional;
                    try{graph=compile(entries.concat(optional),host,outer,roles);}
                    catch{
                        used=optional.filter(f=>{try{compile([f],host,outer,roles);return true;}catch{return false;}});
                        try{graph=compile(entries.concat(used),host,outer,roles);}
                        catch{used=[];graph=compile(entries,host,outer,roles);}
                    }
                    action='globalThis.__tuController='+graph+';';
                    const live=events.events.filter((e,i)=>{
                        if(!used.some(f=>name(f.key)===e.method))return false;
                        result.push(events.edits[i]);return true;
                    });
                    if(live.length)action+='globalThis.__tuController.events='+JSON.stringify(live)+
                        '.map(e=>({...e,target:globalThis.__tuTargets?.get('+events.owner+')?.get(e.method)}));';
                    for(const k of ['finish','setHud','announce','graphics'])if(roles[k])action+='globalThis.__tuController.'+k+'='+roles[k]+';';
                }else{
                    // Sibling methods share lexical state (e.g. a pulse consumed in the next update).
                    const usable=effects.filter(f=>{try{compile([f],host,outer,{});return true;}catch{return false;}});
                    if(!usable.length||usable.length>64)return;
                    action='const __tuGroup='+compile(usable,host,outer,{})+';'+
                        'for(const k of __tuGroup.program.methodNames)(globalThis.__tuClosures??=new WeakMap()).set(__tuObject[k],{group:__tuGroup,key:k});';
                }
                const panel=controller&&roles.setHud?'globalThis.__tuHasRulePanel=true;':'';
                result.push({start:o.start,end:o.end,prefix:'((__tuObject)=>{'+panel+'if(globalThis.__threeUnityStep){try{'+action.replace(/</g,'\\u003c')+'}catch{}}return __tuObject;})('});
            }catch{}
        }
        children(n,x=>scan(x,outer,host));
    }
    scan(tree,new Map(),null);
    return result;
}
