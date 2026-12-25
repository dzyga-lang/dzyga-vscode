// Finds declarations and uses of names in a file and decides which variable each one is.
// Visibility rules from `dzyga-specs`: `def` does not see variables of the file, and a variable
// created in an `if`, a loop or a block is not visible after `end`.

const { tokenize } = require('./tokens');

const TYPES = new Set(['class', 'struct', 'enum', 'module', 'mixin', 'actor', 'error', 'config', 'supervisor']);
const TYPE_WORDS = new Set(['actor', 'error', 'config', 'supervisor']);
const MODIFIERS = new Set(
  ['private', 'internal', 'writable', 'lazy', 'abstract', 'secret', 'key', 'main', 'single'],
);
const COMPOUND = new Set(['+=', '-=', '*=', '/=', '%=', '??=', '<<=', '>>=', '&=', '|=', '^=']);
// Settings: `env("NAME")`, `secret` and `on` are words of the language only here.
const SETTINGS = new Set(['config', 'mixin']);
const OPERATOR_METHODS = new Set(['+', '-', '*', '/', '%', '==', '<=>', '<<', '[']);
const GROUPS = new Set(['describe', 'context', 'test', 'it', 'shared_examples']);
const HOOKS = new Set(['before', 'after', 'around']);
const BUILDERS = new Set(['build', 'build_list']);
const CONDITION_KEYWORDS = new Set(['nil', 'true', 'false', 'self', 'super', 'if', 'case', 'begin', 'try']);
const CONDITION_OPERATORS = new Set(['(', '[', '{', '-', '!', '~', '->', '$', '&']);
const CLOSING = new Set([')', ']', '}', '}#', '?']);

/**
 * Declaration: `{ name, kind, start, end, owner, fullName, params, parents, type, value }`.
 * `owner` is the full name of the type or module, variables do not have it. `def self.` has `static`.
 *
 * Use: `{ name, kind, start, end, path, ... }`, where `kind` is:
 * - `local`: a variable of this file, it is in `target`;
 * - `bare`: a name without a dot, not a variable;
 * - `member`: a name after a dot, `receiver` is on the left;
 * - `const`: a class, module or constant, the full name is in `name`;
 * - `named`: an argument name, the function is in `callee`;
 * - `field`: a field in a `factory`, `trait`: a trait in `build(User, :admin)`, the type is in `of`;
 * - `matcher`: a name after `should`;
 * - `shared_examples`: the text after `it_behaves_like`;
 * - `environment`: `:test` after `on` in a `config` and next to `Dzyga.env`, `Dzyga` is in `of`;
 * - `super`: the method of the parent, in `name` is the method around it;
 * - `symbol`, `decorator`, `macro`, `self`.
 *
 * Uses in tests have `group`, uses in a `quote` have `macro`: they also see names from there.
 *
 * Group of tests or one test: `{ outer, tags, mixins, shared, setup }`. `mixins` are
 * `{ name, tag }`, `shared` is the declaration of `shared_examples`, `setup` is true for
 * `test_setup`.
 *
 * A table from `shared` has `element`: the type of its values.
 *
 * A macro has `makes`: names of fields and methods that it creates from its arguments,
 * `{ prefix, suffix, kind }`. A call in the body of a type has `symbols`: these arguments.
 */
function analyze(text, isSpinfile = false) {
  const tokens = tokenize(text);
  if (isSpinfile) return { decls: environments(tokens), refs: [], groups: [] };
  // A field may be declared below a method, so we collect the fields first.
  const { decls } = pass(text, tokens, new Set());
  const fields = new Set(decls.filter((d) => d.kind === 'field').map((d) => `${d.owner}.${d.name}`));
  return pass(text, tokens, fields);
}

/** `environments :development, :test, :staging` in `Spinfile`. */
function environments(tokens) {
  const decls = [];
  const isComma = (token) => token?.type === 'op' && token.text === ',';
  tokens.forEach(({ type, text }, i) => {
    if (type !== 'name' || text !== 'environments' || (i > 0 && tokens[i - 1].type !== 'newline')) return;
    for (let j = i + 1; tokens[j]?.type === 'symbol'; j++) {
      const { text: symbol, start, end } = tokens[j];
      decls.push({ name: symbol.slice(1), kind: 'environment', start: start + 1, end });
      if (!isComma(tokens[++j])) break;
      while (tokens[j + 1]?.type === 'newline') j++;
    }
  });
  return decls;
}

