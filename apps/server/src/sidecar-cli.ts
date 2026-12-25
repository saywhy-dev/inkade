/**
 * Zero-static-business-import desktop `inkade-sidecar` entrypoint.
 *
 * Child compute jobs self-invoke `[execPath, "--compute-job", kind, reqPath]`: route them to the
 * lightweight compute job dispatcher first so a short-lived child never evaluates the heavy
 * server application barrel. All other invocations dynamically load and start the server.
 */
if (process.argv[2] === "--compute-job") {
  const { runComputeJobCli } = await import("./services/compute/job-entry.ts");
  const exitCode = await runComputeJobCli(process.argv.slice(3));
  process.exit(exitCode);
}
const { startServer } = await import("./index.ts");
await startServer();
export {};
