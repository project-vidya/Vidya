#!/usr/bin/env node
// Makes the folder for one school's app: npm run new-app -- FOLDER CODE LOGO.png "#COLOR" APP_ID ["Short name"]
// The school must already be in the owner panel. Its names come from the server, so the app and server agree.
import { compositeImagesAsync, generateImageAsync, generateImageBackgroundAsync } from "@expo/image-utils";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const stop = (text) => { console.error(text); process.exit(1); };
const [folder, code, logo, color, appId, short] = process.argv.slice(2);
if (!appId) stop('Use: npm run new-app -- sunrise SUN01 ~/logo.png "#7A1F2B" in.sunrise.app "Sunrise School"');
if (!/^[a-z0-9][a-z0-9-]*$/.test(folder)) stop("The folder name may have small letters, digits and hyphens");
// npm starts scripts in the project folder, INIT_CWD is where the person typed
const src = resolve(process.env.INIT_CWD ?? ".", logo);
if (!existsSync(src)) stop(`No file ${src}`);
const png = readFileSync(src);
// Byte 25 of a PNG says which channels it has: 3 is a palette, 4 and 6 have see-through parts
if (png.toString("latin1", 1, 4) !== "PNG" || ![3, 4, 6].includes(png[25])) stop("The logo must be a PNG with a see-through background");

const server = process.env.EXPO_PUBLIC_API_URL ?? "http://127.0.0.1:8900";
const answer = await fetch(`${server}/api/v1/schools/${encodeURIComponent(code)}/branding`).catch(() => stop(`No answer from ${server}. Is the server running?`));
if (!answer.ok) stop(`${server} has no active school with the code ${code}`);
const brand = await answer.json();

const mobile = resolve(import.meta.dirname, "../apps/mobile");
const dir = `${mobile}/schools/${folder}`;
if (existsSync(dir)) stop(`${dir} already exists`);
mkdirSync(dir);
try {
  const school = { code: brand.code, appName: short ?? brand.name, name: brand.name, name_hi: brand.name_hi ?? undefined, color, appId };
  writeFileSync(`${dir}/school.json`, `${JSON.stringify(school, null, 2)}\n`);
  // Android cuts the picture into a circle, so the logo keeps to the middle
  const picture = async (size, backgroundColor) => {
    const { source } = await generateImageAsync({ projectRoot: mobile }, { src, width: size, height: size, resizeMode: "contain", backgroundColor: "transparent" });
    const background = await generateImageBackgroundAsync({ width: 1024, height: 1024, backgroundColor, resizeMode: "cover" });
    return compositeImagesAsync({ foreground: source, background, x: (1024 - size) / 2, y: (1024 - size) / 2 });
  };
  writeFileSync(`${dir}/mark.png`, await picture(600, "transparent"));
  writeFileSync(`${dir}/icon.png`, await picture(720, color));
  // app.config.ts checks everything
  execFileSync("npx", ["expo", "config", "--json"], { cwd: mobile, env: { ...process.env, SCHOOL: folder, EXPO_NO_TELEMETRY: "1" }, stdio: "pipe" });
} catch (e) {
  rmSync(dir, { recursive: true });
  stop(String(e.stderr ?? e).match(/school\.json, .*/)?.[0] ?? String(e.stderr ?? e));
}
console.log(`Ready: apps/mobile/schools/${folder}\nLook at icon.png and mark.png there. Then: npm run app -- ${folder}`);
