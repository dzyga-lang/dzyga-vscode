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
  const text = 'class A(\n def f("#{ if |x -> { in :a, "" """ rescue e } ]) = :: . @ def self. ->( for in\n' +
    'macro m(\nquote\ndef $("#{\n$(\ndef $a=(\nx = stub A.b(\nmatcher m(\nfactory A do\ntrait :x do\nbuild(A, :x, ' +
    '\ndescribe "a", tags: [ do\nit_behaves_like "a\nit_behaves_like "b" do\nlet\nshould a(\nsent.calls[0].a ] ]' +
    '\nclass B < B\ninvariant if\ninvariant a &&\ndef self.new(\nsuper(a: super.b(\ndef f(a\nrequires -\nensures old(result).a { |result|\nensures old(old(\na[0](b: 1)\nself(b: 1)';
  const read = (part) => {
    const project = new Project();
    project.set('a', part);
    for (const { start } of project.files.get('a').refs) project.definitions('a', start);
  };
  for (let i = 0; i <= text.length; i++) read(text.slice(i));
  for (let i = 0; i <= text.length; i++) read(text.slice(0, i));
});

/** Moves the cursor: `‹` before the given place, for example `at(source, 'acc', 2)` for the second `acc`. */
function at(source, name, count = 1) {
  let offset = -1;
  for (let i = 0; i < count; i++) offset = source.indexOf(name, offset + 1);
  assert.ok(offset >= 0, name);
  return open(source.slice(0, offset) + '‹' + source.slice(offset));
}

test('stub: params, variables around and calls', () => {
  const source = [
    'module Http',
    '  def get(url : String) : String',
    '  end',
    'end',
    'test "a" do',
    '  text = "b"',
    '  sent = stub Http.get(url : String) : String',
    '    text + url',
    '  end',
    '  puts sent.calls[0].url',
    '  puts text',
    'end',
  ].join('\n');
  assert.equal(at(source, 'get', 2).definition, '2:7');
  assert.equal(at(source, 'url', 2).references, '7:24 8:12 10:22');
  assert.equal(at(source, 'text', 2).references, '6:3 8:5 11:8');
  assert.equal(at(source, 'sent', 2).definition, '7:3');
  assert.equal(open('def stub(x : Int)\nend\n‹stub(5)').definition, '1:5');
});

test('matcher and should', () => {
  const source = 'matcher have(sum : Int)\n  match do |acc|\n    acc.total == sum\n  end\nend\ndescribe "a" do\n  should have(sum: 5)\nend\n';
  assert.equal(at(source, 'have', 2).definition, '1:9');
  assert.equal(at(source, 'have').references, '1:9 7:10');
  assert.equal(at(source, 'sum').references, '1:14 3:18 7:15');
  assert.equal(open(`${source}‹have(5)`).definition, '');
  assert.equal(open({ 'm.dzg': 'matcher ok\nend', 'a.dzg': 'describe "a" do\n  should ‹ok\nend' }).definition, 'm.dzg:1:9');
  for (const word of ['matcher', 'should', 'factory']) {
    assert.equal(open(`def ${word}(x : Int)\nend\n‹${word}(5)`).definition, '1:5');
  }
});

test('let of groups', () => {
  const source = [
    'acc = 0',
    'describe "a" do',
    '  before do',
    '    puts acc',
    '  end',
    '  let acc = 1',
    '  context "b" do',
    '    let acc = 2',
    '    it "c" do',
    '      puts acc',
    '    end',
    '  end',
    '  it "d" do',
    '    puts acc',
    '  end',
    'end',
    'puts acc',
  ].join('\n');
  assert.equal(at(source, 'acc', 2).references, '4:10 6:7 14:10');
  assert.equal(at(source, 'acc', 5).references, '8:9 10:12');
  assert.equal(at(source, 'acc', 7).references, '1:1 17:6');
});

test('a test does not see variables of the file', () => {
  assert.equal(open('x = 1\ntest "a", tags: [:db] do\n  puts ‹x\nend').definition, '');
});

