const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { before, test } = require('node:test');
const { loadGrammar, tokenize } = require('./tokenize');

const compiler = path.join(__dirname, '../../dzyga');
const skip = fs.existsSync(compiler) ? false : 'there is no dzyga repository nearby';

let grammar;
before(async () => {
  grammar = await loadGrammar();
});

/** Checks parts of a line in order: `[text, start of the most specific scope]`. */
function check(source, ...expected) {
  const tokens = tokenize(grammar, source);
  let from = 0;
  for (const [text, scope] of expected) {
    const index = tokens.findIndex((t, i) => i >= from && t.text.trim() === text.trim() && t.scopes.at(-1).startsWith(scope));
    const seen = tokens.map((t) => `${JSON.stringify(t.text)} ${t.scopes.at(-1)}`).join('\n');
    assert.notEqual(index, -1, `\`${source}\` has no \`${text}\` as ${scope}:\n${seen}`);
    from = index + 1;
  }
}

const invalid = (source) =>
  tokenize(grammar, source)
    .filter((t) => t.scopes.some((s) => s.startsWith('invalid')))
    .map((t) => t.text);

test('names', () => {
  assert.deepEqual(invalid('τιμή = 2'), ['τιμή']);
  assert.deepEqual(invalid('puts "γειά" # έξοδος'), []);
  check('create!(name)', ['create!', 'entity.name.function']);
  check('x.blank?()', ['blank?', 'entity.name.function']);
  check('a!=b', ['a', 'variable'], ['!=', 'keyword.operator.comparison'], ['b', 'variable']);
  check('x?.y', ['x', 'variable'], ['?.', 'punctuation.accessor'], ['y', 'variable.other.property']);
  check('a??b', ['a', 'variable'], ['??', 'keyword.operator.nil'], ['b', 'variable']);
  check('x : Int?', ['Int', 'entity.name.type'], ['?', 'keyword.operator.nil']);
});

test('keywords only in their place', () => {
  check('Repo.for(id)', ['for', 'entity.name.function']);
  check('items.lazy', ['lazy', 'variable.other.property']);
  check('def self.guest : User', ['self', 'variable.language'], ['guest', 'entity.name.function']);
  check('def test(value : Int)', ['test', 'entity.name.function'], ['value', 'variable']);
  check('def +(other : Point) : Point', ['+', 'entity.name.function']);
  check('def email=(value : String)', ['email=', 'entity.name.function']);
  check('def password?(value : String) : Bool', ['password?', 'entity.name.function']);
  check('error NoConnection', ['error', 'storage.type'], ['NoConnection', 'entity.name.type']);
  check('  error', ['error', 'variable']);
  check('main actor Ui', ['main', 'storage.modifier'], ['actor', 'storage.type'], ['Ui', 'entity.name.type']);
  check('key = 1', ['key', 'variable']);
  check('  key id : Int', ['key', 'storage.modifier'], ['id', 'variable']);
  check('test = 1', ['test', 'variable']);
  check('test "name" do', ['test', 'support.function'], ['do', 'keyword.control']);
  check('ensures result == old(balance)', ['ensures', 'keyword.other'], ['result', 'variable.language'], ['old', 'keyword.other']);
  check('result = try call.run', ['result', 'variable.other'], ['try', 'keyword.control']);
  check('def f(x : Int) : Int raises NotFound', ['raises', 'keyword.other'], ['NotFound', 'entity.name.type']);
  check('for n in 1..2', ['for', 'keyword.control'], ['in', 'keyword.control'], ['1', 'constant.numeric.integer']);
});

test('numbers', () => {
  check('1_000', ['1_000', 'constant.numeric.integer']);
  check('0xFF', ['0xFF', 'constant.numeric.hex']);
  check('0b1010_0001', ['0b1010_0001', 'constant.numeric.binary']);
  check('0o17', ['0o17', 'constant.numeric.octal']);
  check('1.5e-3', ['1.5e-3', 'constant.numeric.float']);
  check('1e5', ['1e5', 'constant.numeric.float']);
  check('1..5', ['1', 'constant.numeric.integer'], ['..', 'keyword.operator.range'], ['5', 'constant.numeric.integer']);
  check('1.minutes', ['1', 'constant.numeric.integer'], ['minutes', 'variable.other.property']);
  for (const bad of ['1__0', '1_', '0x_F', '12abc', '0x', '0b12', '0b', '0o8', '0B1']) assert.deepEqual(invalid(bad), [bad]);
});

