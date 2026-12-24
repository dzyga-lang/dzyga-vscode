// Runs the check in the installed VS Code with a separate clean profile.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const code = process.env.VSCODE ?? '/Applications/Visual Studio Code.app/Contents/MacOS/Code';
const root = path.join(__dirname, '../..');
const dzyga = process.env.DZYGA ?? path.join(root, '../dzyga/target/debug/dzyga');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'dzyga-'));
const files = path.join(temp, 'folder with a space φ');
fs.mkdirSync(path.join(files, '.vscode'), { recursive: true });
fs.writeFileSync(path.join(files, '.vscode/settings.json'), JSON.stringify({ 'dzyga.path': dzyga }));
fs.writeFileSync(path.join(files, 'warning.dzg'), 'n = 5\nfor n in 1..2\n  puts n\nend\nputs 1 / 0\n');
fs.writeFileSync(path.join(files, 'broken.dzg'), 'puts "a"\nτιμή = 2;\n');
fs.writeFileSync(path.join(files, 'user.dzg'), 'class User\r\n  name : String\r\nend\r\n');
fs.writeFileSync(path.join(files, 'main.dzg'), 'user = User.new(name: "Anya")\nputs user.name\n');

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const { status } = spawnSync(code, [
  files,
  `--extensionDevelopmentPath=${root}`,
  `--extensionTestsPath=${path.join(__dirname, 'suite.js')}`,
  `--user-data-dir=${path.join(temp, 'u')}`,
  `--extensions-dir=${path.join(temp, 'e')}`,
  '--disable-workspace-trust', '--skip-welcome', '--skip-release-notes', '--disable-updates',
], { stdio: 'inherit', env, timeout: 90_000 });
fs.rmSync(temp, { recursive: true, force: true });
process.exit(status ?? 1);
