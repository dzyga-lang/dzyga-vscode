const { execFile, spawn } = require('node:child_process');

/** After this many ends in a row the server is not started again. */
const MAX_ENDS = 5;
const SOON = 60_000;
/** A slow macro must not hold go to definition and the start of a program. */
const LIMIT = 2000;

/** Whether this `dzyga` has the language server. Older versions have the same version number. */
function hasServer(command) {
  return new Promise((resolve) => {
    execFile(command, ['--help'], { timeout: 10_000 }, (error, stdout) => {
      resolve(!error && /\bdzyga lsp\b/.test(stdout));
    });
  });
}

/** Splits the output of the server into messages. */
class Reader {
  constructor(onMessage) {
    this.onMessage = onMessage;
    this.data = Buffer.alloc(0);
  }

  push(chunk) {
    this.data = Buffer.concat([this.data, chunk]);
    for (;;) {
      const end = this.data.indexOf('\r\n\r\n');
      if (end < 0) return;
      const length = Number(/^Content-Length: *(\d+)/im.exec(this.data.toString('latin1', 0, end))?.[1]);
      if (Number.isNaN(length)) throw new Error('the server sent something that is not a message');
      const start = end + 4;
      if (this.data.length < start + length) return;
      const text = this.data.toString('utf8', start, start + length);
      this.data = this.data.subarray(start + length);
      this.onMessage(JSON.parse(text));
    }
  }
}

/**
 * Talks to `dzyga lsp`. Keeps the texts of the open files, so if the server ends by itself, a new
 * one gets them. While there is no server, every answer is `null`.
 */
class Client {
  /** `onProblems(uri, diagnostics)` is called for one file, `onEnd()` when nothing is known. */
  constructor({ command, cwd, onProblems, onEnd, limit = LIMIT }) {
    Object.assign(this, { command, cwd, onProblems, onEnd, limit });
    this.documents = new Map();
    this.waiting = new Map();
    this.ends = [];
    this.lastId = 0;
    this.isStopped = false;
  }

  /** `false` if the server did not start. */
  async start() {
    if (this.isStopped) return false;
    const server = spawn(this.command, ['lsp'], { cwd: this.cwd, stdio: ['pipe', 'pipe', 'ignore'] });
    this.server = server;
    server.on('error', () => this.ended(server));
    server.on('exit', () => this.ended(server));
    // A write to a server that has just ended.
    server.stdin.on('error', () => {});
    const reader = new Reader((message) => this.receive(message));
    server.stdout.on('data', (chunk) => {
      try {
        reader.push(chunk);
      } catch {
        server.kill();
      }
    });

    const answer = await this.send('initialize', { processId: process.pid, rootUri: null, capabilities: {} });
    if (!answer || this.server !== server) return false;
    this.isReady = true;
    this.notify('initialized', {});
    for (const [uri, document] of this.documents) this.sendOpen(uri, document);
    return true;
  }

  ended(server) {
    if (this.server !== server) return;
    this.server = undefined;
    this.isReady = false;
    for (const resolve of this.waiting.values()) resolve(null);
    this.waiting.clear();
    this.onEnd();
    if (this.isStopped) return;
    const now = Date.now();
    this.ends = [...this.ends.filter((at) => now - at < SOON), now];
    if (this.ends.length < MAX_ENDS) this.start();
  }

  receive(message) {
    if (message.method === 'textDocument/publishDiagnostics') {
      this.onProblems(message.params.uri, message.params.diagnostics);
    } else if (message.method && message.id !== undefined) {
      const error = { code: -32601, message: 'not supported' };
      this.write({ id: message.id, error });
    } else if (this.waiting.has(message.id)) {
      const resolve = this.waiting.get(message.id);
      this.waiting.delete(message.id);
      resolve(message.result ?? null);
    }
  }

  write(message) {
    const text = JSON.stringify({ jsonrpc: '2.0', ...message });
    this.server?.stdin.write(`Content-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`);
  }

  /** The result, or `null` if there is an error, no server, or no answer in `limit` milliseconds. */
  send(method, params, limit) {
    if (!this.server) return Promise.resolve(null);
    const id = ++this.lastId;
    return new Promise((resolve) => {
      const timer = limit && setTimeout(() => this.receive({ id }), limit);
      this.waiting.set(id, (result) => {
        clearTimeout(timer);
        resolve(result);
      });
      this.write({ id, method, params });
    });
  }

  notify(method, params) {
    if (this.isReady) this.write({ method, params });
  }

  sendOpen(uri, { version, text }) {
    this.notify('textDocument/didOpen', { textDocument: { uri, languageId: 'dzyga', version, text } });
  }

  open(uri, version, text) {
    const document = { version, text };
    this.documents.set(uri, document);
    this.sendOpen(uri, document);
  }

  change(uri, version, text) {
    if (!this.documents.has(uri)) return;
    this.documents.set(uri, { version, text });
    this.notify('textDocument/didChange', { textDocument: { uri, version }, contentChanges: [{ text }] });
  }

  close(uri) {
    if (this.documents.delete(uri)) this.notify('textDocument/didClose', { textDocument: { uri } });
  }

  /** Files on the disk are different now. `type` is 1 for a new file, 2 for a change, 3 for none. */
  changedOnDisk(uri, type) {
    this.notify('workspace/didChangeWatchedFiles', { changes: [{ uri, type }] });
  }

  async ask(method, uri, position) {
    if (!this.isReady || !this.documents.has(uri)) return null;
    return this.send(method, { textDocument: { uri }, position }, this.limit);
  }

  /** Places `{ uri, range }`. */
  async definition(uri, position) {
    return (await this.ask('textDocument/definition', uri, position)) ?? [];
  }

  hover(uri, position) {
    return this.ask('textDocument/hover', uri, position);
  }

  async stop() {
    this.isStopped = true;
    const { server } = this;
    if (!server) return;
    const end = new Promise((resolve) => server.once('exit', resolve));
    const timer = setTimeout(() => server.kill(), 1000);
    if (this.isReady) await this.send('shutdown', undefined, 1000);
    this.notify('exit');
    server.stdin.end();
    await end;
    clearTimeout(timer);
  }
}

module.exports = { Client, Reader, hasServer };