test('symbols', () => {
  check('foo :x', ['foo', 'variable'], [':x', 'constant.other.symbol']);
  check('foo : Int', [':', 'punctuation'], ['Int', 'entity.name.type']);
  check('foo: 1', ['foo', 'variable.parameter'], [':', 'punctuation']);
  check('User.new(name:, email:)', ['name', 'variable.parameter'], ['email', 'variable.parameter']);
  check('Shop::Item', ['Shop', 'entity.name.type'], ['::', 'punctuation.accessor'], ['Item', 'entity.name.type']);
  check('users.map(&:name)', ['&', 'keyword.operator'], [':name', 'constant.other.symbol']);
});

test('strings', () => {
  check('sql"id = 1"', ['sql', 'entity.name.function.macro'], ['id = 1', 'string.quoted.double']);
  check('puts "x"', ['puts', 'support.function.builtin'], ['x', 'string.quoted.double']);
  check('"\\n\\#"', ['\\n', 'constant.character.escape'], ['\\#', 'constant.character.escape']);
  assert.deepEqual(invalid('"\\q"'), ['\\q']);
  assert.deepEqual(invalid("'x'"), ["'", "'"]);
  check('"not closed\nputs 1', ['puts', 'support.function.builtin']);
  check('"not closed #{x\nputs 1', ['puts', 'support.function.builtin']);
  check('"not closed #{f { x\nputs 1', ['puts', 'support.function.builtin']);
});

test('interpolation', () => {
  check('"a#{f("}")}b"', ['a', 'string'], ['f', 'entity.name.function'], ['}', 'string'], ['}', 'punctuation.section'], ['b', 'string']);
  check('"#{items.map { |n| n }}b" + c', ['map', 'entity.name.function'], ['n', 'variable.parameter'], ['b', 'string'], ['c', 'variable']);
  check('"""\n  "a" #{f(\n    1)} b\n"""\nputs 1', ['"a" ', 'string.quoted.triple'] , ['1', 'constant.numeric'], [' b', 'string.quoted.triple'], ['puts', 'support.function.builtin']);
});

test('operators', () => {
  assert.deepEqual(invalid('a ||= 1'), ['||=']);
  assert.deepEqual(invalid('a ** 1'), ['**']);
  assert.deepEqual(invalid('a = 1;'), [';']);
  check('a ??= 1', ['??=', 'keyword.operator.assignment']);
  check('mode |= READ | ~WRITE', ['|=', 'keyword.operator.assignment'], ['READ', 'constant.other'], ['|', 'keyword.operator'], ['~', 'keyword.operator']);
  check('a ^ b >> 1', ['^', 'keyword.operator'], ['b', 'variable.other'], ['>>', 'keyword.operator'], ['1', 'constant.numeric']);
  check('in 1 | 2 then "few"', ['|', 'keyword.operator'], ['2', 'constant.numeric'], ['then', 'keyword.control']);
  check('items.each do |a, b| a | b', ['|', 'punctuation.definition.parameters'], ['a', 'variable.parameter'],
    ['|', 'punctuation.definition.parameters'], ['a', 'variable.other'], ['|', 'keyword.operator']);
  check('items.map {|n| n }', ['|', 'punctuation.definition.parameters'], ['n', 'variable.parameter']);
  check('a +% b', ['+%', 'keyword.operator']);
  check('->(x : Int) { x }', ['->', 'keyword.operator.arrow']);
  check('  @retry(times: 3)', ['retry', 'entity.name.function.decorator'], ['times', 'variable.parameter']);
});

test('examples have no invalid tokens', { skip }, () => {
  const dir = path.join(compiler, 'examples');
  for (const name of fs.readdirSync(dir).filter((f) => f.endsWith('.dzg'))) {
    assert.deepEqual(invalid(fs.readFileSync(path.join(dir, name), 'utf8')), [], name);
  }
});

test('all keywords and operators of the lexer are known', { skip }, () => {
  const source = fs.readFileSync(path.join(compiler, 'crates/dzyga-syntax/src/token.rs'), 'utf8');
  const words = (name) => {
    const block = source.match(new RegExp(`^    ${name} \\{([^]*?)^    \\}`, 'm'))[1];
    return [...block.matchAll(/= "(.+)"/g)].map((m) => m[1]);
  };
  const keywords = words('Keyword');
  const operators = words('Op');
  assert.ok(keywords.length > 30 && operators.length > 30);
  for (const word of keywords) {
    check(word, [word, '']);
    const [token] = tokenize(grammar, word);
    assert.match(token.scopes.at(-1), /^(keyword|storage|variable\.language|constant\.language)/, word);
  }
  // Brackets are coloured by VS Code itself.
  for (const op of operators.filter((o) => !/^[(){}[\]]$/.test(o))) {
    const token = tokenize(grammar, `a ${op} b`).find((t) => t.text.trim() === op);
    assert.match(token?.scopes.at(-1) ?? '', /^(keyword|punctuation)/, op);
  }
});
