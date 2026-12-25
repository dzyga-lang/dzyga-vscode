const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vscode = require('vscode');

/** Full path to the command from the setting, or `undefined` if there is no such command. */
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

module.exports = { findCommand };
