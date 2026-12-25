const assert = require('node:assert/strict');
const vscode = require('vscode');
const { hasServer } = require('../../src/client');

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function open(name) {
  const uri = vscode.Uri.joinPath(vscode.workspace.workspaceFolders[0].uri, name);
  const document = await vscode.workspace.openTextDocument(uri);
  await vscode.window.showTextDocument(document);
  return document;
}

/** Runs the file with the command and returns what got into Problems. */
async function problems(name) {
  const { uri } = await open(name);
  const ended = new Promise((resolve) => {
    const listener = vscode.tasks.onDidEndTaskProcess((event) => {
      listener.dispose();
      resolve(event.exitCode);
    });
  });
  await vscode.commands.executeCommand('dzyga.run');
  assert.equal(await ended, 1);
  await wait(1000);
  return vscode.languages.getDiagnostics(uri)
    .map((d) => `${vscode.DiagnosticSeverity[d.severity]} ${d.range.start.line + 1}:${d.range.start.character + 1} ${d.message}`)
    .sort();
}

/** Everything here is text that was never saved. */
async function checkServer() {
  const text = 'class User\n  # A name.\n  name : String\nend\nclass Shop\n  name : String\nend\n'
    + 'users = [User.new(name: "a")]\nusers.each { |n| puts n.name }\nx : Int = 1.5\n';
  const { uri } = await vscode.workspace.openTextDocument({ language: 'dzyga', content: text });
  const editor = await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri));
  const errors = () => vscode.languages.getDiagnostics(uri).map((d) => `${d.source} ${d.range.start.line + 1} ${d.message}`);
  await wait(2000);
  assert.equal(errors().length, 1);
  assert.match(errors()[0], /^dzyga 10 expected `Int`/);

  // Only the field of `User`, and by the text there would be two.
  const name = new vscode.Position(8, 24);
  const places = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', uri, name);
  assert.deepEqual(places.map((l) => l.range.start.line + 1), [3]);
  const [hover] = await vscode.commands.executeCommand('vscode.executeHoverProvider', uri, name);
  assert.equal(hover.contents[0].value, '```dzyga\nUser.name : String\n```\n\nA name.');

  const { range } = editor.document.lineAt(9);
  await editor.edit((edit) => edit.replace(range, 'x : Int = 1'));
  await wait(1000);
  assert.deepEqual(errors(), []);
}

exports.run = async () => {
  const warning = await problems('warning.dzg');
  console.log(warning);
  assert.equal(warning.length, 2);
  assert.match(warning[0], /^Error 5:6 panic: division by zero/);
  assert.match(warning[1], /^Warning 2:1 `n` already exists/);

  const broken = await problems('broken.dzg');
  console.log(broken);
  assert.equal(broken.length, 2);

  const document = await vscode.workspace.openTextDocument({
    language: 'dzyga',
    content: 'class User\n  name : String\n  def rename(name : String)\n    self.name = name\n  end\nend\n',
  });
  const symbols = await vscode.commands.executeCommand('vscode.executeDocumentSymbolProvider', document.uri);
  assert.deepEqual(symbols.map((s) => [s.name, s.children.map((c) => c.name)]), [['User', ['name', 'rename']]]);

  // The declaration is in one file, the uses are in another.
  const main = await open('main.dzg');
  const show = (items) => items.map((l) => `${l.uri.path.split('/').at(-1)}:${l.range.start.line + 1}:${l.range.start.character + 1}`).sort();
  const definitions = async (line, column) =>
    show(await vscode.commands.executeCommand('vscode.executeDefinitionProvider', main.uri, new vscode.Position(line, column)));
  const references = async (line, column) =>
    show(await vscode.commands.executeCommand('vscode.executeReferenceProvider', main.uri, new vscode.Position(line, column)));
  assert.deepEqual(await definitions(0, 8), ['user.dzg:1:7']);
  assert.deepEqual(await definitions(1, 6), ['main.dzg:1:1']);
  assert.deepEqual(await references(1, 11), ['main.dzg:1:17', 'main.dzg:2:11', 'user.dzg:2:3']);

  // An untitled tab sees both itself and the project, but the project does not see the tab.
  const own = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', document.uri, new vscode.Position(0, 6));
  assert.deepEqual(show(own), [`${document.uri.path}:1:7`]);
  assert.deepEqual(await definitions(0, 8), ['user.dzg:1:7']);

  // An unsaved change and a change of the file on disk are visible too.
  await vscode.commands.executeCommand('type', { text: '\n' });
  assert.deepEqual(await definitions(2, 6), ['main.dzg:2:1']);
  const userFile = vscode.Uri.joinPath(main.uri, '../user.dzg');
  await vscode.workspace.fs.writeFile(userFile, Buffer.from('# user\nclass User\n  name : String\nend\n'));
  await wait(2000);
  assert.deepEqual(await definitions(1, 8), ['user.dzg:2:7']);
  const found = await vscode.commands.executeCommand('vscode.executeWorkspaceSymbolProvider', 'User');
  assert.ok(found.some((s) => s.name === 'User' && s.location.uri.path.endsWith('user.dzg')));

  const tests = 'mixin Helpers\n  let zebra = 1\nend\nmatcher zebra_ok\nend\nshared_examples "zebra list" do\nend\n';
  await vscode.workspace.fs.writeFile(vscode.Uri.joinPath(main.uri, '../tests.dzg'), Buffer.from(tests));
  await wait(2000);
  const kinds = (await vscode.commands.executeCommand('vscode.executeWorkspaceSymbolProvider', 'zebra'))
    .map((s) => `${vscode.SymbolKind[s.kind]} ${s.name}`).sort();
  assert.deepEqual(kinds, ['Function zebra list', 'Function zebra_ok', 'Variable zebra']);

  // Enter after a line that opens a block adds an indent, and `end` removes it.
  const typed = await vscode.workspace.openTextDocument({ language: 'dzyga', content: '' });
  const editor = await vscode.window.showTextDocument(typed);
  // Pauses like a human makes: until VS Code has split the line into tokens, it does not change
  // the indent.
  for (const text of ['items.each do |n|', '\n', 'puts n', '\n', 'e', 'n', 'd']) {
    await vscode.commands.executeCommand('type', { text });
    await wait(200);
  }
  assert.equal(editor.document.getText(), 'items.each do |n|\n  puts n\nend');

  const stubbed = await vscode.workspace.openTextDocument({ language: 'dzyga', content: '' });
  const stubEditor = await vscode.window.showTextDocument(stubbed);
  for (const text of ['sent = stub Http.now : Int', '\n', '5', '\n', 'e', 'n', 'd']) {
    await vscode.commands.executeCommand('type', { text });
    await wait(200);
  }
  assert.equal(stubEditor.document.getText(), 'sent = stub Http.now : Int\n  5\nend');
  const command = vscode.workspace.getConfiguration('dzyga').get('path');
  const isNew = await hasServer(command);
  console.log(isNew ? 'with the server' : 'without the server');
  if (isNew) await checkServer();
  console.log('the check in VS Code passed');
};
