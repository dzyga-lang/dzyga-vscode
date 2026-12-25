const fs = require('node:fs');
const vscode = require('vscode');
const { Client, hasServer } = require('./client');
const { findCommand } = require('./command');

const SCHEMES = ['file', 'untitled'];
const CREATED = 1;
const CHANGED = 2;
const DELETED = 3;

/**
 * Errors while typing, go to definition by types, and hover: all of it comes from `dzyga lsp`.
 * If there is no command, or it is old, nothing here works, and the rest of the extension does.
 */
class Server {
  constructor(context) {
    this.found = vscode.languages.createDiagnosticCollection('dzyga-lsp');
    const watcher = vscode.workspace.createFileSystemWatcher('**/{*.dzg,Spinfile}');
    const changed = (type) => (uri) => this.client?.changedOnDisk(uri.toString(), type);
    context.subscriptions.push(
      this.found,
      watcher,
      watcher.onDidCreate(changed(CREATED)),
      watcher.onDidChange(changed(CHANGED)),
      watcher.onDidDelete(changed(DELETED)),
      vscode.workspace.onDidOpenTextDocument((document) => {
        if (!isOurs(document)) return;
        this.client?.open(document.uri.toString(), document.version, document.getText());
        // The command could have been built since the last time.
        if (!this.client) this.start();
      }),
      vscode.workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
        if (!isOurs(document) || !contentChanges.length) return;
        this.client?.change(document.uri.toString(), document.version, document.getText());
      }),
      vscode.workspace.onDidCloseTextDocument(({ uri }) => this.client?.close(uri.toString())),
      vscode.workspace.onDidGrantWorkspaceTrust(() => this.start()),
      vscode.workspace.onDidChangeConfiguration(async (event) => {
        if (!event.affectsConfiguration('dzyga.path')) return;
        await this.stop();
        this.start();
      }),
      vscode.languages.registerHoverProvider('dzyga', {
        provideHover: (document, position) => this.hover(document, position),
      }),
    );
    this.start();
  }

  get isRunning() {
    return Boolean(this.client?.isReady);
  }

  /** Waits until the last text is checked: the server answers only after that. */
  async settle(document) {
    await this.client?.hover(document.uri.toString(), { line: 0, character: 0 });
  }

  hasErrors(uri) {
    const problems = this.found.get(uri) ?? [];
    return problems.some(({ severity }) => severity === vscode.DiagnosticSeverity.Error);
  }

  start() {
    this.starting = (this.starting ?? Promise.resolve()).then(() => this.startOnce());
    return this.starting;
  }

  async startOnce() {
    // The check runs macros, and this is the code of the folder.
    if (this.client || !vscode.workspace.isTrusted) return;
    const command = findCommand();
    if (!command) return;
    // An old command is asked again only after a new build.
    const version = `${command} ${fs.statSync(command).mtimeMs}`;
    if (this.old === version) return;
    if (!(await hasServer(command))) {
      this.old = version;
      return;
    }
    const client = new Client({
      command,
      cwd: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
      onProblems: (uri, problems) => {
        if (this.client === client) this.found.set(vscode.Uri.parse(uri), problems.map(toDiagnostic));
      },
      onEnd: () => {
        if (this.client === client) this.found.clear();
      },
    });
    this.client = client;
    for (const document of vscode.workspace.textDocuments) {
      if (isOurs(document)) client.open(document.uri.toString(), document.version, document.getText());
    }
    await client.start();
  }

  async stop() {
    await this.starting;
    const { client } = this;
    this.client = undefined;
    this.old = undefined;
    this.found.clear();
    await client?.stop();
  }

  async definition(document, position) {
    const places = (await this.client?.definition(document.uri.toString(), position)) ?? [];
    return places.map(({ uri, range }) => new vscode.Location(vscode.Uri.parse(uri), toRange(range)));
  }

  async hover(document, position) {
    const answer = await this.client?.hover(document.uri.toString(), position);
    if (!answer) return undefined;
    return new vscode.Hover(new vscode.MarkdownString(answer.contents.value), toRange(answer.range));
  }
}

/** An old version of a file from the diff window is not checked. */
function isOurs(document) {
  return document.languageId === 'dzyga' && SCHEMES.includes(document.uri.scheme);
}

function toRange({ start, end }) {
  return new vscode.Range(start.line, start.character, end.line, end.character);
}

function toDiagnostic({ range, message, severity, source }) {
  // In VS Code the numbers start from zero.
  const diagnostic = new vscode.Diagnostic(toRange(range), message, severity - 1);
  diagnostic.source = source;
  return diagnostic;
}

module.exports = { Server };
