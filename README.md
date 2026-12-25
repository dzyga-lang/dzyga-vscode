# Dzyga for VS Code

Support for the [Dzyga](https://github.com/dzyga-lang/dzyga) language: `.dzg` files and `Spinfile`.

## Features

- Highlighting, including code inside `#{}` and ` ```dzyga ` blocks in Markdown. Things the language does not have (`'text'`, `;`, `||=`, `**`, names with non-ASCII letters) are marked as errors.
- Indentation, bracket pairs, comments with `Cmd+/`, block folding.
- Outline and go to symbol in the file with `Cmd+Shift+O`.
- Errors and warnings while you type, also in text that is not saved. In a project with `Spinfile` all its files are checked.
- Hover: the type of a variable, the header of a method, its errors and comment.
- Go to definition: `F12` or `Cmd`+click. Works for classes, methods, fields, constants, variables and parameters, also across files. In tests it also finds `let`, `matcher`, traits and fields of factories, `shared_examples` and parameters of `stub`. A field or a method that a macro made from a symbol, like `audited :theme`, leads to that symbol.
- `F12` on `new` leads to `def self.new` if the class or its parent has one, and on `super` to the method of the parent. Names of arguments in `User.new(...)` and `super(...)` lead to parameters or fields. `old` and `result` in `ensures` are words of the language, they lead nowhere.
- `F12` on a field in `on :test` of a `config` leads to the field, also in an included mixin. `:staging` after `on` and next to `Dzyga.env` leads to `environments` in `Spinfile`. `Sessions[key]?.name` of a `shared` table leads to the field of its values. `env`, `default:`, `prefix:`, `secret` and `on` in a `config` are words of the language, they lead nowhere.
- Find references: `Shift+F12`. Search for a definition in the whole project: `Cmd+T`.
- Snippets: `def`, `defn`, `class`, `struct`, `enum`, `module`, `error`, `if`, `ife`, `ift`, `while`, `for`, `case`, `begin`, `do`, `->`.
- The ▶ button and the "Dzyga: Run File" command. Errors, warnings and `panic` go to Problems.

Errors, hover and types in go to definition come from the language server, `dzyga lsp`. The extension starts it by itself if `dzyga` is found (see "Installation") and has this command: look for `dzyga lsp` in `dzyga --help`. Without it errors appear only after a run, there is no hover, and everything else works the same. The server runs macros of the program, so it does not start in a folder that is not trusted.

There is no completion yet.

Go to definition asks the server first. If it does not answer, and always for references and symbols, navigation works on the text. Then the type to the left of the dot is known from `User.new(...)`, `user : User` or the result of a method. If it is unknown, like `n` in `users.each { |n| n.name }`, we show all fields and methods with that name. If a name is declared both in this file and in others, we take this file.

Constructs that the compiler does not run yet are highlighted too, for example `supervisor`.

After a long `in` branch, the next branch has to be moved left by hand.

## Installation

```bash
npm install
npm run package
code --install-extension dzyga-0.1.0.vsix
```

If `dzyga` is not in `PATH`, set the path in the settings:

```json
"dzyga.path": "~/Projects/dzyga/target/debug/dzyga"
```

## Development

```bash
npm test               # highlighting, indentation, Outline, navigation, the server
npm run test:vscode    # a run in the real VS Code, its window will open
```

The tests check the highlighting against the examples and the word list from `../dzyga`. If that repository is not there, these checks are skipped.

`npm test` talks to the real `dzyga lsp` from `../dzyga/target/debug`, and without it these checks are skipped. `npm run test:vscode` takes VS Code from `/Applications` and `dzyga` from `../dzyga/target/debug`. The variables `VSCODE` and `DZYGA` set other paths.
