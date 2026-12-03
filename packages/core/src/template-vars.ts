function lookupVariablePath(
  variables: Readonly<Record<string, unknown>>,
  path: string,
): unknown {
  if (Object.prototype.hasOwnProperty.call(variables, path)) {
    return variables[path];
  }
  const segments = path.split(".");
  let current: unknown = variables;
  for (const seg of segments) {
    if (current === null || current === undefined || typeof current !== "object") {
      return undefined;
    }
    const record = current as Record<string, unknown>;
    if (!Object.prototype.hasOwnProperty.call(record, seg)) {
      return undefined;
    }
    current = record[seg];
  }
  return current;
}

/**
 * Performs zero-dependency `{{ var }}` placeholder interpolation for daily-note and document templates.
 */
export function renderTemplateVariables(
  template: string,
  variables: Readonly<Record<string, string | number | boolean | null | undefined>>,
): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_full, key: string) => {
    const resolved = lookupVariablePath(variables, key);
    if (resolved === undefined || resolved === null) {
      return "";
    }
    if (typeof resolved === "string") return resolved;
    if (typeof resolved === "number" || typeof resolved === "boolean") return String(resolved);
    return "";
  });
}
