const vscode = require('vscode');
const { Project } = require('./project');
const { KINDS } = require('./kinds');

const FILES = '**/{*.dzg,Spinfile}';
const IGNORED = '**/{node_modules,target,.git}/**';

/** Переход к объявлению (F12), поиск использований (Shift+F12) и символы проекта (Cmd+T). */
function registerNavigation(context) {
  const files = new ProjectFiles();
  const watcher = vscode.workspace.createFileSystemWatcher(FILES);
  context.subscriptions.push(
    watcher,
    watcher.onDidCreate((uri) => files.changed(uri)),
    watcher.onDidChange((uri) => files.changed(uri)),
    watcher.onDidDelete((uri) => files.changed(uri)),
    // Несохранённые правки пропали вместе с вкладкой: дальше верим диску.
    vscode.workspace.onDidCloseTextDocument(({ uri }) => files.changed(uri)),
    vscode.workspace.onDidChangeWorkspaceFolders(() => files.reset()),

    vscode.languages.registerDefinitionProvider('dzyga', {
      provideDefinition: async (document, position) => {
        const project = await files.load(document);
        return files.locations(project.definitions(document.uri.toString(), document.offsetAt(position)));
      },
    }),
    vscode.languages.registerReferenceProvider('dzyga', {
      provideReferences: async (document, position, { includeDeclaration }) => {
        const project = await files.load(document);
        const offset = document.offsetAt(position);
        return files.locations(project.references(document.uri.toString(), offset, includeDeclaration));
      },
    }),
    vscode.languages.registerWorkspaceSymbolProvider({
      provideWorkspaceSymbols: async (query) => {
        const project = await files.load();
        return project.symbols(query).map(
          (d) => new vscode.SymbolInformation(d.name, KINDS[d.kind], d.owner, files.location(d)),
        );
      },
    }),
  );
}

/** Держит разобранными файлы проекта. Читает их при первом запросе, потом только изменённые. */
class ProjectFiles {
  constructor() {
    this.reset();
  }

  reset() {
    this.project = new Project();
    this.lines = new Map();
    this.versions = new Map();
    this.stale = new Map();
    this.found = undefined;
    this.guest = undefined;
  }

  changed(uri) {
    this.stale.set(uri.toString(), uri);
  }

  async load(current) {
    this.found ??= vscode.workspace.findFiles(FILES, IGNORED).then((uris) => uris.forEach((uri) => this.changed(uri)));
    await this.found;

    const stale = [...this.stale.values()];
    this.stale.clear();
    await Promise.all(stale.map((uri) => this.read(uri)));

    // Старая версия файла из окна diff и новая вкладка без имени в проект не входят,
    // их разбираем, только если спрашивают про них самих.
    if (this.guest && this.guest !== current?.uri.toString()) {
      this.forget(this.guest);
      this.guest = undefined;
    }
    // В открытых файлах могут быть несохранённые правки.
    for (const document of vscode.workspace.textDocuments) {
      if (document.languageId !== 'dzyga') continue;
      const file = document.uri.toString();
      if (document.uri.scheme !== 'file' && !vscode.workspace.getWorkspaceFolder(document.uri)) {
        if (document !== current) continue;
        this.guest = file;
      }
      if (this.versions.get(file) !== document.version) {
        this.set(file, document.getText());
        this.versions.set(file, document.version);
      }
    }
    return this.project;
  }

  async read(uri) {
    const file = uri.toString();
    this.versions.delete(file);
    try {
      this.set(file, new TextDecoder().decode(await vscode.workspace.fs.readFile(uri)));
    } catch {
      // Файл удалили.
      this.forget(file);
    }
  }

  forget(file) {
    this.project.delete(file);
    this.lines.delete(file);
    this.versions.delete(file);
  }

  set(file, text) {
    this.project.set(file, text);
    const starts = [0];
    for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
    this.lines.set(file, starts);
  }

  locations(items) {
    return items.map((item) => this.location(item));
  }

  location({ file, start, end }) {
    const starts = this.lines.get(file);
    const line = starts.findLastIndex((s) => s <= start);
    const column = start - starts[line];
    return new vscode.Location(vscode.Uri.parse(file), new vscode.Range(line, column, line, column + end - start));
  }
}

module.exports = { registerNavigation };
