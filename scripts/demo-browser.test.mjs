import { test } from "node:test";
import { waitForBrowser } from "./browser-startup.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

test("static demo works under a repository subpath in Chromium", { timeout: 60_000 }, async (t) => {
  const root = new URL("../_site/", import.meta.url);
  const server = createServer(async (request, response) => {
    try {
      const path = new URL(request.url, "http://localhost").pathname;
      if (!path.startsWith("/Luau-decompiler/")) throw new Error("outside site");
      const relative = path.slice("/Luau-decompiler/".length);
      const file = new URL(relative.endsWith("/") ? relative + "index.html" : relative || "index.html", root);
      if (!file.href.startsWith(root.href)) throw new Error("outside site");
      const body = await readFile(file);
      const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".webp": "image/webp", ".json": "application/json" };
      response.writeHead(200, { "Content-Type": types[extname(file.pathname)] ?? "application/octet-stream" });
      response.end(body);
    } catch { response.writeHead(404); response.end("Not found"); }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  const profile = await mkdtemp(join(tmpdir(), "luau-demo-browser-"));
  const browser = spawn(process.env.CHROME_BIN || "chromium", [
    "--headless", "--no-sandbox", "--disable-gpu", "--disable-background-networking",
    "--no-first-run", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"] });
  t.after(async () => {
    if (browser.pid && browser.exitCode === null && browser.signalCode === null) { const done = once(browser, "exit"); browser.kill(); await done; }
    await rm(profile, { recursive: true, force: true, maxRetries: 3 });
  });
  const endpoint = await waitForBrowser(browser, profile);
  const socket = new WebSocket(endpoint);
  await once(socket, "open");
  t.after(() => socket.close());
  let serial = 0;
  const pending = new Map();
  const errors = [];
  const requests = [];
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (message.id) {
      const callback = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) callback.reject(new Error(message.error.message));
      else callback.resolve(message.result);
    }
    if (message.method === "Runtime.exceptionThrown") errors.push(message.params.exceptionDetails);
    if (message.method === "Network.requestWillBeSent") requests.push(message.params.request);
  });
  function send(method, params = {}, sessionId) {
    return new Promise((resolve, reject) => {
      const id = ++serial;
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  const page = (method, params) => send(method, params, sessionId);
  await page("Runtime.enable");
  await page("Network.enable");
  await page("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1100, deviceScaleFactor: 1, mobile: false });
  const evaluate = async (expression) => {
    const result = await page("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  const waitFor = (expression) => evaluate(`new Promise((resolve,reject)=>{
    const until=Date.now()+8000;
    const poll=()=>{if(${expression})resolve(true);else if(Date.now()>until)reject(new Error("UI condition timed out"));else setTimeout(poll,30)};poll();
  })`);
  const checkBrand = async () => {
    assert.match(await evaluate('document.title'), /\bLUVEX\b/);
    await waitFor('document.querySelector("header .brand img")?.complete && document.querySelector("header .brand img").naturalWidth > 0');
    assert.match(await evaluate('new URL(document.querySelector("header .brand img").currentSrc).pathname'), /\/assets\/luvex-logo\.webp$/);
  };
  const pressKey = async (key) => {
    const windowsVirtualKeyCode = { ArrowLeft: 37, ArrowRight: 39, Enter: 13 }[key];
    await page("Input.dispatchKeyEvent", { type: "keyDown", key, code: key, windowsVirtualKeyCode, ...(key === "Enter" ? {text: "\r"} : {}) });
    await page("Input.dispatchKeyEvent", { type: "keyUp", key, code: key, windowsVirtualKeyCode });
  };
  const base = `http://127.0.0.1:${server.address().port}/Luau-decompiler/`;
  await page("Page.navigate", { url: base });
  await waitFor('document.getElementById("sample-code")?.textContent');
  await checkBrand();
  assert.equal(await evaluate(`document.querySelectorAll('a[href*="discord"], a[href*="pricing"]').length`), 0);
  await evaluate('document.getElementById("sample-before").click()');
  assert.match(await evaluate('document.getElementById("sample-code").textContent'), /local v0/);
  await evaluate('document.getElementById("sample-after").click()');
  assert.match(await evaluate('document.getElementById("sample-code").textContent'), /local Players/);
  await evaluate('document.getElementById("sample-after").focus()');
  await pressKey("ArrowLeft");
  assert.equal(await evaluate('document.activeElement.id'), "sample-before");
  assert.equal(await evaluate('document.getElementById("preview-code").getAttribute("aria-labelledby")'), "sample-before");
  assert.match(await evaluate('document.getElementById("sample-code").textContent'), /local v0/);
  await pressKey("ArrowRight");
  assert.equal(await evaluate('document.getElementById("sample-after").getAttribute("aria-selected")'), "true");

  // The latest project run is pinned to its exact engine and suite receipt.
  const quickReceiptPath = "benchmarks/results/rosetta6/quick-inline-2026-12-05/quick.json";
  const quickReceipt = JSON.parse(await readFile(new URL(`../${quickReceiptPath}`, import.meta.url), "utf8"));
  assert.equal(quickReceipt.suite.name, "rosetta-6");
  assert.equal(quickReceipt.suite.tier, "quick");
  const quick = await evaluate(`({
    rows: [...document.querySelectorAll("#rosetta-6-quick tbody tr")].map(row => [...row.cells].map(cell => cell.textContent.trim())),
    caption: document.querySelector("#rosetta-6-benchmark").textContent,
    links: [...document.querySelectorAll("#rosetta-6-benchmark a")].map(a => a.href)
  })`);
  const tierCoverage = JSON.parse(await readFile(new URL("../web/assets/rosetta6-tiers.json", import.meta.url), "utf8"));
  assert.equal(quick.rows.length, 11);
  assert.equal(tierCoverage.tiers.length, 11);
  assert.equal(tierCoverage.tiers.some(tier => tier.tier === "obfuscated"), false);
  const expectedTierNames = ["Quick", "Full", "Hard Quick", "Hard Full", "Observed", "Line Exact", "Nightmare", "Malformed", "Typed", "Matrix", "Readable"];
  assert.deepEqual(quick.rows.map(row => row[0]), expectedTierNames);
  assert.deepEqual(tierCoverage.tiers.map(tier => tier.label), expectedTierNames);
  for (const [i, tier] of tierCoverage.tiers.entries()) {
    assert.equal(quick.rows[i][1], `${tier.passed.toLocaleString("en-US")} / ${tier.eligible.toLocaleString("en-US")}`);
    assert.equal(quick.rows[i][2], tier.sourceSimilarity === null ? "—" : `${tier.sourceSimilarity.toFixed(2)}%`);
    assert.equal(quick.rows[i][3], tier.engine.slice(0, 7));
  }
  assert.equal(tierCoverage.tiers[0].passed, quickReceipt.score.passed);
  assert.equal(tierCoverage.tiers[0].eligible, quickReceipt.score.total);
  assert.equal(tierCoverage.tiers[0].sourceSimilarity, quickReceipt.quality.similarity);
  assert.ok(quick.caption.includes(quickReceipt.suite.hash));
  assert.ok(quick.caption.includes(`${quickReceipt.totals.unusable} unusable originals`));
  assert.ok(quick.caption.includes(`Exact call traces matched on ${quickReceipt.same_calls.passed.toLocaleString("en-US")}`));
  assert.ok(quick.caption.includes("No Rosetta 6 Obfuscated run"));
  assert.ok(quick.links.some(link => link.endsWith(quickReceiptPath)));
  assert.ok(quick.caption.includes(quickReceipt.decompiler.version.slice(0, 7)));
  assert.ok(quick.links.some(link => link.endsWith(quickReceiptPath.replace(/quick\.json$/, "README.md"))));
  assert.ok(await evaluate('document.querySelector(".proof-strip").textContent.includes("82.67%")'));

  // Archive rows stay tied to Rosetta 5 and the separate independent result.
  const readme = await readFile(new URL("../README.md", import.meta.url), "utf8");
  const archive = readme.split(/^## Rosetta 5 results$/m)[1].split(/^## /m)[0];
  const benchmark = await evaluate(`({
    headers: [...document.querySelectorAll('#project-benchmarks thead th')].map(cell => cell.textContent.trim()),
    rows: [...document.querySelectorAll('#project-benchmarks tbody tr')].map(row => [...row.cells].map(cell => cell.textContent.trim()))
  })`);
  assert.deepEqual(benchmark.headers, ["Suite", "Behavior", "Source similarity"]);
  assert.equal(benchmark.rows.length, 5);
  const projectRows = [...archive.matchAll(/^\| (Quick|Full|Hard Quick|Hard Full|Obfuscated) \| \*\*([\d,]+\/[\d,]+) \([\d.]+%\)\*\* \| ([\d.]+%)/gm)];
  assert.equal(projectRows.length, 5);
  for (const [, name, count, similarity] of projectRows) {
    const row = benchmark.rows.find(cells => cells[0].startsWith(name));
    assert.ok(row, `missing benchmark tier ${name}`);
    assert.ok(row[1].replace(/\s/g, "").includes(count), name);
    assert.equal(row[2], similarity);
  }
  assert.match(await evaluate('document.querySelector("#benchmarks").textContent'), /8209bed/);
  assert.ok(await evaluate('Boolean(document.querySelector(\'#benchmarks a[href^="https://rosetta.wtf/"]\'))'));

  const comparison = JSON.parse(await readFile(new URL("../web/assets/comparison/samples.json", import.meta.url), "utf8"));
  await waitFor('!document.querySelector("#comparison-example").disabled');
  const output = (engine) => evaluate(`document.getElementById("comparison-${engine}").textContent`);
  const select = (id) => evaluate(`(()=>{const select = document.querySelector("#comparison-example");select.value = "${id}";select.dispatchEvent(new Event("change"));})()`);
  const entries = Object.entries(comparison.samples);
  assert.equal(entries.length, 2);
  for (const [id, example] of entries) {
    await select(id);
    for (const engine of ["luvex", "tovek", "original"]) {
      assert.equal((await output(engine)).trim(), example[engine].trim(), engine);
    }
    assert.match(await evaluate('document.querySelector("#comparison-bytecode").href'), new RegExp(id+"\\.luauc$"));
  }
  assert.equal(await evaluate('getComputedStyle(document.querySelector(".comparison-grid")).gridTemplateColumns.split(" ").length'), 2);
  assert.equal(await evaluate(`[...document.querySelectorAll(".comparison-grid .comparison-code")].every(panel =>
    panel.getBoundingClientRect().bottom <= document.querySelector(".comparison-evidence").getBoundingClientRect().top)`), true);
  await page("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  assert.equal(await evaluate('document.documentElement.scrollWidth <= window.innerWidth'), true);
  assert.equal(await evaluate('getComputedStyle(document.querySelector(".comparison-grid")).gridTemplateColumns.split(" ").length'), 1);
  if (process.env.DEMO_SCREENSHOT) {
    const shot = await page("Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
    await writeFile(process.env.DEMO_SCREENSHOT.replace(/\.png$/, "-landing-mobile.png"), Buffer.from(shot.data, "base64"));
  }
  await page("Emulation.setDeviceMetricsOverride", { width: 320, height: 844, deviceScaleFactor: 1, mobile: true });
  assert.equal(await evaluate('document.documentElement.scrollWidth <= window.innerWidth'), true, "landing fits 320px");
  await page("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1100, deviceScaleFactor: 1, mobile: false });
  if (process.env.DEMO_SCREENSHOT) {
    const shot = await page("Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
    await writeFile(process.env.DEMO_SCREENSHOT.replace(/\.png$/, "-landing.png"), Buffer.from(shot.data, "base64"));
  }
  const workspaceLink = `Array.from(document.querySelectorAll('a')).find(link => link.href === ${JSON.stringify(base + "decompiler/")})`;
  assert.equal(await evaluate(`!!(${workspaceLink})`), true, "landing links to the repository's workspace");
  await page("Page.navigate", { url: await evaluate(`(${workspaceLink}).href`) });
  await waitFor('document.getElementById("revision")?.textContent');
  assert.equal(await evaluate('location.href'), base + "decompiler/");
  await checkBrand();
  assert.equal(await evaluate('document.querySelectorAll("main h1").length'), 1);
  assert.ok(await evaluate('document.querySelector("main h1").textContent.trim().length > 0'));
  const advancedOpen = await evaluate('document.querySelector("details#advanced-settings").open');
  await evaluate('document.querySelector("#advanced-settings > summary").focus()');
  await pressKey("Enter");
  assert.equal(await evaluate('document.getElementById("advanced-settings").open'), !advancedOpen);
  await pressKey("Enter");
  assert.equal(await evaluate('document.getElementById("advanced-settings").open'), advancedOpen);
  assert.equal(await evaluate(`(async()=>{
    const {renderCode}=await import('../assets/highlight.js');
    const code=document.createElement('code'),lines=document.createElement('pre');
    const source='<img src=x onerror=alert(1)> local value = "safe"';
    renderCode(code,lines,source);
    return code.textContent===source && !code.querySelector('img');
  })()`), true);
  const rewriteDefaults = {'interpolation':false,'math-constants':false,'if-expressions':true,
    'early-continue':true,'early-return':true,'recover-inlined':true,'reroll-unrolled-loops':false,
    'fold-single-use-temps':true,'unfold-module-tables':true,'keep-dead-functions':true,
    'prefer-const':false,'unicode-strings':true,'upvalue-comments':false,'function-line-comments':false};
  for (const [id, checked] of Object.entries(rewriteDefaults)) {
    assert.equal(await evaluate(`document.getElementById(${JSON.stringify(id)})?.checked`), checked, id);
    assert.ok(await evaluate(`document.getElementById(${JSON.stringify(id)}).labels.length > 0`), `${id} has an accessible label`);
    await evaluate(`document.getElementById(${JSON.stringify(id)}).checked=${!checked}`);
  }
  await evaluate(`
    window.originalPostMessage = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function(message,...args) {window.lastOptions=message.options;return originalPostMessage.call(this,message,...args)};
    document.getElementById('indent').value='2';
    document.getElementById('types').value='off';
    document.getElementById('generated-names').value='compact';
    document.getElementById('name-casing').value='snake_case';
    document.getElementById('if-expressions').checked=false;
    document.getElementById('early-return').checked=false;
    document.getElementById('interpolation').checked=true;
    document.getElementById('recover-inlined').checked=false;
    document.getElementById('example').click();
  `);

  await waitFor('document.getElementById("cancel").hidden && document.getElementById("code").textContent');
  assert.match(await evaluate('document.getElementById("code").textContent'), /print\("Hello from Luau!"\)/);
  assert.equal(await evaluate('document.getElementById("download").disabled'), false);
  assert.deepEqual(await evaluate('window.lastOptions'), {typeAnnotations:'off',opcodeEncoding:'official',indent:2,generatedNames:'compact',nameCasing:'snake_case',ifExpressions:false,earlyReturn:false,interpolatedStrings:true,mathConstants:true,recoverInlinedFunctions:false,earlyContinue:false,rerollUnrolledLoops:true,foldSingleUseTemps:false,unfoldModuleTables:false,keepDeadFunctions:false,preferConst:true,unicodeStrings:false,upvalueComments:true,functionLineComments:true});
  assert.equal(await evaluate('document.getElementById("line-numbers").textContent.split("\\n").length >= 1'),true);

  // Browser file selection exercises File.arrayBuffer and transferable bytes.
  const { root: documentRoot } = await page("DOM.getDocument");
  const { nodeId } = await page("DOM.querySelector", { nodeId: documentRoot.nodeId, selector: "#file" });
  await page("DOM.setFileInputFiles", { nodeId, files: [fileURLToPath(new URL("example.luauc", root))] });
  await evaluate('document.getElementById("run").click()');
  await waitFor('document.getElementById("cancel").hidden && !document.getElementById("download").disabled');
  assert.match(await evaluate('document.getElementById("code").textContent'), /Hello from Luau/);
  await send("Browser.grantPermissions", {
    origin: new URL(base).origin, permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"],
  });
  await page("Page.bringToFront");
  await evaluate('document.getElementById("copy").click()');
  await waitFor('document.getElementById("status").textContent === "Copied to clipboard."');
  assert.match(await evaluate("navigator.clipboard.readText()"), /Hello from Luau/);
  await send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: profile });
  const expectedDownload = await evaluate('document.getElementById("code").textContent');
  await evaluate('document.getElementById("download").click()');
  let downloaded;
  for (let attempt = 0; attempt < 100; attempt++) {
    // Chromium may create the file before filling it. Wait for the complete
    // content; the final assertion still rejects missing or incorrect bytes.
    try { downloaded = await readFile(join(profile, "example.luau"), "utf8"); }
    catch {}
    if (downloaded === expectedDownload) break;
    await delay(30);
  }
  assert.equal(downloaded, expectedDownload);
  await evaluate('document.getElementById("tab-disassembly").click()');
  assert.match(await evaluate('document.getElementById("code").textContent'), /CALL/);
  await evaluate('document.getElementById("tab-source").click()');

  await evaluate('document.getElementById("run").click(); document.getElementById("cancel").click()');
  assert.match(await evaluate('document.getElementById("status").textContent'), /Cancelled/);
  assert.equal(await evaluate('document.getElementById("download").disabled'), true);

  const encoded = (await readFile(new URL("example.luauc", root))).toString("base64");
  await evaluate(`document.getElementById("mode-base64").click(); document.getElementById("base64").value=${JSON.stringify(encoded)}; document.getElementById("run").click()`);
  await waitFor('document.getElementById("cancel").hidden && !document.getElementById("download").disabled');
  assert.match(await evaluate('document.getElementById("code").textContent'), /Hello from Luau/);
  if (process.env.DEMO_SCREENSHOT) {
    const shot = await page("Page.captureScreenshot", { format: "png" });
    await writeFile(process.env.DEMO_SCREENSHOT, Buffer.from(shot.data, "base64"));
  }

  const playerFixture = new URL("../tests/fixtures/rewrites/player-callback-helper-O1.luauc", import.meta.url);
  const playerBytes = (await readFile(playerFixture)).toString("base64");
  await evaluate(`
    document.getElementById("types").value = "functions";
    document.getElementById("base64").value = ${JSON.stringify(playerBytes)};
    document.getElementById("run").click();
  `);
  await waitFor('document.getElementById("cancel").hidden && !document.getElementById("download").disabled');
  const playerSource = await evaluate('document.getElementById("code").textContent');
  assert.match(playerSource, /function \w+\(\w+: Player\): string/);
  assert.match(playerSource, /:Connect\(function\(\w+: Player\)/);

  const servicesFixture = new URL("../tests/fixtures/rewrites/roblox-service-signatures-O1.luauc", import.meta.url);
  const serviceBytes = (await readFile(servicesFixture)).toString("base64");
  await evaluate(`document.getElementById("base64").value=${JSON.stringify(serviceBytes)}; document.getElementById("run").click()`);
  await waitFor('document.getElementById("cancel").hidden && !document.getElementById("download").disabled');
  const serviceSource = await evaluate('document.getElementById("code").textContent');
  assert.match(serviceSource, /function \w+\(\w+: InputObject\): Enum\.KeyCode/);
  assert.match(serviceSource, /:ConnectParallel\(function\(\w+: BasePart\)/);

  await evaluate('document.getElementById("base64").value="@@@"; document.getElementById("run").click()');
  await waitFor('document.getElementById("status").classList.contains("error")');
  assert.match(await evaluate('document.getElementById("code").textContent'), /valid Base64/);
  assert.equal(await evaluate('document.getElementById("download").disabled'), true);
  await evaluate('document.getElementById("base64").value="/wAA"; document.getElementById("run").click()');
  await waitFor('document.getElementById("cancel").hidden && document.getElementById("code").textContent.includes("version")');
  assert.equal(await evaluate('document.getElementById("download").disabled'), true);

  // Keep the worker deliberately silent to verify timeout recovery without a
  // slow or resource-heavy bytecode fixture. Real workers are exercised above.
  await evaluate(`
    window.savedWorker = window.Worker;
    window.savedTimeout = window.setTimeout;
    window.Worker = class { postMessage() {} terminate() {} };
    window.setTimeout = (fn, ms, ...args) => savedTimeout(fn, ms === 15000 ? 20 : ms, ...args);
    document.getElementById("base64").value = ${JSON.stringify(encoded)};
    document.getElementById("run").click();
  `);
  await waitFor('document.getElementById("status").textContent.includes("15 seconds")');
  assert.equal(await evaluate('document.getElementById("run").disabled'), false);
  await evaluate('window.Worker = savedWorker; window.setTimeout = savedTimeout; document.getElementById("example").click()');
  await waitFor('!document.getElementById("download").disabled');

  await page("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  assert.equal(await evaluate('document.documentElement.scrollWidth <= window.innerWidth'), true);
  if (process.env.DEMO_SCREENSHOT) {
    const shot = await page("Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
    await writeFile(process.env.DEMO_SCREENSHOT.replace(/\.png$/, "-mobile.png"), Buffer.from(shot.data, "base64"));
  }
  await page("Emulation.setDeviceMetricsOverride", { width: 320, height: 844, deviceScaleFactor: 1, mobile: true });
  assert.equal(await evaluate('document.documentElement.scrollWidth <= window.innerWidth'), true, "workspace fits 320px");
  assert.deepEqual(errors, []);
  assert.ok(requests.every((request) => request.method === "GET"), "no bytecode is POSTed to a backend");
  assert.deepEqual(requests.filter((request) => !request.url.startsWith(base)).map((request) => request.url), [], "all requests stay within the static site");
});
