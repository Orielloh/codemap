export interface SourceRange {
  readonly start: number;
  readonly end: number;
}

export interface AnalysisContext {
  readonly repository: string;
  readonly revision: string;
  readonly analyzer: string;
}

export interface ProjectIndex extends AnalysisContext {
  readonly schemaVersion: 2;
  readonly scope:
    | "typescript-project"
    | "python-project"
    | "go-project"
    | "rust-project"
    | "polyglot-project";
  readonly evidence: "static";
  readonly config: string;
  readonly modules: readonly IndexedModule[];
}

export interface IndexedModule {
  readonly id: string;
  readonly path: string;
  readonly config: string;
  readonly length: number;
  readonly symbols: readonly IndexedSymbol[];
  readonly exports: readonly SymbolLink[];
  readonly dependencies: readonly ModuleDependency[];
  readonly references: readonly { readonly range: SourceRange; readonly target: string }[];
}

export interface IndexedSymbol {
  readonly id: string;
  readonly name: string;
  readonly declarations: readonly { readonly kind: string; readonly range: SourceRange }[];
}

export interface SymbolLink {
  readonly name: string;
  /** Canonical symbol or namespace module ID. Null when the checker cannot identify an indexed declaration. */
  readonly target: string | null;
}

export interface ModuleDependency {
  readonly id: string;
  readonly specifier: string;
  readonly kind: "import" | "re-export";
  readonly range: SourceRange;
  readonly typeOnly: boolean;
  readonly target: string | null;
  readonly bindings: readonly (SymbolLink & {
    readonly range: SourceRange;
    readonly typeOnly: boolean;
  })[];
}

export function moduleId(repository: string, path: string): string {
  return `module:${encodeURIComponent(repository)}/${path.split("/").map(encodeURIComponent).join("/")}`;
}

export function symbolId(module: string, name: string): string {
  return `${module}#${encodeURIComponent(name)}`;
}
