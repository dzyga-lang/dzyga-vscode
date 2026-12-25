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

const testWord = 'support.function.test';

/** The first token with this text must be an ordinary name, not a word of the language. */
function ordinary(source, word) {
  const token = tokenize(grammar, source).find((t) => t.text.trim() === word);
  assert.match(token?.scopes.at(-1) ?? '', /^(variable|entity\.name\.function)/, `\`${word}\` in \`${source}\``);
}

test('contracts', () => {
  const word = 'keyword.other.contract';
  check('    requires sum > 0', ['requires', word], ['sum', 'variable.other'], ['0', 'constant.numeric']);
  check('  invariant balance >= 0', ['invariant', word], ['balance', 'variable.other']);
  check('    ensures  balance == old(balance) - sum', ['ensures', word], ['old', word], ['balance', 'variable.other']);
  check('ensures items.all? { |i| i <= old(limit) }', ['i', 'variable.parameter'], ['old', word], ['limit', 'variable.other']);
  // The condition continues after an operator and ends with its line.
  check('ensures n > 0 &&\n  result > old(n)\nresult = old(1)', ['result', 'variable.language'], ['old', word],
    ['result', 'variable.other'], ['old', 'entity.name.function']);
  check('ensures n > 0 # a &&\nresult', [' a &&', 'comment'], ['result', 'variable.other']);
  for (const name of ['requires', 'ensures', 'invariant']) {
    ordinary(`${name} = 1`, name);
    ordinary(`${name}(1)`, name);
    ordinary(`${name}.size`, name);
    ordinary(`x.${name}`, name);
    ordinary(`def ${name}(x : Int)`, name);
  }
  for (const name of ['old', 'result']) {
    ordinary(`requires ${name}(1)`, name);
    ordinary(`ensures x.${name}`, name);
  }
});

test('settings', () => {
  const word = 'keyword.other.dzyga';
  const env = 'support.function.builtin';
  check('config App, prefix: "APP_"\n  url : String = env("URL", default: :info)\nend', ['config', 'storage.type'],
    ['App', 'entity.name.type'], ['prefix', 'variable.parameter'], ['env', env], ['default', 'variable.parameter'],
    [':info', 'constant.other.symbol'], ['end', 'keyword.control']);
  check('module Shop\n  config App\n    secret key : String? =\n      env "KEY"\n    on :test, :staging\n      size = 1\n    end\n    x : Int = env("X")\n  end\nend',
    ['config', 'storage.type'], ['secret', 'storage.modifier'], ['key', 'variable'], ['env', env], ['on', word],
    [':test', 'constant.other.symbol'], ['end', 'keyword.control'], ['env', env], ['end', 'keyword.control'], ['end', 'keyword.control']);
  check('mixin Db\n  secret password : String = env("PASSWORD")\nend', ['mixin', 'storage.type'], ['Db', 'entity.name.type'],
    ['secret', 'storage.modifier'], ['env', env]);
  check('environments :development, :test', ['environments', word], [':development', 'constant.other.symbol']);
  // In other places these are ordinary names, also after a `config`.
  for (const before of ['', 'config App\n  size : Int = 1\nend\n', 'mixin Db\n  size : Int = 1\nend\n', 'config App\ndef f\nend\n']) {
    ordinary(`${before}x = env("HOME")`, 'env');
    ordinary(`${before}x : String = env("HOME")`, 'env');
    ordinary(`${before}on :test`, 'on');
  }
  ordinary('class A\n  x : String = env("A")\nend', 'env');
  ordinary('mixin A\n  def f\n    env("A")\n  end\nend', 'env');
  ordinary('env = 1', 'env');
  ordinary('on(:test)', 'on');
  ordinary('config = 5', 'config');
  ordinary('config App.size', 'config');
  ordinary('secret = 5', 'secret');
  ordinary('secret(5)', 'secret');
  ordinary('environments = 5', 'environments');
  ordinary('environments(:test)', 'environments');
  check('puts Dzyga.env, ENV["CITY"]', ['Dzyga', 'entity.name.type'], ['env', 'variable.other.property'], ['ENV', 'constant.other']);
});

