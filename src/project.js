// Links names from all files: where a name is declared and where it is used.
// The compiler does not check types yet, so we guess the type left of the dot from the declaration.

const { analyze, TYPES } = require('./names');

const CREATORS = new Set(['new', 'spawn']);
// They have their own way to be called, a bare name does not find them.
const NOT_BARE = new Set(['matcher', 'shared_examples']);

class Project {
  files = new Map();
  /** Declarations by name. Collected again if the files have changed. */
  byName = null;
  /** Uses by name, collected the same way. */
  usesByName = null;
  /** Names that macros create in types, by the full name of the type. */
  madeByType = null;

  set(file, text) {
    const found = analyze(text, /(^|[/\\])Spinfile$/.test(file));
    for (const item of [...found.decls, ...found.refs, ...found.groups]) item.file = file;
    this.files.set(file, found);
    this.changed();
  }

  delete(file) {
    if (this.files.delete(file)) this.changed();
  }

  changed() {
    this.byName = null;
    this.usesByName = null;
    this.madeByType = null;
  }

  /** Declarations for the name under the cursor. */
  definitions(file, offset) {
    const { decl, refs } = this.at(file, offset);
    if (decl) return [decl];
    return unique(refs.flatMap((ref) => preferred(ref, this.resolve(ref))));
  }

  /** All places where the same name is used. */
  references(file, offset, withDeclaration) {
    const { decl, refs } = this.at(file, offset);
    const targets = new Set((decl ? [decl] : refs.flatMap((ref) => this.resolve(ref))).flatMap((d) => this.together(d)));
    if (!targets.size) return [];
    const names = new Set([...targets].map((d) => d.name));
    const found = withDeclaration ? [...targets] : [];
    for (const { refs: all } of this.files.values()) {
      for (const ref of all) {
        if (names.has(lastName(ref)) && this.resolve(ref).some((d) => targets.has(d))) found.push(ref);
      }
    }
    return unique(found);
  }

  /** Classes, functions and other declarations, except variables. */
  symbols(query) {
    const part = query.toLowerCase();
    return [...this.files.values()]
      .flatMap(({ decls }) => decls)
      .filter((d) => d.owner !== undefined && d.name.toLowerCase().includes(part));
  }

  at(file, offset) {
    const { decls = [], refs = [] } = this.files.get(file) ?? {};
    const here = (item) => item.start <= offset && offset <= item.end;
    return { decl: decls.find(here), refs: refs.filter(here) };
  }

  named(name) {
    this.byName ??= index([...this.files.values()].flatMap(({ decls }) => decls));
    return this.byName.get(name) ?? [];
  }

  uses(name) {
    this.usesByName ??= index([...this.files.values()].flatMap(({ refs }) => refs));
    return this.usesByName.get(name) ?? [];
  }

  /** A field with its getter and setter, and parts of one module: for the search it is one name. */
  together(decl) {
    if (decl.kind === 'module') return this.named(decl.name).filter((d) => d.kind === 'module' && d.fullName === decl.fullName);
    if (!decl.owner || decl.fullName) return [decl];
    return this.named(decl.name).filter((d) => d.owner === decl.owner && d.file === decl.file && !d.fullName)
      .concat(this.made({ fullName: decl.owner, file: decl.file }, decl.name));
  }

  resolve(ref, seen = new Set()) {
    // `x = x.next`: to find the type of `x`, we need `x` again.
    if (seen.has(ref)) return [];
    seen = new Set(seen).add(ref);
    switch (ref.kind) {
      case 'local':
        return [ref.target];
      case 'const':
        return this.constants(ref.name, ref.path, ref.file);
      case 'bare':
        return this.bare(ref, seen);
      case 'member':
        return this.member(ref, seen);
      case 'super':
        return this.inParents(ref);
      case 'named':
        return this.argument(ref, seen);
      case 'field':
        return this.membersOf(ref.of, ref.name, ref.file).filter((d) => d.kind === 'field');
      case 'trait':
        return this.trait(ref);
      case 'matcher':
      case 'shared_examples':
        return nearest(this.named(ref.name).filter((d) => d.kind === ref.kind), ref.file);
      case 'symbol':
        return nearest(this.named(ref.name).filter((d) => d.kind === 'variant'), ref.file);
      case 'environment':
        return this.environment(ref);
      case 'decorator':
      case 'macro':
        return nearest(this.named(ref.name).filter((d) => d.kind === ref.kind), ref.file);
      default:
        return [];
    }
  }

