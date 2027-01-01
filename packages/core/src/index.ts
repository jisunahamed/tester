import { getDb } from "./db/client";
import { CORE_VERSION, createCoreServer } from "./server";

const db = getDb();
const host = process.env.HOST ?? "127.0.0.1";
const port = Number(process.env.PORT ?? "43110");

const instance = createCoreServer({ host, port, db });

console.log(
  `[torve-qa/core] v${CORE_VERSION} listening on http://${instance.host}:${instance.port}`
);
console.log(
  `[torve-qa/core] WebSocket ready at ws://${instance.host}:${instance.port}/ws`
);
console.log(`[torve-qa/core] SQLite database: ${db.dbPath}`);
console.log(`[torve-qa/core] Tables: ${db.listTables().join(", ")}`);

function shutdown(signal: string): void {
  console.log(`\n[torve-qa/core] Received ${signal}, shutting down...`);
  instance.stop();
  db.close();
  process.exit(0);
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
