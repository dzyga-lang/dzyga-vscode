const vscode = require('vscode');

// Какой значок показать рядом с объявлением.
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

module.exports = { KINDS };