test('actors, shared tables and parallel_map', () => {
  check('shared Hits : Table(String, Int)', ['shared', 'storage.type'], ['Hits', 'entity.name.type'], ['Table', 'entity.name.type']);
  ordinary('shared = 1', 'shared');
  ordinary('shared Hits', 'shared');
  ordinary('x.shared', 'shared');
  for (const word of ['single', 'main']) {
    check(`  ${word} actor Metrics`, [word, 'storage.modifier'], ['actor', 'storage.type'], ['Metrics', 'entity.name.type']);
    ordinary(`${word} = 1`, word);
    ordinary(`${word}(1)`, word);
    ordinary(`${word} error`, word);
  }
  check('  def on_start', ['def', 'storage.type'], ['on_start', 'entity.name.function']);
  check('rescue e : ActorDown', ['rescue', 'keyword.control'], ['ActorDown', 'entity.name.type']);
  check('def f : Int raises ActorDown', ['raises', 'keyword.other'], ['ActorDown', 'entity.name.type']);
  check('urls.parallel_map(limit: 10) { |url| url }', ['parallel_map', 'entity.name.function.member'],
    ['limit', 'variable.parameter'], ['url', 'variable.parameter.block']);
  check('urls.parallel_map(limit: 10, &:size)', ['parallel_map', 'entity.name.function.member'], [':size', 'constant.other.symbol']);
});

test('own new', () => {
  check('  def self.new(name : String) : User', ['def', 'storage.type'], ['self', 'variable.language'], ['new', 'entity.name.function']);
  check('    user = super(name: name.strip)', ['super', 'variable.language'], ['name', 'variable.parameter'], ['name', 'variable.other']);
  check('    new("Guest", password: "")', ['new', 'entity.name.function'], ['password', 'variable.parameter']);
});

test('debugger', () => {
  check('debugger', ['debugger', 'support.function.builtin']);
  check('  debugger if price > 100', ['debugger', 'support.function.builtin'], ['if', 'keyword.control']);
  ordinary('tool.debugger', 'debugger');
  ordinary('def debugger : Int', 'debugger');
  ordinary('debugger_port = 1', 'debugger_port');
});

test('before, after and around', () => {
  for (const word of ['before', 'after']) {
    check(`  ${word} do`, [word, testWord], ['do', 'keyword.control']);
    check(`  ${word} tag: :db do`, [word, testWord], ['tag', 'variable.parameter'], [':db', 'constant.other.symbol']);
    ordinary(`${word} = undone`, word);
    ordinary(`${word}(text, "- ")`, word);
    ordinary(`range.${word} do`, word);
    ordinary(`def ${word}(text : String) : String?`, word);
  }
  check('  after 5.seconds do', ['after', 'keyword.other.actor']);
  check('  every 1.minutes do', ['every', 'keyword.other.actor']);
  // A decorator and a group write `around` the same way.
  check('  around do |call|', ['around', 'keyword.other.dzyga'], ['call', 'variable.parameter']);
  check('  around tag: :db do |example|', ['around', 'keyword.other.dzyga'], ['example', 'variable.parameter']);
  ordinary('around = 1', 'around');
  ordinary('around(1)', 'around');
});

test('test_setup and before_worker', () => {
  check('test_setup do', ['test_setup', testWord], ['do', 'keyword.control']);
  check('  before_worker do |number|', ['before_worker', testWord], ['number', 'variable.parameter']);
  for (const word of ['test_setup', 'before_worker']) {
    ordinary(`${word} = 1`, word);
    ordinary(`${word}(1)`, word);
    ordinary(`x.${word} do`, word);
  }
});