test('let, methods and macros of a mixin in a group', () => {
  const source = [
    'class Account',
    '  total : Int',
    'end',
    'class Other',
    '  total : Int',
    'end',
    'mixin Helpers',
    '  let acc = Account.new(total: 1)',
    '  def pay',
    '    acc.total',
    '  end',
    '  macro it_adds(sum)',
    '    quote',
    '      it "adds #{$sum}" do',
    '        assert acc.total == $sum',
    '      end',
    '    end',
    '  end',
    'end',
    'describe Account do',
    '  include Helpers',
    '  let subject = acc',
    '  it_adds 5',
    '  context "b" do',
    '    it "a" do',
    '      pay',
    '      subject.total',
    '    end',
    '  end',
    'end',
  ].join('\n');
  assert.equal(at(source, 'acc').references, '8:7 10:5 15:16 22:17');
  assert.equal(at(source, 'total', 6).definition, '2:3');
  assert.equal(at(source, 'pay', 2).definition, '9:7');
  assert.equal(at(source, 'it_adds', 2).definition, '12:9');
  assert.equal(at(source, 'sum', 3).definition, '12:17');
});

test('mixin from test_setup', () => {
  const setup = 'test_setup do\n  include Helpers, tag: :api\nend';
  const mixin = 'mixin Helpers\n  def login\n  end\nend';
  const files = { 'setup.dzg': setup, 'mixin.dzg': mixin };
  assert.equal(open({ ...files, 'a.dzg': 'test "a", tags: [:api] do\n  ‹login\nend' }).definition, 'mixin.dzg:2:7');
  assert.equal(open({ ...files, 'a.dzg': '‹login' }).definition, '');

  // A tag of a group and of one test, a tag of one test does not work for `before`.
  const group = (tags, body, own = '') => `describe "a"${tags} do\n  before do\n    ${body}\n  end\n  it "b"${own} do\n    login\n  end\nend`;
  const api = ', tags: [:db, :api]';
  assert.equal(open({ ...files, 'a.dzg': group(api, '‹login') }).definition, 'mixin.dzg:2:7');
  assert.equal(open({ ...files, 'a.dzg': group('', '‹login', api) }).definition, '');
  assert.equal(open({ ...files, 'a.dzg': group('', 'x', api).replace('login', '‹login') }).definition, 'mixin.dzg:2:7');
  assert.equal(open({ ...files, 'a.dzg': group(', tags: [:db]', '‹login') }).definition, '');

  // Hooks of `test_setup` need the same tag.
  const hook = (tag) => `test_setup do\n  include Helpers, tag: :api\n  before${tag} do\n    ‹login\n  end\nend`;
  assert.equal(open({ 'mixin.dzg': mixin, 'a.dzg': hook(' tag: :api') }).definition, 'mixin.dzg:2:7');
  assert.equal(open({ 'mixin.dzg': mixin, 'a.dzg': hook('') }).definition, '');
});

test('names created by a macro', () => {
  const source = [
    'mixin Auditable',
    '  macro audited(name, type)',
    '    field = name.value',
    '    stored = "old_#{field}"',
    '    quote',
    '      private $(stored) : $type',
    '      $(field) : $type',
    '      def $("#{field}=")(value : $type)',
    '      end',
    '      def $("#{field}?") : Bool',
    '      end',
    '    end',
    '  end',
    'end',
    'class Settings',
    '  include Auditable',
    '  audited :theme, String',
    '  def f',
    '    puts theme, old_theme',
    '  end',
    'end',
    'class Other',
    'end',
    's = Settings.new(theme: "a")',
    's.theme = "b"',
    'puts s.theme?, s.theme',
    'puts Other.new.theme',
  ].join('\n');
  for (const [name, count] of [['theme,', 2], ['old_theme', 1], ['theme:', 1], ['theme =', 1], ['theme?', 1]]) {
    assert.equal(at(source, name, count).definition, '17:12', name);
  }
  assert.equal(at(source, 'theme =').references, '17:12 19:10 24:18 25:3 26:18');
  assert.equal(at(source, 'theme?').references, '17:12 26:8');
  // The order in the macro does not matter: the argument of `new` is the field, not the setter.
  const reversed = 'macro m(a)\n  quote\n    def $("#{a.value}=")(v : Int)\n    end\n    $(a.value) : Int\n  end\nend\nclass A\n  m :size\nend\n';
  assert.equal(open(`${reversed}A.new(‹size: 1)`).definition, '9:6');
  assert.equal(open(source.replace(/theme$/, '‹theme')).definition, '');
});

