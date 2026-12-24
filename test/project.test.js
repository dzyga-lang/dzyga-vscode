const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { Project } = require('../src/project');

const examples = path.join(__dirname, '../../dzyga/examples');
const skip = fs.existsSync(examples) ? false : 'there is no dzyga repository nearby';

/** Programs where `‹` stands before the name under the cursor. */
function open(sources) {
  const project = new Project();
  const texts = {};
  let cursor;
  for (const [file, source] of Object.entries(typeof sources === 'string' ? { 'a.dzg': sources } : sources)) {
    const offset = source.indexOf('‹');
    if (offset >= 0) cursor = [file, offset];
    texts[file] = source.replace('‹', '');
    project.set(file, texts[file]);
  }
  const show = (items) =>
    items
      .map(({ file, start }) => {
        const before = texts[file].slice(0, start).split('\n');
        return `${file === 'a.dzg' ? '' : `${file}:`}${before.length}:${before.at(-1).length + 1}`;
      })
      .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
      .join(' ');
  return {
    definition: show(project.definitions(...cursor)),
    references: show(project.references(...cursor, true)),
  };
}

test('variable', () => {
  const { definition, references } = open('total = 0\nitems.each { |n| ‹total += n }\nputs "#{total}" # total');
  assert.equal(definition, '1:1');
  assert.equal(references, '1:1 2:18 3:9');
});

test('def does not see variables of the file', () => {
  assert.equal(open('x = 1\ndef f(x : Int) : Int\n  x + 1\nend\nputs ‹x').references, '1:1 5:6');
  assert.equal(open('x = 1\ndef f(x : Int) : Int\n  ‹x + 1\nend\nputs x').references, '2:7 3:3');
});

test('variable of a body is not visible after end', () => {
  const source = 'if a\n  v = 1\n  puts v\nelse\n  v = 2\n  puts ‹v\nend\nv = 3\nputs v';
  assert.equal(open(source).references, '5:3 6:8');
});

test('trailing if and one-line if do not break scopes', () => {
  const source = 'def f(n : Int) : Int\n  return 1 if n > 1\n  m = if n > 0 then 1 else 2 end\n  ‹m\nend\nm = 5';
  assert.equal(open(source).references, '3:3 4:3');
});

test('params of blocks and lambdas', () => {
  assert.equal(open('a = ->(x : Int) { x * 2 }\nb = ->(x) do\n  ‹x\nend').references, '2:8 3:3');
  assert.equal(open('a.each do |x|\n  puts x\nend\nb.each { |x| ‹x }').references, '4:11 4:14');
});

test('names in branches, for and rescue', () => {
  assert.equal(open('def f(s : S)\n  in :error, m then puts m\n  in :ok, m then ‹m\nend').references, '3:11 3:18');
  assert.equal(open('n = 1\nfor n in 1..2\n  puts ‹n\nend\nputs n').references, '2:5 3:8');
  assert.equal(open('begin\n  f\nrescue e : Error\n  puts ‹e.text\nend').definition, '3:8');
});

test('several variables at once', () => {
  assert.equal(open('count, sum = stats(1)\nputs ‹sum').definition, '1:8');
});

test('variables with a star', () => {
  assert.equal(open('first, *rest = [1, 2]\nputs ‹rest').references, '1:9 2:6');
  assert.equal(open('*init, last = [1, 2]\nputs ‹init, last').references, '1:2 2:6');
  assert.equal(open('*init, last = [1, 2]\nputs init, ‹last').references, '1:8 2:12');
  assert.equal(open('def f(a : Int, *parts : Int)\n  puts ‹parts\nend').definition, '1:17');
});

test('data of a variant', () => {
  const source = 'enum Payment\n  paid(sum : Int)\n  failed(sum : Int)\nend\n';
  assert.equal(open(`${source}Payment.paid(‹sum: 5)`).definition, '2:8');
  assert.equal(open(`${source}puts ‹sum`).definition, '');
});

test('compound assignment changes the same variable', () => {
  for (const op of ['<<=', '>>=', '&=', '|=', '^=']) {
    assert.equal(open(`a = 1\na ${op} 2\nputs ‹a`).references, '1:1 2:1 3:6', op);
  }
});

test('class in another file', () => {
  const files = {
    'user.dzg': 'class User\n  name : String\nend',
    'a.dzg': 'user = ‹User.new(name: "Anya")\ndef f(u : User) : User?\n  u\nend',
  };
  assert.equal(open(files).definition, 'user.dzg:1:7');
  assert.equal(open(files).references, '1:8 2:11 2:19 user.dzg:1:7');
});

test('same class in separate programs', () => {
  const files = { 'a.dzg': 'class User\nend\n‹User.new', 'b.dzg': 'class User\nend\nUser.new' };
  assert.equal(open(files).references, '1:7 3:1');
});

