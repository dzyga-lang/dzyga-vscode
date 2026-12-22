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