test('shared_examples', () => {
  const source = [
    'shared_examples "an account" do',
    '  it "a" do',
    '    puts subject, size',
    '  end',
    'end',
    'describe "b" do',
    '  let subject = 1',
    '  it_behaves_like "an account"',
    '  it_behaves_like "an account" do',
    '    let size = 2',
    '  end',
    'end',
  ].join('\n');
  assert.equal(at(source, 'an account', 2).definition, '1:18');
  assert.equal(at(source, 'an account').references, '1:18 8:20 9:20');
  assert.equal(at(source, 'subject').definition, '7:7');
  assert.equal(at(source, 'size').definition, '10:9');
});

test('factories', () => {
  const source = [
    'class User',
    '  name : String',
    '  role : Symbol = :admin',
    'end',
    'class Order',
    '  name : String',
    'end',
    'factory Order do',
    '  name = "b"',
    '  trait :admin do',
    '    name = "c"',
    '  end',
    'end',
    'factory User do',
    '  name = "a"',
    '  trait :admin do',
    '    role = :admin',
    '  end',
    'end',
    'test "a" do',
    '  user = build(User, :admin, name: "d")',
    '  puts user.name',
    '  puts build(Order).name',
    '  puts build_list(User, 2, :admin, role: :admin)',
    '  puts user.role == :admin',
    'end',
  ].join('\n');
  assert.equal(at(source, 'name').references, '2:3 15:3 21:30 22:13');
  assert.equal(at(source, 'name', 2).references, '6:3 9:3 11:5 23:21');
  assert.equal(at(source, 'role').references, '3:3 17:5 24:36 25:13');
  assert.equal(at(source, 'admin', 3).references, '16:10 21:23 24:29');
  // Values of the field are plain symbols.
  for (const plain of [1, 4, 7, 8]) assert.equal(at(source, 'admin', plain).definition, '', `admin ${plain}`);
});

test('own function build goes first', () => {
  const source = 'class User\n  name : String\nend\ndef build(type : Int, name : Int)\nend\n';
  assert.equal(open(`${source}build(User, ‹name: 1)`).definition, '4:23');
});

test('names in macros', () => {
  const source = [
    'macro audited(name, type)',
    '  field = name.value',
    '  quote',
    '    private $(field) : $type',
    '    def $("#{field}=")(value : $type)',
    '      puts "#{$field} #{value} #{status}"',
    '      $(field) = value',
    '    end',
    '    def $name',
    '    end',
    '    name = $name',
    '    puts name',
    '  end',
    'end',
    'class Order',
    '  status : Symbol',
    '  audited :theme, String',
    'end',
  ].join('\n');
  assert.equal(at(source, 'field').references, '2:3 4:15 5:14 6:16 7:9');
  assert.equal(at(source, 'type').references, '1:21 4:25 5:33');
  assert.equal(at(source, 'value :').references, '5:24 6:25 7:18');
  assert.equal(at(source, 'status').definition, '16:3');
  // A variable of the `quote` is not the parameter of the macro.
  assert.equal(at(source, 'name').references, '1:15 2:11 9:10 11:13');
  assert.equal(at(source, 'name', 6).definition, '11:5');
});

test('macros that call each other do not loop', () => {
  const mixin = (name, macro, other) => `mixin ${name}\n  macro ${macro}\n    quote\n      ${other}\n    end\n  end\nend\n`;
  assert.equal(open(`${mixin('A', 'a', 'b')}${mixin('B', 'b', '‹a')}`).definition, '');
});

const users = [
  'class User',
  '  name : String',
  '  private hash : String',
  '  def self.new(name : String, password : String) : User',
  '    hash = password.upcase',
  '    user = super(name: name.strip, hash: hash)',
  '    puts user.name',
  '    user',
  '  end',
  '  def self.guest : User',
  '    new("Guest", password: "")',
  '  end',
  'end',
  'class Admin < User',
  '  level : Int = 1',
  'end',
  'class Robot < Admin',
  '  def self.new(number : Int) : Robot',
  '    super("robot", password: "beep", level: number)',
  '  end',
  'end',
  'User.new(name: "Anya", password: "a")',
  'boss = Admin.new("Boss", password: "b", level: 5)',
  'puts boss.level, boss.name',
  'Admin.new!(name: "Boss", hash: "x")',
  'Robot.new(number: 1)',
].join('\n');

