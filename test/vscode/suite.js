const assert = require('node:assert/strict');
const vscode = require('vscode');

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function open(name) {
  const uri = vscode.Uri.joinPath(vscode.workspace.workspaceFolders[0].uri, name);
  const document = await vscode.workspace.openTextDocument(uri);
  await vscode.window.showTextDocument(document);
  return document;
}

/** Запускает файл командой и возвращает то, что попало в Problems. */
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

exports.run = async () => {
  const warning = await problems('warning.dzg');
  console.log(warning);
  assert.equal(warning.length, 2);
  assert.match(warning[0], /^Error 5:6 panic: деление на ноль/);
  assert.match(warning[1], /^Warning 2:1 `n` уже есть/);

  const broken = await problems('broken.dzg');
  console.log(broken);
  assert.equal(broken.length, 2);

  const document = await vscode.workspace.openTextDocument({
    language: 'dzyga',
    content: 'class User\n  name : String\n  def rename(name : String)\n    self.name = name\n  end\nend\n',
  });
  const symbols = await vscode.commands.executeCommand('vscode.executeDocumentSymbolProvider', document.uri);
  assert.deepEqual(symbols.map((s) => [s.name, s.children.map((c) => c.name)]), [['User', ['name', 'rename']]]);

  // Объявление в одном файле, использования в другом.
  const main = await open('main.dzg');
  const show = (items) => items.map((l) => `${l.uri.path.split('/').at(-1)}:${l.range.start.line + 1}:${l.range.start.character + 1}`).sort();
  const definitions = async (line, column) =>
    show(await vscode.commands.executeCommand('vscode.executeDefinitionProvider', main.uri, new vscode.Position(line, column)));
  const references = async (line, column) =>
    show(await vscode.commands.executeCommand('vscode.executeReferenceProvider', main.uri, new vscode.Position(line, column)));
  assert.deepEqual(await definitions(0, 8), ['user.dzg:1:7']);
  assert.deepEqual(await definitions(1, 6), ['main.dzg:1:1']);
  assert.deepEqual(await references(1, 11), ['main.dzg:1:17', 'main.dzg:2:11', 'user.dzg:2:3']);

  // Из вкладки без имени видно и её саму, и проект, а она из проекта не видна.
  const own = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', document.uri, new vscode.Position(0, 6));
  assert.deepEqual(show(own), [`${document.uri.path}:1:7`]);
  assert.deepEqual(await definitions(0, 8), ['user.dzg:1:7']);

  // Несохранённая правка и правка файла на диске тоже видны.
  await vscode.commands.executeCommand('type', { text: '\n' });
  assert.deepEqual(await definitions(2, 6), ['main.dzg:2:1']);
  const userFile = vscode.Uri.joinPath(main.uri, '../user.dzg');
  await vscode.workspace.fs.writeFile(userFile, Buffer.from('# пользователь\nclass User\n  name : String\nend\n'));
  await wait(2000);
  assert.deepEqual(await definitions(1, 8), ['user.dzg:2:7']);
  const found = await vscode.commands.executeCommand('vscode.executeWorkspaceSymbolProvider', 'User');
  assert.ok(found.some((s) => s.name === 'User' && s.location.uri.path.endsWith('user.dzg')));

  // Enter после строки, которая открывает блок, добавляет отступ, а `end` его убирает.
  const typed = await vscode.workspace.openTextDocument({ language: 'dzyga', content: '' });
  const editor = await vscode.window.showTextDocument(typed);
  // Паузы как у человека: пока VS Code не разобрал строку на токены, отступ он не меняет.
  for (const text of ['items.each do |n|', '\n', 'puts n', '\n', 'e', 'n', 'd']) {
    await vscode.commands.executeCommand('type', { text });
    await wait(200);
  }
  assert.equal(editor.document.getText(), 'items.each do |n|\n  puts n\nend');
  console.log('проверка в VS Code прошла');
};
