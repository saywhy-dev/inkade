/** Unified desktop single-binary compute entrypoint (`--compute-job <pdf|parse|export> <reqPath>`). */
export async function runComputeJobCli(args: readonly string[]): Promise<number> {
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
  process.stderr.write(`Unknown inkade-compute subcommand "${command ?? ""}"; expected "pdf", "parse", or "export"\n`);
  return 2;
}
if (import.meta.main) process.exit(await runComputeJobCli(process.argv.slice(2)));