test('own `new`: names of arguments', () => {
  // A parameter of the own `new`, also through the parent, a bare `new` and `super`.
  assert.equal(at(users, 'password').references, '4:31 5:12 11:18 19:20 22:24 23:26');
  // `super` of a class without a parent takes fields.
  assert.equal(at(users, 'name: name').definition, '2:3');
  assert.equal(at(users, 'hash: hash').definition, '3:11');
  assert.equal(at(users, 'level: number').definition, '15:3');
  assert.equal(at(users, 'level: 5').definition, '15:3');
  // `Admin.new` takes parameters of `User.new`, not its fields.
  assert.equal(at(users, 'name: "Boss"').definition, '4:16');
  assert.equal(at(users, 'hash: "x"').definition, '');
  assert.equal(at(users, 'number: 1').definition, '18:16');
});

test('own `new`: calls and `super`', () => {
  assert.equal(at(users, 'new').references, '4:12 11:5 19:5 22:6 23:14 25:7');
  assert.equal(at(users, 'new', 4).definition, '4:12');
  assert.equal(at(users, 'super').definition, '');
  assert.equal(at(users, 'super', 2).definition, '4:12');
  // The created object has the type of the class.
  const other = 'class Other\n  name : String\n  level : Int\nend\n';
  assert.equal(open(other + users.replace('user.name', 'user.‹name')).definition, '6:3');
  assert.equal(open(other + users.replace('boss.level', 'boss.‹level')).definition, '19:3');
});

test('own `new`: a local variable with the name of a field', () => {
  assert.equal(at(users, 'hash = password').references, '5:5 6:42');
});

test('own `new` of a class around is not used', () => {
  const source = 'class A\n  def self.new(x : Int) : A\n    super()\n  end\n  class B\n    x : Int\n    def self.make : B\n      ‹new(x: 1)\n    end\n  end\nend';
  assert.equal(open(source).definition, '');
  assert.equal(open(source.replace('‹new(', 'new(‹')).definition, '6:5');
});

test('`super` in a method', () => {
  const source = 'class A\n  def add(price : Int)\n  end\nend\nclass B < A\n  def add(price : Int)\n    super(price: price)\n  end\nend';
  assert.equal(at(source, 'super').definition, '2:7');
  assert.equal(at(source, 'price:').definition, '2:11');
  assert.equal(at(source, 'add').references, '2:7 7:5');
});

const account = [
  'class Money',
  '  size : Int',
  'end',
  'class Other',
  '  size : Int',
  'end',
  'class Account',
  '  balance : Money',
  '  items : Array(Int) = []',
  '  invariant balance.size >= 0',
  '  def withdraw(sum : Int) : Money',
  '    requires sum > 0',
  '    requires if sum > 1 then true else false end',
  '    ensures old(balance).size == balance.size + sum &&',
  '      result.size > 0',
  '    ensures items.all? { |i|',
  '      i <= old(sum)',
  '    }',
  '    sum = 1',
  '    balance',
  '  end',
  'end',
].join('\n');

test('names in contracts', () => {
  assert.equal(at(account, 'balance').references, '8:3 10:13 14:17 14:34 20:5');
  assert.equal(at(account, 'sum').references, '11:16 12:14 13:17 14:49 17:16 19:5');
  assert.equal(at(account, 'size').references, '2:3 10:21 14:26 14:42 15:14');
  assert.equal(at(account, 'items', 2).definition, '9:3');
});

test('words of contracts have no definition', () => {
  const words = 'def old(n : Int)\nend\ndef result\nend\ndef requires\nend\ndef ensures\nend\ndef invariant\nend\n';
  const from = (word, count = 2) => at(words + account, word, count).definition;
  for (const word of ['requires', 'ensures', 'invariant', 'result']) assert.equal(from(word), '', word);
  assert.equal(from('old(b', 1), '');
});

test('words of contracts are ordinary names in other places', () => {
  assert.equal(open('def old(n : Int) : Int\n  n\nend\ndef f\n  puts ‹old(1)\nend').definition, '1:5');
  assert.equal(open('def f : Int\n  ensures result > 0\n  result = 1\n  ‹result\nend').references, '3:3 4:3');
  assert.equal(open('def f(items : A)\n  ensures items.all? { |result| ‹result > 0 }\nend').definition, '2:25');
  for (const word of ['requires', 'ensures', 'invariant']) {
    assert.equal(open(`def ${word}(x : Int)\nend\ndef f\n  ‹${word}(5)\nend`).definition, '1:5');
    assert.equal(open(`def f\n  ${word} = 1\n  ${word} - 1\n  ‹${word}\nend`).references, '2:3 3:3 4:3');
    assert.equal(open(`class A\n  ${word} : Int = 1\n  def f\n    ‹${word}\n  end\nend`).definition, '2:3');
  }
});

