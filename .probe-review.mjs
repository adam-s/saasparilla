import { chromium } from "playwright";
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1440, height: 1200 } });
const errs = [];
p.on("console", m => { if (m.type()==="error"||m.type()==="warning") errs.push(m.text()); });
await p.goto("http://localhost:5173/?range=30d", { waitUntil: "domcontentloaded" });
await p.waitForTimeout(6000);
console.log("chart aria:", await p.locator('[data-slot="tokens-chart"] [aria-label]').first().getAttribute("aria-label").catch(()=>null));
console.log("heatmap aria:", await p.locator('svg[role=img]').first().getAttribute("aria-label").catch(()=>null));
console.log("panels:", await p.evaluate(() => ["metric-card","tokens-chart","top-tools","shapes-bar","focus-heatmap","digest","ask"].map(s=>`${s}:${document.querySelectorAll(`[data-slot="${s}"]`).length}`).join(" ")));
console.log("ingest:", await p.locator('[data-slot="ingest-status"]').innerText().catch(()=>null));
// leaf-only on an interior node
await p.goto("http://localhost:5173/p/-Users-adamsohn-Projects?rollup=leaf-only", { waitUntil: "domcontentloaded" });
await p.waitForTimeout(6000);
console.log("leafonly page text:", (await p.locator('[data-slot="page-content"]').innerText()).slice(0,300).replace(/\n+/g," | "));
console.log("errors:", errs.slice(0,3));
await b.close();
