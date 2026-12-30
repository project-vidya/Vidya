// The way of the test app to your computer: a QR code in the window of Vidya leads the phone to a small page
// here, and its button opens the app with the code from this computer. A QR code that names the app itself
// would be shorter, but the camera of most Android phones opens only web addresses.
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const APP = "demo.vidya.app.test";
const FILE = "https://github.com/project-vidya/Vidya/releases/download/test-app/vidya-test.apk";

/** Two rows of the QR code in one line of text, white on black in every window, with an empty edge. */
function drawn(rows) {
  const n = rows.length;
  const white = (y, x) => !(rows[y]?.[x] ?? 0);
  const lines = [];
  for (let y = -2; y < n + 2; y += 2) {
    let line = "";
    for (let x = -2; x < n + 2; x++) line += white(y, x) ? (white(y + 1, x) ? "█" : "▀") : white(y + 1, x) ? "▄" : " ";
    lines.push(`  \x1b[97;40m${line}\x1b[0m`);
  }
  return lines.join("\n");
}

const svg = (rows) =>
  `<svg viewBox="-2 -2 ${rows.length + 4} ${rows.length + 4}" shape-rendering="crispEdges"><path fill="#fff" d="M-2-2h99v99h-99z"/><path d="${rows.flatMap((r, y) => r.map((on, x) => (on ? `M${x} ${y}h1v1h-1z` : ""))).join("")}"/></svg>`;

function page(phone, address, rows) {
  const code = encodeURIComponent(`http://${address}:8081`);
  // Chrome opens an app only from this kind of address, and only after a tap
  const open = `intent://expo-development-client/?url=${code}&disableOnboarding=1#Intent;scheme=${APP};package=${APP};end`;
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Vidya Test</title>
<style>body{margin:0;min-height:100vh;display:grid;place-content:center;justify-items:center;gap:16px;padding:24px;box-sizing:border-box;font:18px/1.5 system-ui;text-align:center;background:#2087e0;color:#fff}
a{display:block;min-width:240px;padding:16px 24px;border-radius:28px;background:#fff;color:#0a0c11;font-weight:700;text-decoration:none}a+a{background:none;color:#fff;border:1px solid}svg{width:min(70vw,360px)}p{margin:0;max-width:32em}</style>
${phone
    ? `<h1>Vidya Test</h1><a href="${open}">Open the app</a><a href="${FILE}">First time? Download the app</a><p>Phone and computer must stay in the same Wi-Fi. The first time the app takes about a minute to load.</p>`
    : `<h1>Vidya on your phone</h1>${svg(rows)}<p>Scan this with the camera of your phone. It must be in the same Wi-Fi as this computer.</p><p>Or type this address into the browser of the phone: <b>http://${address}:8082</b></p>`}`;
}

export async function showPhone(at) {
  const address = process.env.PHONE_ADDRESS;
  if (!address) return console.log("Start with vidya.cmd to get a QR code for the phone.");
  const { toQR } = createRequire(join(at, "package.json"))("toqr");
  const bits = [...toQR(`http://${address}:8082`)];
  const n = Math.sqrt(bits.length);
  const rows = Array.from({ length: n }, (_, y) => bits.slice(y * n, (y + 1) * n));
  createServer((q, r) => {
    r.setHeader("content-type", "text/html; charset=utf-8");
    r.end(page(/Android|iPhone/.test(q.headers["user-agent"] ?? ""), address, rows));
  }).listen(8082);
  while (!(await fetch("http://127.0.0.1:8081/status").then((r) => r.ok, () => false))) await sleep(1000);
  // After the lines of the server
  await sleep(3000);
  console.log(`\nVidya on your phone: scan this with its camera. Phone and computer must be in the same Wi-Fi.\n\n${drawn(rows)}\n\n  or open http://${address}:8082 on the phone\n`);
}