const settings = [
  'enum Level',
  '  info',
  '  debug',
  'end',
  'mixin Db',
  '  url : String = env("URL", default: "local")',
  '  secret password : String = env("PASSWORD")',
  'end',
  'config App, prefix: "APP_"',
  '  include Db',
  '  level : Level = env("LEVEL", default: :info)',
  '  size : Int =',
  '    env("SIZE",',
  '      default: 5)',
  '  secret key : String? = env "KEY"',
  '  on :development,',
  '    :test',
  '    url = "test"',
  '    level = :debug',
  '    size = 1',
  '  end',
  '  on :test',
  '    size = 2',
  '  end',
  'end',
  'def connect(db : Db)',
  '  puts db.url, App.url, App.password, App.key',
  'end',
  'module Shop',
  '  config Limits',
  '    size : Int = 3',
  '  end',
  '  puts Limits.size, App.size',
  'end',
  'puts Shop::Limits.size',
].join('\n');

test('config: fields', () => {
  assert.equal(at(settings, 'App').references, '9:8 27:16 27:25 27:39 33:21');
  assert.equal(at(settings, 'size').references, '12:3 20:5 23:5 33:25');
  assert.equal(at(settings, 'size : Int = 3').references, '31:5 33:15 35:19');
  assert.equal(at(settings, 'key').references, '15:10 27:43');
  // A field of a mixin, also in `on`.
  assert.equal(at(settings, 'url').references, '6:3 18:5 27:11 27:20');
  assert.equal(at(settings, 'password').references, '7:10 27:29');
  assert.equal(at(settings, 'info').references, '2:3 11:42');
  assert.equal(at(settings, 'debug').references, '3:3 19:14');
  // A field that the `config` declares again.
  const again = 'mixin Db\n  pool : Int = 5\nend\nconfig Main\n  include Db\n  pool : Int = 20\n  on :test\n    ‹pool = 1\n  end\nend';
  assert.equal(open(again).definition, '6:3');
});

