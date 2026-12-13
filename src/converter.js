'use strict';

// Interpret only the Three.js operations listed below. Source modules are parsed as
// data. No user module is imported into the converter's own JavaScript runtime.
const { parse } = require('@babel/parser');

const unknown = Symbol('unresolved');
const tau = Math.PI * 2;
const shapes = new Map([
  ['BoxGeometry', ['box', [1, 1, 1, 1, 1, 1]]],
  ['SphereGeometry', ['sphere', [1, 32, 16, 0, tau, 0, Math.PI]]],
  ['PlaneGeometry', ['plane', [1, 1, 1, 1]]],
  ['CylinderGeometry', ['cylinder', [1, 1, 1, 32, 1, false, 0, tau]]],
  ['ConeGeometry', ['cone', [1, 1, 32, 1, false, 0, tau]]],
  ['TorusGeometry', ['torus', [1, 0.4, 12, 48, tau]]],
]);
const materials = new Set(['MeshBasicMaterial', 'MeshLambertMaterial', 'MeshPhongMaterial', 'MeshStandardMaterial', 'MeshPhysicalMaterial', 'MeshNormalMaterial']);
const kinds = new Map(Object.entries({
  Scene: 'scene', Group: 'group', Object3D: 'group', Mesh: 'mesh',
  PerspectiveCamera: 'perspectiveCamera', OrthographicCamera: 'orthographicCamera',
  AmbientLight: 'ambientLight', DirectionalLight: 'directionalLight', PointLight: 'pointLight', SpotLight: 'spotLight',
}));
const namedColors = new Map(Object.entries({
  white: 'ffffff', black: '000000', red: 'ff0000', green: '008000', blue: '0000ff',
  yellow: 'ffff00', cyan: '00ffff', aqua: '00ffff', magenta: 'ff00ff', fuchsia: 'ff00ff',
  gray: '808080', grey: '808080', orange: 'ffa500', purple: '800080', pink: 'ffc0cb',
  lime: '00ff00', silver: 'c0c0c0', gold: 'ffd700', brown: 'a52a2a', navy: '000080',
  skyblue: '87ceeb', lightblue: 'add8e6', darkblue: '00008b', violet: 'ee82ee',
  tomato: 'ff6347', coral: 'ff7f50', teal: '008080', salmon: 'fa8072', rebeccapurple: '663399',
}));
const builtIn = name => ({ tag: 'builtIn', name });
const delta = rate => ({ tag: 'delta', rate });
const finite = n => typeof n === 'number' && Number.isFinite(n);
const vector = (values, owner, key) => ({ tag: 'vec', values, owner, key });
const axes = ['x', 'y', 'z'];
const axisIndex = key => axes.indexOf(key);
const asVector = v => v && v.tag === 'vec' ? v.values : Array.isArray(v) && v.length >= 3 && v.slice(0, 3).every(finite) ? v.slice(0, 3) : null;
const readKey = p => p && (p.name === undefined ? p.value : p.name);
const owns = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

