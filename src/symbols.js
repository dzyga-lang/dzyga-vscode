// Ищет объявления по тексту: до LSP этого хватает для Outline и перехода к символу.
// Модуль vscode здесь не нужен, поэтому функцию проверяют обычные тесты Node.

const MODIFIERS = '(?:(?:private|internal|abstract|writable|lazy|secret|key|main|single)\\s+)*';
const TYPE = new RegExp(
  `^${MODIFIERS}(class|struct|enum|module|mixin|actor|error|config|supervisor|extend|patch)\\s+([A-Z]\\w*(?:::[A-Z]\\w*)*)`,
);
const METHOD = new RegExp(
  `^${MODIFIERS}(def|macro|decorator)\\s+((?:self\\.)?(?:[A-Za-z_]\\w*(?:=(?=\\()|\\?|!)?|\\[\\]=?|<=>|==|<<|[-+*/%]))`,
);
const FIELD = new RegExp(`^${MODIFIERS}([a-z_]\\w*)\\s+:\\s+(.+?)(?:\\s+=\\s.*)?$`);
const CONSTANT = /^([A-Z][A-Z0-9_]*)\s+=(?!=)/;
const VARIANT = /^([a-z_]\w*)(?:\(.*\))?$/;

/** Возвращает дерево `{ name, kind, detail, line, column, endLine, children }`, строки с нуля. */
function findSymbols(text) {
  const root = { kind: 'file', indent: -1, children: [] };
  const open = [root];
  const lines = text.split(/\r?\n/);
  let inString = false;

  lines.forEach((line, number) => {
    const startsInString = inString;
    const code = withoutComment(line, inString);
    if ((code.match(/"""/g) ?? []).length % 2 === 1) inString = !inString;
    if (startsInString) return;

    const body = code.trim();
    if (!body) return;
    const indent = line.length - line.trimStart().length;

    // Объявление закончилось, если отступ вернулся к его началу.
    while (open.length > 1 && indent <= open.at(-1).indent) {
      const symbol = open.pop();
      if (indent === symbol.indent && /^(rescue|finally)\b/.test(body)) {
        open.push(symbol);
        break;
      }
      const closed = indent === symbol.indent && /^end\b/.test(body);
      symbol.endLine = closed ? number : Math.max(symbol.line, number - 1);
      if (closed) break;
    }

    const parent = open.at(-1);
    const found = declaration(body, parent);
    if (!found) return;
    const symbol = {
      ...found,
      indent,
      line: number,
      column: line.indexOf(found.name, indent),
      endLine: number,
      children: [],
    };
    parent.children.push(symbol);
    const oneLine = /^abstract\b/.test(body) || /\bend$/.test(body);
    if (found.opens && !oneLine) open.push(symbol);
  });

  while (open.length > 1) open.pop().endLine = lines.length - 1;
  return root.children;
}

function declaration(body, parent) {
  let match = TYPE.exec(body);
  if (match) return { name: match[2], kind: match[1], detail: match[1], opens: true };
  match = METHOD.exec(body);
  if (match) {
    const inType = parent.kind !== 'file' && parent.kind !== 'module';
    const kind = match[1] === 'def' ? (inType ? 'method' : 'function') : match[1];
    return { name: match[2], kind, detail: '', opens: true };
  }
  match = CONSTANT.exec(body);
  if (match) return { name: match[1], kind: 'constant', detail: '' };
  // Внутри функций `x : Int = 1` это локальная переменная, её не показываем.
  if (['file', 'module', 'def', 'method', 'function', 'macro', 'decorator'].includes(parent.kind)) return null;
  if (parent.kind === 'enum') {
    match = VARIANT.exec(body);
    return match && { name: match[1], kind: 'variant', detail: '' };
  }
  match = FIELD.exec(body);
  return match && { name: match[1], kind: 'field', detail: match[2] };
}

/** Убирает комментарий, но не `#` внутри строки. */
function withoutComment(line, inString) {
  let quote = inString ? '"""' : '';
  for (let i = 0; i < line.length; i++) {
    if (quote && line[i] === '\\') {
      i++;
    } else if (quote ? line.startsWith(quote, i) : line[i] === '"') {
      if (quote) {
        i += quote.length - 1;
        quote = '';
      } else {
        quote = line.startsWith('"""', i) ? '"""' : '"';
        i += quote.length - 1;
      }
    } else if (!quote && line[i] === '#') {
      return line.slice(0, i);
    }
  }
  return line;
}

module.exports = { findSymbols };
