// Talks to the real `dzyga lsp`.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test, after } = require('node:test');
const { pathToFileURL } = require('node:url');
const { Client, Reader, hasServer } = require('../src/client');

const dzyga = process.env.DZYGA ?? path.join(__dirname, '../../dzyga/target/debug/dzyga');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'dzyga-client-'));
after(() => fs.rmSync(temp, { recursive: true, force: true }));

/** A command that is not `dzyga`: a script for `sh`. */
function script(name, text) {
  const file = path.join(temp, name);
  fs.writeFileSync(file, `#!/bin/sh\n${text}\n`, { mode: 0o755 });
  return file;
}

function connect(command) {
  const problems = new Map();
  const state = { problems, ends: 0, waiting: [] };
  const wake = () => state.waiting.splice(0).forEach((resolve) => resolve());
  state.client = new Client({
    command,
    cwd: temp,
    onProblems: (uri, found) => { problems.set(uri, found.map((one) => one.message)); wake(); },
    onEnd: () => { problems.clear(); state.ends++; wake(); },
  });
  /** Waits until this is true. */
  state.until = async (check) => {
    while (!check()) await new Promise((resolve) => state.waiting.push(resolve));
  };
  return state;
}

test('messages in pieces', () => {
  const messages = [];
  const reader = new Reader((message) => messages.push(message));
  const part = (value) => {
    const text = JSON.stringify(value);
    return `Content-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`;
  };
  for (const byte of Buffer.from(part({ a: 'є😀' }) + part({ b: 1 }))) reader.push(Buffer.from([byte]));
  reader.push(Buffer.from(part({ c: 2 }) + part({ d: 3 })));
  assert.deepEqual(messages, [{ a: 'є😀' }, { b: 1 }, { c: 2 }, { d: 3 }]);
  assert.throws(() => reader.push(Buffer.from('hello\r\n\r\n')));
});

test('a command without the server', { skip: process.platform === 'win32' }, async () => {
  assert.equal(await hasServer(path.join(temp, 'nothing')), false);
  assert.equal(await hasServer(script('old', 'echo "Usage: dzyga run <file.dzg>"')), false);
  assert.equal(await hasServer(script('broken', 'echo "dzyga lsp"; exit 1')), false);
  assert.equal(await hasServer(script('new', 'echo "       dzyga lsp"')), true);
});

test('a server that always ends', { skip: process.platform === 'win32', timeout: 20_000 }, async () => {
  const log = path.join(temp, 'starts');
  const state = connect(script('ends', `echo start >> "${log}"; exit 1`));
  state.client.open('file:///a.dzg', 1, 'x = 1\n');
  assert.equal(await state.client.start(), false);
  await state.until(() => state.ends === 5);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(fs.readFileSync(log, 'utf8'), 'start\n'.repeat(5));
  assert.deepEqual(await state.client.definition('file:///a.dzg', { line: 0, character: 0 }), []);
  assert.equal(await state.client.hover('file:///a.dzg', { line: 0, character: 0 }), null);
  await state.client.stop();
});

test('a server that is busy', { timeout: 60_000 }, async (t) => {
  if (!(await hasServer(dzyga))) return t.skip(`no \`dzyga lsp\` in ${dzyga}`);
  const { client } = connect(dzyga);
  client.open('untitled:a', 1, 'macro forever\n  loop { }\nend\nforever\n');
  await client.start();
  const start = Date.now();
  assert.deepEqual(await client.definition('untitled:a', { line: 3, character: 0 }), []);
  assert.ok(Date.now() - start < 4000);
  await client.stop();
});

test('a command that cannot be started', async () => {
  const state = connect(path.join(temp, 'nothing'));
  assert.equal(await state.client.start(), false);
  await state.client.stop();
});

test('the real server', { timeout: 60_000 }, async (t) => {
  if (!(await hasServer(dzyga))) return t.skip(`no \`dzyga lsp\` in ${dzyga}`);
  const state = connect(dzyga);
  const { client, problems } = state;
  const file = path.join(fs.realpathSync(temp), 'folder with a space φ.dzg');
  const uri = pathToFileURL(file).href;
  // It is open before the start.
  client.open(uri, 1, 'x : Int = 1.5\n');
  assert.equal(await client.start(), true);
  await state.until(() => problems.get(uri)?.length === 1);
  assert.match(problems.get(uri)[0], /^expected `Int`/);

  const text = '# A person.\nclass User\n  name : String\nend\nusers = [User.new(name: "a")]\nusers.each { |n| puts n.name }\n';
  client.change(uri, 2, text);
  const [place, ...rest] = await client.definition(uri, { line: 5, character: 24 });
  assert.deepEqual(rest, []);
  assert.equal(place.uri, uri);
  assert.deepEqual(place.range, { start: { line: 2, character: 2 }, end: { line: 2, character: 6 } });
  assert.deepEqual(problems.get(uri), []);
  const hover = await client.hover(uri, { line: 4, character: 9 });
  assert.equal(hover.contents.value, '```dzyga\nclass User\n```\n\nA person.');
  assert.equal(await client.hover(uri, { line: 3, character: 0 }), null);

  // A new server gets the last text.
  client.server.kill('SIGKILL');
  await state.until(() => state.ends === 1);
  assert.deepEqual(await client.definition(uri, { line: 5, character: 24 }), []);
  await state.until(() => problems.has(uri));
  assert.equal((await client.definition(uri, { line: 5, character: 24 })).length, 1);

  client.close(uri);
  assert.deepEqual(await client.definition(uri, { line: 5, character: 24 }), []);
  const { server } = client;
  await client.stop();
  assert.equal(server.exitCode, 0);
  assert.equal(await client.start(), false);
});