function pass(text, tokens, fields) {
  let lineIndent = 0;
  let lineStart = 0;
  const decls = [];
  const refs = [];
  const groups = [];
  const frames = [newFrame('file', { barrier: true })];
  const marks = new Map(); // Token number → what is declared here.
  const parens = [];
  const indexed = []; // What stands before each open `[`.
  const assigned = [];
  const tokenRefs = new Array(tokens.length);

  let contract; // `requires`, `ensures` or `invariant` that we are in.
  let splice; // `$name` or `$(...)` that we are in: `{ end, depth }`.

  const top = () => frames.at(-1);
  const group = () => frames.findLast((f) => f.group)?.group;
  const path = () => frames.findLast((f) => f.type)?.type ?? '';
  const is = (i, ...texts) => ['op', 'keyword'].includes(tokens[i]?.type) && texts.includes(tokens[i].text);
  const isName = (i) => tokens[i]?.type === 'name';
  const isConst = (i) => tokens[i]?.type === 'const';
  const isLineEnd = (i) => !tokens[i] || tokens[i].type === 'newline';

  /** Whether a new statement starts here. */
  const startsStatement = (i) =>
    isLineEnd(i - 1) || is(i - 1, 'then', 'else', 'do', 'begin', 'finally', '{') || tokens[i - 1].closesParams === true;
  const startsDeclaration = (i) => {
    while (isName(i - 1) && MODIFIERS.has(tokens[i - 1].text)) i--;
    return startsStatement(i);
  };
  const isInsertion = (i) => is(i, '$') && tokens[i + 1] && !tokens[i + 1].space && (isName(i + 1) || is(i + 1, '('));

  function newFrame(kind, extra) {
    return { kind, close: 'end', indent: lineIndent, params: new Map(), vars: new Map(), ...extra };
  }

  function push(kind, extra) {
    frames.push(newFrame(kind, extra));
    return top();
  }

  function close(text) {
    const index = frames.findLastIndex((f) => f.close === text && f.kind !== 'file');
    if (index > 0) frames.length = index;
  }

  function declare(i, kind, extra) {
    const token = tokens[i];
    const decl = { name: token.text, kind, start: token.start, end: token.end, ...extra };
    decls.push(decl);
    tokenRefs[i] = { kind: 'local', name: decl.name, target: decl };
    return decl;
  }

  function declareLocal(i, kind, vars, extra) {
    const decl = declare(i, kind, { path: path(), ...extra });
    if (decl.name !== '_') vars.set(decl.name, decl);
    return decl;
  }

  function lookup(name) {
    // Code in `$` belongs to the macro: it does not see names of the `quote`.
    const quote = splice ? frames.findLastIndex((f, i) => f.kind === 'quote' && i < splice.depth) : -1;
    for (let i = frames.length - 1; i >= 0; i--) {
      if (quote > 0 && i < splice.depth && i >= quote) continue;
      const found = frames[i].vars.get(name) ?? frames[i].params.get(name);
      if (found || frames[i].barrier) return found;
    }
  }

  function refer(i, kind, extra) {
    const token = tokens[i];
    const ref = { name: token.text, kind, start: token.start, end: token.end, path: path(), ...extra };
    const tests = group();
    const macro = frames.some((f) => f.kind === 'quote') && frames.findLast((f) => f.macro)?.macro;
    if (tests) ref.group = tests;
    if (macro && !splice) ref.macro = macro;
    refs.push(ref);
    tokenRefs[i] = ref;
    return ref;
  }

  /** The type after `:`, for example `Http::Url`. `undefined` for tuples and lambdas. */
  function typeAfter(i) {
    if (!is(i, ':')) return undefined;
    i++;
    while (isName(i) && ['borrow', 'mut', 'move'].includes(tokens[i].text)) i++;
    return isConst(i) ? { name: constName(i), path: path() } : undefined;
  }

  function constName(i) {
    let name = tokens[i].text;
    while (is(i + 1, '::') && isConst(i + 2)) {
      i += 2;
      name += `::${tokens[i].text}`;
    }
    return name;
  }

  function lastConst(i) {
    while (is(i + 1, '::') && isConst(i + 2)) i += 2;
    return i;
  }

  /** Number of the closing bracket for the opening one at `i`. */
  function closing(i) {
    let depth = 0;
    for (let j = i; j < tokens.length; j++) {
      if (is(j, '(', '[', '{', '#{')) depth++;
      if (is(j, ')', ']', '}', '}#') && --depth === 0) return j;
    }
    return -1;
  }

  /** Number of the `do` that ends the statement, or -1. */
  function blockOf(i) {
    for (let j = i + 1; j < tokens.length; j++) {
      if (is(j, 'do')) return j;
      if (is(j, '(', '[', '{', '#{')) {
        j = closing(j);
        if (j < 0) return -1;
      } else if (isLineEnd(j) && !is(j - 1, ',')) return -1;
    }
    return -1;
  }

  function newGroup(extra) {
    const created = { outer: group(), tags: [], mixins: [], ...extra };
    groups.push(created);
    return created;
  }

  /** Symbols of `tags: [:db, :slow]` or `tag: :db` between `i` and `end`. */
  function tagsOf(i, end) {
    let at = i + 1;
    while (at < end && !(isName(at) && ['tag', 'tags'].includes(tokens[at].text) && is(at + 1, ':'))) at++;
    if (at >= end) return [];
    const last = is(at + 2, '[') ? closing(at + 2) : at + 2;
    return tokens.slice(at + 2, last + 1).filter((t) => t.type === 'symbol').map((t) => t.text.slice(1));
  }

  /** A name from `$name` or `$(...)`: what is written before and after the argument of the macro. */
  function template(i) {
    const start = is(i + 1, '(') ? i + 2 : i + 1;
    const inside = splice;
    splice = { end: start, depth: frames.length };
    const known = isName(start) && lookup(tokens[start].text);
    splice = inside;
    const value = assigned.find(([decl]) => decl === known)?.[1] ?? start;
    const close = tokens.findIndex((t, j) => j > value && is(j, '}#'));
    if (tokens[value]?.type !== 'string' || !is(value + 1, '#{') || close < 0) return { prefix: '', suffix: '' };
    return {
      prefix: text.slice(tokens[value].end, tokens[value + 1].start),
      suffix: /^[^"\n]*/.exec(text.slice(tokens[close].end))[0],
    };
  }

  function make(i, kind) {
    const macro = frames.findLast((f) => f.macro)?.macro;
    if (macro) (macro.makes ??= []).push({ ...template(i), kind });
  }

  /** The text of a string without `#{}`, for example the name in `shared_examples "list"`. */
  function textOf(i) {
    if (tokens[i]?.type !== 'string') return undefined;
    const end = text.slice(tokens[i].end).search(/["\n]/);
    const name = text.slice(tokens[i].end, tokens[i].end + end);
    return end > 0 && text[tokens[i].end + end] === '"' && !name.includes('#{')
      ? { name, start: tokens[i].end, end: tokens[i].end + end } : undefined;
  }

  /** The next token that is not a new line. */
  function nextToken(i) {
    do i++; while (tokens[i]?.type === 'newline');
    return i;
  }

  /** `env("NAME", default: 5)` as the whole value of the field at `i`. */
  function markEnv(i) {
    let at = i + 2;
    while (!isLineEnd(at) && !is(at, '=')) at++;
    if (!is(at, '=')) return;
    at = nextToken(at);
    if (!isName(at) || tokens[at].text !== 'env') return;
    const brackets = is(at + 1, '(') && !tokens[at + 1].space;
    if (!brackets && tokens[at + 1]?.type !== 'string') return;
    let end = brackets ? closing(at + 1) : at + 1;
    // `env("NAME").upcase` calls a function of the program.
    if (brackets && end > 0 && !isLineEnd(end + 1)) return;
    if (brackets && end < 0) end = tokens.length;
    while (!brackets && end < tokens.length && !(isLineEnd(end) && !is(end - 1, ','))) end++;
    marks.set(at, () => {});
    let depth = 0;
    for (let j = at + 1; j < end; j++) {
      if (is(j, '(', '[', '{', '#{')) depth++;
      if (is(j, ')', ']', '}', '}#')) depth--;
      if (depth === (brackets ? 1 : 0) && isName(j) && tokens[j].text === 'default' && is(j + 1, ':')) marks.set(j, () => {});
    }
  }

  function markEnvironment(i, extra) {
    const { text: symbol, start } = tokens[i];
    marks.set(i, () => refer(i, 'environment', { name: symbol.slice(1), start: start + 1, ...extra }));
  }

  /** `on :development, :test` in a `config`. It is closed with `end`, although it has no `do`. */
  function openOn(i) {
    for (let j = i + 1; tokens[j]?.type === 'symbol'; j = nextToken(j + 1)) {
      markEnvironment(j);
      if (!is(j + 1, ',')) break;
    }
    push('on');
  }

  /** `shared Sessions : Table(String, User)` */
  function sharedTable(i) {
    const fullName = (path() ? `${path()}::` : '') + tokens[i].text;
    const decl = { owner: path(), path: path(), fullName, type: typeAfter(i + 1) };
    if (isConst(i + 2) && tokens[i + 2].text === 'Table') {
      // This is always the table of the language, even if the program has its own `Table`.
      marks.set(i + 2, () => {});
      decl.type = { name: 'Table', path: '', builtin: true };
      let value = -1;
      let depth = 0;
      for (let j = i + 3; j < tokens.length && !(depth === 0 && j > i + 3); j++) {
        if (is(j, '(', '[')) depth++;
        if (is(j, ')', ']')) depth--;
        if (depth === 1 && is(j, ',')) value = nextToken(j);
      }
      const last = isConst(value) ? lastConst(value) + 1 : -1;
      if (is(last, ')') || (is(last, '?') && is(last + 1, ')'))) decl.element = { name: constName(value), path: path() };
    }
    declare(i, 'constant', decl);
  }

  /** `Dzyga.env == :test`, `:test != Dzyga.env` and `case Dzyga.env`. We are at `Dzyga`. */
  function markDzygaEnv(i) {
    if (!is(i + 1, '.') || !isName(i + 2) || tokens[i + 2].text !== 'env') return;
    const extra = { of: tokenRefs[i] };
    if (is(i + 3, '==', '!=') && tokens[i + 4]?.type === 'symbol') markEnvironment(i + 4, extra);
    const before = refs.findLast((ref) => ref.kind === 'symbol' && ref.end === tokens[i - 2]?.end);
    if (is(i - 1, '==', '!=') && before) Object.assign(before, { kind: 'environment', ...extra });
    if (is(i - 1, 'case') && isLineEnd(i + 3) && top().kind === 'case') top().environment = extra;
  }

  /** Words of tests that are special only in their own place. Returns whether it was one of them. */
  function testWord(i) {
    const { text: word } = tokens[i];
    const frame = top();
    if (word === 'let' && isName(i + 1)) {
      const mixin = frame.decl?.kind === 'mixin';
      if (!mixin && !frame.group) return false;
      marks.set(i + 1, () => {
        // A group replaces `let` of the outer one, so this is always a new declaration.
        const owner = mixin ? { owner: path() } : { group: frame.group };
        const decl = declare(i + 1, 'let', { path: path(), type: typeAfter(i + 2), ...owner });
        if (!decl.type && is(i + 2, '=')) assigned.push([decl, i + 3]);
      });
      return true;
    }
    if (word === 'should' && frame.group && isName(i + 1)) {
      marks.set(i + 1, () => refer(i + 1, 'matcher'));
      return true;
    }
    if (word === 'matcher' && isName(i + 1) && frame.kind === 'file') {
      openMethod(i, 'matcher');
      return true;
    }
    if (word === 'match' && frame.kind === 'matcher' && is(i + 1, 'do')) return true;
    if (word === 'it_behaves_like' && frame.group && textOf(i + 1)) {
      const block = blockOf(i);
      const inserted = block < 0 ? frame.group : newGroup();
      if (block > 0) tokens[block].opens = { barrier: true, group: inserted };
      marks.set(i + 1, () => refer(i + 1, 'shared_examples', { ...textOf(i + 1), inserted }));
      return true;
    }
    if (word === 'trait' && frame.kind === 'factory' && tokens[i + 1]?.type === 'symbol' && is(i + 2, 'do')) {
      const { of } = frame;
      marks.set(i + 1, () => {
        const { text: symbol, start } = tokens[i + 1];
        declare(i + 1, 'trait', { name: symbol.slice(1), start: start + 1, of });
      });
      tokens[i + 2].opens = { kind: 'factory', of };
      return true;
    }
    if (word === 'factory' && isConst(i + 1) && is(lastConst(i + 1) + 1, 'do')) {
      const of = { name: constName(i + 1), path: path() };
      tokens[lastConst(i + 1) + 1].opens = { kind: 'factory', barrier: true, of };
      return true;
    }
    if (word === 'test_setup' && is(i + 1, 'do')) {
      tokens[i + 1].opens = { barrier: true, group: newGroup({ setup: true }) };
      return true;
    }
    if (HOOKS.has(word) && frame.group?.setup) {
      // A hook with a tag sees mixins with the same tag.
      const block = blockOf(i);
      if (block > 0) tokens[block].opens = { barrier: true, group: newGroup({ tags: tagsOf(i, block) }) };
      return false;
    }
    if (GROUPS.has(word) && (tokens[i + 1]?.type === 'string' || isConst(i + 1))) {
      const block = blockOf(i);
      if (block < 0) return false;
      const created = newGroup({ tags: tagsOf(i, block) });
      // `def` does not see variables of the file, and tests do not see them either.
      tokens[block].opens = { barrier: true, group: created };
      if (word === 'shared_examples' && textOf(i + 1)) {
        marks.set(i + 1, () => {
          created.shared = declare(i + 1, 'shared_examples', { owner: '', path: '', ...textOf(i + 1) });
        });
      }
      return true;
    }
    return false;
  }

  /** `stub Http.get(url : String) : String`, also after `=`. */
  function openStub(i) {
    const method = lastConst(i + 1) + 2;
    if (!isConst(i + 1) || !is(method - 1, '.') || !isName(method)) return false;
    const stub = { kind: 'stub', params: [] };
    tokenRefs[i] = stub;
    // The body sees variables of the test.
    const frame = push('stub');
    if (is(method + 1, '(')) markParams(method + 1, 'param', frame, stub);
    return true;
  }

  /** `build(User, :admin, name: "Oleg")`: symbols are traits, named arguments are fields. */
  function builder(i) {
    if (!is(i + 1, '(') || tokens[i + 1].space || !isConst(i + 2)) return undefined;
    const of = { name: constName(i + 2), path: path() };
    const callee = { of };
    const end = closing(i + 1);
    let depth = 0;
    for (let j = i + 1; j < end; j++) {
      if (is(j, '(', '[', '{', '#{')) depth++;
      if (is(j, ')', ']', '}', '}#')) depth--;
      let before = j - 1;
      while (isLineEnd(before)) before--;
      if (depth === 1 && tokens[j].type === 'symbol' && is(before, ',')) {
        marks.set(j, () => {
          const { text: symbol, start } = tokens[j];
          refer(j, 'trait', { name: symbol.slice(1), start: start + 1, of, callee: tokenRefs[i] });
        });
      }
    }
    return callee;
  }

  /** Marks the parameters between brackets. Returns the position after the closing one. */
  function markParams(open, kind, frame, owner) {
    const end = closing(open);
    if (end < 0) return open + 1;
    let depth = 0;
    for (let i = open; i < end; i++) {
      if (is(i, '(', '[', '{', '#{')) depth++;
      if (is(i, ')', ']', '}', '}#')) depth--;
      let before = i - 1;
      while (before > open && (is(before, '&', '*') || tokens[before].type === 'newline')) before--;
      if (depth === 1 && isName(i) && (before === open || is(before, ','))) {
        marks.set(i, () => {
          const decl = declareLocal(i, kind, frame.params, { type: typeAfter(i + 1) });
          owner?.params.push(decl);
        });
      }
    }
    return end + 1;
  }

  function markBlockParams(i, frame) {
    if (!is(i, '|')) return;
    for (let j = i + 1; !isLineEnd(j); j++) {
      if (is(j, '|')) {
        tokens[j].closesParams = true;
        return;
      }
      if (isName(j) && !is(j - 1, ':')) {
        marks.set(j, () => declareLocal(j, 'param', frame.params, { type: typeAfter(j + 1) }));
      }
    }
  }

  function openType(kind, i) {
    const last = lastConst(i);
    const outer = path();
    const fullName = (outer ? `${outer}::` : '') + constName(i);
    for (let j = i; j < last; j += 2) marks.set(j, () => refer(j, 'const', { name: fullName }));
    marks.set(last, () => {
      const decl = declare(last, kind, { owner: outer, fullName, parents: [] });
      const base = isLineEnd(last + 1) || !is(last + 1, '(') ? last + 1 : closing(last + 1) + 1;
      if (is(base, '<') && isConst(base + 1)) decl.parents.push(constName(base + 1));
      if (kind === 'config' && is(last + 1, ',')) {
        const prefix = nextToken(last + 1);
        if (isName(prefix) && tokens[prefix].text === 'prefix' && is(prefix + 1, ':')) marks.set(prefix, () => {});
      }
      push(kind, { barrier: true, type: fullName, decl });
    });
  }

  function openMethod(i, kind) {
    const abstract = isName(i - 1) && tokens[i - 1].text === 'abstract';
    let at = i + 1;
    const isStatic = is(at, 'self') && is(at + 1, '.');
    if (isStatic) at += 2;
    if (isInsertion(at)) {
      // `def $("#{field}=")(value : $type)`: the name is known only after the macro has run.
      if (kind === 'def' && !is(at - 1, '.')) make(at, 'method');
      let after = isName(at + 1) ? at + 2 : closing(at + 1) + 1;
      const frame = push(kind, { barrier: true, oneLine: abstract, static: isStatic });
      if (after > 0 && is(after, '=') && is(after + 1, '(')) after++;
      if (after > 0 && is(after, '(')) markParams(after, 'param', frame);
      return;
    }
    const operator = tokens[at]?.type === 'op' && OPERATOR_METHODS.has(tokens[at].text);
    if (!isName(at) && !isConst(at) && !operator) {
      push(kind, { barrier: true });
      return;
    }
    let after = at + 1;
    if (tokens[at].text === '[' && is(after, ']')) after++;
    const setter = is(after, '=') && !tokens[after].space && is(after + 1, '(');
    if (setter) after++;
    const owner = path();
    marks.set(at, () => {
      const decl = declare(at, kind === 'def' ? (owner ? 'method' : 'function') : kind, {
        owner, path: owner, setter, static: isStatic, params: [],
      });
      const frame = push(kind, { barrier: true, oneLine: abstract, static: isStatic });
      if (kind === 'macro') frame.macro = decl;
      if (kind === 'def') frame.method = decl;
      if (is(after, '(')) after = markParams(after, 'param', frame, decl);
      decl.type = typeAfter(after);
    });
  }

  /** A name at the start of a statement that creates or changes a variable. */
  function assignment(i) {
    // `count, sum = stats(...)`, `first, *rest = items`
    const targets = [i];
    while (is(targets.at(-1) + 1, ',')) {
      const next = targets.at(-1) + (is(targets.at(-1) + 2, '*') ? 3 : 2);
      if (!isName(next)) break;
      targets.push(next);
    }
    const last = targets.at(-1);
    // `def self.` has no object, so there `name = ...` is a variable even if there is such a field.
    const seesFields = !frames.findLast((f) => f.barrier).static;
    const single = last === i && !is(i - 1, '*');
    if (!single && !is(last + 1, '=')) return false;
    const typed = is(i + 1, ':') && tokens[i + 1].space;
    let equals = last + 1;
    if (typed) while (!isLineEnd(equals) && !is(equals, '=')) equals++;
    if (!typed && !is(equals, '=')) return false;

    for (const j of targets) {
      marks.set(j, () => {
        const { text } = tokens[j];
        const known = !typed && lookup(text);
        if (known) refer(j, 'local', { target: known, write: true });
        else if (!typed && seesFields && fields.has(`${path()}.${text}`)) refer(j, 'bare', { write: true });
        else {
          const decl = declareLocal(j, 'variable', top().vars, { type: typeAfter(j + 1) });
          if (!decl.type && single && is(equals, '=')) assigned.push([decl, equals + 1]);
        }
      });
    }
    return true;
  }

  function keyword(i) {
    const { text } = tokens[i];
    const frame = top();
    const starts = startsStatement(i);
    switch (text) {
      case 'def':
      case 'macro':
        return openMethod(i, text);
      case 'class':
      case 'struct':
      case 'enum':
      case 'module':
      case 'mixin':
        if (isConst(i + 1)) openType(text, i + 1);
        else if (isInsertion(i + 1)) push(text, { barrier: true });
        return;
      case 'include':
        for (let j = i + 1; isConst(j); j = lastConst(j) + 2) {
          if (frame.decl) frame.decl.parents.push(constName(j));
          else frame.group?.mixins.push({ name: constName(j), tag: tagsOf(j, lastConst(j) + 5)[0] });
          if (!is(lastConst(j) + 1, ',')) break;
        }
        return;
      case 'if':
      case 'case':
        // After a value this is an `if` at the end of a line, it has no `end`.
        if (starts || (tokens[i - 1].type === 'op' && !is(i - 1, ')', ']', '}', '}#', '?')) || is(i - 1, 'try', 'elsif')
          || contract?.at === i - 1) {
          push(text);
        }
        return;
      case 'while':
      case 'begin':
        push(text);
        return;
      case 'quote':
        push(text, { barrier: true });
        return;
      case 'for': {
        const loop = push(text);
        for (let j = i + 1; !isLineEnd(j) && !is(j, 'in'); j++) {
          if (isName(j)) marks.set(j, () => declareLocal(j, 'variable', loop.params));
        }
        return;
      }
      case 'do':
        // The lambda `->(x) do` already has a place for its parameters.
        markBlockParams(i + 1, tokens[i].lambda ? frame : push(text, tokens[i].opens));
        return;
      case 'elsif':
      case 'else':
        frame.vars = new Map();
        return;
      case 'in':
        if (!starts) return;
        frame.vars = new Map();
        for (let j = i + 1; !isLineEnd(j) && !is(j, 'then', 'if'); j++) {
          if (isName(j)) marks.set(j, () => declareLocal(j, 'variable', frame.vars));
          if (frame.environment && tokens[j].type === 'symbol') markEnvironment(j, frame.environment);
        }
        return;
      case 'rescue':
        if (starts && isName(i + 1) && (is(i + 2, ':', 'then') || isLineEnd(i + 2))) {
          marks.set(i + 1, () => declareLocal(i + 1, 'variable', frame.vars, { type: typeAfter(i + 2) }));
        }
        return;
      case 'self':
        tokenRefs[i] = { kind: 'self', path: path() };
        return;
      case 'super': {
        const method = frames.findLast((f) => f.barrier).method;
        if (method) refer(i, 'super', { name: method.name, static: method.static, write: method.setter });
        return;
      }
      case 'end':
        close('end');
    }
  }

  function operator(i) {
    const { text } = tokens[i];
    if (text === '->') {
      const after = is(i + 1, '(') ? closing(i + 1) + 1 : i + 1;
      if (after > 0 && is(after, '{', 'do')) {
        const frame = push('lambda', { close: is(after, '{') ? '}' : 'end' });
        if (is(i + 1, '(')) markParams(i + 1, 'param', frame);
        tokens[after].lambda = true;
      }
    } else if (text === '*') {
      // `*init, last = items`
      if (startsStatement(i) && isName(i + 1)) assignment(i + 1);
    } else if (text === '{') {
      markBlockParams(i + 1, tokens[i].lambda ? top() : push('block', { close: '}' }));
    } else if (text === '#{') {
      push('code', { close: '}#' });
    } else if (text === '}' || text === '}#') {
      close(text);
    } else if (text === '$') {
      if (!isInsertion(i)) return;
      const end = isName(i + 1) ? i + 1 : closing(i + 1);
      if (end > 0 && top().kind === 'quote' && startsDeclaration(i) && is(end + 1, ':')) make(i, 'field');
      if (end > 0) splice ??= { end, depth: frames.length };
    } else if (text === '[') {
      indexed.push(i > 0 && !tokens[i].space ? tokenRefs[i - 1] : undefined);
    } else if (text === ']') {
      tokenRefs[i] = { kind: 'index', of: indexed.pop() };
    } else if (text === '(') {
      const glued = i > 0 && !tokens[i].space;
      parens.push(glued ? tokenRefs[i - 1] : undefined);
    } else if (text === ')') {
      // For `User.new(...).name` we remember what was called before the brackets.
      const before = parens.pop();
      // `old(x)` is the same value as `x`.
      tokenRefs[i] = before?.kind === 'old' ? tokenRefs[i - 1] : before;
    }
  }

  function constant(i) {
    if (startsStatement(i) && is(i + 1, '=')) {
      const owner = path();
      const { text } = tokens[i];
      const decl = declare(i, 'constant', { owner, path: owner, fullName: owner ? `${owner}::${text}` : text });
      assigned.push([decl, i + 2]);
      return;
    }
    const outer = is(i - 1, '::') && isConst(i - 2) ? tokenRefs[i - 2] : undefined;
    refer(i, 'const', { name: (outer ? `${outer.fullName ?? outer.name}::` : '') + tokens[i].text });
    if (!outer && tokens[i].text === 'Dzyga') markDzygaEnv(i);
  }

  /** Symbols in the arguments of a call that takes the whole statement. */
  function symbolsAfter(i) {
    const symbols = [];
    let depth = 0;
    for (let j = i + 1; j < tokens.length && (depth > 0 || !isLineEnd(j) || is(j - 1, ',')); j++) {
      if (is(j, '(', '[', '{', '#{')) depth++;
      if (is(j, ')', ']', '}', '}#')) depth--;
      const { type, text: symbol, start, end } = tokens[j];
      if (type === 'symbol') symbols.push({ name: symbol.slice(1), start: start + 1, end });
    }
    return symbols;
  }

  /**
   * `requires` and `ensures` in a `def`, `invariant` in a class: with a condition after them. In
   * other places these are ordinary names.
   */
  function openContract(i) {
    const { text: word } = tokens[i];
    const { kind, method } = top();
    if (word === 'invariant' ? !['class', 'actor'].includes(kind)
      : !['requires', 'ensures'].includes(word) || kind !== 'def') return false;
    const next = tokens[i + 1];
    if (isLineEnd(i + 1) || !next.space) return false;
    if (next.type === 'keyword' && !CONDITION_KEYWORDS.has(next.text)) return false;
    if (next.type === 'op' && !CONDITION_OPERATORS.has(next.text)) return false;
    // `requires - 1` is a subtraction.
    if (is(i + 1, '-', '&') && (isLineEnd(i + 2) || tokens[i + 2].space)) return false;
    contract = { at: i, start: tokens[i].start, word, method, depth: frames.length, parens: parens.length, indexed: indexed.length };
    return true;
  }

  /** Whether the condition ends at the new line `i`: not after an operator, not in brackets or a block. */
  function closesContract(i) {
    if (frames.length > contract.depth || parens.length > contract.parens || indexed.length > contract.indexed) return false;
    return tokens[i - 1].type !== 'op' || CLOSING.has(tokens[i - 1].text);
  }

  /** `old(...)` and `result` in `ensures`. */
  function contractName(i) {
    if (contract?.word !== 'ensures') return false;
    const called = is(i + 1, '(') && !tokens[i + 1].space;
    const { text } = tokens[i];
    if (text === 'old' && called) {
      tokenRefs[i] = { kind: 'old' };
      return true;
    }
    // A parameter of a block in the condition can have the same name.
    if (text !== 'result' || called || lookup(text)?.start > contract.start) return false;
    tokenRefs[i] = { kind: 'result', of: contract.method };
    return true;
  }

  /** Whether this word before a declaration is not an ordinary name. */
  function isModifier(i) {
    const { text: word } = tokens[i];
    if (!MODIFIERS.has(word)) return false;
    if (word === 'secret' && !SETTINGS.has(top().decl?.kind)) return false;
    if (word === 'single' || word === 'main') return isName(i + 1) && tokens[i + 1].text === 'actor' && isConst(i + 2);
    return isName(i + 1) || isInsertion(i + 1) || is(i + 1, 'def', 'class', 'struct', 'enum', 'module', 'mixin', 'macro');
  }

  /** `config App`, but not `config App.size`: that is a call with an argument. */
  function declaresType(i) {
    if (!TYPE_WORDS.has(tokens[i].text) || !isConst(i + 1)) return false;
    const after = lastConst(i + 1) + 1;
    return !is(after, '.', '?.', '[') && (tokens[i].text === 'config' || !is(after, ','));
  }

  function name(i) {
    const { text } = tokens[i];
    const frame = top();
    if (is(i - 1, '.', '?.')) {
      refer(i, 'member', { receiver: tokenRefs[i - 2], hasReceiver: true, write: is(i + 1, '=') });
      return;
    }
    if (text === 'stub' && (startsStatement(i) || is(i - 1, '=')) && openStub(i)) return;
    if (startsStatement(i) && (testWord(i) || openContract(i))) return;
    if (startsDeclaration(i)) {
      if (declaresType(i)) return openType(text, i + 1);
      if (text === 'decorator' && isName(i + 1)) return openMethod(i, 'decorator');
      if ((text === 'extend' || text === 'patch') && isConst(i + 1)) {
        marks.set(lastConst(i + 1), () => {
          constant(lastConst(i + 1));
          push(text, { barrier: true, type: constName(i + 1) });
        });
        return;
      }
      if (text === 'shared' && isConst(i + 1) && is(i + 2, ':')) {
        marks.set(i + 1, () => sharedTable(i + 1));
        return;
      }
      if (text === 'on' && frame.decl?.kind === 'config' && tokens[i + 1]?.type === 'symbol') return openOn(i);
      if (isModifier(i)) return;
      // `private` on its own line closes everything below it.
      if (text === 'private' && frame.decl && isLineEnd(i + 1)) return;
      if (frame.decl && is(i + 1, ':')) {
        declare(i, 'field', { owner: path(), path: path(), type: typeAfter(i + 1) });
        if (SETTINGS.has(frame.decl.kind)) markEnv(i);
        return;
      }
      if (frame.kind === 'enum') {
        const type = { name: path(), path: '' };
        const decl = declare(i, 'variant', { owner: path(), path: path(), type, params: [] });
        // The data is visible only as names of arguments: `Payment.paid(sum: 5)`.
        if (is(i + 1, '(')) markParams(i + 1, 'param', { params: new Map() }, decl);
        return;
      }
      if (text === 'let' && isName(i + 1) && assignment(i + 1)) return;
      if (frame.kind === 'factory' && is(i + 1, '=')) {
        refer(i, 'field', { of: frame.of, write: true });
        return;
      }
      // The field can also be from a mixin.
      if (frame.kind === 'on' && is(i + 1, '=')) {
        refer(i, 'field', { of: { name: path(), path: '' }, write: true });
        return;
      }
      if (assignment(i)) {
        marks.get(i)();
        return;
      }
    }
    if (is(i + 1, ':') && !tokens[i + 1].space) {
      refer(i, 'named', { callee: parens.at(-1) });
      // `f(name:)` is the same as `f(name: name)`.
      if (!is(i + 2, ',', ')') && !isLineEnd(i + 2)) return;
    }
    if (contractName(i)) return;
    if (is(i - 1, '@') && !tokens[i].space) return refer(i, 'decorator');
    if (tokens[i + 1]?.type === 'string' && !tokens[i + 1].space) return refer(i, 'macro');
    const called = is(i + 1, '(') && !tokens[i + 1].space;
    const target = called ? undefined : lookup(text);
    if (target) refer(i, 'local', { target, write: COMPOUND.has(tokens[i + 1]?.text) });
    else if (frame.decl && startsStatement(i)) refer(i, 'bare', { symbols: symbolsAfter(i) });
    else refer(i, 'bare', BUILDERS.has(text) ? builder(i) : undefined);
  }

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (splice && i > splice.end) splice = undefined;
    if (token.type === 'newline') {
      if (contract && closesContract(i)) contract = undefined;
      if (top().oneLine && parens.length === 0) frames.pop();
      lineStart = token.end;
      continue;
    }
    if (isLineEnd(i - 1)) {
      lineIndent = token.start - lineStart;
      // The file is unfinished and an `end` is missing: a declaration with a smaller indent
      // closes everything extra.
      const next = isName(i) && MODIFIERS.has(token.text) ? i + 1 : i;
      if (is(next, 'def', 'class', 'struct', 'enum', 'module', 'mixin', 'macro')) {
        while (frames.length > 1 && top().indent >= lineIndent) frames.pop();
        parens.length = 0;
        indexed.length = 0;
        contract = undefined;
      }
    }
    if (marks.has(i)) marks.get(i)();
    else if (token.type === 'keyword') keyword(i);
    else if (token.type === 'op') operator(i);
    else if (token.type === 'const') constant(i);
    else if (token.type === 'name') name(i);
    else if (token.type === 'symbol') {
      const kind = is(i - 1, '&') ? 'member' : 'symbol';
      refer(i, kind, { name: token.text.slice(1), start: token.start + 1 });
    }
  }

  for (const [decl, start] of assigned) decl.value = valueOf(start);
  return { decls, refs, groups };

  /** What tells us the type of a value: `User.new(...)`, `"text"`, `[1, 2]`. */
  function valueOf(i) {
    if (is(i, 'try')) i++;
    if (tokenRefs[i]?.kind === 'stub') return tokenRefs[i];
    const literal = { string: 'String', number: 'Number' }[tokens[i]?.type];
    if (literal && isLineEnd(i + 1)) return { literal };
    if (is(i, '[')) {
      const end = closing(i);
      return end > 0 && isLineEnd(end + 1) ? { literal: 'Array' } : undefined;
    }
    for (;;) {
      if (!isName(i) && !isConst(i) && !is(i, 'self', 'super')) return undefined;
      let last = i;
      if (is(i + 1, '(') && !tokens[i + 1].space) last = closing(i + 1);
      // `Sessions[key]`
      if (last > 0 && is(last + 1, '[') && !tokens[last + 1].space) last = closing(last + 1);
      if (last < 0) return undefined;
      if (isLineEnd(last + 1)) return tokenRefs[is(last, ']') ? last : i];
      if (!is(last + 1, '.', '?.', '::')) return undefined;
      i = last + 2;
    }
  }
}

module.exports = { analyze, TYPES };
