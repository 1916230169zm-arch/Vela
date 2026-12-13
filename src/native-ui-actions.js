// Read literal DOM operations attached to real controls. Receiver ranges are used
// to attach the plan ONLY when that listener is actually registered by the app.
function analyzeUiActions(parser, script, objectResult) {
  const uiEdits = [];
  const objectOperations=new Set([...(objectResult?.baselines||[]),...(objectResult?.compiledOperations||[])].map(r=>r.start+':'+r.end));
  let ast;
  try { ast = parser.parse(script.code, {sourceType:'unambiguous',plugins:['typescript','jsx'],attachComment:false}); }
  catch { return {uiEdits}; }
  const scopes=new WeakMap(), listeners=[], mutable=new WeakSet(), written=[], mediaChanges=[];
  const name=n=>n?.type==='Identifier'?n.name:'';
  const fn=n=>['FunctionExpression','ArrowFunctionExpression','FunctionDeclaration'].includes(n?.type);
  const field=n=>['MemberExpression','OptionalMemberExpression'].includes(n?.type)?(n.computed?(n.property.type==='StringLiteral'?n.property.value:''):name(n.property)):'';
  const scope=parent=>({parent,vars:new Map()});
  const strip=n=>['TSAsExpression','TSNonNullExpression','ParenthesizedExpression','TSSatisfiesExpression'].includes(n?.type)?strip(n.expression):n;
  function visit(n,s) {
    if(!n?.type)return;
    if(n.type==='FunctionDeclaration'&&n.id)s.vars.set(n.id.name,n);
    if(fn(n)||n.type==='BlockStatement')s=scope(s);
    if(fn(n))for(const p of n.params)if(name(p))s.vars.set(p.name,p);
    scopes.set(n,s);
    if(n.type==='VariableDeclarator'&&name(n.id))s.vars.set(n.id.name,n.init);
    if(['AssignmentExpression','UpdateExpression'].includes(n.type)&&name(n.left||n.argument))written.push(n.left||n.argument);
    if(n.type==='AssignmentExpression'&&['src','loop','volume','muted','autoplay','playbackRate'].includes(field(n.left)))mediaChanges.push(n.left.object);
    if(['CallExpression','OptionalCallExpression'].includes(n.type)&&
       (field(n.callee)==='addEventListener'||name(n.callee)==='addEventListener'))listeners.push(n);
    if(n.type==='AssignmentExpression'&&n.operator==='='&&/^on(click|input|change)$/.test(field(n.left)))listeners.push(n);
    for(const k of Object.keys(n)) {
      if(Array.isArray(n[k]))n[k].forEach(x=>visit(x,s));
      else if(n[k]?.type)visit(n[k],s);
    }
  }
  visit(ast.program,scope(null));
  function lookup(n) {
    for(let s=scopes.get(n);s;s=s.parent)if(s.vars.has(name(n)))return s.vars.get(name(n));
  }
  for(const ref of written){const init=lookup(ref);if(init)mutable.add(init);}
  function resolve(n,args,seen=new Set()) {
    n=strip(n);
    if(!n||!name(n)||seen.has(n))return n;
    const init=lookup(n);
    if(args.has(init))return resolve(args.get(init),args,seen);
    if(!init||mutable.has(init)||init===n)return n;
    seen.add(n);return resolve(init,args,seen);
  }
  function literal(n,args) {
    n=resolve(n,args);
    return ['StringLiteral','NumericLiteral','BooleanLiteral'].includes(n?.type)?n.value:
      n?.type==='TemplateLiteral'&&!n.expressions.length?n.quasis[0].value.cooked:undefined;
  }
  function selector(n,args,receiver,eventArg) {
    n=resolve(n,args);
    if(!n)return null;
    if(n===resolve(receiver,args)||n.type==='ThisExpression'||(eventArg&&field(n)==='currentTarget'&&lookup(n.object)===eventArg))return {targetType:'self',target:''};
    if(!['CallExpression','OptionalCallExpression'].includes(n.type)||name(n.callee.object)!=='document'||lookup(n.callee.object))return null;
    const type=field(n.callee), val=literal(n.arguments[0],args);
    if(typeof val!=='string'||!val)return null;
    return type==='getElementById'?{targetType:'id',target:val}:type==='querySelector'?{targetType:'css',target:val}:null;
  }
  function callbackPlan(listener) {
    const assignment=listener.type==='AssignmentExpression';
    const receiver=assignment?listener.left.object:listener.callee.object||listener.callee;
    const empty=new Map(), evt=assignment?field(listener.left).slice(2):literal(listener.arguments[0],empty);
    const keyboard=evt==='keydown'||evt==='keyup';
    const global=!assignment&&(!listener.callee.object||['window','document','globalThis'].includes(name(receiver)));
    if(keyboard){
      const site=objectResult?.eventSites?.find(s=>s.siteStart===listener.start);
      if(!global||lookup(receiver)||!site||site.unsupported)return;
    }else if(!['click','input','change'].includes(evt)||global||['window','document','globalThis'].includes(name(receiver)))return;
    const callback=resolve(assignment?listener.right:listener.arguments[1],empty), rules=[];
    const from=n=>script.name+':'+((script.lineOffset||0)+(n?.loc?.start.line||listener.loc.start.line));
    const warn=(n,why)=>!keyboard&&rules.push({event:evt,kind:'unsupported',source:from(n),detail:why});
    if(!fn(callback))warn(listener,'无法静态解析该监听器函数');
    const eventArg=callback?.params?.[0],helpers=new Set();
    const guards=[];
    function controlProp(n,args) {
      n=resolve(n,args);
      if(!['value','valueAsNumber','checked'].includes(field(n)))return '';
      const owner=resolve(n.object,args);
      if(owner?.type==='ThisExpression'||owner===resolve(receiver,args)||
        (eventArg&&['currentTarget','target'].includes(field(owner))&&lookup(owner.object)===eventArg))return field(n);
      return '';
    }
    function predicate(n,args) {
      n=resolve(n,args);
      if(n?.type==='UnaryExpression'&&n.operator==='!'){
        const guard=predicate(n.argument,args);
        return guard&&{...guard,invert:!guard.invert};
      }
      if(controlProp(n,args)==='checked')return {op:'checked'};
      if(n?.type!=='BinaryExpression')return null;
      const ops={'===':'eq','==':'eq','!==':'ne','!=':'ne','<':'lt','<=':'le','>':'gt','>=':'ge'};
      let op=ops[n.operator], prop=controlProp(n.left,args), right=literal(n.right,args);
      if(!prop){
        prop=controlProp(n.right,args);right=literal(n.left,args);
        op=({lt:'gt',gt:'lt',le:'ge',ge:'le'})[op]||op;
      }
      if(!op||!prop||right===undefined)return null;
      const equal=op==='eq'||op==='ne';
      if(prop==='checked')return equal&&typeof right==='boolean'?{op:'checked',invert:(op==='ne')===right}:null;
      if(equal&&typeof right==='string'&&prop==='value')return {op:'match',operand:right,invert:op==='ne'};
      if(typeof right!=='number'||(equal&&prop==='value'&&n.operator.length===3))return null;
      return {op,operand:String(right)};
    }
    function branch(test,args,yes,no){
      const guard=predicate(test,args);if(!guard)return false;
      guards.push(guard);yes();guards.pop();
      if(no){guards.push({...guard,invert:!guard.invert});no();guards.pop();}
      return true;
    }
    function textPlan(n,args) {
      const value=literal(n,args);
      if(value!==undefined)return {prefix:String(value),suffix:'',useValue:false};
      n=resolve(n,args);
      if(field(n)==='value'){
        const owner=resolve(n.object,args);
        if(owner?.type==='ThisExpression'||owner===resolve(receiver,args)||
           (eventArg&&['currentTarget','target'].includes(field(owner))&&lookup(owner.object)===eventArg))
          return {prefix:'',suffix:'',useValue:true};
      }
      if(n?.type==='CallExpression'&&name(n.callee)==='String'&&n.arguments.length===1)return textPlan(n.arguments[0],args);
      if(n?.type==='TemplateLiteral'&&n.expressions.length===1){
        const part=textPlan(n.expressions[0],args);
        if(part)return {prefix:n.quasis[0].value.cooked+part.prefix,suffix:part.suffix+n.quasis[1].value.cooked,useValue:part.useValue};
      }
      if(n?.type==='BinaryExpression'&&n.operator==='+'){
        const a=textPlan(n.left,args),b=textPlan(n.right,args);
        if(a&&b&&a.useValue!==b.useValue)return {prefix:a.useValue?a.prefix:a.prefix+b.prefix,suffix:a.useValue?a.suffix+b.prefix:b.suffix,useValue:true};
      }
      return null;
    }
    function walk(n,args,depth) {
      if(!n||depth>8){warn(n,'函数嵌套超出支持范围');return;}
      if(n.type==='BlockStatement'){
        for(const st of n.body){
          if(st.type==='ReturnStatement'){if(st.argument)walk(st.argument,args,depth);break;}
          if(st.type==='IfStatement'){
            // A conditional early exit changes all later statements. Never flatten it.
            const exits=n=>n&&(n.type==='ReturnStatement'||n.type==='ThrowStatement'||
              (n.type==='BlockStatement'&&n.body.some(exits))||(n.type==='IfStatement'&&(exits(n.consequent)||exits(n.alternate))));
            if(!exits(st)&&branch(st.test,args,()=>walk(st.consequent,args,depth),st.alternate&&(()=>walk(st.alternate,args,depth))))continue;
            warn(st,'条件分支依赖未解析的状态或提前返回');break;
          }
          if(['SwitchStatement','TryStatement','ThrowStatement','ForStatement','ForOfStatement','WhileStatement'].includes(st.type)){
            warn(st,'含有未移植的条件、循环或异常控制流');break;
          }
          walk(st,args,depth);
        }
        return;
      }
      if(n.type==='VariableDeclaration'||n.type==='FunctionDeclaration'||n.type==='EmptyStatement')return;
      if(n.type==='ExpressionStatement')return walk(n.expression,args,depth);
      if(n.type==='SequenceExpression'){n.expressions.forEach(e=>walk(e,args,depth));return;}
      if(n.type==='AwaitExpression'){walk(n.argument,args,depth);return;}
      if(objectOperations.has(n.start+':'+n.end))return;
      const add=(kind,sel,extra={})=>rules.push({event:evt,kind,...sel,...extra,...(guards.length?{guards:guards.slice()}:{}),source:from(n)});
      if(n.type==='AssignmentExpression'&&n.operator==='='){
        const prop=field(n.left), value=literal(n.right,args);
        const direct=selector(n.left.object,args,receiver,eventArg);
        const style=field(n.left.object)==='style'?selector(n.left.object.object,args,receiver,eventArg):null;
        if((direct||style)&&n.right.type==='ConditionalExpression'&&
           branch(n.right.test,args,()=>walk({...n,right:n.right.consequent},args,depth),()=>walk({...n,right:n.right.alternate},args,depth)))return;
        if(direct&&['checked','disabled','hidden'].includes(prop)){
          const emit=v=>add(prop,direct,{value:String(v)});
          if(typeof value==='boolean'){emit(value);return;}
          if(branch(n.right,args,()=>emit(true),()=>emit(false)))return;
        }
        if(direct&&prop==='open'&&typeof value==='boolean'){add('disclosure',direct,{property:value?'show':'hide'});return;}
        if(direct && prop==='hidden'){
          const expr=n.right.argument, other=selector(expr?.object,args,receiver,eventArg);
          if(n.right.type==='UnaryExpression'&&n.right.operator==='!'&&field(expr)==='hidden'&&other?.target===direct.target&&other?.targetType===direct.targetType){
            add('toggleHidden',direct);return;
          }
        }
        if(direct&&['innerText','textContent','value'].includes(prop)){
          const plan=textPlan(n.right,args);if(plan){add(prop==='value'?'setValue':'text',direct,plan);return;}
        }
        if(style&&['display','visibility','opacity','color','backgroundColor'].includes(prop)&&value!==undefined){add('style',style,{property:prop,value:String(value)});return;}
        if(['href','hash'].includes(prop)&&typeof value==='string'&&
           ((name(n.left.object)==='location'&&!lookup(n.left.object))||(field(n.left.object)==='location'&&name(n.left.object.object)==='window'))){
          add('navigate',{}, {value:prop==='hash'?'#'+value.replace(/^#/,''):value});return;
        }
        warn(n,'未覆盖的赋值或目标元素');return;
      }
      if(['CallExpression','OptionalCallExpression'].includes(n.type)){
        const prop=field(n.callee),owner=n.callee.object;
        if(['showPopover','hidePopover','togglePopover','showModal','show','close'].includes(prop)&&!n.arguments.length){
          const target=selector(owner,args,receiver,eventArg);
          if(target){add('disclosure',target,{property:prop==='togglePopover'?'toggle':prop==='hidePopover'||prop==='close'?'hide':'show'});return;}
        }
        if(['play','pause'].includes(prop)&&!n.arguments.length){
          const target=selector(owner,args,receiver,eventArg),op=prop==='play'?'audioPlay':'audioPause';
          if(target){add(op,target);return;}
          const init=resolve(owner,args);
          if(name(owner)&&init?.type==='NewExpression'&&name(init.callee)==='Audio'&&!lookup(init.callee)&&
            init.start<callback.start&&typeof literal(init.arguments[0],args)==='string'&&
            !mediaChanges.some(ref=>resolve(ref,args)===init)){
            add(op,{targetType:'audioConstructor',target:script.name+'@'+init.start},{value:literal(init.arguments[0],args)});return;
          }
        }
        if(field(owner)==='classList'&&['add','remove','toggle'].includes(prop)){
          const s=selector(owner.object,args,receiver,eventArg),vals=n.arguments.map(a=>literal(a,args));
          if(s&&prop==='toggle'&&typeof vals[0]==='string'&&vals.length===2){
            const emit=property=>add('class',s,{property,value:vals[0]});
            if(typeof vals[1]==='boolean'){emit(vals[1]?'add':'remove');return;}
            if(branch(n.arguments[1],args,()=>emit('add'),()=>emit('remove')))return;
          }
          if(s&&vals.length&&((prop==='toggle'&&vals.length===1&&typeof vals[0]==='string')||
             (prop!=='toggle'&&vals.every(v=>typeof v==='string')))){vals.forEach(v=>add('class',s,{property:prop,value:v}));return;}
        }
        if(['assign','replace'].includes(prop)&&name(owner)==='location'&&!lookup(owner)&&typeof literal(n.arguments[0],args)==='string'){add('navigate',{}, {value:literal(n.arguments[0],args)});return;}
        if(eventArg&&['stopPropagation','preventDefault'].includes(prop)&&lookup(owner)===eventArg){if(prop==='preventDefault')add('preventDefault',{});return;}
        const helper=resolve(n.callee,args);
        if(fn(helper)&&!helpers.has(helper)&&helper.params.length===n.arguments.length&&helper.params.every(name)){
          const child=new Map(args);helper.params.forEach((p,i)=>child.set(p,n.arguments[i]));
          helpers.add(helper);walk(helper.body,child,depth+1);helpers.delete(helper);return;
        }
        if(name(owner)==='console')return;
      }
      warn(n,'未覆盖的脚本语句');
    }
    if(keyboard){
      if(!name(eventArg)||callback.async||callback.generator||callback.body?.type!=='BlockStatement')return;
      // Only keys explicitly tested against the listener's own argument
      // qualify. Unsupported conditions must never become global actions.
      function keys(test){
        if(test?.type==='LogicalExpression'&&test.operator==='||'){
          const a=keys(test.left),b=keys(test.right);
          return a&&b?[...new Set([...a,...b])]:null;
        }
        if(test?.type!=='BinaryExpression'||!['===','=='].includes(test.operator))return null;
        let expr=test.left,val=test.right;
        if(expr.type==='StringLiteral')[expr,val]=[val,expr];
        const prop=field(expr);
        if(!['key','code'].includes(prop)||lookup(expr.object)!==eventArg||val?.type!=='StringLiteral')return null;
        const v=val.value;
        if(prop==='code'&&/^Key[A-Z]$/.test(v))return [v.slice(3)];
        if(prop==='code'&&/^Digit[0-9]$/.test(v))return ['Alpha'+v.slice(5)];
        if(prop==='key'&&/^[a-zA-Z]$/.test(v))return [(v===v.toLowerCase()?'Lower:':'Upper:')+v.toUpperCase()];
        if(prop==='key'&&/^[0-9]$/.test(v))return ['Alpha'+v];
        if((prop==='key'&&v===' ')||(prop==='code'&&v==='Space'))return ['Space'];
        if(/^(Escape|Tab|Backspace|Delete|Home|End|PageUp|PageDown|Insert|F[1-9]|F1[0-2])$/.test(v))return [v];
        if(v==='Enter')return ['Return'];
        if(/^Arrow(Left|Right|Up|Down)$/.test(v))return [v.slice(5)+'Arrow'];
        return null;
      }
      for(const st of callback.body.body){
        if(['EmptyStatement','VariableDeclaration','FunctionDeclaration'].includes(st.type))continue;
        if(st.type!=='IfStatement')break;
        const claimed=new Set();
        let branch=st,stop=false;
        while(branch?.type==='IfStatement'){
          const hot=keys(branch.test);
          if(!hot){stop=true;break;}
          // Reserve matched keys even when their effects cannot be compiled.
          // In an else-if chain the same physical key cannot run twice.
          const forms=new Set(hot.flatMap(k=>/^[A-Z]$/.test(k)?['Lower:'+k,'Upper:'+k]:[k]));
          const start=rules.length,body=branch.consequent;
          walk(body,empty,0);
          const effects=rules.splice(start).filter(r=>['css','id'].includes(r.targetType)&&r.target&&!r.useValue&&!r.guards);
          for(const form of forms){
            if(claimed.has(form))continue;
            let key=form;
            if(form.startsWith('Lower:')&&hot.includes(form.slice(6))&&!claimed.has('Upper:'+form.slice(6))){
              key=form.slice(6);claimed.add('Upper:'+key);
            }
            claimed.add(form);
            const event=evt+(key.includes(':')?'':':')+key;
            for(const r of effects)rules.push({...r,event});
          }
          if(!['BlockStatement','ExpressionStatement'].includes(body.type)||
             body.type==='BlockStatement'&&body.body.some(s=>!['ExpressionStatement','VariableDeclaration','EmptyStatement'].includes(s.type)))stop=true;
          branch=branch.alternate;
        }
        if(stop||branch)break;
      }
    }else if(fn(callback))walk(callback.body,empty,0);
    if(rules.length)uiEdits.push({start:receiver.start,end:receiver.end,siteStart:listener.start,eventName:evt,rules});
  }
  listeners.forEach(callbackPlan);
  return {uiEdits};
}