test('let', () => {
  check('  let acc = Account.new', ['let', testWord], ['acc', 'variable.other'], ['=', 'keyword.operator.assignment']);
  check('  let items : Array(Int) = []', ['let', testWord], ['items', 'variable.other'], ['Array', 'entity.name.type']);
  ordinary('let = 5', 'let');
  ordinary('let(5)', 'let');
  ordinary('let + acc', 'let');
  ordinary('puts let', 'let');
  ordinary('x.let', 'let');
});

test('shared_examples and it_behaves_like', () => {
  check('shared_examples "empty list" do', ['shared_examples', testWord], ['empty list', 'string.quoted.double']);
  check('  it_behaves_like "empty list"', ['it_behaves_like', testWord], ['empty list', 'string.quoted.double']);
  for (const word of ['shared_examples', 'it_behaves_like']) {
    ordinary(`${word} = "a"`, word);
    ordinary(`${word}("a")`, word);
    ordinary(`x.${word}`, word);
  }
});

test('matcher and should', () => {
  check('matcher have_balance(amount : Int)', ['matcher', testWord], ['have_balance', 'entity.name.function']);
  check('matcher be_empty', ['matcher', testWord], ['be_empty', 'variable']);
  check('  should have_balance(50)', ['should', testWord], ['have_balance', 'entity.name.function']);
  check('  should be_empty', ['should', testWord], ['be_empty', 'variable']);
  for (const word of ['matcher', 'should']) {
    ordinary(`${word} = 5`, word);
    ordinary(`${word}(5)`, word);
    ordinary(`${word} if ready`, word);
    ordinary(`def ${word}(x : Int) : Int`, word);
    ordinary(`x.${word}`, word);
  }
});

test('factories', () => {
  check('factory User do', ['factory', testWord], ['User', 'entity.name.type']);
  check('factory Shop::Item do', ['factory', testWord], ['Shop', 'entity.name.type']);
  ordinary('factory(5)', 'factory');
  ordinary('factory = 5', 'factory');
  ordinary('def factory(x : Int) : Int', 'factory');

  check('  trait :admin do', ['trait', testWord], [':admin', 'constant.other.symbol']);
  ordinary('  trait = 1', 'trait');
  ordinary('  trait : Symbol', 'trait');
  ordinary('x.trait', 'trait');

  check('  email = sequence { |n| "user#{n}" }', ['sequence', testWord], ['n', 'variable.parameter']);
  check('  email = sequence do |n|', ['sequence', testWord], ['n', 'variable.parameter']);
  ordinary('options = [try sequence]', 'sequence');
  ordinary('x = sequence', 'sequence');
  ordinary('sequence(items : Array(Pattern))', 'sequence');
  ordinary('def sequence : Pattern raises PatternError', 'sequence');
  ordinary('Pattern.sequence(items)', 'sequence');

  check('assert build(User).name == "Anya"', ['assert', testWord], ['build', testWord], ['User', 'entity.name.type']);
  check('admin = build(User, :admin, name: "Oleg")', ['build', testWord], [':admin', 'constant.other.symbol']);
  check('item = build(Shop::Item)', ['build', testWord], ['Shop', 'entity.name.type']);
  check('users = build_list(User, 3)', ['build_list', testWord], ['3', 'constant.numeric']);
  ordinary('cycle = build', 'build');
  ordinary('build(size, size) { |i, j| i }', 'build');
  ordinary('build(SIZE, 1)', 'build');
  ordinary('build(Point.new(1), 2)', 'build');
  ordinary('Matrix.build(4, 4)', 'build');
  ordinary('Maker.build(User)', 'build');
});

test('assert_raises', () => {
  check('e = assert_raises(NotFound) { try find(8) }', ['assert_raises', testWord], ['NotFound', 'entity.name.type']);
  check('assert assert_raises(NotFound) { try find(8) }.id == 8', ['assert', testWord], ['assert_raises', testWord]);
  ordinary('assert_raises = 1', 'assert_raises');
  ordinary('x.assert_raises(NotFound)', 'assert_raises');
  ordinary('def assert_raises(x : Int)', 'assert_raises');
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
