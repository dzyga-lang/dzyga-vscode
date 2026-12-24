// Splits text into tokens by the rules of the dzyga lexer. Skips errors: a file in the editor is
// often unfinished.

const KEYWORDS = new Set(
  ('def class struct enum module mixin macro quote include if elsif else case in then while for do end begin ' +
    'rescue finally raise try return break next self super nil true false').split(' '),
);
const NAME = /[A-Za-z_][A-Za-z0-9_]*/y;
const SUFFIX = /\?(?![.?])|!(?!=)/y;
const NUMBER = /[0-9][A-Za-z0-9_]*(?:\.[0-9][A-Za-z0-9_]*)?/y;
const OPERATOR = /\?\?=|<=>|<<=|>>=|\.\.\.|\?\?|\?\.|::|\.\.|==|!=|<=|>=|<<|>>|&&|\|\||=>|->|[-+*/%&|^]=|[-+*]%|[^\s]/uy;

/**
 * Token: `{ type, text, start, end, space }`, `space`: whether there was a space before it.
 * Types: name, const, keyword, symbol, string, number, op, newline.
 * Code from `#{}` goes right after its string, between `#{` and `}#`.
 */
function tokenize(text) {
  const tokens = [];
  let pos = 0;

  const match = (regexp) => {
    regexp.lastIndex = pos;
    return regexp.exec(text)?.[0];
  };
  const push = (type, start, value = text.slice(start, pos)) => {
    const space = start === 0 || /\s/.test(text[start - 1]);
    tokens.push({ type, text: value, start, end: pos, space });
  };
  const name = () => {
    const word = match(NAME);
    pos += word.length;
    if (!/^[A-Z]/.test(word)) pos += match(SUFFIX)?.length ?? 0;
  };

  // Nested strings are kept in a list, not in recursion: the depth of the text is not limited.
  const open = [];
  const readString = (quote) => {
    while (pos < text.length) {
      if (text.startsWith(quote, pos)) {
        pos += quote.length;
        return;
      }
      if (quote === '"' && text[pos] === '\n') return;
      if (text[pos] === '\\') {
        pos += text[pos + 1] === '\n' ? 1 : 2;
      } else if (text.startsWith('#{', pos)) {
        const start = pos;
        pos += 2;
        push('op', start);
        open.push({ quote, braces: 0 });
        return;
      } else {
        pos++;
      }
    }
  };

  while (pos < text.length) {
    const c = text[pos];
    const start = pos;
    const inside = open.at(-1);
    const prev = tokens.at(-1);
    if (c === '\n') {
      // An interpolation in an ordinary string does not continue on a new line.
      while (open.at(-1)?.quote === '"') {
        open.pop();
        push('op', start, '}#');
      }
      pos++;
      push('newline', start);
    } else if (/\s/.test(c)) {
      pos++;
    } else if (c === '#') {
      while (pos < text.length && text[pos] !== '\n') pos++;
    } else if (c === '"') {
      const quote = text.startsWith('"""', pos) ? '"""' : '"';
      pos += quote.length;
      push('string', start);
      readString(quote);
    } else if (c === '}' && inside?.braces === 0) {
      pos++;
      push('op', start, '}#');
      open.pop();
      readString(inside.quote);
    } else if (/[0-9]/.test(c)) {
      pos += match(NUMBER).length;
      push('number', start);
    } else if (/[A-Za-z_]/.test(c)) {
      name();
      const word = text.slice(start, pos);
      const afterDot = prev?.text === '.' || prev?.text === '?.';
      const afterDef = prev?.type === 'keyword' && prev.text === 'def' && !(word === 'self' && text[pos] === '.');
      if (KEYWORDS.has(word) && !afterDot && !afterDef) push('keyword', start);
      else push(/^[A-Z]/.test(word) ? 'const' : 'name', start);
    } else if (c === ':' && /[A-Za-z_]/.test(text[pos + 1] ?? '') && !gluedToValue(prev, pos)) {
      pos++;
      name();
      push('symbol', start);
    } else {
      pos += match(OPERATOR).length;
      push('op', start);
      if (inside && c === '{') inside.braces++;
      if (inside && c === '}') inside.braces--;
    }
  }
  return tokens;
}

function gluedToValue(prev, pos) {
  if (prev?.end !== pos) return false;
  return prev.type === 'op' ? [')', ']', '}#'].includes(prev.text) : prev.type !== 'newline';
}

module.exports = { tokenize };
