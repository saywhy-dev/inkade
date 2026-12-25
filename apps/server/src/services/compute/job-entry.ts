/**
 * Unified desktop dual-binary compute entrypoint (`inkade-compute`).
 *
 * Dispatches `process.argv[2]` (`"pdf" | "parse" | "export"`) via dynamic import so running
 * one job kind avoids eagerly evaluating unrelated heavy codecs.
 */

export async function dispatchComputeEntry(args: readonly string[]): Promise<number> {
  const command = args[0];
  const rest = args.slice(1);
  if (command === "pdf") {
    const { runPdfJob } = await import("./job-pdf.ts");
    return await runPdfJob(rest);
  }
  if (command === "parse") {
    const { runParseJob } = await import("./job-parse.ts");
    return await runParseJob(rest);
  }
  if (command === "export") {
    const { runExportJob } = await import("./job-export.ts");
    return await runExportJob(rest);
  }
  process.stderr.write(
    `Unknown inkade-compute subcommand "${command ?? ""}"; expected "pdf", "parse", or "export"\n`,
  );
  return 2;
}

if (import.meta.main) {
  const exitCode = await dispatchComputeEntry(process.argv.slice(2));
  process.exit(exitCode);
}
