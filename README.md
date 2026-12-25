# Dzyga for VS Code

Support for the [Dzyga](https://github.com/dzyga-lang/dzyga) language: `.dzg` files and `Spinfile`.

## Features

- Highlighting, including code inside `#{}` and ` ```dzyga ` blocks in Markdown. Things the language does not have (`'text'`, `;`, `||=`, `**`, names with non-ASCII letters) are marked as errors.
- Indentation, bracket pairs, comments with `Cmd+/`, block folding.
- Outline and go to symbol in the file with `Cmd+Shift+O`.
- Go to definition: `F12` or `Cmd`+click. Works for classes, methods, fields, constants, variables and parameters, also across files. In tests it also finds `let`, `matcher`, traits and fields of factories, `shared_examples` and parameters of `stub`. A field or a method that a macro made from a symbol, like `audited :theme`, leads to that symbol.
- `F12` on `new` leads to `def self.new` if the class or its parent has one, and on `super` to the method of the parent. Names of arguments in `User.new(...)` and `super(...)` lead to parameters or fields. `old` and `result` in `ensures` are words of the language, they lead nowhere.
- Find references: `Shift+F12`. Search for a definition in the whole project: `Cmd+T`.
- Snippets: `def`, `defn`, `class`, `struct`, `enum`, `module`, `error`, `if`, `ife`, `ift`, `while`, `for`, `case`, `begin`, `do`, `->`.
- The ▶ button and the "Dzyga: Run File" command. Errors, warnings and `panic` go to Problems.

Errors appear only after a run: `dzyga` has no command yet that checks a file without running it. There is no completion yet, it will come with the LSP, after stage 2b.

Navigation works on the text, there is no type checking yet. The type to the left of the dot is known from `User.new(...)`, `user : User` or the result of a method. If it is unknown, like `n` in `users.each { |n| n.name }`, we show all fields and methods with that name. If a name is declared both in this file and in others, we take this file.

Constructs that the compiler does not run yet are highlighted too, for example `config`.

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
npm test               # highlighting, indentation, Outline, navigation
npm run test:vscode    # a run in the real VS Code, its window will open
```

The tests check the highlighting against the examples and the word list from `../dzyga`. If that repository is not there, these checks are skipped.

`npm run test:vscode` takes VS Code from `/Applications` and `dzyga` from `../dzyga/target/debug`. The variables `VSCODE` and `DZYGA` set other paths.
