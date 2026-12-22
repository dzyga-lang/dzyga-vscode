// Связывает имена из всех файлов: где имя объявлено и где его используют.
// Типов компилятор пока не проверяет, поэтому тип слева от точки угадываем по объявлению.

const { analyze, TYPES } = require('./names');

const CREATORS = new Set(['new', 'spawn']);

class Project {
  files = new Map();
  /** Объявления по имени. Собираем заново, если файлы изменились. */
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

  /** Объявления для имени под курсором. */
  definitions(file, offset) {
    const { decl, refs } = this.at(file, offset);
    if (decl) return [decl];
    return unique(refs.flatMap((ref) => preferred(ref, this.resolve(ref))));
  }

  /** Все места, где используют то же имя. */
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

  /** Классы, функции и другие объявления, кроме переменных. */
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

  /** Поле и его геттер с сеттером, а также части одного модуля: для поиска это одно имя. */
  together(decl) {
    if (decl.kind === 'module') return this.named(decl.name).filter((d) => d.kind === 'module' && d.fullName === decl.fullName);
    if (!decl.owner || decl.fullName) return [decl];
    return this.named(decl.name).filter((d) => d.owner === decl.owner && d.file === decl.file && !d.fullName);
  }

  resolve(ref, seen = new Set()) {
    // `x = x.next`: чтобы узнать тип `x`, снова нужен `x`.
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

  /** Тип или константа по имени, как его видно из `path`. */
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
    // Тип неизвестен: подходят все поля и методы с таким именем.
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

  /** Члены типа, а если их там нет, то родителя и миксинов. */
  membersOf(type, name, file, seen = new Set()) {
    const types = this.constants(type.name, type.path, file).filter((d) => TYPES.has(d.kind));
    const members = this.named(name).filter((d) => !d.fullName);
    // Встроенный тип: у него видно только то, что добавил `extend`.
    if (!types.length) return members.filter((d) => d.owner === type.name);
    const own = unique(types.flatMap((t) => nearest(members.filter((d) => d.owner === t.fullName), t.file)));
    if (own.length) return own;
    return unique(types.filter((t) => !seen.has(t)).flatMap((t) => {
      seen.add(t);
      return t.parents.flatMap((parent) => this.membersOf({ name: parent, path: t.owner }, name, t.file, seen));
    }));
  }

  /** Тип значения `{ name, path, file }` или `undefined`, если по тексту его не узнать. */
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

/** Файлы бывают отдельными программами с одинаковыми именами, поэтому сначала берём свой файл. */
function nearest(decls, file) {
  const own = decls.filter((d) => d.file === file);
  return own.length ? own : decls;
}

/** Внутри класса голое имя это само поле, а через точку сначала геттер или сеттер. */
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

/** `create!` вызывает `create`: вариант с `!` даёт компилятор. */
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
