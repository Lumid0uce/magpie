// Run with Node's test runner and Playwright on the module path; see README.md.
// A provider editor's Advanced fold opens on its own when a non-default
// setting lives under it (routing, proxy, warm-up), so the user sees what
// is configured. Once the user folds or unfolds Advanced by hand, that
// choice is remembered per provider across switching providers, closing
// and reopening the editor, and page reloads. Explicit openProvider(...,
// { advanced: true }) still opens it once without overwriting the saved
// fold preference, and corrupted localStorage falls back to default rules.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { test } = require("node:test");
const { chromium, webkit } = require("playwright");

const assets = path.resolve(process.env.MAGPIE_GUI_ASSETS || path.resolve(__dirname, "../assets"));
const base = {
  icon: "generic", responses: "", anthropic: "", catalog: "",
  models: [{ id: "m1", name: "M1", on: true }], agents: [], fallback: [], headers: {},
  keyList: [], balanceToken: { takes: false, set: false }, proxy: "", maxConcurrency: null,
};
const codex = {
  ...base, id: "codex", name: "ChatGPT", icon: "codex-color", chat: "", responses: "https://chatgpt.com/backend-api/codex",
  routing: "free",
  account: {
    agent: "codex", agentName: "Codex", user: "one@example.test", plan: "TEAM",
    logins: [
      { user: "one@example.test", plan: "TEAM", active: true, on: true },
      { user: "two@example.test", plan: "PLUS", active: false, on: true },
    ],
  },
};
const proxied = {
  ...base, id: "proxied", name: "Proxied", chat: "https://proxied.example.invalid/v1",
  key: { set: true, masked: "sk-…1234" }, proxy: "http://127.0.0.1:7890", ready: true,
};
const plain = {
  ...base, id: "plain", name: "Plain", chat: "https://plain.example.invalid/v1",
  key: { set: true, masked: "sk-…5678" }, ready: true,
};

function serve(lang) {
  const providers = { providers: [codex, proxied, plain], presets: [], excluded: [], gateway: { running: true, window: true } };
  const state = { agents: [], profiles: [], settings: { lang, theme: "dark" } };
  return async (route) => {
    const url = new URL(route.request().url());
    const json = (data) => route.fulfill({ json: data });
    if (url.pathname === "/boot.js") return route.fulfill({ contentType: "text/javascript", body: `window.bootPrefs = {lang:${JSON.stringify(lang)},theme:"dark",web:true};` });
    if (url.pathname === "/wails/runtime.js") return route.fulfill({ contentType: "text/javascript", body: "export const Window = {};" });
    if (url.pathname === "/api/state") return json(state);
    if (url.pathname === "/api/providers") return json(providers);
    if (url.pathname === "/api/groups") return json({ groups: [] });
    if (url.pathname === "/api/plugins") return json({ plugins: [] });
    if (url.pathname.startsWith("/api/")) return json({});
    const file = path.join(assets, url.pathname === "/" ? "index.html" : url.pathname);
    const contentType = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png" }[path.extname(file)];
    await route.fulfill({ body: await fs.readFile(file), contentType });
  };
}

const langs = (process.env.LANGS || "en,zh,zh-TW,ja,de").split(",").filter(Boolean);
for (const engine of (process.env.BROWSER ? [process.env.BROWSER] : ["chromium", "webkit"])) {
  test(`${engine}: manual Advanced fold choice is kept across reopen, provider switch and reload`, async (t) => {
    const browser = await (engine === "webkit" ? webkit.launch() : chromium.launch({ channel: "chromium" }));
    t.after(() => browser.close());
    for (const lang of langs) {
      await t.test(lang, async () => {
        const ctx = await browser.newContext({ viewport: { width: 960, height: 800 }, reducedMotion: "reduce" });
        t.after(() => ctx.close());
        const page = await ctx.newPage();
        page.setDefaultTimeout(6000);
        page.setDefaultNavigationTimeout(60000);
        const errors = [];
        page.on("pageerror", (e) => errors.push(e.message));
        await page.route("**/*", serve(lang));
        await page.goto("http://magpie.test/?view=providers");

        const openRow = async (name) => {
          await page.locator(".row.provider", { hasText: name }).first().click();
          await page.locator(".editor details.advanced").waitFor({ state: "attached" });
        };
        const closeEd = async () => {
          await page.keyboard.press("Escape");
          await page.waitForFunction(() => document.querySelector("#modal")?.hidden);
        };
        const advOpen = () => page.locator(".editor details.advanced").evaluate((d) => d.open);
        const toggleAdv = () => page.locator(".editor details.advanced > summary").click();

        // 1. Default behavior preserved: routing/proxy providers open with Advanced open, plain closed
        await openRow("ChatGPT");
        assert.equal(await advOpen(), true, "non-default routing opens Advanced initially");
        await toggleAdv();
        assert.equal(await advOpen(), false, "manually folded closed");
        await closeEd();

        // 2. Switching to another provider does not forget ChatGPT's folded state
        await openRow("Proxied");
        assert.equal(await advOpen(), true, "Proxied still opens Advanced initially");
        await toggleAdv();
        assert.equal(await advOpen(), false);
        await closeEd();

        await openRow("Plain");
        assert.equal(await advOpen(), false, "Plain starts folded");
        await toggleAdv();
        assert.equal(await advOpen(), true, "Plain manually unfolded");
        await closeEd();

        // 3. Reopening each provider respects its own manual fold choice
        await openRow("ChatGPT");
        assert.equal(await advOpen(), false, "ChatGPT stays folded after switching providers");
        await closeEd();

        await openRow("Proxied");
        assert.equal(await advOpen(), false, "Proxied stays folded on reopen");
        await closeEd();

        await openRow("Plain");
        assert.equal(await advOpen(), true, "Plain stays open on reopen");
        await closeEd();

        // 4. Persisted across full page reload
        await page.reload();
        await openRow("ChatGPT");
        assert.equal(await advOpen(), false, "ChatGPT stays folded after reload");
        await closeEd();

        await openRow("Plain");
        assert.equal(await advOpen(), true, "Plain stays open after reload");
        await closeEd();

        // 5. Explicit deep-link openProvider(id, { advanced: true }) still opens once without clobbering saved choice
        await page.evaluate(() => openProvider("codex", { advanced: true }));
        await page.locator(".editor details.advanced").waitFor({ state: "attached" });
        assert.equal(await advOpen(), true, "deep-link opens Advanced");
        await closeEd();

        await openRow("ChatGPT");
        assert.equal(await advOpen(), false, "normal reopen still respects saved folded preference");
        await closeEd();

        // 6. Malformed localStorage is treated as unknown and falls back to default behavior
        await page.evaluate(() => localStorage.setItem("magpie.providerAdvanced", "{bad json"));
        await openRow("ChatGPT");
        assert.equal(await advOpen(), true, "corrupted storage falls back to auto-open");
        await closeEd();

        assert.deepEqual(errors, []);
      });
    }
  });
}
