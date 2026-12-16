import { createApp } from "./app";

async function main(): Promise<void> {
  const app = await createApp();
  const info = await app.start();
  process.stdout.write(`OpenEdith backend listening on ${info.url}\n`);

  let shuttingDown = false;
  const shutdown = async (code: number) => {
    if (shuttingDown) return;
    shuttingDown = true;
    try {
      await app.close();
    } finally {
      process.exit(code);
    }
  };

  process.on("SIGINT", () => void shutdown(0));
  process.on("SIGTERM", () => void shutdown(0));
  process.on("SIGHUP", () => void shutdown(0));
  process.on("uncaughtException", (error) => {
    app.logger.error("uncaught exception", { message: (error as Error).message.slice(0, 300) });
    void shutdown(1);
  });
  process.on("unhandledRejection", (reason) => {
    app.logger.error("unhandled rejection", { message: (reason instanceof Error ? reason.message : String(reason)).slice(0, 300) });
  });
}

main().catch((error) => {
  process.stderr.write(`OpenEdith backend failed to start: ${(error as Error).message}\n`);
  process.exit(1);
});
