import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readExecutionProfile } from "./execution-profile.mjs";

const [command, ...args] = process.argv.slice(2);
if (!["dev", "build"].includes(command)) throw new Error("Expected dev or build.");
const managedLinux = readExecutionProfile() === "managed-linux";

if (managedLinux && command === "build") {
  const result = spawnSync("bash", [
    fileURLToPath(new URL("./build-verified.sh", import.meta.url)), ...args,
  ], { stdio: "inherit" });
  if (result.error) throw result.error;
  process.exit(result.status ?? 1);
}

// A fresh clone has an empty local D1: apply the SQL migrations first, the same
// way scripts/local-project.mjs does. Applied migrations are skipped, so this is
// a no-op on later runs. The managed Sites preview prepares its own database.
if (!managedLinux && command === "dev") {
  const migrated = spawnSync(process.execPath, [
    fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url)),
    "d1", "migrations", "apply", "DB", "--local",
    "--config", fileURLToPath(new URL("./wrangler.local.jsonc", import.meta.url)),
    "--persist-to", fileURLToPath(new URL("../.wrangler/state", import.meta.url)),
  ], {
    stdio: ["ignore", "inherit", "inherit"],
    env: { ...process.env, CI: "true", CLOUDFLARE_CF_FETCH_ENABLED: "false", WRANGLER_SEND_METRICS: "false" },
  });
  if (migrated.error) throw migrated.error;
  if (migrated.status !== 0) process.exit(migrated.status ?? 1);
}

// Import in this process so the preview owner retains its PID and signals.
const cli = new URL(managedLinux
  ? "../node_modules/vite/bin/vite.js"
  : "../node_modules/vinext/dist/cli.js", import.meta.url);
process.argv = [process.execPath, fileURLToPath(cli), command,
  ...(!managedLinux && command === "dev" ? ["--port", "5173"] : []), ...args];
await import(cli.href);
