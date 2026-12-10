// Проверка обновления каталога в браузере (Chromium, не Safari): подмена ответов raw.githubusercontent.com и jsDelivr.
// Запуск: node checks/update-check.mjs <папка сайта> <папка с файлами> — в папке файлов:
//   json27.json, json28.json, json29.json, manifest28.json, manifest29.json.
// Нужен playwright (require из соседнего проекта или глобально): PLAYWRIGHT_FROM=/путь/к/package.json.
import { createServer } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { createRequire } from "node:module";

const [siteDir, fx] = process.argv.slice(2);
const require = createRequire(process.env.PLAYWRIGHT_FROM || import.meta.url);
const { chromium } = require("playwright");
const file = (n) => readFileSync(join(fx, n));
const F = { j27: file("json27.json"), j28: file("json28.json"), j29: file("json29.json"), m28: file("manifest28.json"), m29: file("manifest29.json") };

const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".webp": "image/webp", ".png": "image/png", ".webmanifest": "application/manifest+json" };
const server = createServer((req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, "http://x").pathname)).replace(/^\/+/, "") || "index.html";
  const full = join(siteDir, path);
  if (!full.startsWith(siteDir) || !existsSync(full)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { "content-type": types[extname(full)] || "application/octet-stream" });
  res.end(readFileSync(full));
}).listen(0);
const base = `http://127.0.0.1:${server.address().port}/`;

let failed = 0;
const expect = (label, ok, detail = "") => { console.log(`${ok ? "ok  " : "FAIL"} ${label}${detail ? ": " + detail : ""}`); if (!ok) failed++; };

const browser = await chromium.launch();
const ctx = await browser.newContext({ serviceWorkers: "block" });
// Что отдают «GitHub» и «jsDelivr» сейчас: манифест и JSON по каждому адресу.
let net = { manifest: F.m28, raw: F.j28, cdn: F.j28 };
await ctx.route(/raw\.githubusercontent\.com|cdn\.jsdelivr\.net/, (route) => {
  const u = route.request().url();
  const body = u.includes("catalog-manifest.json") ? net.manifest : u.includes("cdn.jsdelivr.net") ? net.cdn : net.raw;
  route.fulfill({ status: 200, contentType: "application/json", body });
});
await ctx.route(/ae69\.ru/, (route) => route.fulfill({ status: 404, body: "" }));
const page = await ctx.newPage();
const info = async () => JSON.parse(await page.evaluate(() => Catalog.catalogInfo()));
const waitVersion = async (v) => { for (let i = 0; i < 60; i++) { try { if ((await info()).dataVersion === v) return true; } catch {} await page.waitForTimeout(250); } return false; };
const manual = async () => {
  await page.evaluate(() => { window.__toasts = []; const t = document.getElementById("toast"); new MutationObserver(() => window.__toasts.push(t.textContent)).observe(t, { childList: true, characterData: true, subtree: true }); });
  await page.click("#catalogMeta");
  for (let i = 0; i < 60; i++) { const t = await page.evaluate(() => window.__toasts.filter((x) => x && x !== "Проверяю каталог…")); if (t.length) return t.join(" | "); await page.waitForTimeout(250); }
  return "";
};

// На устройстве №28.
await page.goto(base, { waitUntil: "load" });
expect("на устройстве №28 (после первого запуска)", await waitVersion(28), JSON.stringify(await info()));

// Внешняя проверка 10.12: манифест №29, а по адресам JSON приходит №27 (кэш CDN).
net = { manifest: F.m29, raw: F.j27, cdn: F.j27 };
let toast = await manual();
let now = await info();
expect("манифест №29, пришёл №27 — база осталась №28", now.dataVersion === 28, JSON.stringify(now));
expect("нет «Каталог обновлён», есть сообщение о проверке", !/Каталог обновлён/.test(toast) && /не прошло проверку/.test(toast), toast);
await page.reload({ waitUntil: "load" });
expect("после перезапуска — всё ещё №28 (в хранилище не записан №27)", await waitVersion(28), JSON.stringify(await info()));

// Пришёл файл №29 с другим содержимым (сумма не та) — тоже не ставится.
const tampered = Buffer.from(F.j29.toString("utf8").replace('"productCount":1685', '"productCount":1684'));
net = { manifest: F.m29, raw: tampered, cdn: tampered };
toast = await manual();
expect("файл с номером №29, но не с той суммой — база №28", (await info()).dataVersion === 28 && /не прошло проверку/.test(toast), toast);

// Первый адрес отдаёт старый №27, второй (jsDelivr) — правильный №29: ставится №29.
net = { manifest: F.m29, raw: F.j27, cdn: F.j29 };
toast = await manual();
now = await info();
expect("первый адрес — №27, второй — правильный №29: обновлено до №29", now.dataVersion === 29 && /Каталог обновлён/.test(toast), `${JSON.stringify(now)} ${toast}`);
await page.reload({ waitUntil: "load" });
expect("после перезапуска — №29", await waitVersion(29));

// Манифест снова №28 (старый кэш манифеста) — откатываться не на что, «актуален».
net = { manifest: F.m28, raw: F.j28, cdn: F.j28 };
toast = await manual();
expect("старый манифест №28 при базе №29 — «актуален», без отката", (await info()).dataVersion === 29 && /актуален/.test(toast), toast);

await browser.close();
server.close();
console.log(failed ? `FAILED: ${failed}` : "all ok");
process.exit(failed ? 1 : 0);
