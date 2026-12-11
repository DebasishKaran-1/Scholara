// Applies db/migrations to SCHOLARA_DATABASE_URL (the OWNER connection, never the application role).
//   node --experimental-strip-types scripts/migrate.mjs up|down
import { migrate, rollback } from "../lib/server/db/migrate.ts";
const url = process.env.SCHOLARA_DATABASE_URL;
if (!url) { console.error("Set SCHOLARA_DATABASE_URL to the owner connection string."); process.exit(2); }
const dir = new URL("../db/migrations", import.meta.url).pathname;
const cmd = process.argv[2] ?? "up";
if (cmd === "up") console.log("applied:", (await migrate(url, dir)).applied.join(", ") || "nothing to do");
else if (cmd === "down") console.log("rolled back:", await rollback(url, dir));
else { console.error("usage: migrate.mjs up|down"); process.exit(2); }