function normalize(path) {
  const parts = [];
  for (const part of String(path).replace(/\\/g, '/').split('/')) {
    if (!part || part === '.') continue;
    if (part === '..' && parts.length && parts[parts.length - 1] !== '..') parts.pop();
    else parts.push(part);
  }
  return parts.join('/');
}
function relative(file, path) {
  return normalize(file.replace(/[^/]*$/, '') + path);
}
function color(value) {
  if (value && value.tag === 'color') return value.value;
  if (Number.isInteger(value) && value >= 0 && value <= 0xffffff) return '#' + value.toString(16).padStart(6, '0');
  if (typeof value !== 'string') return null;
  const text = value.toLowerCase().trim();
  if (/^#[\da-f]{6}$/.test(text)) return text;
  if (/^#[\da-f]{3}$/.test(text)) return '#' + [...text.slice(1)].map(n => n + n).join('');
  if (namedColors.has(text)) return '#' + namedColors.get(text);
  const rgb = /^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/.exec(text);
  if (rgb && rgb.slice(1).every(n => +n < 256)) return '#' + rgb.slice(1).map(n => (+n).toString(16).padStart(2, '0')).join('');
  return null;
}
function defaultMaterial() {
  return { type: 'basic', side: 0, color: '#ffffff', opacity: 1, transparent: false, wireframe: false, metalness: 0, roughness: 1, texture: null };
}
function unwrap(node) {
  while (node && ['TSAsExpression', 'TSTypeAssertion', 'TSNonNullExpression', 'ParenthesizedExpression', 'TSSatisfiesExpression', 'TSInstantiationExpression'].includes(node.type)) node = node.expression;
  return node;
}
class Scope {
  constructor(parent) { this.parent = parent; this.bindings = new Map(); }
  find(key) {
    for (let s = this; s; s = s.parent) if (s.bindings.has(key)) return s;
    return null;
  }
  get(key) {
    const s = this.find(key);
    return s ? s.bindings.get(key) : unknown;
  }
}

class Interpreter {
  constructor(files) {
    this.files = files;
    this.modules = new Map();
    this.records = [];
    this.renders = [];
    this.issues = [];
    this.issueKeys = new Set();
    this.active = new Set();
    this.frames = new Set();
    this.frameQueue = [];
    this.readyQueue = [];
    this.steps = 0;
    this.globals = new Scope(null);
    for (const name of ['Math', 'THREE', 'require', 'requestAnimationFrame', 'window', 'document', 'console', 'URL', 'performance']) this.globals.bindings.set(name, builtIn(name));
    this.globals.bindings.set('undefined', undefined);
  }
  issue(env, ast, message) {
    const file = typeof env === 'string' ? env : env.file;
    const line = ast && ast.loc ? ast.loc.start.line : 1;
    const key = file + '\n' + line + '\n' + message;
    if (this.issueKeys.has(key) || this.issues.length >= 5000) return;
    this.issueKeys.add(key);
    this.issues.push({ file, line, message });
  }
  resolve(file, spec) {
    if (!spec.startsWith('.')) return null;
    const p = relative(file, spec);
    const ext = ['.js', '.ts', '.tsx', '.jsx', '.mjs', '.cjs', '.mts', '.cts'];
    const base = p.replace(/\.(?:mjs|cjs|js|jsx)$/, '');
    for (const candidate of [p, ...ext.map(x => base + x), ...ext.map(x => p + '/index' + x)]) {
      if (this.modules.has(candidate)) return this.modules.get(candidate);
    }
    return null;
  }
  external(spec, name, file) {
    if (spec === 'three' || /(?:^|\/)three(?:\.module)?(?:\.min)?\.js(?:[?#].*)?$/.test(spec)) {
      if (['FrontSide', 'BackSide', 'DoubleSide'].includes(name)) return ['FrontSide', 'BackSide', 'DoubleSide'].indexOf(name);
      return builtIn(name === '*' || name === 'default' ? 'THREE' : 'THREE.' + name);
    }
    if (/^(?:three\/|three-stdlib)/.test(spec) || /\/examples\/jsm\//.test(spec)) return builtIn('THREE.' + name);
    if (name === 'default' && /\.(?:png|jpe?g|tga|bmp|tiff?|psd|fbx|glb|gltf)(?:\?url)?$/i.test(spec)) {
      const path = spec.replace(/\?url$/, '');
      return path.startsWith('.') ? relative(file, path) : normalize(path);
    }
    return { tag: 'external', name: spec + '/' + name };
  }
  run() {
    for (const f of this.files) {
      const file = normalize(f.path);
      if (!/\.[cm]?[jt]sx?$/i.test(file) || /\.d\.[cm]?ts$/i.test(file)) continue;
      try {
        const ast = parse(f.text, { sourceType: 'unambiguous', plugins: ['typescript', ...(/\.[jt]sx$/i.test(file) || /\.js$/i.test(file) ? ['jsx'] : []), 'decorators-legacy'] });
        this.modules.set(file, { file, body: ast.program.body, scope: new Scope(this.globals), exports: new Map(), status: 'new' });
      } catch (e) {
        this.issue(file, e.loc && { loc: { start: e.loc } }, '源码解析失败：' + String(e.message || e));
      }
    }
    for (const mod of this.modules.values()) this.module(mod);
    for (const { fn, env, ast } of this.readyQueue.splice(0)) this.invoke(fn, [unknown], env, ast);
    for (let i = 0; i < this.frameQueue.length; i++) {
      const { fn, env, ast } = this.frameQueue[i];
      this.invoke(fn, [unknown], { ...env, frame: true }, ast);
    }
    return this.result();
  }
  module(mod) {
    if (mod.status !== 'new') return mod;
    mod.status = 'loading';
    const env = { file: mod.file, scope: mod.scope, mod, frame: false };
    this.hoist(mod.body, env);
    for (const st of mod.body) {
      if (st.type !== 'ImportDeclaration' || st.importKind === 'type') continue;
      const spec = st.source.value;
      const dependency = this.resolve(mod.file, spec);
      if (dependency) this.module(dependency);
      for (const s of st.specifiers) {
        if (s.importKind === 'type') continue;
        const name = s.type === 'ImportNamespaceSpecifier' ? '*' : s.type === 'ImportDefaultSpecifier' ? 'default' : readKey(s.imported);
        const value = dependency ? (name === '*' ? { tag: 'exports', values: dependency.exports } : dependency.exports.has(name) ? dependency.exports.get(name) : unknown) : this.external(spec, name, mod.file);
        mod.scope.bindings.set(s.local.name, value);
      }
    }
    this.block(mod.body, env);
    mod.status = 'done';
    return mod;
  }
  functionValue(ast, env) { return { tag: 'fn', ast, scope: env.scope, file: env.file, mod: env.mod }; }
  hoist(body, env) {
    for (const wrapped of body) {
      const st = wrapped.type === 'ExportNamedDeclaration' || wrapped.type === 'ExportDefaultDeclaration' ? wrapped.declaration : wrapped;
      if (st && st.type === 'FunctionDeclaration' && st.id) env.scope.bindings.set(st.id.name, this.functionValue(st, env));
    }
  }
  bind(pattern, val, env) {
    if (!pattern) return;
    if (pattern.type === 'Identifier') env.scope.bindings.set(pattern.name, val);
    else if (pattern.type === 'AssignmentPattern') this.bind(pattern.left, val === undefined ? this.expr(pattern.right, env) : val, env);
    else if (pattern.type === 'ObjectPattern') {
      for (const p of pattern.properties) if (p.type === 'ObjectProperty') this.bind(p.value, this.property(val, readKey(p.key)), env);
    } else if (pattern.type === 'ArrayPattern') pattern.elements.forEach((k, i) => this.bind(k, Array.isArray(val) ? val[i] : unknown, env));
  }
  block(body, env) {
    for (const st of body) {
      if (++this.steps > 400000) { this.issue(env, st, '已达到静态分析操作上限，余下代码请人工核对。'); return; }
      const flow = this.statement(st, env);
      if (flow) return flow;
    }
  }
  loop(st, env) {
    const local = { ...env, scope: new Scope(env.scope) };
    const steps = 1024;
    if (st.type === 'ForOfStatement') {
      const list = this.expr(st.right, env);
      const decl = st.left.type === 'VariableDeclaration' && st.left.declarations[0];
      if (!Array.isArray(list) || list.length > steps || !decl || st.await) { this.issue(env, st, '仅支持长度不超过 1024 的静态数组 for…of 循环。'); return; }
      for (const value of list.slice()) {
        const iter = { ...local, scope: new Scope(local.scope) };
        this.bind(decl.id, value, iter);
        const flow = this.statement(st.body, iter);
        if (flow && flow.jump === 'break') break;
        if (flow && flow.jump !== 'continue') return flow;
      }
      return;
    }
    const init = st.init, test = st.test, update = st.update;
    const decl = init && init.type === 'VariableDeclaration' && init.declarations.length === 1 && init.declarations[0];
    const variable = decl && decl.id.type === 'Identifier' && decl.id.name;
    const op = test && test.operator;
    if (!variable || !test || test.type !== 'BinaryExpression' || test.left.name !== variable || !['<', '<=', '>', '>='].includes(op) ||
        !update || update.type !== 'UpdateExpression' || update.argument.name !== variable) {
      this.issue(env, st, '动态循环需要人工迁移；支持静态索引范围和 ++ / --。'); return;
    }
    const start = this.expr(decl.init, env), stop = this.expr(test.right, env);
    const inc = update.operator === '++' ? 1 : -1;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(stop) || (op[0] === '<') !== (inc > 0)) {
      this.issue(env, st, '循环范围无法静态确定。'); return;
    }
    const count = Math.max(0, (stop - start) * inc + (op.length === 2 ? 1 : 0));
    if (count > steps) { this.issue(env, st, '循环超过 1024 次展开上限，需要人工核对。'); return; }
    for (let i = 0; i < count; i++) {
      const iter = { ...local, scope: new Scope(local.scope) };
      iter.scope.bindings.set(variable, start + inc * i);
      const flow = this.statement(st.body, iter);
      if (flow && flow.jump === 'break') break;
      if (flow && flow.jump !== 'continue') return flow;
      if (iter.scope.get(variable) !== start + inc * i) { this.issue(env, st, '循环体修改了索引，余下迭代需要人工核对。'); break; }
      if (this.steps >= 400000) break;
    }
  }
  statement(st, env) {
    switch (st.type) {
      case 'VariableDeclaration':
        for (const d of st.declarations) {
          const val = this.expr(d.init, env);
          this.bind(d.id, val, env);
          if (val && val.tag === 'node' && d.id.type === 'Identifier' && !val.named) { val.data.name = d.id.name; val.named = true; }
        }
        break;
      case 'ExpressionStatement': this.expr(st.expression, env); break;
      case 'ReturnStatement': return { value: this.expr(st.argument, env) };
      case 'BreakStatement': return { jump: 'break' };
      case 'ContinueStatement': return { jump: 'continue' };
      case 'ForStatement': case 'ForOfStatement': return this.loop(st, env);
      case 'BlockStatement': {
        const inner = { ...env, scope: new Scope(env.scope) };
        this.hoist(st.body, inner); return this.block(st.body, inner);
      }
      case 'IfStatement': {
        const test = this.expr(st.test, env);
        if (typeof test === 'boolean' || finite(test)) {
          const arm = test ? st.consequent : st.alternate;
          if (arm) return this.statement(arm, env);
        } else this.issue(env, st, '条件依赖运行时值，分支内容需要人工迁移。');
        break;
      }
      case 'ExportNamedDeclaration':
      case 'ExportDefaultDeclaration': {
        const dec = st.declaration;
        if (dec) {
          const def = st.type === 'ExportDefaultDeclaration';
          if (dec.type === 'FunctionDeclaration') {
            const fn = dec.id ? env.scope.get(dec.id.name) : this.functionValue(dec, env);
            env.mod.exports.set(def ? 'default' : dec.id.name, fn);
          } else if (def && !dec.type.endsWith('Declaration')) env.mod.exports.set('default', this.expr(dec, env));
          else {
            this.statement(dec, env);
            if (dec.type === 'VariableDeclaration') for (const d of dec.declarations) if (d.id.type === 'Identifier') env.mod.exports.set(d.id.name, env.scope.get(d.id.name));
          }
        }
        for (const s of st.specifiers || []) {
          const local = readKey(s.local);
          const dep = st.source && this.resolve(env.file, st.source.value);
          if (dep) this.module(dep);
          env.mod.exports.set(readKey(s.exported), dep ? dep.exports.get(local) : env.scope.get(local));
        }
        break;
      }
      case 'FunctionDeclaration': case 'ImportDeclaration': case 'EmptyStatement': case 'DebuggerStatement': break;
      default:
        if (!st.type.startsWith('TS')) this.issue(env, st, '需要人工迁移的代码结构：' + st.type);
    }
  }
  invoke(fn, args, env, at) {
    if (this.active.has(fn) || this.active.size >= 48) { this.issue(env, at, '递归调用或过深的调用链需要人工迁移。'); return unknown; }
    this.active.add(fn);
    try {
      const local = { file: fn.file, mod: fn.mod, scope: new Scope(fn.scope), frame: env.frame };
      fn.ast.params.forEach((p, i) => this.bind(p, args[i], local));
      const body = fn.ast.body;
      if (body.type !== 'BlockStatement') return this.expr(body, local);
      if (!env.frame && body.body.some(st => {
        const c = st.type === 'ExpressionStatement' && st.expression;
        if (!c || c.type !== 'CallExpression' || !c.arguments[0] || c.arguments[0].type !== 'Identifier') return false;
        const key = c.callee.type === 'Identifier' ? c.callee.name : readKey(c.callee.property);
        return key === 'requestAnimationFrame' && local.scope.get(c.arguments[0].name) === fn;
      })) { this.schedule(fn, local, at); return undefined; }
      this.hoist(body.body, local);
      const ret = this.block(body.body, local);
      return ret ? ret.value : undefined;
    } finally { this.active.delete(fn); }
  }
  expr(node, env) {
    const a = unwrap(node);
    if (!a) return undefined;
    if (++this.steps > 400000) return unknown;
    switch (a.type) {
      case 'NumericLiteral': case 'StringLiteral': case 'BooleanLiteral': return a.value;
      case 'NullLiteral': return null;
      case 'Identifier': return env.scope.get(a.name);
      case 'ArrayExpression': return a.elements.map(x => this.expr(x, env));
      case 'ObjectExpression': {
        const values = new Map();
        for (const p of a.properties) {
          if (p.type === 'SpreadElement') {
            const other = this.expr(p.argument, env);
            if (other && other.tag === 'object') for (const [k, v] of other.values) values.set(k, v);
            else this.issue(env, p, '动态展开的对象属性需要人工核对。');
          } else if (p.type === 'ObjectProperty') {
            const k = p.computed ? this.expr(p.key, env) : readKey(p.key);
            if (typeof k === 'string' || finite(k)) values.set(k, this.expr(p.value, env));
          }
        }
        return { tag: 'object', values };
      }
      case 'TemplateLiteral': {
        let s = a.quasis[0].value.cooked;
        for (let i = 0; i < a.expressions.length; i++) {
          const x = this.expr(a.expressions[i], env);
          if (typeof x !== 'string' && !finite(x)) return unknown;
          s += x + a.quasis[i + 1].value.cooked;
        }
        return s;
      }
      case 'FunctionExpression': case 'ArrowFunctionExpression': return this.functionValue(a, env);
      case 'MemberExpression': case 'OptionalMemberExpression': return this.property(this.expr(a.object, env), this.key(a, env));
      case 'UnaryExpression': {
        const v = this.expr(a.argument, env);
        if (a.operator === '!' && (typeof v === 'boolean' || finite(v) || v === null)) return !v;
        return finite(v) && a.operator === '-' ? -v : finite(v) && a.operator === '+' ? v : unknown;
      }
      case 'BinaryExpression': return this.math(a.operator, this.expr(a.left, env), this.expr(a.right, env));
      case 'ConditionalExpression': {
        const test = this.expr(a.test, env);
        if (typeof test === 'boolean' || finite(test)) return this.expr(test ? a.consequent : a.alternate, env);
        this.issue(env, a, '运行时条件表达式需要人工核对。'); return unknown;
      }
      case 'LogicalExpression': {
        const left = this.expr(a.left, env);
        if (left === unknown) return unknown;
        if (a.operator === '??') return left == null ? this.expr(a.right, env) : left;
        if (typeof left !== 'boolean' && !finite(left) && left !== null && left !== undefined) return unknown;
        return (a.operator === '&&' ? left : !left) ? this.expr(a.right, env) : left;
      }
      case 'AssignmentExpression': return this.assign(a.left, a.operator, this.expr(a.right, env), env, a);
      case 'UpdateExpression': return this.assign(a.argument, a.operator === '++' ? '+=' : '-=', 1, env, a);
      case 'NewExpression': {
        const ctor = this.expr(a.callee, env);
        return this.construct(ctor, a.arguments.map(n => this.expr(n, env)), env, a);
      }
      case 'CallExpression': case 'OptionalCallExpression': return this.call(a, env);
      case 'SequenceExpression': { let last; for (const e of a.expressions) last = this.expr(e, env); return last; }
      case 'AwaitExpression': return this.expr(a.argument, env);
      case 'MetaProperty': return builtIn('import.meta');
      case 'JSXElement': case 'JSXFragment': this.issue(env, a, 'JSX / React Three Fiber 组件需要人工迁移。'); return unknown;
      default: return unknown;
    }
  }
  key(a, env) { return a.computed ? this.expr(a.property, env) : readKey(a.property); }
  property(obj, key) {
    if (key === unknown || !obj || obj === unknown) return unknown;
    if (typeof obj === 'string' && key === 'href') return obj;
    if (obj.tag === 'builtIn') {
      if (obj.name === 'Math' && ['PI', 'E', 'SQRT2'].includes(key)) return Math[key];
      if (obj.name === 'THREE' && ['FrontSide', 'BackSide', 'DoubleSide'].includes(key)) return ['FrontSide', 'BackSide', 'DoubleSide'].indexOf(key);
      return builtIn(obj.name + '.' + key);
    }
    if (obj.tag === 'object' || obj.tag === 'exports') return obj.values.has(key) ? obj.values.get(key) : unknown;
    if (obj.tag === 'node') {
      if (['position', 'rotation', 'scale'].includes(key)) return vector(obj.data[key], obj, key);
      if (obj.data.light && key === 'target') return obj.target || unknown;
      if (key === 'material') return obj.mat || unknown;
      if (key === 'geometry') return obj.geo || unknown;
      if (key === 'name' || key === 'visible') return obj.data[key];
      if (obj.data.light && owns(obj.data.light, key)) return obj.data.light[key];
      if (obj.data.camera && owns(obj.data.camera, key)) return obj.data.camera[key];
    }
    if (obj.tag === 'material' && key === 'color') return { tag: 'colorRef', mat: obj };
    if (obj.tag === 'material' && owns(obj.data, key)) return obj.data[key];
    if (obj.tag === 'vec' && axisIndex(key) >= 0) return obj.values[axisIndex(key)];
    if (Array.isArray(obj) && (Number.isInteger(key) || key === 'length')) return obj[key];
    return unknown;
  }
  math(op, a, b) {
    if (a === unknown || b === unknown) return unknown;
    if (op === '*' && finite(a) && b && b.tag === 'delta') return delta(a * b.rate);
    if ((op === '*' || op === '/') && a && a.tag === 'delta' && finite(b)) return delta(op === '*' ? a.rate * b : a.rate / b);
    if (op === '+' && (typeof a === 'string' && (typeof b === 'string' || finite(b)) || finite(a) && typeof b === 'string')) return a + b;
    if (['===', '!==', '==', '!='].includes(op) && (a == null || ['string', 'boolean', 'number'].includes(typeof a)) && (b == null || ['string', 'boolean', 'number'].includes(typeof b))) {
      if (op === '==') return a == b;
      if (op === '!=') return a != b;
      return op === '===' ? a === b : a !== b;
    }
    if (!finite(a) || !finite(b)) return unknown;
    switch (op) {
      case '+': return a + b; case '-': return a - b; case '*': return a * b;
      case '/': return b ? a / b : unknown; case '%': return b ? a % b : unknown;
      case '**': return Math.pow(a, b); case '<': return a < b; case '>': return a > b;
      case '<=': return a <= b; case '>=': return a >= b; default: return unknown;
    }
  }
  makeNode(kind, env, ast) {
    const out = {
      id: 'n' + (this.records.length + 1), name: kind === 'scene' ? 'Scene' : kind, kind,
      parent: null, geometry: null, material: null, position: [0, 0, 0], rotation: [0, 0, 0],
      scale: [1, 1, 1], visible: true, light: null, camera: null, spin: [0, 0, 0],
      asset: null, lookAt: null,
      sourceFile: env.file, sourceLine: ast.loc ? ast.loc.start.line : 1,
    };
    const n = { tag: 'node', data: out, parent: null, file: env.file, ast };
    this.records.push(n);
    return n;
  }
  applyMaterial(mat, key, value, env, ast) {
    const m = mat.data;
    if (key === 'color') {
      const c = color(value);
      if (c) { m.color = c; return; }
    } else if (key === 'map' && (value == null || (value && value.tag === 'texture'))) {
      m.texture = value ? value.path : null; return;
    } else if (['transparent', 'wireframe'].includes(key) && typeof value === 'boolean') {
      m[key] = value; return;
    } else if (['opacity', 'metalness', 'roughness', 'side'].includes(key) && finite(value)) {
      m[key] = value; return;
    }
    this.issue(env, ast, '材质属性需要人工核对：' + String(key));
  }
  construct(ctor, args, env, ast) {
    if (!ctor || ctor.tag !== 'builtIn') {
      this.issue(env, ast, '自定义或第三方构造函数需要人工迁移：' + (readKey(ast.callee.property || ast.callee) || '匿名类型')); return unknown;
    }
    if (ctor.name === 'URL') {
      if (typeof args[0] === 'string' && args[1] && args[1].name === 'import.meta.url') return args[0].startsWith('/') ? normalize(args[0]) : relative(env.file, args[0]);
      return unknown;
    }
    const type = ctor.name.replace(/^THREE\./, '').replace(/BufferGeometry$/, 'Geometry');
    if (shapes.has(type)) {
      const [name, defaults] = shapes.get(type);
      const out = defaults.map((d, i) => {
        const v = args[i] === undefined ? d : args[i];
        if (typeof d === 'boolean' && typeof v === 'boolean') return v ? 1 : 0;
        if (finite(v)) return v;
        this.issue(env, ast, type + ' 的动态参数已采用 Three.js 默认值。');
        return typeof d === 'boolean' ? +d : d;
      });
      return { tag: 'geometry', data: { type: name, args: out } };
    }
    if (materials.has(type)) {
      const mat = { tag: 'material', data: defaultMaterial() };
      mat.data.type = type.replace(/^Mesh|Material$/g, '').toLowerCase();
      if (args[0] && args[0].tag === 'object') for (const [k, v] of args[0].values) this.applyMaterial(mat, k, v, env, ast);
      else if (args[0] != null) this.issue(env, ast, '材质配置无法静态解析，已采用默认值。');
      return mat;
    }
    if (kinds.has(type)) {
      const kind = kinds.get(type);
      const n = this.makeNode(kind, env, ast);
      const number = (i, fallback, label) => {
        if (args[i] === undefined) return fallback;
        if (finite(args[i])) return args[i];
        this.issue(env, ast, label + ' 依赖运行时值，已采用默认值。'); return fallback;
      };
      if (type === 'Mesh') {
        n.geo = args[0]; n.mat = args[1];
        n.data.geometry = n.geo && n.geo.tag === 'geometry' ? n.geo.data : null;
        n.data.material = n.mat && n.mat.tag === 'material' ? n.mat.data : defaultMaterial();
        if (!n.data.geometry) this.issue(env, ast, '网格几何体无法静态还原，保留节点与层级。');
        if (args[1] !== undefined && (!n.mat || n.mat.tag !== 'material')) this.issue(env, ast, '网格材质未解析或使用了多材质，已采用默认材质。');
      } else if (type === 'PerspectiveCamera' || type === 'OrthographicCamera') {
        const persp = type === 'PerspectiveCamera';
        n.data.camera = {
          fov: persp ? number(0, 50, '相机视野') : 50, near: number(persp ? 2 : 4, 0.1, '相机近裁剪面'),
          far: number(persp ? 3 : 5, 2000, '相机远裁剪面'),
          left: persp ? -1 : number(0, -1, '正交相机左边界'), right: persp ? 1 : number(1, 1, '正交相机右边界'),
          top: persp ? 1 : number(2, 1, '正交相机上边界'), bottom: persp ? -1 : number(3, -1, '正交相机下边界'), active: false,
        };
      } else if (type.endsWith('Light')) {
        n.data.light = {
          color: color(args[0] === undefined ? 0xffffff : args[0]) || '#ffffff',
          intensity: number(1, 1, '光照强度'), distance: number(2, 0, '光照距离'),
          angle: type === 'SpotLight' ? number(3, Math.PI / 3, '聚光角') : Math.PI / 3,
        };
        if (args[0] !== undefined && !color(args[0])) this.issue(env, ast, '灯光颜色未解析，已采用白色。');
        if (type === 'DirectionalLight' || type === 'SpotLight') {
          n.data.position = [0, 1, 0]; n.data.lookAt = [0, 0, 0];
          n.target = { tag: 'node', implicit: true, data: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } };
        }
      }
      return n;
    }
    if (type === 'Color') {
      const c = color(args[0] === undefined ? 0xffffff : args[0]);
      if (args.length > 1 || !c) { this.issue(env, ast, '颜色构造参数需要人工核对。'); return unknown; }
      return { tag: 'color', value: c };
    }
    if (type === 'Vector3' || type === 'Euler') {
      const values = [0, 1, 2].map(i => args[i] === undefined ? 0 : args[i]);
      return values.every(finite) && (!args[3] || args[3] === 'XYZ') ? vector(values) : unknown;
    }
    if (['TextureLoader', 'FBXLoader', 'GLTFLoader', 'Clock', 'WebGLRenderer', 'WebGPURenderer'].includes(type)) return { tag: 'service', name: type, path: '' };
    this.issue(env, ast, '尚需人工迁移的 Three.js 类型：' + type);
    return unknown;
  }
  attach(child, parent, env, ast) {
    if (!child || child.tag !== 'node') { this.issue(env, ast, '动态加入的场景对象需要人工迁移。'); return; }
    for (let p = parent; p; p = p.parent) if (p === child) { this.issue(env, ast, '忽略循环的父子层级。'); return; }
    child.parent = parent;
  }
  schedule(fn, env, ast) {
    if (!fn || fn.tag !== 'fn') { this.issue(env, ast, '动画循环的回调无法静态解析。'); return; }
    if (env.frame && !this.frames.has(fn)) { this.issue(env, ast, '逐帧切换动画回调的逻辑需要人工核对。'); return; }
    if (!this.frames.has(fn)) { this.frames.add(fn); this.frameQueue.push({ fn, env, ast }); }
  }
  transform(v, values, env, ast) {
    if (env.frame && v.owner) { this.issue(env, ast, '动画中的绝对变换需要人工迁移。'); return; }
    if (!values || values.length < 3 || !values.slice(0, 3).every(finite)) { this.issue(env, ast, '动态变换无法静态解析。'); return; }
    if (v.key === 'rotation' && values[3] && values[3] !== 'XYZ') { this.issue(env, ast, '非 XYZ 欧拉旋转顺序需要人工迁移。'); return; }
    if (v.owner && v.key === 'rotation') v.owner.data.lookAt = null;
    for (let i = 0; i < 3; i++) v.values[i] = values[i];
  }
  assign(left, op, rhs, env, ast) {
    const a = unwrap(left);
    if (a.type === 'Identifier') {
      const s = env.scope.find(a.name) || env.scope;
      const val = op === '=' ? rhs : this.math(op.slice(0, -1), s.get(a.name), rhs);
      s.bindings.set(a.name, val); return val;
    }
    if (a.type !== 'MemberExpression') return unknown;
    const obj = this.expr(a.object, env), key = this.key(a, env);
    if (!obj || obj === unknown || key === unknown) { this.issue(env, ast, '动态属性赋值需要人工核对。'); return unknown; }
    const idx = axisIndex(key);
    if (env.frame && obj.tag === 'vec' && obj.owner && obj.key === 'rotation' && idx >= 0 && ['+=', '-='].includes(op)) {
      const rate = finite(rhs) ? rhs * 60 : rhs && rhs.tag === 'delta' ? rhs.rate : NaN;
      if (finite(rate)) {
        obj.owner.data.spin[idx] += op === '-=' ? -rate : rate;
        if (finite(rhs)) this.issue(env, ast, '逐帧旋转已按 60 帧/秒换算为弧度/秒。');
      } else this.issue(env, ast, '动态旋转速度需要人工迁移。');
      return unknown;
    }
    const val = op === '=' ? rhs : this.math(op.slice(0, -1), this.property(obj, key), rhs);
    if (obj.tag === 'object') { obj.values.set(key, val); return val; }
    if (env.frame && (obj.tag === 'node' || obj.tag === 'material' || (obj.tag === 'vec' && obj.owner))) {
      this.issue(env, ast, '此逐帧属性变化需要人工迁移：' + String(key)); return unknown;
    }
    if (obj.tag === 'vec' && idx >= 0 && finite(val)) {
      if (obj.owner && obj.key === 'rotation' && obj.owner.data.lookAt) {
        this.issue(env, ast, 'lookAt 后单独修改欧拉角分量，最终朝向需要核对。');
        obj.owner.data.lookAt = null;
      }
      obj.values[idx] = val;
    }
    else if (obj.tag === 'material') this.applyMaterial(obj, key, val, env, ast);
    else if (obj.tag === 'node') {
      if (key === 'background' && obj.data.kind === 'scene' && color(val)) obj.background = color(val);
      else if (key === 'name' && typeof val === 'string') { obj.data.name = val; obj.named = true; }
      else if (key === 'visible' && typeof val === 'boolean') obj.data.visible = val;
      else if (key === 'target' && obj.data.light && val && val.tag === 'node') obj.target = val;
      else if (key === 'material' && obj.data.kind === 'mesh' && val && val.tag === 'material') { obj.mat = val; obj.data.material = val.data; }
      else if (key === 'geometry' && obj.data.kind === 'mesh' && val && val.tag === 'geometry') { obj.geo = val; obj.data.geometry = val.data; }
      else if (obj.data.light && key === 'color' && color(val)) obj.data.light.color = color(val);
      else if (obj.data.light && ['intensity', 'distance', 'angle'].includes(key) && finite(val)) obj.data.light[key] = val;
      else if (obj.data.camera && ['fov', 'near', 'far', 'left', 'right', 'top', 'bottom'].includes(key) && finite(val)) obj.data.camera[key] = val;
      else if (['position', 'rotation', 'scale'].includes(key) && asVector(val)) this.transform(vector(obj.data[key], obj, key), asVector(val), env, ast);
      else this.issue(env, ast, '此对象属性需要人工迁移：' + String(key));
    } else this.issue(env, ast, '此属性赋值需要人工核对：' + String(key));
    return val;
  }
  load(service, args, mode, env, ast) {
    const url = args[0];
    if (typeof url !== 'string' || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(url) || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(service.path)) {
      this.issue(env, ast, '动态地址或远程资源需要手动导入。'); return unknown;
    }
    const path = normalize(service.path + url.replace(/[?#].*$/, ''));
    if (service.name === 'TextureLoader') return { tag: 'texture', path };
    if (!/\.(?:fbx|glb|gltf)$/i.test(path)) { this.issue(env, ast, '此模型格式需要手动导入：' + path); return unknown; }
    const model = this.makeNode('model', env, ast);
    model.data.name = path.split('/').pop().replace(/\.[^.]*$/, '');
    model.named = true; model.data.asset = path;
    if (/\.gl(?:b|tf)$/i.test(path)) this.issue(env, ast, 'glTF 模型需要 Unity 项目安装能将该文件导入为 GameObject 的 glTF 导入器：' + path);
    const value = service.name === 'GLTFLoader' ? { tag: 'object', values: new Map([['scene', model], ['scenes', [model]]]) } : model;
    if (mode === 'loadAsync') return value;
    if (args[1] && args[1].tag === 'fn') this.invoke(args[1], [value], env, ast);
    else this.issue(env, ast, '模型加载回调无法静态解析：' + path);
    if (args[2] || args[3]) this.issue(env, ast, '模型加载进度与错误回调需要人工迁移。');
    return undefined;
  }
  call(ast, env) {
    const c = unwrap(ast.callee);
    const member = c.type === 'MemberExpression' || c.type === 'OptionalMemberExpression';
    const obj = member ? this.expr(c.object, env) : null;
    const key = member ? this.key(c, env) : '';
    const fn = member ? this.property(obj, key) : this.expr(c, env);
    const args = ast.arguments.map(n => this.expr(n, env));
    if (fn && fn.tag === 'fn') return this.invoke(fn, args, env, ast);
    if (Array.isArray(obj)) {
      if (key === 'push' && args.length < 1024 && obj.length + args.length <= 100000) return obj.push(...args);
      if (key === 'forEach' && obj.length <= 1024 && args[0] && args[0].tag === 'fn') {
        obj.slice().forEach((v, i) => this.invoke(args[0], [v, i, obj], env, ast)); return undefined;
      }
    }
    if (fn && fn.tag === 'builtIn') {
      const name = fn.name;
      if (name === 'requestAnimationFrame' || name === 'window.requestAnimationFrame') { this.schedule(args[0], env, ast); return undefined; }
      if (['window.addEventListener', 'document.addEventListener'].includes(name) && ['DOMContentLoaded', 'load'].includes(args[0]) && args[1] && args[1].tag === 'fn') {
        this.readyQueue.push({ fn: args[1], env, ast }); return undefined;
      }
      if (name === 'require' && typeof args[0] === 'string') {
        const dep = this.resolve(env.file, args[0]);
        if (dep) { this.module(dep); return { tag: 'exports', values: dep.exports }; }
        return this.external(args[0], '*', env.file);
      }
      if (name === 'THREE.MathUtils.degToRad' && finite(args[0])) return args[0] * Math.PI / 180;
      if (name === 'THREE.MathUtils.radToDeg' && finite(args[0])) return args[0] * 180 / Math.PI;
      if (name.startsWith('Math.')) {
        const op = name.slice(5);
        if (['sin', 'cos', 'tan', 'abs', 'floor', 'ceil', 'round', 'min', 'max', 'sqrt', 'pow'].includes(op) && args.length <= 32 && args.every(finite)) return Math[op](...args);
      }
      if (name === 'document.getElementById' || name === 'document.querySelector' || name === 'document.createElement') return builtIn('document.element');
      if (name.startsWith('console.') || name.startsWith('document.') && ['appendChild', 'append'].includes(key)) return undefined;
    }
    if (obj && obj.tag === 'service') {
      if (obj.name === 'WebGLRenderer' || obj.name === 'WebGPURenderer') {
        if (key === 'render') {
          if (args[0] && args[0].tag === 'node' && args[0].data.kind === 'scene') this.renders.push({ world: args[0], camera: args[1], clearColor: obj.clearColor, file: env.file, ast });
          else this.issue(env, ast, '渲染调用的场景无法解析。');
          return undefined;
        }
        if (key === 'setAnimationLoop') { if (args[0] != null) this.schedule(args[0], env, ast); return undefined; }
        if (['setPixelRatio', 'setSize', 'dispose'].includes(key)) return undefined;
        if (key === 'setClearColor') {
          const col = color(args[0]);
          if (col && !env.frame) { obj.clearColor = col; return undefined; }
        }
      }
      if (obj.name === 'Clock' && key === 'getDelta') return delta(1);
      if (obj.name.endsWith('Loader')) {
        if (key === 'setPath' && typeof args[0] === 'string') { obj.path = args[0]; return obj; }
        if (key === 'load' || key === 'loadAsync') return this.load(obj, args, key, env, ast);
      }
    }
    if (obj && obj.tag === 'node') {
      if (key === 'add' || key === 'remove') {
        if (env.frame) { this.issue(env, ast, '动画中动态改变场景层级需要人工迁移。'); return obj; }
        for (const n of args) {
          if (key === 'add') this.attach(n, obj, env, ast);
          else if (n && n.parent === obj) n.parent = null;
        }
        return obj;
      }
      if (key === 'removeFromParent') { if (!env.frame) obj.parent = null; else this.issue(env, ast, '动画中动态改变场景层级需要人工迁移。'); return obj; }
      if (key === 'lookAt') {
        const v = args.length === 1 ? asVector(args[0]) : asVector(args);
        if (v && !env.frame) obj.data.lookAt = v.slice(0, 3);
        else this.issue(env, ast, '动态 lookAt 朝向需要人工迁移。');
        return undefined;
      }
      if (['rotateX', 'rotateY', 'rotateZ'].includes(key)) {
        // Rotation methods postmultiply quaternions. A single-axis case agrees
        // with adding that Euler angle only if the other axes remain neutral.
        const axis = axisIndex(key.slice(-1).toLowerCase());
        if (obj.data.rotation.some((n, i) => i !== axis && n !== 0) || obj.data.spin.some((n, i) => i !== axis && n !== 0) || obj.data.lookAt) {
          this.issue(env, ast, '多轴局部四元数旋转需要人工迁移。'); return obj;
        }
        const val = args[0];
        if (env.frame && (finite(val) || val && val.tag === 'delta' && finite(val.rate))) {
          obj.data.spin[axis] += finite(val) ? val * 60 : val.rate;
          if (finite(val)) this.issue(env, ast, '逐帧旋转已按 60 帧/秒换算为弧度/秒。');
        } else if (finite(val)) obj.data.rotation[axis] += val;
        else this.issue(env, ast, '局部旋转角度无法静态解析。');
        return obj;
      }
      if (key === 'updateProjectionMatrix' || key === 'updateMatrixWorld') return undefined;
    }
    if (obj && obj.tag === 'vec') {
      if (key === 'set' || key === 'copy' || key === 'setScalar') {
        this.transform(obj, key === 'copy' ? asVector(args[0]) : key === 'setScalar' ? [args[0], args[0], args[0]] : args, env, ast); return obj;
      }
      if (['setX', 'setY', 'setZ'].includes(key)) {
        const vals = obj.values.slice(); vals[axisIndex(key.slice(-1).toLowerCase())] = args[0]; this.transform(obj, vals, env, ast); return obj;
      }
      if (key === 'normalize') {
        const length = Math.hypot(...obj.values);
        if (length) this.transform(obj, obj.values.map(n => n / length), env, ast);
        return obj;
      }
      if (key === 'multiplyScalar' && finite(args[0])) { this.transform(obj, obj.values.map(n => n * args[0]), env, ast); return obj; }
      if (key === 'clone') return vector(obj.values.slice());
    }
    if (obj && obj.tag === 'colorRef' && ['setHex', 'set', 'setStyle'].includes(key) && !env.frame) {
      this.applyMaterial(obj.mat, 'color', args[0], env, ast); return obj;
    }
    this.issue(env, ast, '调用需要人工迁移：' + (member && key !== unknown ? String(key) : c.name || '动态调用'));
    return unknown;
  }
  worldPosition(target) {
    let v = target.data.position.slice();
    for (let p = target.parent; p; p = p.parent) {
      let [x, y, z] = v.map((a, i) => a * p.data.scale[i]);
      const [rx, ry, rz] = p.data.rotation;
      [x, y] = [x * Math.cos(rz) - y * Math.sin(rz), x * Math.sin(rz) + y * Math.cos(rz)];
      [x, z] = [x * Math.cos(ry) + z * Math.sin(ry), -x * Math.sin(ry) + z * Math.cos(ry)];
      [y, z] = [y * Math.cos(rx) - z * Math.sin(rx), y * Math.sin(rx) + z * Math.cos(rx)];
      v = [x + p.data.position[0], y + p.data.position[1], z + p.data.position[2]];
    }
    return v;
  }
  result() {
    const scenes = this.records.filter(n => n.data.kind === 'scene');
    const priority = new Map([...this.modules.keys()].map((file, i) => [file, i]));
    // A render inside an animation callback may be visited after a different
    // module's top-level render. Respect the user's entry file in that case.
    this.renders.sort((a, b) => priority.get(a.file) - priority.get(b.file));
    scenes.sort((a, b) => priority.get(a.file) - priority.get(b.file));
    const render = this.renders[0];
    const scene = render ? render.world : scenes[0];
    for (const other of scenes) if (other !== scene) this.issue(other.file, other.ast, '检测到其他独立 Scene，本次仅导出主场景。');
    if (this.renders.some(r => r.world === scene && render && r.camera !== render.camera)) this.issue(render.file, render.ast, '同一场景存在多个渲染相机，本次默认启用首个相机。');
    const rootOf = n => { while (n.parent) n = n.parent; return n; };
    const chosen = new Set();
    if (scene) {
      for (const n of this.records) if (n !== scene && rootOf(n) === scene) chosen.add(n);
      const s = scene.data;
      if (!s.visible || s.position.some(Boolean) || s.rotation.some(Boolean) || s.spin.some(Boolean) || s.scale.some(x => x !== 1)) chosen.add(scene);
    } else if (this.records.length) {
      const file = [...this.modules.keys()].find(f => this.records.some(n => n.file === f));
      for (const n of this.records) if (rootOf(n).file === file) chosen.add(n);
      this.issue(file, null, '未找到显式 Scene，已导出首个含对象模块的独立层级。');
    }
    if (render && render.camera && render.camera.tag === 'node' && render.camera.data.camera) {
      const cam = render.camera;
      cam.data.camera.active = true;
      for (let p = cam; p && p !== scene && p.data.kind !== 'scene'; p = p.parent) chosen.add(p);
    } else if (scene && ![...chosen].some(n => n.data.camera)) {
      const cameras = this.records.filter(n => n.file === scene.file && n.data.camera && !n.parent);
      if (cameras.length === 1) {
        chosen.add(cameras[0]);
        this.issue(cameras[0].file, cameras[0].ast, '未找到静态渲染调用，已选用同一模块中唯一的独立相机。');
      }
    }
    const nodes = [];
    for (const n of this.records) if (chosen.has(n)) {
      const d = n.data;
      d.parent = n.parent && chosen.has(n.parent) ? n.parent.data.id : null;
      if (d.kind === 'scene') d.kind = 'group';
      if (n.target) d.lookAt = this.worldPosition(n.target);
      nodes.push(d);
    }
    if (!nodes.length) this.issue(scene ? scene.file : this.files[0] ? this.files[0].path : '项目', scene ? scene.ast : null, '未识别到可导出的对象，检查入口、场景挂接和转换报告。');
    return { nodes, issues: this.issues, background: scene && scene.background || render && render.clearColor || null };
  }
}

function convert(files) {
  return new Interpreter(files).run();
}

module.exports = { convert };
