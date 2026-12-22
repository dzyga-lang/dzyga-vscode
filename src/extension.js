const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vscode = require('vscode');
const { findSymbols } = require('./symbols');

const Kind = vscode.SymbolKind;
const KINDS = {
  class: Kind.Class,
  struct: Kind.Struct,
  enum: Kind.Enum,
  module: Kind.Module,
  mixin: Kind.Interface,
  actor: Kind.Class,
  error: Kind.Event,
  config: Kind.Object,
  supervisor: Kind.Class,
  extend: Kind.Namespace,
  patch: Kind.Namespace,
  method: Kind.Method,
  function: Kind.Function,
  macro: Kind.Function,
  decorator: Kind.Function,
  constant: Kind.Constant,
  field: Kind.Field,
  variant: Kind.EnumMember,
};

function activate(context) {
  context.subscriptions.push(
    vscode.commands.registerCommand('dzyga.run', runCurrentFile),
    vscode.languages.registerDocumentSymbolProvider('dzyga', {
      provideDocumentSymbols: (document) => toSymbols(document, findSymbols(document.getText())),
    }),
    vscode.tasks.registerTaskProvider('dzyga', {
      provideTasks: () => [],
      resolveTask: ({ definition, scope }) => {
        const folder = typeof scope === 'object' ? scope : undefined;
        const command = findCommand(folder);
        return command && runTask(definition, command, folder);
      },
    }),
  );
}

function toSymbols(document, found) {
  return found.map((item) => {
    const start = new vscode.Position(item.line, item.column);
    const range = new vscode.Range(
      document.lineAt(item.line).range.start,
      document.lineAt(item.endLine).range.end,
    );
    const symbol = new vscode.DocumentSymbol(
      item.name,
      item.detail,
      KINDS[item.kind],
      range,
      new vscode.Range(start, start.translate(0, item.name.length)),
    );
    symbol.children = toSymbols(document, item.children);
    return symbol;
  });
}

async function runCurrentFile(uri) {
  const document = uri instanceof vscode.Uri
    ? await vscode.workspace.openTextDocument(uri)
    : vscode.window.activeTextEditor?.document;
  if (document?.languageId !== 'dzyga') return;
  if (document.uri.scheme !== 'file') {
    vscode.window.showWarningMessage('Dzyga: сначала сохрани файл на диск.');
    return;
  }
  if (document.isDirty && !(await document.save())) return;

  const folder = vscode.workspace.getWorkspaceFolder(document.uri);
  const command = findCommand(folder);
  if (!command) {
    const settings = 'Открыть настройку';
    const answer = await vscode.window.showErrorMessage(
      'Dzyga: команда `dzyga` не найдена. Собери её через `cargo build` и укажи путь в `dzyga.path`.',
      settings,
    );
    if (answer) vscode.commands.executeCommand('workbench.action.openSettings', 'dzyga.path');
    return;
  }
  const definition = { type: 'dzyga', file: document.uri.fsPath };
  return vscode.tasks.executeTask(runTask(definition, command, folder));
}

function runTask(definition, command, folder) {
  // Файл передаём аргументом без оболочки: пробелы и кавычки в пути ничего не сломают.
  const cwd = folder?.uri.fsPath ?? path.dirname(definition.file);
  const task = new vscode.Task(
    definition,
    folder ?? vscode.TaskScope.Workspace,
    `run ${path.basename(definition.file)}`,
    'dzyga',
    new vscode.ProcessExecution(command, ['run', definition.file], { cwd }),
    ['$dzyga', '$dzyga-warnings'],
  );
  task.presentationOptions = { clear: true, reveal: vscode.TaskRevealKind.Always };
  return task;
}

/** Полный путь к команде из настройки или `undefined`, если её нет. */
function findCommand(folder) {
  const root = (folder ?? vscode.workspace.workspaceFolders?.[0])?.uri.fsPath;
  let command = vscode.workspace.getConfiguration('dzyga', folder).get('path').trim() || 'dzyga';
  command = command.replace(/^~(?=[/\\])/, () => os.homedir());
  if (root) command = command.replaceAll('${workspaceFolder}', () => root);

  if (/[/\\]/.test(command)) {
    return [path.resolve(root ?? '', command)].flatMap(withExtension).find(isExecutable);
  }
  return (process.env.PATH ?? '')
    .split(path.delimiter)
    .filter(Boolean)
    .flatMap((dir) => withExtension(path.join(dir, command)))
    .find(isExecutable);
}

function withExtension(file) {
  return process.platform === 'win32' && !path.extname(file) ? [`${file}.exe`] : [file];
}

function isExecutable(file) {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

module.exports = { activate };
