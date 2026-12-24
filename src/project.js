// Links names from all files: where a name is declared and where it is used.
// The compiler does not check types yet, so we guess the type left of the dot from the declaration.

const { analyze, TYPES } = require('./names');

const CREATORS = new Set(['new', 'spawn']);

class Project {
  files = new Map();
  /** Declarations by name. Collected again if the files have changed. */
  byName = null;

  set(file, text) {
    const found = analyze(text);
    for (const item of [...found.decls, ...found.refs]) item.file = file;
    this.files.set(file, found);
    this.byName = null;
  }

  delete(file) {
    if (this.files.delete(file)) this.byName = null;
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
    if (!this.byName) {
      this.byName = new Map();
      for (const { decls } of this.files.values()) {
        for (const decl of decls) {
          if (!this.byName.has(decl.name)) this.byName.set(decl.name, []);
          this.byName.get(decl.name).push(decl);
        }
      }
    }
    return this.byName.get(name) ?? [];
  }

  /** A field with its getter and setter, and parts of one module: for the search it is one name. */
  together(decl) {
    if (decl.kind === 'module') return this.named(decl.name).filter((d) => d.kind === 'module' && d.fullName === decl.fullName);
    if (!decl.owner || decl.fullName) return [decl];
    return this.named(decl.name).filter((d) => d.owner === decl.owner && d.file === decl.file && !d.fullName);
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
        return this.bare(ref);
      case 'member':
        return this.member(ref, seen);
      case 'named':
        return this.argument(ref, seen);
      case 'symbol':
        return nearest(this.named(ref.name).filter((d) => d.kind === 'variant'), ref.file);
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

  bare(ref) {
    const name = methodName(ref.name);
    for (let outer = ref.path; outer; outer = outer.split('::').slice(0, -1).join('::')) {
      const found = this.membersOf({ name: outer, path: '' }, name, ref.file);
      if (found.length) return found;
    }
    return nearest(this.named(name).filter((d) => d.owner === '' && !d.fullName), ref.file);
  }

  member(ref, seen) {
    const name = methodName(ref.name);
    const type = ref.receiver && this.typeOf(ref.receiver, seen);
    if (type) return this.membersOf(type, name, type.file ?? ref.file);
    // The type is unknown: all fields and methods with this name match.
    return nearest(this.named(name).filter((d) => d.owner && !d.fullName && d.kind !== 'variant'), ref.file);
  }

  argument(ref, seen) {
    const { callee } = ref;
    if (!callee) return [];
    const name = callee.kind === 'bare' && callee.name === 'new' ? { name: callee.path, path: '' } : null;
    const created = name ?? (callee.kind === 'member' && [...CREATORS, 'with'].includes(callee.name)
      && callee.receiver && this.typeOf(callee.receiver, seen));
    if (created) return this.membersOf(created, ref.name, created.file ?? ref.file).filter((d) => d.kind === 'field');
    return this.resolve(callee, seen).flatMap((d) => d.params ?? []).filter((d) => d.name === ref.name);
  }

  /** Members of the type, or of its parent and mixins if the type has none. */
  membersOf(type, name, file, seen = new Set()) {
    const types = this.constants(type.name, type.path, file).filter((d) => TYPES.has(d.kind));
    const members = this.named(name).filter((d) => !d.fullName);
    // A built-in type: only what `extend` added is visible.
    if (!types.length) return members.filter((d) => d.owner === type.name);
    const own = unique(types.flatMap((t) => nearest(members.filter((d) => d.owner === t.fullName), t.file)));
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
    if (ref.kind === 'member' && CREATORS.has(ref.name) && ref.receiver?.kind === 'const') {
      return this.typeOf(ref.receiver, seen);
    }
    if (ref.kind === 'bare' && ref.name === 'new' && ref.path) return { name: ref.path, path: '' };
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
  if (ref.kind === 'member') {
    return pick((d) => !field(d) && Boolean(d.setter) === Boolean(ref.write)) ?? pick(field) ?? decls;
  }
  return decls;
}

/** `create!` calls `create`: the compiler provides the variant with `!`. */
function methodName(name) {
  return name.replace(/!$/, '');
}

function lastName(ref) {
  return ref.kind === 'const' ? ref.name.split('::').at(-1) : methodName(ref.name);
}

function unique(items) {
  const seen = new Set();
  return items.filter((item) => {
    const key = `${item.file}:${item.start}`;
    return !seen.has(key) && seen.add(key);
  });
}

module.exports = { Project };
