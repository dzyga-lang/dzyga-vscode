const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { findSymbols } = require('../src/symbols');
const config = require('../language-configuration.json');
const { contributes } = require('../package.json');

const examples = path.join(__dirname, '../../dzyga/examples');
const skip = fs.existsSync(examples) ? false : 'there is no dzyga repository nearby';
const increase = new RegExp(config.indentationRules.increaseIndentPattern);
const decrease = new RegExp(config.indentationRules.decreaseIndentPattern);

test('lines that open a block', () => {
  for (const line of [
    'def add(a : Int) : Int', 'private def x', 'class Dog < Animal', 'error NoConnection', 'decorator logged',
    'single actor Metrics', 'if a', '  else', 'rescue e : Error', 'numbers.each do |n|', 'limit = ->(x : Int) do',
    'text = case status', 'in x if x < 10', 'x = if a', 'positive = ->(x : Int) {', 'items = [', 'in _ # the rest',
    'stub Http.get(url : String) : String', '  sent = stub Shop::Http.get(url : String) : String', 'stub Clock.now : Int # fixed',
    'matcher have_balance(amount : Int)', 'matcher be_empty',
  ]) assert.match(line, increase);
});

test('lines that do not open a block', () => {
  for (const line of [
    'return 1 if n <= 1', 'x = f(1) rescue 0', 'size = if a then 1 else 2 end', 'in :ok then "yes"', '  error',
    'abstract def area : Int', 'puts "do"', 'numbers.each { |n| puts n }', 'end', '# def x', 'puts "[#{user.email}]"', 'puts "what do #{x}"', 'a = b', 'config = 1',
    'stub(5)', 'stub = 5', 'x = stub', 'x = stub(5)', 'matcher(5)', 'matcher = 5', 'puts "stub Http.get"',
    'stub Clock.now : Int 5 end',
  ]) assert.doesNotMatch(line, increase);
});

test('lines that close a block', () => {
  for (const line of ['end', '  else', 'elsif a', 'rescue', '}', 'end.sum']) assert.match(line, decrease);
  for (const line of ['ending', 'in :ok then 1', 'puts end_time', 'end_time = 1']) assert.doesNotMatch(line, decrease);
});

test('indents of examples match the rules', { skip }, () => {
  for (const name of fs.readdirSync(examples).filter((f) => f.endsWith('.dzg'))) {
    let indent = 0;
    fs.readFileSync(path.join(examples, name), 'utf8').split('\n').forEach((line, i) => {
      if (!line.trim()) return;
      const real = line.length - line.trimStart().length;
      // After a long branch the next `in` is moved by hand: the VS Code rules cannot do it.
      const expected = decrease.test(line) || (/^\s*in\b/.test(line) && real < indent) ? indent - 2 : indent;
      assert.equal(real, expected, `${name}:${i + 1}: ${line}`);
      indent = real + (increase.test(line) ? 2 : 0);
    });
  }
});

test('problem matchers tell warnings from errors', () => {
  const matching = (line) =>
    contributes.problemMatchers.filter((m) => new RegExp(m.pattern.regexp).test(line)).map((m) => m.name);
  assert.deepEqual(matching('lib/a.dzg:3:5: warning: `n` already exists'), ['dzyga-warnings']);
  assert.deepEqual(matching('lib/a.dzg:3:5: panic: division by zero'), ['dzyga']);
});

const outline = (items) =>
  items.map((s) => `${s.kind} ${s.name} ${s.line + 1}-${s.endLine + 1}` + (s.children.length ? ` (${outline(s.children)})` : '')).join(', ');

test('outline', () => {
  const source = `module Shop
  RATE = 2
  class Item < Base
    name : String = "#" # def no
    def self.free(x : Int) : Item
      local : Int = 1
      """
def no
"""
      if x
        1
      end
    rescue e : Error
      nil
    end
    abstract def area : Int
    def email=(value : String)
    end
  end
end
enum Status
  ok
  paid(sum : Int)
end
speed : Float = 1.5
def last
  1`;
  assert.equal(
    outline(findSymbols(source)),
    'module Shop 1-20 (constant RATE 2-2, class Item 3-19 (field name 4-4, method self.free 5-15, ' +
      'method area 16-16, method email= 17-18)), enum Status 21-24 (variant ok 22-22, variant paid 23-23), function last 26-27',
  );
});

test('outline of settings, shared tables and single actors', () => {
  const source = 'config App, prefix: "A_"\n  secret key : String = env("KEY")\n  on :test\n    size = 1\n  end\n  size : Int = 5\nend\n'
    + 'shared Hits : Table(String, Int)\nsingle actor Metrics\n  def on_start\n  end\nend';
  assert.equal(
    outline(findSymbols(source)),
    'config App 1-7 (field key 2-2, field size 6-6), constant Hits 8-8, actor Metrics 9-12 (method on_start 10-11)',
  );
});