  /** A type or constant by its name, as seen from `path`. */
  constants(name, path, file) {
    const all = this.named(name.split('::').at(-1)).filter((d) => d.fullName);
    for (let outer = path; ; outer = outer.split('::').slice(0, -1).join('::')) {
      const full = outer ? `${outer}::${name}` : name;
      const found = all.filter((d) => d.fullName === full);
      if (found.length) return found.every((d) => d.kind === 'module') ? found : nearest(found, file);
      if (!outer) break;
    }
    return nearest(all.filter((d) => d.fullName.endsWith(`::${name}`)), file);
  }

  /** `:staging` leads to the list in `Spinfile`. Without a list the names are built in. */
  environment(ref) {
    // The program can have its own `Dzyga`.
    if (ref.of && this.resolve(ref.of).length) return this.resolve({ ...ref, kind: 'symbol' });
    const found = this.named(ref.name).filter((d) => d.kind === 'environment');
    // With several projects in the folder we need the closest `Spinfile` above the file.
    const folder = (file) => file.slice(0, -'Spinfile'.length);
    const above = found.filter((d) => ref.file.startsWith(folder(d.file)));
    const closest = Math.max(...above.map((d) => d.file.length));
    return above.filter((d) => d.file.length === closest);
  }

  bare(ref, seen = new Set()) {
    const name = methodName(ref.name);
    const inTests = this.inGroup(ref.group, name);
    if (inTests.length) return inTests;
    // `new` creates an object of this class, not of the one around it.
    if (name === 'new' && ref.path) return this.membersOf({ name: ref.path, path: '' }, name, ref.file);
    for (let outer = ref.path; outer; outer = outer.split('::').slice(0, -1).join('::')) {
      const found = this.membersOf({ name: outer, path: '' }, name, ref.file);
      if (found.length) return found;
    }
    const inFile = nearest(
      this.named(name).filter((d) => d.owner === '' && !d.fullName && !NOT_BARE.has(d.kind)), ref.file,
    );
    if (inFile.length || !ref.macro || seen.has(ref.macro)) return inFile;
    // Code from a `quote` sees names of the place where the macro is called.
    seen = new Set(seen).add(ref.macro);
    const calls = this.uses(ref.macro.name).filter(
      (call) => ['bare', 'macro'].includes(call.kind) && this.resolve(call, seen).includes(ref.macro),
    );
    return unique(calls.flatMap(({ path, file, group, macro }) => this.bare({ name, path, file, group, macro }, seen)));
  }

  /** `let` and names from mixins that a test sees. */
  inGroup(group, name, seen = new Set(), tags = []) {
    if (!group || seen.has(group)) return [];
    seen.add(group);
    let last = group;
    for (let g = group; g; g = g.outer) tags = [...tags, ...g.tags];
    for (let g = group; g; g = g.outer) {
      const lets = this.named(name).filter((d) => d.group === g);
      const found = lets.length ? lets : this.fromMixins(g, name, tags);
      if (found.length) return found;
      last = g;
    }
    if (last.shared) {
      // Shared tests also see names of the groups that insert them.
      const found = this.uses(last.shared.name)
        .filter((use) => use.kind === 'shared_examples' && this.resolve(use).includes(last.shared))
        .flatMap((use) => this.inGroup(use.inserted, name, seen, tags));
      if (found.length) return unique(found);
    }
    const setups = [...this.files.values()].flatMap(({ groups }) => groups).filter((g) => g.setup);
    return unique(setups.flatMap((g) => this.fromMixins(g, name, tags)));
  }

  /** The last `include` goes first. `include Api, tag: :api` works only for tests with this tag. */
  fromMixins(group, name, tags) {
    for (const mixin of group.mixins.filter(({ tag }) => !tag || tags.includes(tag)).reverse()) {
      const found = this.membersOf({ name: mixin.name, path: '' }, name, group.file);
      if (found.length) return found;
    }
    return [];
  }

  trait(ref) {
    if (!this.builds(ref.callee)) return [];
    const types = this.constants(ref.of.name, ref.of.path, ref.file);
    const same = (d) => this.constants(d.of.name, d.of.path, d.file).some((type) => types.includes(type));
    return nearest(this.named(ref.name).filter((d) => d.kind === 'trait' && same(d)), ref.file);
  }

