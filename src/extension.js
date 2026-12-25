const path = require('node:path');
const vscode = require('vscode');
const { findCommand } = require('./command');
const { KINDS } = require('./kinds');
const { registerNavigation } = require('./navigation');
const { Server } = require('./server');
const { findSymbols } = require('./symbols');

let server;

function activate(context) {
  server = new Server(context);
  registerNavigation(context, server);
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
    vscode.window.showWarningMessage('Dzyga: save the file to disk first.');
    return;
  }
  if (document.isDirty && !(await document.save())) return;

  const folder = vscode.workspace.getWorkspaceFolder(document.uri);
  const command = findCommand(folder);
  if (!command) {
    const settings = 'Open Setting';
    const answer = await vscode.window.showErrorMessage(
      'Dzyga: the `dzyga` command was not found. Build it with `cargo build` and set the path in `dzyga.path`.',
      settings,
    );
    if (answer) vscode.commands.executeCommand('workbench.action.openSettings', 'dzyga.path');
    return;
  }
  await server.settle(document);
  const definition = { type: 'dzyga', file: document.uri.fsPath };
  return vscode.tasks.executeTask(runTask(definition, command, folder));
}

/** What to look for in the output. The server has already shown what is known without a run. */
function matchers(file) {
  if (!server.isRunning) return ['$dzyga', '$dzyga-warnings'];
  return server.hasErrors(vscode.Uri.file(file)) ? [] : ['$dzyga'];
}

function runTask(definition, command, folder) {
  // The file is passed as an argument without a shell: spaces and quotes in the path break nothing.
  const cwd = folder?.uri.fsPath ?? path.dirname(definition.file);
  const task = new vscode.Task(
    definition,
    folder ?? vscode.TaskScope.Workspace,
    `run ${path.basename(definition.file)}`,
    'dzyga',
    new vscode.ProcessExecution(command, ['run', definition.file], { cwd }),
    matchers(definition.file),
  );
  task.presentationOptions = { clear: true, reveal: vscode.TaskRevealKind.Always };
  return task;
}

function deactivate() {
  return server?.stop();
}

module.exports = { activate, deactivate };