test('names in modules', () => {
  const source = 'module Shop\n  RATE = 2\n  class Item\n    def f : Int\n      RATE\n    end\n  end\nend\nclass Item\nend\nputs Shop::RATE\nShop::‹Item.new';
  assert.equal(open(source).references, '3:9 12:7');
  assert.equal(open(source.replace('‹', '').replace('Shop::RATE', 'Shop::‹RATE')).references, '2:3 5:7 11:12');
});

test('field, getter and setter', () => {
  const source = [
    'class User',
    '  email : String',
    '  def email : String',
    '    email.downcase',
    '  end',
    '  def email=(value : String)',
    '    email = value',
    '  end',
    'end',
    'user = User.new(email: "a")',
    'puts user.email',
    'user.email = "b"',
  ];
  const at = (line, column) =>
    open(source.map((s, i) => (i === line - 1 ? `${s.slice(0, column - 1)}‹${s.slice(column - 1)}` : s)).join('\n'));
  assert.equal(at(4, 5).definition, '2:3');
  assert.equal(at(7, 5).definition, '2:3');
  assert.equal(at(11, 11).definition, '3:7');
  assert.equal(at(12, 6).definition, '6:7');
  assert.equal(at(10, 17).definition, '2:3');
  assert.equal(at(2, 3).references, '2:3 3:7 4:5 6:7 7:5 10:17 11:11 12:6');
});

test('field declared below the method', () => {
  assert.equal(open('class A\n  def f\n    ‹count = 1\n  end\n  count : Int = 0\nend').definition, '5:3');
});

test('`on` in config', () => {
  assert.equal(open('config App\n  size : Int = 1\n  on :test\n    size = 2\n  end\n  level : Int = 1\nend\nputs App.‹size').references, '2:3 4:5 8:10');
  assert.equal(open('config App\n  on :test\n  end\n  level : Int = 1\nend\nputs App.‹level').definition, '4:3');
});

test('type of the receiver', () => {
  const source = 'class A\n  size : Int\nend\nclass B\n  size : Int\nend\n';
  assert.equal(open(`${source}b = B.new(size: 1)\nputs b.‹size`).definition, '5:3');
  assert.equal(open(`${source}def f(a : A)\n  a.‹size\nend`).definition, '2:3');
  assert.equal(open(`${source}puts A.new(size: 1).‹size`).definition, '2:3');
  assert.equal(open(`${source}puts x.‹size`).definition, '2:3 5:3');
  assert.equal(open(`${source}name = "text"\nputs name.‹size`).definition, '');
});

test('methods of parents and mixins', () => {
  const source = 'mixin Named\n  def title : String\n    "a"\n  end\nend\nclass A\n  include Named\nend\nclass B < A\nend\n';
  assert.equal(open(`${source}B.new.‹title`).definition, '2:7');
});

test('named arguments, symbols, decorators and `!`', () => {
  assert.equal(open('def greet(name : String)\n  puts name\nend\ngreet(‹name: "Anya")').references, '1:11 2:8 4:7');
  assert.equal(open('enum Status\n  ok\nend\nputs f(:‹ok)\nStatus.ok').references, '2:3 4:9 5:8');
  assert.equal(open('decorator retry(times : Int)\nend\nclass A\n  @‹retry(times: 3)\n  def f\n  end\nend').definition, '1:11');
  assert.equal(open('class A\n  def self.create : A\n  end\nend\nA.‹create!').definition, '2:12');
});

test('x = x.next does not loop', () => {
  assert.equal(open('x = x.next\ny = z\nz = y\nputs x.‹next\nputs z.next').definition, '');
});

test('unfinished text', () => {
  assert.equal(open('def a(x : Int)\n  if x\n\ndef b(y : Int)\n  ‹y\nend').definition, '4:7');
  const text = 'class A(\n def f("#{ if |x -> { in :a, "" """ rescue e } ]) = :: . @ def self. ->( for in';
  for (let i = 0; i <= text.length; i++) new Project().set('a', text.slice(i));
  for (let i = 0; i <= text.length; i++) new Project().set('a', text.slice(0, i));
});

test('examples: every own name has a definition', { skip }, () => {
  const builtin = new Set([
    'raises', 'puts', 'panic', 'loop', 'around', 'end', 'new', 'gets', 'exit',
    'test', 'describe', 'context', 'it', 'before', 'assert',
  ]);
  // `level : Symbol` takes any symbol, it is not a variant and is not declared anywhere.
  const symbols = { 'ruby_syntax.dzg': ['info', 'warn'] };
  for (const file of fs.readdirSync(examples).filter((f) => f.endsWith('.dzg'))) {
    const project = new Project();
    project.set(file, fs.readFileSync(path.join(examples, file), 'utf8'));
    const lost = project.files.get(file).refs
      .filter((ref) => ['bare', 'named', 'symbol', 'decorator'].includes(ref.kind) && !builtin.has(ref.name))
      .filter((ref) => !(ref.kind === 'symbol' && symbols[file]?.includes(ref.name)))
      .filter((ref) => project.resolve(ref).length === 0)
      .map((ref) => ref.name);
    assert.deepEqual(lost, [], file);
  }
});