test('words of settings have no definition', () => {
  // The program has functions with these names.
  const words = ['env', 'default', 'prefix', 'secret', 'on', 'development', 'test'];
  const own = words.map((word) => `def ${word}(default : Int, prefix : Int)\nend\n`).join('');
  const project = new Project();
  project.set('a.dzg', own + settings);
  const found = [...settings.matchAll(/\b(env|default:|prefix:|secret|on|development|test)(?=[ (,\n])/g)];
  assert.equal(new Set(found.map(([word]) => word)).size, words.length);
  for (const { 0: word, index } of found) {
    assert.deepEqual(project.definitions('a.dzg', own.length + index), [], `${word} at ${index}`);
  }
});

test('words of settings are ordinary names in other places', () => {
  const env = 'def env(name : String, default : String) : String\nend\n';
  assert.equal(open(`${env}x = ‹env("A")`).definition, '1:5');
  assert.equal(open(`${env}x = env("A", ‹default: "b")`).definition, '1:24');
  assert.equal(open(`${env}class A\n  x : String = ‹env("A")\nend`).definition, '1:5');
  // Only `env(...)` as the whole value is a setting.
  assert.equal(open(`${env}mixin A\n  x : String = ‹env("A").upcase\nend`).definition, '1:5');
  assert.equal(open(`${env}mixin A\n  def f\n    x : String = ‹env("A")\n  end\nend`).definition, '1:5');
  assert.equal(open('def on(name : Symbol)\nend\n‹on(:test)').definition, '1:5');
  // It does not open a block, so `x` is still the parameter.
  assert.equal(open('def on(name : Symbol)\nend\ndef f(x : Int)\n  ‹on :test\nend').definition, '1:5');
  assert.equal(open('def on(name : Symbol)\nend\ndef f\n  on :test\nend\nx = 1\nputs ‹x').definition, '6:1');
  assert.equal(open('def secret(x : Int)\nend\nx = 1\n‹secret x').definition, '1:5');
  assert.equal(open('def f(prefix : Int)\nend\nf(‹prefix: 1)').definition, '1:7');
  assert.equal(open('config = 5\nputs ‹config').definition, '1:1');
  assert.equal(open('def config(n : Int)\nend\nclass App\nend\n‹config App.size').definition, '1:5');
});

test('environments', () => {
  const sources = {
    'shop/Spinfile': 'dzyga "0.1"\nenvironments :development, :test,\n  :staging, :production\n',
    'other/Spinfile': 'environments :development, :test, :production, :staging\n',
    'shop/lib/app.dzg': 'config App\n  size : Int = 1\n  on :test, :‹staging\n    size = 2\n  end\nend\n'
      + 'puts 1 if Dzyga.env == :staging\nputs 2 if :staging != Dzyga.env\ncase Dzyga.env\nin :staging then 1\nelse 2\nend\n'
      + 'enum Place\n  staging\nend\nplace : Place = :staging',
  };
  assert.equal(open(sources).definition, 'shop/Spinfile:3:4');
  const places = 'shop/lib/app.dzg:3:14 shop/lib/app.dzg:7:25 shop/lib/app.dzg:8:12 shop/lib/app.dzg:10:5 shop/Spinfile:3:4';
  assert.deepEqual(open(sources).references.split(' ').sort(), places.split(' ').sort());
  // The same from the list itself.
  const list = { ...sources, 'shop/Spinfile': sources['shop/Spinfile'].replace(':staging', ':‹staging') };
  list['shop/lib/app.dzg'] = sources['shop/lib/app.dzg'].replace('‹', '');
  assert.equal(open(list).definition, 'shop/Spinfile:3:4');
  assert.deepEqual(open(list).references.split(' ').sort(), places.split(' ').sort());
  // Without a list they are built in, a variant with this name is something else.
  const enumeration = 'enum Place\n  test\nend\n';
  assert.equal(open(`${enumeration}puts Dzyga.env == :‹test`).definition, '');
  assert.equal(open(`${enumeration}config A\n  on :‹test\n  end\nend`).definition, '');
  // The program has its own `Dzyga`.
  assert.equal(open(`${enumeration}class Dzyga\n  def self.env : Place\n    :test\n  end\nend\nDzyga.env == :‹test`).definition, '2:3');
  // Only in `Spinfile`.
  assert.equal(open('def environments(name : Symbol)\nend\n‹environments :test').definition, '1:5');
});

const tables = [
  'class User',
  '  name : String',
  '  size : Int',
  'end',
  'class Other',
  '  name : String',
  'end',
  'struct Table',
  '  size : Int',
  'end',
  'shared Sessions : Table(String, User)',
  'module Shop',
  '  shared Stock : Table((Int, String), Shop::Item?)',
  '  struct Item',
  '    name : String',
  '  end',
  '  Stock[1] = 5',
  'end',
  'Sessions["a"] = user',
  'puts Sessions["a"]?.name, Shop::Stock[1]?.name',
  'copy = Sessions["a"]',
  'copy.name = "b"',
  'puts Sessions.size, Table.new(size: 1).size',
].join('\n');

test('shared table', () => {
  assert.equal(at(tables, 'Sessions').references, '11:8 19:1 20:6 21:8 23:6');
  assert.equal(at(tables, 'Stock').references, '13:10 17:3 20:33');
  // The type of the values is known.
  assert.equal(at(tables, 'name').references, '2:3 20:21 22:6');
  assert.equal(at(tables, 'name', 3).references, '15:5 20:43');
  // The table of the language is not the own `Table`.
  assert.equal(at(tables, 'Table').references, '8:8 23:21');
  assert.equal(at(tables, 'Table(').definition, '');
  assert.equal(open(tables.replace('Sessions.size', 'Sessions.‹size')).definition, '');
  assert.equal(open('shared = 1\nputs ‹shared').definition, '1:1');
  assert.equal(open({ 'a.dzg': '‹Hits["a"] = 1', 'b.dzg': 'shared Hits : Table(String, Int)' }).definition, 'b.dzg:1:8');
});

test('single actor and main actor', () => {
  const source = [
    'class Other',
    '  def add(size : Int)',
    '  end',
    'end',
    'single actor Metrics',
    '  count : Int = 0',
    '  def on_start',
    '    self.count = 1',
    '  end',
    '  def add(size : Int) : Int',
    '    count += size',
    '  end',
    'end',
    'module Shop',
    '  main actor Ui',
    '    def add(size : Int)',
    '    end',
    '  end',
    'end',
    'def report(metrics : Metrics)',
    '  metrics.add(size: 1)',
    'end',
    'Metrics.add(size: 2)',
    'm = Metrics',
    'm.add(3)',
    'Shop::Ui.add(size: 4)',
  ].join('\n');
  assert.equal(at(source, 'Metrics').references, '5:14 20:22 23:1 24:5');
  assert.equal(at(source, 'add', 2).references, '10:7 21:11 23:9 25:3');
  assert.equal(at(source, 'size', 2).references, '10:11 11:14 21:15 23:13');
  assert.equal(at(source, 'count').references, '6:3 8:10 11:5');
  assert.equal(at(source, 'on_start').definition, '7:7');
  assert.equal(at(source, 'Ui').references, '15:14 26:7');
  assert.equal(at(source, 'add', 3).references, '16:9 26:10');
  assert.equal(at(source, 'single').definition, '');
  assert.equal(open('def main(x : Int)\nend\nactor = 1\n‹main actor').definition, '1:5');
  assert.equal(open('single = 1\nputs ‹single').definition, '1:1');
});

test('ActorDown', () => {
  const source = 'error Other\n  message : String\nend\nbegin\n  calc.div(0)\nrescue e : ActorDown\n  puts e.message\nend';
  assert.equal(open(source.replace('e.message', '‹e.message')).definition, '6:8');
  // Built-in errors have no declaration, and `message` of another error is not theirs.
  assert.equal(open(source.replace('ActorDown', '‹ActorDown')).definition, '');
  assert.equal(open(source.replace('e.message', 'e.‹message')).definition, '');
  const own = `error ActorDown\n  message : String\nend\n${source}`;
  assert.equal(open(own.replace('e.message', 'e.‹message')).definition, '2:3');
});

test('parallel_map', () => {
  const source = 'class Page\n  size : Int\nend\ndef load(url : String) : Page\nend\nlimit = 5\n'
    + 'urls.parallel_map(limit: limit) { |url| load(url) }\npages.parallel_map(limit: 2, &:size)';
  assert.equal(at(source, 'limit').references, '6:1 7:26');
  assert.equal(at(source, 'limit:').definition, '');
  assert.equal(at(source, 'parallel_map').definition, '');
  assert.equal(at(source, 'url|').references, '7:36 7:46');
  assert.equal(at(source, 'load').references, '4:5 7:41');
  assert.equal(at(source, 'size').references, '2:3 8:32');
});

test('examples: every own name has a definition', { skip }, () => {
  const builtin = new Set([
    'raises', 'puts', 'panic', 'loop', 'around', 'end', 'new', 'gets', 'exit',
    'it', 'before', 'assert',
    'borrow', 'mut', 'forall', 'memoized', 'build', 'build_list', 'sequence',
    'timeout', 'tag', 'tags', 'serial', 'limit',
  ]);
  const kinds = ['bare', 'named', 'symbol', 'decorator', 'field', 'trait', 'matcher', 'shared_examples'];
  // `level : Symbol` takes any symbol, it is not a variant and is not declared anywhere.
  const symbols = {
    'auditable.dzg': ['theme', 'size'],
    'factories.dzg': ['guest', 'admin'],
    'macros.dzg': ['draft', 'paid'],
    'ruby_syntax.dzg': ['info', 'warn'],
    'test_setup.dzg': ['db', 'slow'],
  };
  // `Log.warn("text", size: 5)` takes any names.
  const isLogValue = (ref) => ref.kind === 'named' && ref.callee?.receiver?.name === 'Log';
  for (const file of fs.readdirSync(examples).filter((f) => f.endsWith('.dzg'))) {
    const project = new Project();
    project.set(file, fs.readFileSync(path.join(examples, file), 'utf8'));
    const lost = project.files.get(file).refs
      .filter((ref) => kinds.includes(ref.kind) && !builtin.has(ref.name) && !isLogValue(ref))
      .filter((ref) => !(ref.kind === 'symbol' && symbols[file]?.includes(ref.name)))
      .filter((ref) => project.resolve(ref).length === 0)
      .map((ref) => ref.name);
    assert.deepEqual(lost, [], file);
  }
});
