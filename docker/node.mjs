// The web panel, or the code for the test app, inside Docker, see docker-compose.yml. Keeps a copy of the code in /vidya and runs it from there:
// Windows does not tell Docker when a file changes, so this looks every second and copies what is new.
import { execFileSync, spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { showPhone } from "./phone.mjs";

const from = "/code";
const to = "/vidya";
const parts = {
  web: { folders: ["apps/web", "packages/shared"], run: ["node_modules/.bin/vite", "--strictPort"], cwd: "apps/web" },
  // The test app on the phone gets its code from here, see README
  app: { folders: ["apps/mobile", "packages/shared"], run: ["node_modules/.bin/expo", "start", "--dev-client", "--port", "8081", "--max-workers", "1"], cwd: "apps/mobile" },
};
const part = parts[process.argv[2]];
if (!part) throw Error(`Use one of: ${Object.keys(parts).join(", ")}`);

/** npm wants to see every package.json, also of what is not installed here */
const always = ["package.json", "package-lock.json", "apps/web/package.json", "apps/mobile/package.json", "packages/shared/package.json"];
const skip = new Set(["node_modules", "dist", "android", "ios", ".expo"]);

function* files(path) {
  const s = statSync(join(from, path), { throwIfNoEntry: false });
  if (s?.isDirectory()) {
    for (const name of readdirSync(join(from, path))) if (!skip.has(name)) yield* files(`${path}/${name}`);
  } else if (s) yield [path, `${s.mtimeMs} ${s.size}`];
}

/** What was copied last time, so that a file deleted while Docker was off goes too */
const list = join(to, ".copied.json");
let had = {};
try { had = JSON.parse(readFileSync(list, "utf8")); } catch { /* The first time, or cut off while it was written: copy all */ }
function copy() {
  const now = Object.fromEntries([...always, ...part.folders].flatMap((p) => [...files(p)]));
  const changed = Object.keys(now).filter((p) => now[p] !== had[p]);
  const gone = Object.keys(had).filter((p) => !(p in now));
  for (const p of changed) {
    mkdirSync(dirname(join(to, p)), { recursive: true });
    copyFileSync(join(from, p), join(to, p));
  }
  for (const p of gone) rmSync(join(to, p), { force: true });
  if (changed.length + gone.length) writeFileSync(list, JSON.stringify((had = now)));
  return changed;
}

let said = "";
/** Copies what is new, or tries again a second later: an editor can be in the middle of writing a file, or the memory is full. */
function look() {
  try {
    const changed = copy();
    said = "";
    return changed;
  } catch (e) {
    if (said !== e.code) console.log(`Cannot read the code just now (${(said = e.code)}), trying again.`);
    return [];
  }
}
do look(); while (said && (await sleep(1000), true));
const lock = readFileSync(join(to, "package-lock.json"), "utf8");
const installed = join(to, ".installed");
if (!existsSync(installed) || readFileSync(installed, "utf8") !== lock) {
  console.log("Downloading the packages. The first time this takes some minutes.");
  rmSync(installed, { force: true });
  execFileSync("npm", ["ci", "--no-audit", "--no-fund", ...part.folders.flatMap((f) => ["-w", f])], { cwd: to, stdio: "inherit" });
  writeFileSync(installed, lock);
}

// Without the server every page only shows an error
const there = () => fetch(process.env.API_URL).then(() => true, () => false);
if (!(await there())) console.log("Ready, and waiting for the server.");
while (!(await there())) await sleep(1000);

const [command, ...args] = part.run;
const child = spawn(join(to, command), args, { cwd: join(to, part.cwd), stdio: "inherit" });
if (part === parts.app) void showPhone(to);
child.on("exit", (code) => process.exit(code ?? 1));
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));

setInterval(() => {
  // New packages: end here, Docker starts this again and installs them
  if (look().includes("package-lock.json")) process.exit(1);
}, 1000);
