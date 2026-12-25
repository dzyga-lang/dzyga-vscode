const vscode = require('vscode');

// Which icon to show next to a declaration.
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
  let: Kind.Variable,
  matcher: Kind.Function,
  shared_examples: Kind.Function,
};

module.exports = { KINDS };
