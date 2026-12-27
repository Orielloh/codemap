import ts from "typescript";
import { type loadConfiguration, root } from "./configuration.js";
import { AnalysisInputError, isJavaScriptSource, isTypeScriptSource } from "./input.js";
import { staticDeclarations } from "./static-declarations.js";

type Workspace = ReturnType<typeof loadConfiguration>;

// Emulate only packages belonging to the selected project graph. No reads from installed dependencies.
function workspaceHost(files: ReadonlyMap<string, string>, workspace: Workspace) {
  function sourcePath(path: string): string {
    const match = /^\/repo\/node_modules\/((?:@[^/]+\/)?[^/]+)(\/.*)$/.exec(path);
    const directory = match?.[1] && workspace.packages.get(match[1]);
    const real = directory && match ? directory + match[2] : path;
    return workspace.outputs.get(real) ?? real;
  }
  return {
    sourcePath,
    fileExists: (path: string) => files.has(sourcePath(path)),
    readFile: (path: string) => files.get(sourcePath(path)),
  };
}

export function buildProgram(
  files: ReadonlyMap<string, string>,
  workspace: Workspace,
  previous: ReadonlyMap<string, ts.SourceFile>,
  signal?: AbortSignal,
) {
  const lookup = workspaceHost(files, workspace);
  const sources = new Map<string, ts.SourceFile>();
  const resolutions = new Map<ts.StringLiteralLike, ts.ResolvedModuleFull>();
  const caches = new Map<ts.CompilerOptions, ts.ModuleResolutionCache>();
  const owners = new Map(workspace.owners);
  const owner = (path: string) => owners.get(path) ?? workspace.primary;

  // Map iteration visits newly added entries. Discover static imports without a recursive
  // compiler walk, which exhausts the call stack on long dependency chains.
  for (const [path, config] of owners) {
    signal?.throwIfAborted();
    const text = files.get(path);
    if (text === undefined) throw new AnalysisInputError("Missing project source.");
    const { options } = config;
    const cached = previous.get(path);
    const format = ts.getImpliedNodeFormatForFile(path, undefined, lookup, options);
    const source =
      cached?.text === text &&
      cached.impliedNodeFormat === format &&
      cached.languageVersion === (options.target ?? ts.ScriptTarget.Latest)
        ? cached
        : ts.createSourceFile(
            path,
            text,
            {
              languageVersion: options.target ?? ts.ScriptTarget.Latest,
              ...(format !== undefined ? { impliedNodeFormat: format } : {}),
            },
            true,
          );
    sources.set(path, source);
    let cache = caches.get(options);
    if (!cache) {
      cache = ts.createModuleResolutionCache(root, (name) => name, options);
      caches.set(options, cache);
    }
    for (const { literal } of staticDeclarations(source)) {
      const mode = ts.getModeForUsageLocation(source, literal, options);
      const { resolvedModule } = ts.resolveModuleName(
        literal.text,
        path,
        options,
        lookup,
        cache,
        undefined,
        mode,
      );
      if (!resolvedModule) continue;
      const file = lookup.sourcePath(resolvedModule.resolvedFileName);
      if (
        !files.has(file) ||
        (!isTypeScriptSource(file) && !(Boolean(options.allowJs) && isJavaScriptSource(file)))
      )
        continue;
      resolutions.set(literal, {
        ...resolvedModule,
        resolvedFileName: file,
        isExternalLibraryImport: false,
      });
      if (!owners.has(file)) owners.set(file, config);
    }
  }
  const host: ts.CompilerHost = {
    ...lookup,
    getCurrentDirectory: () => root,
    getCanonicalFileName: (name) => name,
    getDefaultLibFileName: () => "lib.d.ts",
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
    writeFile() {
      throw new Error("Project analysis cannot emit files");
    },
    getSourceFile: (path) => sources.get(path),
    resolveModuleNameLiterals: (literals) =>
      literals.map((literal) => ({ resolvedModule: resolutions.get(literal) })),
  };
  const program = ts.createProgram(
    [...owners.keys()].sort(),
    {
      ...workspace.primary.options,
      noEmit: true,
      noLib: true,
      noResolve: true,
      types: [],
    },
    host,
  );
  return { program, sources, owner, resolutions };
}
