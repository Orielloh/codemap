import { posix } from "node:path";
import ts from "typescript";
import { AnalysisInputError, isJavaScriptSource, isTypeScriptSource } from "./input.js";

export const root = "/repo";
export const relativePath = (file: string) => posix.relative(root, file);

export interface Configuration {
  readonly path: string;
  readonly options: ts.CompilerOptions;
}

function patterns(directory: string, specs: readonly string[]): string[] {
  return specs.map((spec) => {
    const path = posix.resolve(directory, spec.replaceAll("\\", "/"));
    return /[.*?]/.test(posix.basename(path)) ? path : `${path}/**/*`;
  });
}

function configHost(files: ReadonlyMap<string, string>): ts.ParseConfigFileHost {
  return {
    getCurrentDirectory: () => root,
    useCaseSensitiveFileNames: true,
    fileExists: (path) => files.has(path),
    readFile: (path) => files.get(path),
    readDirectory(directory, extensions, excludes, includes) {
      const include = patterns(directory, includes);
      const exclude = patterns(directory, excludes ?? []);
      const paths: string[] = [];
      for (const file of files.keys()) {
        if (!extensions.some((ext) => file.endsWith(ext))) continue;
        if (
          include.some((pattern) => posix.matchesGlob(file, pattern)) &&
          !exclude.some((pattern) => posix.matchesGlob(file, pattern))
        )
          paths.push(file);
      }
      return paths;
    },
    onUnRecoverableConfigFileDiagnostic(diagnostic) {
      throw new AnalysisInputError(`Cannot read project configuration (TS${diagnostic.code}).`);
    },
  };
}

function packageName(text: string, path: string): string | undefined {
  let manifest: unknown;
  try {
    manifest = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (cause) {
    throw new AnalysisInputError(`Invalid package manifest: ${relativePath(path)}`, { cause });
  }
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    throw new AnalysisInputError(`Expected an object in ${relativePath(path)}`);
  }
  if (!("name" in manifest)) return undefined;
  if (typeof manifest.name !== "string" || !/^(@[\w.-]+\/)?[\w-][\w.-]*$/.test(manifest.name)) {
    throw new AnalysisInputError(`Invalid package name in ${relativePath(path)}`);
  }
  return manifest.name;
}

export function loadConfiguration(files: ReadonlyMap<string, string>, entry: string) {
  const host = configHost(files);
  const owners = new Map<string, Configuration>();
  const packages = new Map<string, string>();
  const outputs = new Map<string, string>();
  const visited = new Set<string>();
  const visiting = new Set<string>();

  function visit(path: string): Configuration {
    if (!files.has(path))
      throw new AnalysisInputError(`Missing project configuration: ${relativePath(path)}`);
    if (visiting.has(path))
      throw new AnalysisInputError(`Circular project reference: ${relativePath(path)}`);
    if (visiting.size + visited.size >= 256)
      throw new AnalysisInputError("Too many referenced projects.");
    visiting.add(path);
    const parsed = ts.getParsedCommandLineOfConfigFile(path, {}, host);
    if (!parsed || parsed.errors.length) {
      throw new AnalysisInputError(
        `Invalid configuration in ${relativePath(path)} (TS${parsed?.errors[0]?.code}).`,
      );
    }
    for (const ref of parsed.projectReferences ?? []) {
      const target = ts.resolveProjectReferencePath(ref);
      if (!visited.has(target)) visit(target);
    }
    const directory = posix.dirname(path);
    const manifestPath = posix.join(directory, "package.json");
    const manifest = files.get(manifestPath);
    const name = manifest === undefined ? undefined : packageName(manifest, manifestPath);
    if (name) {
      if (packages.has(name) && packages.get(name) !== directory) {
        throw new AnalysisInputError(`Ambiguous workspace package: ${name}`);
      }
      packages.set(name, directory);
    }
    const config = { path, options: parsed.options };
    const allowJs = Boolean(parsed.options.allowJs);
    for (const file of parsed.fileNames) {
      if (
        !files.has(file) ||
        (!isTypeScriptSource(file) && !(allowJs && isJavaScriptSource(file)))
      ) {
        throw new AnalysisInputError(`Missing or unsupported source: ${relativePath(file)}`);
      }
      // A solution-level include may also cover a more specific referenced project.
      const previous = owners.get(file);
      if (previous) {
        const other = posix.dirname(previous.path);
        if (
          other === directory ||
          !file.startsWith(`${other}/`) ||
          !file.startsWith(`${directory}/`)
        ) {
          throw new AnalysisInputError(`Ambiguous project owner for ${relativePath(file)}`);
        }
        if (other.length > directory.length) continue;
      }
      owners.set(file, config);
      if (!name || !parsed.options.outDir) continue;
      for (const output of ts.getOutputFileNames(parsed, file, false)) {
        if (outputs.has(output) && outputs.get(output) !== file) {
          throw new AnalysisInputError(`Ambiguous compiler output: ${relativePath(output)}`);
        }
        outputs.set(output, file);
      }
    }
    visiting.delete(path);
    visited.add(path);
    return config;
  }
  const primary = visit(entry);
  return { primary, owners, packages, outputs };
}
