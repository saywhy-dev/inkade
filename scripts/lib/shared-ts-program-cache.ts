import { resolve } from "node:path";
import ts from "typescript";

export interface SharedTsProgramCache {
  readonly createHost: (options: ts.CompilerOptions) => ts.CompilerHost;
  readonly getCachedSourceFileByPath: (absPath: string) => ts.SourceFile | undefined;
}

/**
 * Shares filesystem probes, module-resolution caches, and parsed `ts.SourceFile` ASTs across
 * multiple `ts.createProgram` calls inside one read-only governance scan.
 *
 * Only safe when the underlying workspace files are not mutated during the lifetime of the cache.
 */
export function createSharedTsProgramCache(repoRoot: string): SharedTsProgramCache {
  const baseHost = ts.createCompilerHost({});
  const fileExistsCache = new Map<string, boolean>();
  const readFileCache = new Map<string, string | undefined>();
  const dirExistsCache = new Map<string, boolean>();
  const realpathCache = new Map<string, string>();
  const directoriesCache = new Map<string, string[]>();
  const sourceFileByKey = new Map<string, ts.SourceFile>();
  const sourceFileByAbsPath = new Map<string, ts.SourceFile>();
  const moduleResolutionCaches = new Map<string, ts.ModuleResolutionCache>();

  const cachedFileExists = (fileName: string): boolean => {
    const cached = fileExistsCache.get(fileName);
    if (cached !== undefined) return cached;
    const exists = baseHost.fileExists(fileName);
    fileExistsCache.set(fileName, exists);
    return exists;
  };

  const cachedReadFile = (fileName: string): string | undefined => {
    if (readFileCache.has(fileName)) return readFileCache.get(fileName);
    const content = baseHost.readFile(fileName);
    readFileCache.set(fileName, content);
    return content;
  };

  const cachedDirectoryExists = (dirName: string): boolean => {
    const cached = dirExistsCache.get(dirName);
    if (cached !== undefined) return cached;
    const exists = baseHost.directoryExists?.(dirName) ?? ts.sys.directoryExists(dirName);
    dirExistsCache.set(dirName, exists);
    return exists;
  };

  const cachedRealpath = (path: string): string => {
    const cached = realpathCache.get(path);
    if (cached !== undefined) return cached;
    const resolved = baseHost.realpath ? baseHost.realpath(path) : path;
    realpathCache.set(path, resolved);
    return resolved;
  };

  const cachedGetDirectories = (dirName: string): string[] => {
    const cached = directoriesCache.get(dirName);
    if (cached !== undefined) return cached;
    const dirs = baseHost.getDirectories?.(dirName) ?? ts.sys.getDirectories(dirName);
    directoriesCache.set(dirName, dirs);
    return dirs;
  };

  const getModuleResolutionCache = (options: ts.CompilerOptions): ts.ModuleResolutionCache => {
    const key = JSON.stringify({
      moduleResolution: options.moduleResolution,
      module: options.module,
      paths: options.paths,
      baseUrl: options.baseUrl,
      rootDirs: options.rootDirs,
      customConditions: options.customConditions,
      resolvePackageJsonExports: options.resolvePackageJsonExports,
      resolvePackageJsonImports: options.resolvePackageJsonImports,
      types: options.types,
      typeRoots: options.typeRoots,
    });
    const existing = moduleResolutionCaches.get(key);
    if (existing) return existing;
    const created = ts.createModuleResolutionCache(repoRoot, (s) => s, options);
    moduleResolutionCaches.set(key, created);
    return created;
  };

  const createHost = (options: ts.CompilerOptions): ts.CompilerHost => {
    const host = ts.createCompilerHost(options);
    const mrCache = getModuleResolutionCache(options);
    host.fileExists = cachedFileExists;
    host.readFile = cachedReadFile;
    host.directoryExists = cachedDirectoryExists;
    host.realpath = cachedRealpath;
    host.getDirectories = cachedGetDirectories;
    host.getSourceFile = (
      fileName: string,
      languageVersionOrOptions: ts.ScriptTarget | ts.CreateSourceFileOptions,
    ): ts.SourceFile | undefined => {
      const lv =
        typeof languageVersionOrOptions === "number"
          ? languageVersionOrOptions
          : languageVersionOrOptions.languageVersion;
      const mode =
        typeof languageVersionOrOptions === "number"
          ? undefined
          : languageVersionOrOptions.impliedNodeFormat;
      const jsDocMode =
        typeof languageVersionOrOptions === "number"
          ? undefined
          : languageVersionOrOptions.jsDocParsingMode;
      const absPath = resolve(fileName);
      const cacheKey = `${absPath}\0${lv}\0${mode ?? ""}\0${jsDocMode ?? ""}`;
      const hit = sourceFileByKey.get(cacheKey);
      if (hit) return hit;
      const text = cachedReadFile(fileName);
      if (text === undefined) return undefined;
      const sf = ts.createSourceFile(fileName, text, languageVersionOrOptions);
      sourceFileByKey.set(cacheKey, sf);
      if (!sourceFileByAbsPath.has(absPath)) {
        sourceFileByAbsPath.set(absPath, sf);
      }
      return sf;
    };
    host.resolveModuleNameLiterals = (
      moduleLiterals,
      containingFile,
      _redirectedReference,
      compilerOptions,
    ) =>
      moduleLiterals.map((literal) =>
        ts.resolveModuleName(literal.text, containingFile, compilerOptions, host, mrCache),
      );
    return host;
  };

  return {
    createHost,
    getCachedSourceFileByPath: (absPath: string) => sourceFileByAbsPath.get(resolve(absPath)),
  };
}
