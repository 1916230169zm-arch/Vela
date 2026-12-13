// This ledger runs only in the conversion copy. Native DOM listener identity
// uses target, event type, callback identity and the capture flag.
function createSourceEventLedger(){
  const targets=new WeakMap(), counts=new Map(), live=(globalThis.__threeUnityRegistered??=new Set());
  const legacy=new WeakMap();
  function expose(target){
    if((target?.nodeType!==1 && target!==globalThis && target!==globalThis.document) || legacy.has(target))return;
    const original=target.__threeUnityUiRules||[];
    legacy.set(target,original);
    Object.defineProperty(target,'__threeUnityUiRules',{configurable:true,get(){
      return original.concat((targets.get(target)||[]).flatMap(r=>r.rules));
    }});
  }
  function change(key,delta){
    if(!key)return;
    const count=(counts.get(key)||0)+delta;
    if(count>0){counts.set(key,count);live.add(key);}else{counts.delete(key);live.delete(key);}
  }
  return {
    legacy(target,rules){if(target?.nodeType===1){expose(target);legacy.get(target).push(...rules);}return target;},
    receiver(target,method,key,rules,sourceOwner){
      if(!target)return target;
      const fn=target[method];
      if(typeof fn!=='function')return target;
      return {[method](type,listener,options){
        const value=Reflect.apply(fn,target,arguments);
        if((typeof listener!=='function' && (!listener || typeof listener!=='object')) || !(target instanceof EventTarget))return value;
        const capture=typeof options==='object'&&options!==null?!!options.capture:!!options;
        if(sourceOwner||method==='removeEventListener'){
          try{
            const owner=sourceOwner?.();
            const groups=(globalThis.__threeUnityMotionOwners??=new Map());
            const lists=[];
            if(method==='removeEventListener'){lists.push(...groups.values());for(const extra of [globalThis.__threeUnityClickActions,globalThis.__threeUnityGlobalKeyActions])if(extra)lists.push(extra);}
            else if(type==='click')lists.push((globalThis.__threeUnityClickActions??=[]));
            else if(owner && typeof owner==='object' && !(owner instanceof EventTarget)){
              if(!groups.has(owner))groups.set(owner,[]);lists.push(groups.get(owner));
            }
            else if((type==='keydown'||type==='keyup')&&(target===window||target===document))
              lists.push((globalThis.__threeUnityGlobalKeyActions??=[]));
            for(const list of lists){
              const i=list.findIndex(r=>r.target===target&&r.type===type&&r.listener===listener&&r.capture===capture);
              if(method==='removeEventListener'){if(i>=0)list.splice(i,1);}
              else if(i<0)list.push({target,type,listener,capture});
            }
          }catch{}
        }
        let entries=targets.get(target);
        if(!entries){entries=[];targets.set(target,entries);}
        const index=entries.findIndex(r=>r.type===type && r.listener===listener && r.capture===capture);
        if(method==='removeEventListener'){
          if(index>=0){change(entries[index].key,-1);entries.splice(index,1);}
        }else if(index<0 && (key||rules.length)){
          entries.push({type,listener,capture,key,rules});change(key,1);expose(target);
        }
        return value;
      }};
    }
  };
}
// Find input bindings in application code without running it. Only straight-line
// operations on a lexically resolved object are emitted. Arbitrary JS stays in
// the source project. Offsets refer to the original JS/TS text before esbuild.
function analyzeObjectActions(parser, script) {
  const result = { edits: [], baselines: [], compiledOperations: [], orbits: [], animationCalls: [], sceneControls:[], registrations: [], eventSites:[], diagnostics: [], skipped: 0 };
  const sourceLine=n=>(n?.loc?.start?.line || 1)+(script.lineOffset||0);
  let tree;
  try {
    tree = parser.parse(script.code, { sourceType: 'unambiguous', plugins: ['typescript', 'jsx'], attachComment: false });
  } catch (error) {
    result.skipped++;
    result.diagnostics.push({line:(error.loc?.line || 1)+(script.lineOffset||0), reason:'无法解析此文件的事件与逐帧逻辑'});
    return result;
  }
  const locations = new WeakMap(), calls = [], assignments = [], byObject = new Map(), constants = new WeakSet();
  const measured = new WeakMap();
  const activeHelpers = new Set(), issues = new Set();
  const parameters = new Map(), declarations = [], writes = [];
  const eventArguments = new Map(), globals = new Map(), stateActions = [], stateNodes=new Map();
  const reported = (node, reason) => {
    const line=sourceLine(node), key=line+'|'+reason;
    if(issues.has(key))return;
    issues.add(key);result.skipped++;
    if(result.diagnostics.length<24)result.diagnostics.push({line,reason});
  };
  const constructions = [], orbitBindings = new WeakSet();
  const branchBlocks=[], members=[];
  const isFn = n => n && ['ArrowFunctionExpression','FunctionDeclaration','FunctionExpression'].includes(n.type);
  const id = n => n && n.type === 'Identifier' ? n.name : '';
  const str = n => n && n.type === 'StringLiteral' ? n.value : null;
  const field = n => n && n.type === 'MemberExpression' ? (n.computed ? str(n.property) : id(n.property)) : null;
  const childScope = parent => ({ parent, names: new Map() });
  function visit(n, scope) {
    if (!n || typeof n !== 'object' || !n.type) return;
    // Some standalone HTML exports link a dictionary of ES module strings
    // into blobs. The files alongside the page may never actually execute.
    // Parse these as source without evaluating the loader or module.
    if(!script.embedded && n.type==='ObjectProperty' && !n.computed &&
       n.key?.type==='StringLiteral' && n.value?.type==='StringLiteral' &&
       /\.[cm]?js$/i.test(n.key.value) && n.key.value.length<512 &&
       !/(?:^|\/)(?:three(?:\.core|\.module)?(?:\.min)?|OrbitControls)\.js$/i.test(n.key.value) &&
       script.code.includes('createObjectURL') && /\bnew\s+Blob\s*\(/.test(script.code) &&
       /\b(?:OrbitControls|minPolarAngle|clipAction|addEventListener|requestAnimationFrame|setAnimationLoop|onkeydown|onclick)\b/.test(n.value.value) &&
       (result.embedded?.length||0)<128){
      const part={name:script.name+'#'+n.key.value,code:n.value.value,offset:0,lineOffset:0,embedded:true};
      const obj=analyzeObjectActions(parser,part);
      const controllers=typeof analyzeControllers==='function'?analyzeControllers(parser,part):[];
      const ui=typeof analyzeUiActions==='function'?analyzeUiActions(parser,part,obj):{};
      (result.embedded??=[]).push({name:part.name,code:part.code,start:n.value.start,end:n.value.end,
        result:{...obj,controllers,...ui}});
    }
    if (n.type === 'FunctionDeclaration' && n.id) scope.names.set(n.id.name, n);
    if (isFn(n) || n.type === 'BlockStatement') scope = childScope(scope);
    if (isFn(n)) for (const p of n.params) if (id(p)) scope.names.set(p.name, p);
    locations.set(n, scope);
    if(n.type==='BlockStatement'||n.type==='Program'){
      branchBlocks.push(n.body);
      // Only these starts admit an ASI guard. A single-line if/else body
      // cannot acquire a leading empty statement without changing semantics.
      for(const line of n.body)if(line.type==='ExpressionStatement')
        (result.statementStarts??=[]).push(line.start);
    }
    if(n.type==='ImportDeclaration') for(const spec of n.specifiers) {
      scope.names.set(spec.local.name,spec);
      if(id(spec.imported)==='OrbitControls' || (spec.type==='ImportDefaultSpecifier' && /OrbitControls(?:\.js)?$/.test(str(n.source)||'')))
        orbitBindings.add(spec);
    }
    if(n.type==='ClassDeclaration' && id(n.id))scope.names.set(n.id.name,n);
    if(n.type==='NewExpression')constructions.push(n);
    if(n.type==='MemberExpression')members.push(n);
    if(n.type==='VariableDeclaration' && n.kind==='const')for(const d of n.declarations)if(d.init)constants.add(d.init);
    if (n.type === 'VariableDeclarator' && id(n.id)) {
      scope.names.set(n.id.name, n.init);
      declarations.push({node:n,scope});
    }
    if (n.type === 'AssignmentExpression' || n.type === 'UpdateExpression') writes.push(n);
    if (n.type === 'CallExpression') {
      calls.push(n);
      if(field(n.callee)==='clipAction')result.animationCalls.push({start:n.start,end:n.end});
    }
    if (n.type === 'AssignmentExpression' && /^on(click|input|change|keydown|keyup)$/.test(field(n.left))) assignments.push(n);
    for (const key of Object.keys(n)) {
      const v = n[key];
      if (Array.isArray(v)) for (const item of v) visit(item, scope);
      else if (v && v.type) visit(v, scope);
    }
  }
  visit(tree.program, childScope(null));
  result.prologue=tree.program.directives?.at(-1)?.end || tree.program.interpreter?.end || 0;
  result.eventLedger=';globalThis.__threeUnityEventLedger??=('+createSourceEventLedger.toString()+')();\n';
  // Register a mode only when the original code actually reads the page query.
  // The wrapping expression passes the exact original get()/has() result through.
  function isLocation(n){return id(n)==='location'||field(n)==='location'&&['window','document','globalThis'].includes(id(n.object));}
  function pageParams(n){
    n=lookup(n);
    if(n?.type==='NewExpression'&&id(n.callee)==='URLSearchParams'){
      const s=lookup(n.arguments[0]);return field(s)==='search'&&isLocation(s.object);
    }
    if(field(n)==='searchParams'){
      const u=lookup(n.object),a=lookup(u?.arguments?.[0]);
      return u?.type==='NewExpression'&&id(u.callee)==='URL'&&(isLocation(a)||field(a)==='href'&&isLocation(a.object));
    }
    return false;
  }
  const modes=new Map();
  function addMode(expr,value,method){
    const call=lookup(expr);
    if(call?.type!=='CallExpression'||field(call.callee)!==method||!pageParams(call.callee.object))return;
    const key=str(call.arguments[0]);if(!key||key.length>128||value.length>128)return;
    if(!modes.has(call))modes.set(call,new Set());
    modes.get(call).add('?'+encodeURIComponent(key)+'='+encodeURIComponent(value));
  }
  // Unlinked query strings can be compiler, timing or screenshot switches.
  // Expand source-authored interfaces and worlds. Explicit links are handled
  // independently by the route catalog.
  const featureNodes=[
    ...calls.filter(c=>field(c.callee)==='createElement'),
    ...constructions.filter(c=>(field(c.callee)||id(c.callee))==='Scene'),
    ...writes.filter(w=>field(w.left)==='innerHTML')
  ];
  function queryCondition(expr,depth=0){
    if(!expr||depth>5)return;
    const n=lookup(expr);if(!n)return;
    if(n.type==='UnaryExpression')queryCondition(n.argument,depth+1);
    else if(n.type==='LogicalExpression'){queryCondition(n.left,depth+1);queryCondition(n.right,depth+1);}
    else if(n.type==='BinaryExpression'&&['==','===','!=','!=='].includes(n.operator)){
      for(const [a,b] of [[n.left,n.right],[n.right,n.left]]){const v=str(b);if(v!==null)addMode(a,v,'get');}
    }else addMode(n,'1','has');
  }
  for(const body of branchBlocks)for(const statement of body){
    if(statement.type!=='IfStatement')continue;
    const branch=statement.consequent;
    const returns=branch.type==='ReturnStatement'||branch.type==='BlockStatement'&&branch.body.at(-1)?.type==='ReturnStatement';
    const end=returns?body.at(-1).end:statement.end;
    if(featureNodes.some(n=>n.start>=branch.start&&n.end<=end))queryCondition(statement.test);
  }
  result.queryModes=[...modes].map(([call,q])=>({start:call.start,end:call.end,queries:[...q]}));
  // Common Three apps declare cameras and meshes at module scope, then assign
  // them once in init() or in an asset-load callback.
  const pending=new Map();
  for(const {node,scope} of declarations)if(!node.init){
    if(!pending.has(scope))pending.set(scope,new Map());
    pending.get(scope).set(node.id.name,[]);
  }
  for(const w of writes){
    const lhs=w.left||w.argument;
    for(let scope=id(lhs)?locations.get(lhs):null;scope;scope=scope.parent)if(scope.names.has(lhs.name)){
      pending.get(scope)?.get(lhs.name)?.push(w);
      break;
    }
  }
  for(const [scope,variables] of pending)for(const [name,assignments] of variables){
    if(assignments.length===1 && assignments[0].operator==='=')scope.names.set(name,assignments[0].right);
  }
  function lookup(n) {
    const unwrap = expr => {
      while (expr && ['TSNonNullExpression','TSAsExpression','TSTypeAssertion','ParenthesizedExpression','TSSatisfiesExpression'].includes(expr.type)) expr=expr.expression;
      return expr;
    };
    n=unwrap(n);
    if (!id(n)) return n;
    for (let s=locations.get(n); s; s=s.parent) if (s.names.has(n.name)) {
      const ref=unwrap(s.names.get(n.name));
      return parameters.has(ref)?parameters.get(ref):ref;
    }
    return null;
  }
  function number(n, depth=0) {
    if (!n || depth>3) return NaN;
    if (n.type==='NumericLiteral') return n.value;
    if(id(n)){const init=lookup(n);return init && constants.has(init)?number(init,depth+1):NaN;}
    if (field(n)==='PI' && id(n.object)==='Math') return Math.PI;
    if (n.type==='BooleanLiteral') return n.value ? 1 : 0;
    if (n.type==='UnaryExpression' && n.operator==='-') return -number(n.argument,depth+1);
    if (n.type==='BinaryExpression') {
      const a=number(n.left,depth+1), b=number(n.right,depth+1);
      if(n.operator==='*')return a*b;
      if(n.operator==='/')return a/b;
      if(n.operator==='+')return a+b;
      if(n.operator==='-')return a-b;
    }
    return NaN;
  }
  function domId(n) {
    n=lookup(n);
    if (!n || n.type!=='CallExpression') return null;
    const s=str(n.arguments[0]);
    if (!s || id(n.callee.object)!=='document') return null;
    if (field(n.callee)==='getElementById') return s;
    return field(n.callee)==='querySelector' && /^#[\w-]+$/.test(s) ? s.slice(1) : null;
  }
  function keyTest(n, eventName) {
    if (n?.type==='LogicalExpression' && n.operator==='||') {
      const left=keyTest(n.left,eventName),right=keyTest(n.right,eventName);
      return left && right ? left.concat(right) : null;
    }
    if (n?.type!=='BinaryExpression' || !['===','=='].includes(n.operator)) return null;
    const prop=n.left.type==='MemberExpression'?n.left:n.right;
    const key=str(prop===n.left?n.right:n.left);
    return key!==null && ['key','code'].includes(field(prop)) && id(prop.object)===eventName ? [key] : null;
  }
  // Registers are limited to module-level scalar variables. Initializers inside
  // factories have a distinct lifetime per invocation and cannot share a register.
  for(const {node,scope} of declarations){
    if(scope.parent || !node.init || constants.has(node.init))continue;
    const initial=number(node.init);
    if(Number.isFinite(initial))globals.set(node.init,{key:script.name+'@'+((script.offset||0)+node.start)+':'+node.id.name,initial,writes:new Set(),handled:new Set()});
  }
  for(const w of writes){
    const variable=w.left||w.argument;
    if(id(variable))globals.get(lookup(variable))?.writes.add(w);
  }
  const token=(op,value=0,key='')=>({op,value,key});
  const binary={'+':'add','-':'sub','*':'mul','/':'div','%':'rem','>':'gt','>=':'ge','<':'lt','<=':'le','==':'eq','===':'eq','!=':'ne','!==':'ne','&&':'and','||':'or'};
  const math={sin:1,cos:1,tan:1,abs:1,sqrt:1,floor:1,ceil:1,min:2,max:2,pow:2};
  const stateToken=g=>token('state',g.initial,g.key);
  function eventParam(n,type){return id(n)&&eventArguments.get(lookup(n))===type;}
  function clockSource(n){
    const ctor=lookup(n);
    return ctor?.type==='NewExpression' && (id(ctor.callee)==='Clock'||field(ctor.callee)==='Clock');
  }
  function expression(n,binding,depth=0){
    if(!n || depth>20)return null;
    if(id(n)){
      const def=lookup(n);
      if(globals.has(def))return [stateToken(globals.get(def))];
      if(eventParam(n,'frame'))return [token('milliseconds')];
      if(def && def!==n && (constants.has(def)||parameters.has(lookupParam(n))))return expression(def,binding,depth+1);
      return null;
    }
    const keyState=heldReads.get(n);
    if(keyState)return [stateToken(keyState)];
    if(n.type==='NumericLiteral'||n.type==='BooleanLiteral')return [token('constant',Number(n.value))];
    if(['TSNonNullExpression','TSAsExpression','TSTypeAssertion','ParenthesizedExpression'].includes(n.type))
      return expression(n.expression,binding,depth+1);
    if(n.type==='MemberExpression'){
      const member=field(n);
      if(id(n.object)==='Math' && member==='PI')return [token('constant',Math.PI)];
      if(member==='elapsedTime' && clockSource(n.object))return [token('elapsed')];
      if(['input','change','click'].includes(binding.trigger) && ['value','valueAsNumber','checked'].includes(member)){
        if(domId(n.object)===binding.input || (['currentTarget','target'].includes(field(n.object)) && eventParam(n.object.object,'control')))
          return [token(member==='checked'?'checked':'input')];
      }
      return null;
    }
    if(n.type==='CallExpression'){
      const member=field(n.callee);
      if(['getDelta','getElapsedTime'].includes(member) && clockSource(n.callee.object) && !n.arguments.length)
        return [token(member==='getDelta'?'delta':'elapsed')];
      if(id(n.callee)==='Number' && n.arguments.length===1)return expression(n.arguments[0],binding,depth+1);
      if(id(n.callee.object)==='Math' && math[member]===n.arguments.length){
        const args=n.arguments.map(a=>expression(a,binding,depth+1));
        if(args.every(Boolean))return args.flat().concat(token(member));
      }
      return null;
    }
    if(n.type==='ConditionalExpression'){
      const test=expression(n.test,binding,depth+1), yes=expression(n.consequent,binding,depth+1), no=expression(n.alternate,binding,depth+1);
      return test&&yes&&no?test.concat(yes,no,token('select')):null;
    }
    if(n.type==='UnaryExpression' && ['+','-','!'].includes(n.operator)){
      const arg=expression(n.argument,binding,depth+1);
      return !arg || n.operator==='+'?arg:arg.concat(token(n.operator==='-'?'neg':'not'));
    }
    if(n.type==='BinaryExpression'&&['==','===','!=','!=='].includes(n.operator)){
      const str=n.right.type==='StringLiteral'?n.right:n.left.type==='StringLiteral'?n.left:null;
      if(str){
        const ref=str===n.right?n.left:n.right;
        const part=expression(ref,binding,depth+1);
        if(part?.length===1&&part[0].op==='input'&&field(ref)!=='valueAsNumber'){
          const result=[token('matches',0,str.value)];
          if(n.operator[0]==='!')result.push(token('not'));
          return result;
        }
        return null;
      }
    }
    if(n.type==='BinaryExpression'||n.type==='LogicalExpression'){
      const op=binary[n.operator],left=expression(n.left,binding,depth+1),right=expression(n.right,binding,depth+1);
      return op&&left&&right?left.concat(right,token(op)):null;
    }
    return null;
  }
  function lookupParam(n){
    if(!id(n))return null;
    for(let s=locations.get(n);s;s=s.parent)if(s.names.has(n.name))return s.names.get(n.name);
    return null;
  }
  function targetExpr(target){
    let ctor=lookup(target);
    const visited=new Set();
    while(id(ctor) && !visited.has(ctor)){visited.add(ctor);ctor=lookup(ctor);}
    return ctor && ['NewExpression','CallExpression','MemberExpression'].includes(ctor.type)?ctor:null;
  }
  let sequence=0;
  function ruleFor(n,binding,symbol,prop,axis,operation,expr){
    const simple=expr.length===1 && expr[0].op==='constant';
    return {trigger:binding.trigger,input:binding.input,symbol,property:prop,axis,operation,value:simple?expr[0].value:0,
      expression:simple?[]:expr,condition:binding.condition||[],registration:binding.registration,sequence:++sequence,source:script.name+':'+sourceLine(n)};
  }
  function record(n,binding,target,ctor,prop,axis,operation,expr) {
    const rule=ruleFor(n,binding,id(target),prop,axis,operation,expr);
    if(!byObject.has(ctor))byObject.set(ctor,[]);
    byObject.get(ctor).push(rule);
    if(!measured.has(n))measured.set(n,new Set());
    if(!measured.get(n).has(axis)){
      measured.get(n).add(axis);
      result.baselines.push({start:n.start,end:n.end,symbol:id(target),property:prop,axis});
    }
  }
  function mutation(n, binding) {
    if (!n) return;
    if(n.type==='CallExpression'){
      const localMove=/^translate([XYZ])$/.exec(field(n.callee)||'');
      if(localMove && n.arguments.length===1){
        const target=n.callee.object, ctor=targetExpr(target), expr=expression(n.arguments[0],binding);
        if(!id(target)||!ctor||!expr)return false;
        const axis=localMove[1].toLowerCase();
        const rule=ruleFor(n,binding,id(target),'translation',axis,'add',expr);
        if(!byObject.has(ctor))byObject.set(ctor,[]);
        byObject.get(ctor).push(rule);
        // Rotation mixes all three parent-space position channels.
        if(!measured.has(n)){
          measured.set(n,new Set(['x','y','z']));
          for(const coord of ['x','y','z'])result.baselines.push({start:n.start,end:n.end,symbol:id(target),property:'position',axis:coord});
        }
        return true;
      }
      const vector=n.callee.object, target=vector?.object, prop=field(vector), ctor=targetExpr(target);
      if(!id(target)||!['position','scale','rotation'].includes(prop))return false;
      if(!ctor){reported(n,'三维变换的对象引用无法绑定');return true;}
      let values;
      if(field(n.callee)==='set' && n.arguments.length===3)values=n.arguments.map(arg=>expression(arg,binding));
      else if(field(n.callee)==='setScalar' && n.arguments.length===1 && prop!=='rotation')values=Array(3).fill(expression(n.arguments[0],binding));
      else {reported(n,'未转换的向量方法 '+(field(n.callee)||'?'));return true;}
      if(!values.every(Boolean)){reported(n,'向量参数超出原生表达式范围');return true;}
      ['x','y','z'].forEach((axis,i)=>record(n,binding,target,ctor,prop,axis,'set',values[i]));
      return true;
    }
    const lhs=n.type==='AssignmentExpression'?n.left:n.type==='UpdateExpression'?n.argument:null;
    if (!lhs) return false;
    let op=n.operator, expr=expression(n.right,binding);
    if(op==='++'||op==='--'){expr=[token('constant',op==='++'?1:-1)];op='+=';}
    if(op==='-='){if(expr)expr=expr.concat(token('neg'));op='+=';}
    if(op==='/='){if(expr)expr=[token('constant',1),...expr,token('div')];op='*=';}
    const operation={'=':'set','+=':'add','*=':'multiply'}[op];
    if(id(lhs) && globals.has(lookup(lhs))){
      const g=globals.get(lookup(lhs));
      if(!operation||!expr){reported(n,'状态变量 '+lhs.name+' 的赋值无法转换');return true;}
      const rule=ruleFor(n,binding,lhs.name,'state','',operation,expr);
      rule.stateKey=g.key;rule.stateInitial=g.initial;g.handled.add(n);stateActions.push(rule);stateNodes.set(rule,n);return true;
    }
    const axis=field(lhs), whole=axis==='visible', prop=whole?'visible':field(lhs.object);
    if (!whole && (!['x','y','z'].includes(axis) || !['position','rotation','scale'].includes(prop))) return false;
    const target=whole?lhs.object:lhs.object.object, ctor=targetExpr(target);
    if (!id(target)||!ctor){reported(n,'三维对象引用超出源码绑定范围');return true;}
    if(whole && op==='=' && n.right?.type==='UnaryExpression' && n.right.operator==='!' && field(n.right.argument)==='visible' && lookup(n.right.argument.object)===ctor){
      record(n,binding,target,ctor,prop,'','toggle',[token('constant',0)]);return true;
    }
    if(!operation||!expr||(whole && operation!=='set')){reported(n,'无法转换 '+id(target)+'.'+prop+' 的计算方式');return true;}
    record(n,binding,target,ctor,prop,whole?'':axis,operation,expr);return true;
  }
  // Compile keyboard state from the source's registered down/up pair, including
  // Set.has and dictionaries. Each key has its own scalar register so chords,
  // alternatives, ternaries and release branches retain JS semantics.
  const heldReads=new WeakMap(), keyWrites=new WeakMap(), keyboardMaps=new Map();
  function globalKeyboardCall(call){
    const callee=call.callee;
    return field(callee)==='addEventListener' && ['window','document','globalThis'].includes(id(callee.object)) ||
      id(callee)==='addEventListener' && !lookup(callee);
  }
  function keyboardField(node,param){
    if(node?.type==='CallExpression' && field(node.callee)==='toLowerCase' && !node.arguments.length)node=node.callee.object;
    return id(node?.object)===id(param) && ['code','key'].includes(field(node))?field(node):null;
  }
  function observeKeyWrite(node,fn,event){
    const down=event==='keydown';
    let base,index,isSet=false;
    if(node?.type==='AssignmentExpression' && node.operator==='=' && node.left.computed && number(node.right)===Number(down)){
      base=node.left.object;index=node.left.property;
    }else if(!down && node?.type==='UnaryExpression' && node.operator==='delete' && node.argument.computed){
      base=node.argument.object;index=node.argument.property;
    }else if(node?.type==='CallExpression' && field(node.callee)===(down?'add':'delete') && node.arguments.length===1){
      base=node.callee.object;index=node.arguments[0];isSet=true;
    }else return;
    const keyField=keyboardField(index,fn.params[0]), map=lookup(base);
    if(!keyField || !map)return;
    if(isSet ? map.type!=='NewExpression'||id(map.callee)!=='Set'||map.arguments.length :
      map.type!=='ObjectExpression' && !(map.type==='CallExpression'&&id(map.callee.object)==='Object'&&field(map.callee)==='create'&&map.arguments[0]?.type==='NullLiteral'))return;
    if(!keyboardMaps.has(map))keyboardMaps.set(map,{fields:new Map(),states:new Map(),isSet});
    const model=keyboardMaps.get(map);
    if(!model.fields.has(keyField))model.fields.set(keyField,new Set());
    model.fields.get(keyField).add(event);
    keyWrites.set(node,{model,keyField});
  }
  const keyboardBindings=calls.filter(globalKeyboardCall).map(c=>[str(c.arguments[0]),lookup(c.arguments[1])]);
  for(const a of assignments)if(['window','document','globalThis'].includes(id(a.left.object)))keyboardBindings.push([field(a.left).slice(2),lookup(a.right)]);
  for(const [event,fn] of keyboardBindings){
    if(!['keydown','keyup'].includes(event)||!isFn(fn)||!id(fn.params[0]))continue;
    // A conditional write can be focus-dependent; do not turn it into a global key.
    const body=fn.body.type==='BlockStatement'?fn.body.body:[fn.body];
    for(const statement of body){
      if(mayExit(statement))break;
      observeKeyWrite(statement.type==='ExpressionStatement'?statement.expression:statement,fn,event);
    }
  }
  for(const read of [...members,...calls]){
    const isSet=read.type==='CallExpression';
    if(isSet && (field(read.callee)!=='has'||read.arguments.length!==1))continue;
    const map=lookup(isSet?read.callee.object:read.object), model=keyboardMaps.get(map);
    const key=isSet?str(read.arguments[0]):field(read);
    if(!key || !model || model.isSet!==isSet || ![...model.fields.values()].some(events=>events.size===2))continue;
    let initial=0;
    if(map.type==='ObjectExpression'){
      const preset=map.properties.find(p=>(id(p.key)||str(p.key))===key);
      if(preset){initial=number(preset.value);if(!Number.isFinite(initial))continue;}
    }
    if(!model.states.has(key))model.states.set(key,{key:script.name+'@'+((script.offset||0)+map.start)+':key:'+key,initial});
    heldReads.set(read,model.states.get(key));
  }
  function mayExit(n){
    if(!n)return false;
    if(['ReturnStatement','ThrowStatement','BreakStatement','ContinueStatement'].includes(n.type))return true;
    if(n.type==='BlockStatement')return n.body.some(mayExit);
    return n.type==='IfStatement' && (mayExit(n.consequent)||mayExit(n.alternate));
  }
  function guarded(binding,condition){
    const previous=binding.condition||[];
    return {...binding,condition:previous.length?previous.concat(condition,token('and')):condition};
  }
  function onlyReturn(n){
    return n?.type==='ReturnStatement' && !n.argument || n?.type==='BlockStatement' && n.body.length===1 && onlyReturn(n.body[0]);
  }
  function statements(n, binding, eventName) {
    if (!n) return;
    const mapWrite=keyWrites.get(n);
    if(mapWrite && ['keydown','keyup'].includes(binding.trigger)){
      if(mapWrite.model.fields.get(mapWrite.keyField).size!==2)return;
      for(const [key,state] of mapWrite.model.states){
        const rule=ruleFor(n,{...binding,input:key},key,'state','','set',[token('constant',Number(binding.trigger==='keydown'))]);
        rule.stateKey=state.key;rule.stateInitial=state.initial;stateActions.push(rule);stateNodes.set(rule,n);
      }
      return;
    }
    if (n.type==='BlockStatement') {
      for (const statement of n.body) {
        if (['ReturnStatement','ThrowStatement','BreakStatement','ContinueStatement'].includes(statement.type)) break;
        if(statement.type==='IfStatement' && !statement.alternate && onlyReturn(statement.consequent)){
          const test=statement.test;
          if(!binding.input && ['keydown','keyup'].includes(binding.trigger) && test.type==='BinaryExpression' && ['!=','!=='].includes(test.operator)){
            const keys=keyTest({...test,operator:'==='},eventName);
            if(keys?.length===1){binding={...binding,input:keys[0]};continue;}
          }
          const condition=expression(test,binding);
          if(condition){binding=guarded(binding,condition.concat(token('not')));continue;}
        }
        // A guard with an early return also controls subsequent statements.
        statements(statement,binding,eventName);
        if(mayExit(statement)){
          if(n.body[n.body.length-1]!==statement)reported(statement,'提前返回后的其余行为需核对');
          break;
        }
      }
    } else if (n.type==='IfStatement' && !binding.input && ['keydown','keyup'].includes(binding.trigger)) {
      const keys=keyTest(n.test,eventName);
      if (keys) for (const key of new Set(keys)) statements(n.consequent,{...binding,input:key},eventName);
      else reported(n,'键盘分支未能解析按键');
      if (n.alternate?.type==='IfStatement') statements(n.alternate,binding,eventName);
    } else if(n.type==='IfStatement'){
      const guard=expression(n.test,binding);
      if(!guard){reported(n,'分支条件超出原生表达式范围');return;}
      statements(n.consequent,guarded(binding,guard),eventName);
      if(n.alternate)statements(n.alternate,guarded(binding,guard.concat(token('not'))),eventName);
    } else if(n.type==='SwitchStatement' && !binding.input && ['keydown','keyup'].includes(binding.trigger)
        && ['key','code'].includes(field(n.discriminant)) && id(n.discriminant.object)===eventName){
      const cases=n.cases;
      for(let i=0;i<cases.length;i++){
        const key=str(cases[i].test);if(key==null)continue;
        let j=i;while(j<cases.length && cases[j].consequent.length===0)j++;
        if(j===cases.length)continue;
        const branch=cases[j].consequent;
        if(j!==cases.length-1 && !mayExit(branch[branch.length-1])){reported(cases[i],'按键 switch 包含贯穿到下一分支的语句');continue;}
        statements({type:'BlockStatement',body:branch},{...binding,input:key},eventName);
      }
    } else if (n.type==='ExpressionStatement') statements(n.expression,binding,eventName);
    else if (n.type==='SequenceExpression') for (const e of n.expressions) statements(e,binding,eventName);
    else if (binding.input || binding.trigger==='frame' || binding.trigger==='firstFrame'){
      if(n.type==='VariableDeclaration'||isFn(n))return;
      const helper=n.type==='CallExpression' && id(n.callee) ? lookup(n.callee):null;
      if(isFn(helper) && !helper.async && !helper.generator && helper.params.every(p=>!!id(p)) &&
          helper.params.length===n.arguments.length && !activeHelpers.has(helper) && activeHelpers.size<7){
        const current=helper.params.map(p=>parameters.get(p));
        const values=n.arguments.map(a=>parameters.get(lookupParam(a))||a);
        for(let i=0;i<values.length;i++)parameters.set(helper.params[i],values[i]);
        activeHelpers.add(helper);
        statements(helper.body,binding,eventName);
        activeHelpers.delete(helper);
        helper.params.forEach((p,i)=>{if(current[i])parameters.set(p,current[i]);else parameters.delete(p);});
      } else if(!mutation(n,binding)){
        // DOM writes have a separate native UI compiler. Render/schedule calls
        // and browser event bookkeeping do not represent extra scene actions.
        if(n.type==='CallExpression'){
          const method=field(n.callee)||id(n.callee), host=n.callee.object;
          if(['render','requestAnimationFrame','setAnimationLoop','preventDefault','stopPropagation'].includes(method))return;
          const hostType=lookup(host)?.callee;
          if(method==='update' && (orbitConstructor(hostType)||field(hostType)==='AnimationMixer'||id(hostType)==='AnimationMixer'))return;
          if(domId(host)||field(host)==='classList'||id(host)==='document'||id(host)==='console')return;
          reported(n,'未转换的函数调用 '+(method||'?'));
        }else if(n.type==='AssignmentExpression'||n.type==='UpdateExpression'){
          const target=n.left||n.argument;
          if(!['textContent','innerText','hidden','display','visibility','className','value','checked','disabled','href','hash'].includes(field(target)))
            reported(n,'赋值目标未能绑定到原生场景');
        }else if(!['EmptyStatement','ReturnStatement','BreakStatement'].includes(n.type))reported(n,'尚未转换的控制流 '+n.type);
      }
    }else if(n.type!=='ExpressionStatement' && !['preventDefault','stopPropagation'].includes(field(n.callee))) {
      reported(n,'此键盘回调没有可绑定的按键条件');
    }
  }
  const registered=new Map(), eventCallbacks=new Set(), siteByCall=new Map();
  const methodName=call=>field(call.callee)||(!lookup(call.callee)?id(call.callee):'');
  for(const call of calls){
    const method=methodName(call);
    if(method==='addEventListener'||method==='setAnimationLoop'||method==='requestAnimationFrame'||id(call.callee)==='requestAnimationFrame'){
      const fn=lookup(call.arguments[method==='addEventListener'?1:0]);
      if(isFn(fn))eventCallbacks.add(fn);
    }
    if(!['addEventListener','removeEventListener'].includes(method))continue;
    const host=call.callee.object||call.callee, opt=call.arguments[2];
    let capture=false, unsupported=false;
    if(opt){
      if(opt.type==='BooleanLiteral')capture=opt.value;
      else if(opt.type==='ObjectExpression'){
        for(const p of opt.properties){
          const fieldName=id(p.key)||str(p.key);
          const v=p.value,flag=v?.type==='BooleanLiteral'?v.value:v?.type==='UnaryExpression'&&v.operator==='!'&&v.argument?.type==='NumericLiteral'?!v.argument.value:null;
          if(p.type!=='ObjectProperty'||p.computed||!['capture','once','passive'].includes(fieldName)||flag===null){unsupported=true;break;}
          if(fieldName==='capture')capture=flag;
          if(fieldName==='once' && flag && method==='addEventListener')unsupported=true;
        }
      }else unsupported=true;
    }
    const motion=/^(?:click|keydown|keyup|pointerdown|pointermove|pointerup|mousedown|mousemove|mouseup|wheel)$/.test(str(call.arguments[0])||'');
    siteByCall.set(call,{start:host.start,end:host.end,siteStart:call.start,method,capture,unsupported,motion,global:!call.callee.object});
  }
  // Registration effects inside callbacks require an event-lifetime program in
  // Unity. Suppress corresponding plans rather than making a transient handler permanent.
  const lateRemove=[...siteByCall.keys()].filter(call=>methodName(call)==='removeEventListener' &&
    ([...eventCallbacks].some(fn=>fn.start<call.start && call.end<=fn.end)||siteByCall.get(call).unsupported));
  function sourceHost(call){
    const h=call.callee.object;
    if(!h && id(call.callee)==='addEventListener')return '$window';
    return domId(h)||(['window','globalThis'].includes(id(h))?'$window':id(h)==='document'?'$document':null);
  }
  for(const [call,site] of siteByCall){
    if(site.method==='addEventListener'){
      if(lateRemove.some(other=>{
        const a=str(call.arguments[0]),b=str(other.arguments[0]);
        const x=sourceHost(call),y=sourceHost(other);
        const cb=lookup(call.arguments[1]),rm=lookup(other.arguments[1]);
        return (!a||!b||a===b)&&(!x||!y||x===y)&&(!isFn(cb)||!isFn(rm)||cb===rm)&&
          (siteByCall.get(other).unsupported||site.capture===siteByCall.get(other).capture);
      }))site.unsupported=true;
      if(site.unsupported)reported(call,'监听器含一次性、动态选项或运行期注销，未生成持久绑定');
    }
    result.eventSites.push(site);
  }
  function handler(node, trigger, input, site) {
    const fn=lookup(node);
    if(!isFn(fn)){reported(node,'事件回调在其它模块、对象方法或动态表达式内');return;}
    if (['click','input','change'].includes(trigger) && !input) return;
    const evt=siteByCall.get(site);
    if(evt?.unsupported)return;
    const k=trigger+'|'+(input||'')+(evt?'|'+(sourceHost(site)||'')+'|'+evt.capture:'');
    if(!registered.has(fn))registered.set(fn,new Map());
    const registrations=registered.get(fn);
    const registration=registrations.get(k)||script.name+'@'+((script.offset||0)+site.start);
    if(evt)evt.registration=registration;
    else result.registrations.push({start:site.start,end:site.end,registration});
    if(registrations.has(k))return;
    registrations.set(k,registration);
    if(fn.params[0])eventArguments.set(fn.params[0],['frame','firstFrame'].includes(trigger)?'frame':'control');
    activeHelpers.add(fn);
    statements(fn.body,{trigger,input:input||'',registration},id(fn.params[0]));
    activeHelpers.delete(fn);
    if(fn.params[0])eventArguments.delete(fn.params[0]);
  }
  const orbitClasses = new WeakMap();
  const recurring=new WeakSet();
  for(const call of calls)if((id(call.callee)==='requestAnimationFrame'||field(call.callee)==='requestAnimationFrame') && call.arguments[0]){
    const callback=lookup(call.arguments[0]);
    if(isFn(callback) && callback.start<=call.start && callback.end>=call.end)recurring.add(callback);
  }
  for(const call of calls){
    const event=str(call.arguments[0]), member=methodName(call);
    if(member==='addEventListener' && ['keydown','keyup','click','input','change'].includes(event)){
      const host=call.callee.object;
      if(['click','input','change'].includes(event)){
        const selector=domId(host);
        if(selector)handler(call.arguments[1],event,selector,call);
        else if(mentionsTransform(lookup(call.arguments[1])))reported(call,'三维事件需要可绑定的控件标识');
      }else if(globalKeyboardCall(call))handler(call.arguments[1],event,'',call);
      else reported(call,'键盘事件监听器绑定在局部控件上');
    } else if(id(call.callee)==='requestAnimationFrame'||member==='requestAnimationFrame'||member==='setAnimationLoop'){
      const callback=lookup(call.arguments[0]);
      if(call.arguments[0]?.type!=='NullLiteral')handler(call.arguments[0],member==='setAnimationLoop'||recurring.has(callback)?'frame':'firstFrame','',call);
      else if(member==='setAnimationLoop')reported(call,'动态停止的动画循环需要核对');
    } else if(member==='addEventListener' && event && mentionsTransform(lookup(call.arguments[1]))) {
      reported(call,'对象脚本未逐句转换 '+event+' 处理函数，请核对相机或界面控制之外的逻辑');
    }
  }
  function mentionsTransform(fn){
    return isFn(fn)&&/\.(?:position|rotation|scale|visible)\b/.test(script.code.slice(fn.start,fn.end));
  }
  // A world may be created only when its button is pressed. Mark the actual
  // registered receiver, following local helper calls and dynamic imports. The
  // runtime probe still requires a different scene to be drawn before exporting it.
  function canCreateScene(fn){
    const visited=new Set();let remaining=4096;
    function visit(node){
      if(!node?.type || visited.has(node) || --remaining<0)return false;
      visited.add(node);
      if(node.type==='NewExpression' && (id(node.callee)==='Scene'||field(node.callee)==='Scene'||id(lookup(node.callee)?.imported)==='Scene'))return true;
      if(node.type==='ImportExpression' || node.type==='CallExpression' && node.callee.type==='Import')return true;
      if(node.type==='CallExpression'){
        const helper=lookup(node.callee);
        if(isFn(helper) && visit(helper.body))return true;
        if(helper?.type==='ImportSpecifier' && /scene|world/i.test(id(helper.imported)))return true;
      }
      return Object.values(node).some(child=>Array.isArray(child)?child.some(visit):child?.type && visit(child));
    }
    return isFn(fn)&&visit(fn.body);
  }
  for(const call of calls)if(field(call.callee)==='addEventListener' && str(call.arguments[0])==='click' && canCreateScene(lookup(call.arguments[1])))
    result.sceneControls.push({start:call.callee.object.start,end:call.callee.object.end});
  for(const a of assignments){
    const event=field(a.left).slice(2),host=a.left.object;
    if(event==='click' && canCreateScene(lookup(a.right)))result.sceneControls.push({start:host.start,end:host.end});
    if(['click','input','change'].includes(event))handler(a.right,event,domId(host),a);
    else if(['window','document','globalThis'].includes(id(host)))handler(a.right,event,'',a);
  }
  const invalidStates=new Set();
  for(const [def,g] of globals)if([...g.writes].some(w=>!g.handled.has(w)))invalidStates.add(g.key);
  function reads(rule){return rule.expression.concat(rule.condition).filter(t=>t.op==='state').map(t=>t.key);}
  // If another untranslatable write owns a register, skip its complete dependent
  // chain, including helper registers. A snapshot value would silently freeze it.
  for(let changed=true;changed;){
    changed=false;
    for(const r of stateActions)if(!invalidStates.has(r.stateKey) && reads(r).some(k=>invalidStates.has(k))){
      invalidStates.add(r.stateKey);changed=true;
    }
  }
  for(const [node,actions] of byObject){
    const relevant=actions.filter(r=>!reads(r).some(k=>invalidStates.has(k)));
    if(relevant.length!==actions.length)reported(node,'行为依赖其它动态回调写入的状态');
    if(!relevant.length)continue;
    const wanted=new Set(relevant.flatMap(reads));
    for(let count=-1;count!==wanted.size;){
      count=wanted.size;
      for(const r of stateActions)if(wanted.has(r.stateKey))for(const dep of reads(r))wanted.add(dep);
    }
    const updates=stateActions.filter(r=>wanted.has(r.stateKey));
    result.edits.push({start:node.start,end:node.end,actions:relevant.concat(updates)});
  }
  function orbitConstructor(n) {
    if(id(n)==='OrbitControls'||field(n)==='OrbitControls')return true;
    const decl=lookup(n);
    if(!decl)return false;
    if(orbitBindings.has(decl))return true;
    if(!['ClassDeclaration','ClassExpression','FunctionDeclaration','FunctionExpression'].includes(decl.type))return false;
    if(!orbitClasses.has(decl)){
      const body=script.code.slice(decl.start,decl.end);
      orbitClasses.set(decl,['minPolarAngle','minDistance','enablePan','getAzimuthalAngle','target'].every(k=>body.includes(k)));
    }
    return orbitClasses.get(decl);
  }
  for(const n of constructions)if(orbitConstructor(n.callee))result.orbits.push({start:n.start,end:n.end});
  const usedSignals=new Set(result.edits.flatMap(e=>e.actions.map(a=>a.registration)));
  const usedStateNodes=new Set(result.edits.flatMap(e=>e.actions.map(a=>stateNodes.get(a)).filter(Boolean)));
  result.compiledOperations=Array.from(usedStateNodes,n=>({start:n.start,end:n.end}));
  result.registrations=result.registrations.filter(r=>usedSignals.has(r.registration));
  return result;
}