  /** Whether this is `build` of the language: a function of the program with this name goes first. */
  builds(ref) {
    return Boolean(ref.of) && ref.kind === 'bare' && this.bare(ref).length === 0;
  }

  /** Parameters of the `stub` for `sent.calls[0]`. */
  stubCall(ref, seen) {
    const calls = ref?.kind === 'index' ? ref.of : undefined;
    if (calls?.kind !== 'member' || calls.name !== 'calls' || !calls.receiver) return undefined;
    return this.resolve(calls.receiver, seen).find((d) => d.value?.kind === 'stub')?.value.params;
  }

  member(ref, seen) {
    const name = methodName(ref.name);
    const call = this.stubCall(ref.receiver, seen);
    if (call) return call.filter((d) => d.name === name);
    const type = ref.receiver && this.typeOf(ref.receiver, seen);
    if (type) return this.membersOf(type, name, type.file ?? ref.file);
    // The type is unknown: all fields and methods with this name match.
    return nearest(this.named(name).filter((d) => d.owner && !d.fullName && !['variant', 'let'].includes(d.kind)), ref.file);
  }

  argument(ref, seen) {
    const { callee } = ref;
    if (!callee) return [];
    if (this.builds(callee)) return this.membersOf(callee.of, ref.name, ref.file).filter((d) => d.kind === 'field');
    const method = methodName(callee.name ?? '');
    if (callee.path && (isNew(callee) || (callee.kind === 'bare' && method === 'new'))) {
      return this.argumentsOfNew({ name: callee.path, path: '' }, ref.name, ref.file, isNew(callee));
    }
    const type = callee.kind === 'member' && [...CREATORS, 'with'].includes(method)
      && callee.receiver && this.typeOf(callee.receiver, seen);
    if (type && method === 'with') return this.membersOf(type, ref.name, type.file ?? ref.file).filter((d) => d.kind === 'field');
    if (type) return this.argumentsOfNew(type, ref.name, type.file ?? ref.file);
    return this.resolve(callee, seen).flatMap((d) => d.params ?? []).filter((d) => d.name === ref.name);
  }

  /**
   * What `User.new` takes: parameters of the closest `def self.new` and fields of the classes below
   * it. `super` in an own `new` takes the fields of this class and what `new` of the parent takes.
   */
  argumentsOfNew(type, name, file, isSuper = false, seen = new Set()) {
    const types = this.constants(type.name, type.path, file).filter((d) => TYPES.has(d.kind) && !seen.has(d));
    return unique(types.flatMap((t) => {
      seen.add(t);
      const inType = (found) => nearest(found.filter((d) => d.owner === t.fullName && !d.fullName), t.file);
      const own = isSuper || t.kind !== 'class' ? [] : inType(this.named('new').filter((d) => d.static));
      if (own.length) return own.flatMap((d) => d.params).filter((d) => d.name === name);
      const fields = [...inType(this.named(name)), ...this.made(t, name)].filter((d) => d.kind === 'field');
      if (fields.length) return fields;
      return t.parents.flatMap((parent) => this.argumentsOfNew({ name: parent, path: t.owner }, name, t.file, false, seen));
    }));
  }

  /** The method that `super` calls. */
  inParents(ref) {
    const types = this.constants(ref.path, '', ref.file).filter((d) => TYPES.has(d.kind));
    const found = types.flatMap((t) => t.parents.flatMap((name) => this.membersOf({ name, path: t.owner }, ref.name, t.file)));
    return unique(found.filter((d) => d.kind !== 'method' || Boolean(d.static) === ref.static));
  }

  /** `audited :theme` creates `theme`: its declaration is the symbol in the call. */
  made(type, name) {
    if (!this.madeByType) {
      // To find a macro we look for members of types: at that moment nothing is made yet.
      this.madeByType = new Map();
      const all = [];
      for (const { refs } of this.files.values()) {
        for (const call of refs.filter((ref) => ref.symbols?.length)) {
          const makes = this.resolve(call).flatMap((d) => d.makes ?? []);
          for (const { prefix, suffix, kind } of makes) {
            const setter = suffix.endsWith('=');
            for (const { name: symbol, start, end } of call.symbols) {
              const full = prefix + symbol + (setter ? suffix.slice(0, -1) : suffix);
              all.push({ name: full, kind, setter, start, end, file: call.file, owner: call.path });
            }
          }
        }
      }
      this.madeByType = index(all, 'owner');
    }
    return (this.madeByType.get(type.fullName) ?? []).filter((d) => d.name === name && d.file === type.file);
  }

  /** Members of the type, or of its parent and mixins if the type has none. */
  membersOf(type, name, file, seen = new Set()) {
    if (type.builtin) return [];
    const types = this.constants(type.name, type.path, file).filter((d) => TYPES.has(d.kind));
    const members = this.named(name).filter((d) => !d.fullName);
    // A built-in type: only what `extend` added is visible.
    if (!types.length) return members.filter((d) => d.owner === type.name);
    const own = unique(types.flatMap((t) => nearest(members.filter((d) => d.owner === t.fullName), t.file)))
      // A field and its setter can come from one symbol, so these are not compared by place.
      .concat(types.flatMap((t) => this.made(t, name)));
    if (own.length) return own;
    return unique(types.filter((t) => !seen.has(t)).flatMap((t) => {
      seen.add(t);
      return t.parents.flatMap((parent) => this.membersOf({ name: parent, path: t.owner }, name, t.file, seen));
    }));
  }

  /** The type of the value `{ name, path, file }`, or `undefined` if the text does not tell it. */
  typeOf(ref, seen) {
    if (ref.literal) return { name: ref.literal, path: '' };
    if (ref.kind === 'self') return ref.path ? { name: ref.path, path: '' } : undefined;
    if (ref.kind === 'const') {
      const [decl] = this.constants(ref.name, ref.path, ref.file);
      if (decl?.kind !== 'constant') return { name: ref.name, path: ref.path, file: ref.file };
    }
    if (ref.kind === 'index') {
      const [table, ...others] = ref.of?.kind === 'const' ? this.resolve(ref.of, seen) : [];
      return table?.element && !others.length ? { ...table.element, file: table.file } : undefined;
    }
    if (ref.kind === 'result') return ref.of?.type && { ...ref.of.type, file: ref.of.file };
    if (isNew(ref)) return { name: ref.path, path: '' };
    if (ref.kind === 'member' && CREATORS.has(methodName(ref.name)) && ref.receiver?.kind === 'const') {
      return this.typeOf(ref.receiver, seen);
    }
    if (this.builds(ref)) return ref.name === 'build' ? { ...ref.of, file: ref.file } : { name: 'Array', path: '' };
    if (ref.kind === 'bare' && methodName(ref.name) === 'new' && ref.path) return { name: ref.path, path: '' };
    const [decl, ...others] = preferred(ref, this.resolve(ref, seen));
    if (!decl || others.length) return undefined;
    if (decl.type) return { ...decl.type, file: decl.file };
    if (!decl.value || seen.has(decl)) return undefined;
    return this.typeOf(decl.value, new Set(seen).add(decl));
  }
}

/** Files can be separate programs with the same names, so we take the file itself first. */
function nearest(decls, file) {
  const own = decls.filter((d) => d.file === file);
  return own.length ? own : decls;
}

/** Inside a class a bare name is the field itself, after a dot the getter or setter goes first. */
function preferred(ref, decls) {
  const pick = (test) => {
    const found = decls.filter(test);
    return found.length ? found : null;
  };
  const field = (d) => d.kind === 'field';
  if (ref.kind === 'bare') return pick(field) ?? pick((d) => !d.setter) ?? decls;
  if (ref.kind === 'member' || ref.kind === 'super') {
    return pick((d) => !field(d) && Boolean(d.setter) === Boolean(ref.write)) ?? pick(field) ?? decls;
  }
  return decls;
}

/** `super` in `def self.new` creates the object. */
function isNew(ref) {
  return ref.kind === 'super' && ref.static && ref.name === 'new';
}

/** `create!` calls `create`: the compiler provides the variant with `!`. */
function methodName(name) {
  return name.replace(/!$/, '');
}

function lastName(ref) {
  if (ref.kind === 'shared_examples') return ref.name;
  return ref.kind === 'const' ? ref.name.split('::').at(-1) : methodName(ref.name);
}

function index(items, key = 'name') {
  const found = new Map();
  for (const item of items) {
    if (!found.has(item[key])) found.set(item[key], []);
    found.get(item[key]).push(item);
  }
  return found;
}

function unique(items) {
  const seen = new Set();
  return items.filter((item) => {
    const key = `${item.file}:${item.start}`;
    return !seen.has(key) && seen.add(key);
  });
}

module.exports = { Project };
