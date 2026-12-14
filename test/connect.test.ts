import { beforeEach, describe, expect, it } from "vitest";
import { createExecutionContext, env, SELF } from "cloudflare:test";
import worker from "../src/index";
import { ORIGIN } from "./helpers";
import { hosts } from "../src/http/connect";
import { claudeInstallLink } from "../src/http/meta";
import { FONT_FILES } from "../src/http/style";
import { DEPLOY_PATH, INSTALL_URL, GITHUB_URL } from "../src/http/header";
import { CONSOLE_CSS } from "../src/console/html";
import { COPY_SCRIPT, COPY_SCRIPT_HASH } from "../src/http/clipboard";
import { STAGE_SCRIPT, STAGE_SCRIPT_HASH } from "../src/http/use-cases";

/** The homepage is served by the control center (THREADPACKET_MODE=control); a private install sends / to /connect. */
const control = { ...env, THREADPACKET_MODE: "control" };
const home = (path = "/") => worker.fetch(new Request(`${ORIGIN}${path}`), control, createExecutionContext());

describe("connect and homepage (Courier Hybrid)", () => {
  beforeEach(async () => {
    await env.DB.batch([
      env.DB.prepare("INSERT OR IGNORE INTO members (handle, code_salt, code_hash, created_at) VALUES ('tim', 's', 'h', '2026-10-27T00:00:00Z')"),
      env.DB.prepare("INSERT OR IGNORE INTO admin_members (handle) VALUES ('tim')"),
    ]);
  });

  it("/connect shows the stamped MCP server bar and setup steps for each host on an active instance", async () => {
    const res = await SELF.fetch(`${ORIGIN}/connect`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    const html = await res.text();
    expect(html).toContain(`data-copy="${ORIGIN}/mcp"`);
    expect(html).toContain(`claude mcp add --transport http --scope user threadpacket ${ORIGIN}/mcp`);
    expect(html).toContain('data-copy="hermes plugins install threadpacket"');
    expect(html).toContain('<a href="https://hermes-agent.nousresearch.com/docs/plugins/threadpacket" target="_blank" rel="noopener">Hermes catalog</a>');
    expect(html).toContain(`hermes mcp add threadpacket --url ${ORIGIN}/mcp --auth oauth`);
    expect(html).toContain("<code>trust: untrusted</code>");
    expect(html).toContain(`codex mcp add threadpacket --url ${ORIGIN}/mcp`);
    expect(html).toContain(`agy mcp add threadpacket ${ORIGIN}/mcp`);
    expect(html).toContain("paste it into <strong>Enter authorization code</strong> in Antigravity, and select <strong>Submit</strong>.");
    expect(html).toContain('href="https://grok.com/connectors" target="_blank" rel="noopener">Open Grok Connectors ↗</a><p class="step-hint">Select <strong>New Connector</strong> &gt; <strong>Custom</strong>.</p></li>');
    expect(html).toContain('<a href="https://docs.grok.com/grok/connectors" target="_blank" rel="noopener">Grok: connectors ↗</a>');
    for (const host of ["Claude Code", "Antigravity", "Hermes", "Claude", "Codex", "ChatGPT", "Grok"]) {
      expect(html).toContain(`<span class="tab-name">${host}</span>`);
    }
    const tags = [...html.matchAll(/<span class="badge" title="([^"]+)"><span class="dot [a-z]+" aria-hidden="true"><\/span>([^<]+)<\/span>/g)].map((m) => [m[2], m[1]]);
    expect(tags).toEqual([
      ...Array(6).fill(["Tested", "Tested: sign-in and sending worked with Threadpacket."]),
      ["From docs", "From the assistant’s documentation."],
    ]);
    expect(html).toContain("and ask Claude to attach it by name");
    expect(html).not.toMatch(/role="tab"[^>]*>(?:(?!<\/button>).)*class="dot/s);
    expect(html.match(/<span class="tab-logo [a-z-]+" aria-hidden="true">/g)?.length).toBe(7);
    expect(html).toContain('<span class="tab-logo hermes" aria-hidden="true"></span>');
    expect(html).toMatch(/\.tab-logo\.hermes \{[^}]*mask:url\("data:image\/png;base64,/);
    expect(html).toContain(`<p class="warn-box">To attach files, add <code>${new URL(ORIGIN).host}</code> to the allowed domains`);
    expect(html).toContain("for 10 minutes");
    expect(html).not.toContain("—");
  });

  it("each assistant's visible steps end with the first packet to ask for; notes, plan limits and sources fold into details", async () => {
    const html = await (await SELF.fetch(`${ORIGIN}/connect`)).text();
    const panels = html.split('<section class="host" ').slice(1).map((p) => p.slice(0, p.indexOf("</section>")));
    expect(panels.map((p) => /^id="panel-([a-z-]+)"/.exec(p)?.[1])).toEqual(["claude-code", "antigravity", "hermes", "claude", "codex", "chatgpt", "grok"]);
    for (const p of panels) {
      const name = /<h3 class="host-name">([^<]+)<\/h3>/.exec(p)![1]!;
      const [steps, folded] = [p.slice(p.indexOf('<ol class="steps">'), p.indexOf("</ol>")), p.slice(p.indexOf("<details"))];
      expect(p.indexOf('<ol class="steps">'), name).toBeGreaterThan(-1);
      expect(p.indexOf("</ol>"), name).toBeLessThan(p.indexOf("<details"));
      const last = steps.slice(steps.lastIndexOf("<li"));
      expect(last, name).toContain(`<li class="first-packet"><p>${name === "ChatGPT" ? "In a new chat, type <strong>@</strong>, select <strong>Threadpacket</strong> and ask:" : `Ask ${name}:`}</p>`);
      expect(last, name).toContain("“Send myself a packet.”");
      expect(last, name).toContain('data-copy="Send myself a packet."');
      expect(steps.match(/<li class="first-packet">/g), name).toHaveLength(1);
      expect(steps, name).not.toMatch(/warn-box|class="note"|class="status"/);
      expect(folded, name).toContain('<p class="status">');
    }
    const panel = (id: string) => panels.find((p) => p.startsWith(`id="panel-${id}"`))!;
    const folded = (id: string) => panel(id).slice(panel(id).indexOf("<details"));
    expect(folded("claude")).toContain("<summary>Notes &amp; source</summary>");
    // The allowed-domains warning shows between Claude's steps and the folded notes.
    const claude = panel("claude");
    expect(claude.slice(claude.indexOf("</ol>"), claude.indexOf("<details"))).toContain('<p class="warn-box">To attach files');
    expect(folded("claude")).not.toContain("warn-box");
    expect(folded("claude")).toContain("On Team or Enterprise plans");
    expect(folded("chatgpt")).toContain("If <strong>Add custom MCP server</strong> is missing, your ChatGPT plan or workspace doesn&#39;t allow it.");
    expect(html).not.toMatch(/developer mode/i);
    expect(folded("hermes")).toContain("On a headless gateway");
    expect(folded("antigravity")).toContain("~/.gemini/config/mcp_config.json");
    expect(folded("antigravity")).toContain("agy plugin install ./plugin");
    expect(folded("antigravity")).toContain("in the Google Antigravity app through the bundled plugin");
    expect(folded("grok")).toContain("Using Grok in Cursor?");
    expect(panel("grok").match(/Cursor/g)).toHaveLength(1);
    expect(folded("codex")).toContain("<summary>Connection details &amp; source</summary>");
    // Settings a step depends on stay in the visible steps.
    expect(panel("hermes").slice(0, panel("hermes").indexOf("</ol>"))).toContain("<code>trust: untrusted</code>");
    expect(panel("codex").slice(0, panel("codex").indexOf('<ol class="steps">'))).toContain('<p class="host-intro">');

    // The prompts after the first packet follow the setup window; without scripts the empty tab rail is not shown.
    expect(html.indexOf('<h2 class="after-title" id="after-title">After your first packet</h2>')).toBeGreaterThan(html.lastIndexOf('<section class="host" '));
    expect(html).toContain("html:not(.js) & .rail { display:none; }");
  });

  it("Claude's first step is an Add to Claude button that opens Claude's connector form prefilled, with the manual route under it", async () => {
    const html = await (await SELF.fetch(`${ORIGIN}/connect`)).text();
    const link = `https://claude.ai/customize/connectors?modal=add-custom-connector&amp;connectorName=Threadpacket&amp;connectorUrl=${encodeURIComponent(`${ORIGIN}/mcp`)}`;
    expect(html).toContain(
      `<li class="button-step"><a class="btn step-button" href="${link}" target="_blank" rel="noopener">Add to Claude ↗</a><p class="step-hint">Opens Claude with Threadpacket prefilled.</p><p class="step-alt">Or add it by hand: <a href="https://claude.ai/customize/connectors" target="_blank" rel="noopener">Customize &gt; Connectors</a> &gt; <strong>+ Add</strong> &gt; <strong>Add custom connector</strong>.</p></li>`,
    );
    expect([...html.matchAll(/<li class="button-step"><a class="btn step-button"[^>]*>([^<]+)<\/a>/g)].map((m) => m[1])).toEqual(["Add to Claude ↗", "Open ChatGPT Plugins ↗", "Open Grok Connectors ↗"]);
    expect(html).not.toMatch(/one-click|one click/i);

    const md = await (await SELF.fetch(`${ORIGIN}/connect.md`)).text();
    expect(md).toContain(`1. [Add to Claude](${link.replace(/&amp;/g, "&")}): Opens Claude with Threadpacket prefilled. Or add it by hand:`);
    expect(md).not.toContain("Shortcut:");
  });

  it("threadpacket.com sends Claude users to its page in Claude's connector directory, with its address for adding it by hand", async () => {
    const site = "https://threadpacket.com";
    const listing = "https://claude.ai/directory/connectors/threadpacket";
    const page = async (path: string) => (await worker.fetch(new Request(`${site}${path}`), { ...control, PUBLIC_URL: site }, createExecutionContext())).text();

    const html = await page("/connect");
    const claude = html.split('<section class="host" id="panel-claude"')[1]!.split("</section>")[0]!;
    expect(claude).toContain(`<a class="btn step-button" href="${listing}" target="_blank" rel="noopener">Add to Claude ↗</a><p class="step-hint">Opens Threadpacket in Claude&#39;s connector directory.</p>`);
    const manual = claude.slice(claude.indexOf('<details class="step-fold"><summary>Add manually</summary>'), claude.indexOf("</details>"));
    expect(manual).toContain("<strong>+ Add</strong> &gt; <strong>Add custom connector</strong> and paste this server address:");
    expect(manual).toContain(`data-copy="${site}/mcp" aria-label="Copy the server address"`);
    expect(claude).toContain("Select <strong>Connect to Claude</strong> or <strong>Add</strong>, whichever Claude shows. Choose <strong>Create a team</strong>");
    expect(claude).not.toContain("modal=add-custom-connector");

    expect(await page("/connect.md")).toContain(`1. [Add to Claude](${listing}): Opens Threadpacket in Claude's connector directory. Add manually: In [Customize > Connectors]`);
    for (const path of ["/llms.txt", "/guides/claude-to-chatgpt.md"]) {
      const text = await page(path);
      expect(text, path).toContain(listing);
      expect(text, path).not.toContain("modal=add-custom-connector");
    }
  });

  it("ChatGPT's steps open its Plugins page, cover the risk warning before creating the plugin, and pick Threadpacket with @ in a new chat", async () => {
    const html = await (await SELF.fetch(`${ORIGIN}/connect`)).text();
    const chatgpt = html.split('<section class="host" id="panel-chatgpt"')[1]!.split("</ol>")[0]!;
    const inOrder = [
      '<a class="btn step-button" href="https://chatgpt.com/plugins" target="_blank" rel="noopener">Open ChatGPT Plugins ↗</a><p class="step-hint">On the web, select <strong>+</strong> &gt; <strong>Add custom MCP server</strong>.</p>',
      `data-copy="${ORIGIN}/mcp" aria-label="Copy the server address"`,
      "<strong>I understand and want to continue</strong>, then <strong>Create as a plugin</strong>.",
      'href="https://chatgpt.com/plugins?view=personal"',
      "type <strong>@</strong>",
      "“Send myself a packet.”",
    ].map((text) => chatgpt.indexOf(text));
    expect(inOrder).not.toContain(-1);
    expect(inOrder).toEqual([...inOrder].sort((a, b) => a - b));

    const md = await (await SELF.fetch(`${ORIGIN}/connect.md`)).text();
    expect(md).toContain("1. [Open ChatGPT Plugins](https://chatgpt.com/plugins): On the web, select **+** > **Add custom MCP server**.\n2. Name it **Threadpacket**");
    expect(md).toContain("5. In a new chat, type **@**, select **Threadpacket** and ask: “Send myself a packet.”");
  });

  it("Codex links to ChatGPT's steps on the same page for the desktop app, and labels its commands for the CLI or IDE", async () => {
    const html = await (await SELF.fetch(`${ORIGIN}/connect`)).text();
    const codex = html.split('<section class="host" id="panel-codex"')[1]!.split("</section>")[0]!;
    expect(codex).toContain('<p class="host-intro"><strong>Codex desktop app:</strong> <a href="#panel-chatgpt">Set up in ChatGPT →</a>');
    expect(codex).toContain("<strong>CLI or IDE:</strong> add the server from a terminal:");
    expect(codex).toContain("follow the Codex docs");
    // The link's target is a panel on the page, so it also works without scripts.
    for (const [, id] of html.matchAll(/<a href="#(panel-[a-z-]+)"/g)) expect(html).toContain(`<section class="host" id="${id}"`);
    expect(await (await SELF.fetch(`${ORIGIN}/connect.md`)).text()).toContain("[Set up in ChatGPT →](#chatgpt)");
  });

  it("each Copy button in an assistant's steps has its own name", async () => {
    const html = await (await SELF.fetch(`${ORIGIN}/connect`)).text();
    for (const panel of html.split('<section class="host" ').slice(1).map((p) => p.slice(0, p.indexOf("</section>")))) {
      const labels = [...panel.matchAll(/data-copy="[^"]+" aria-label="([^"]+)"/g)].map((m) => m[1]);
      expect(new Set(labels).size, labels.join(", ")).toBe(labels.length);
    }
  });

  it("a server at any other address is added to Claude by that address", () => {
    for (const url of [`${ORIGIN}/mcp`, "https://threadpacket.example.workers.dev/mcp", "https://threadpacket.com.example/mcp"]) {
      expect(claudeInstallLink(url)).toBe(`https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=Threadpacket&connectorUrl=${encodeURIComponent(url)}`);
    }
  });

  it("on the hosted service, signing in leads with Create a team, and the setup note links to creating one now", async () => {
    const hosted = await (await home("/connect")).text();
    expect(hosted).toContain("Select <strong>Connect</strong>, choose <strong>Create a team</strong> if you&#39;re new, or sign in with your username and access code, and approve access.");
    expect(hosted).toContain("Choose <strong>Create a team</strong> if you&#39;re new, or sign in with your username and access code, and approve access.");
    expect(hosted).toContain('<p class="setup-note"><strong>New to Threadpacket? Create your team when you sign in.</strong> No email or personal details needed. <a href="/join">Or create it now →</a></p>');
    expect(hosted).not.toContain('class="btn" href="/join"');

    const own = await (await SELF.fetch(`${ORIGIN}/connect`)).text();
    expect(own).toContain("Select <strong>Connect</strong>, sign in with your username and access code and approve access.");
    expect(own).not.toContain("Create a team");
    expect(own).toContain('<p class="setup-note"><strong>Have your username and access code ready.</strong> <a href="/login">Sign in →</a></p>');
  });

  it("shows the server address with a Copy button in the steps that paste it, and no separate server bar", async () => {
    const html = await (await SELF.fetch(`${ORIGIN}/connect`)).text();
    expect(html).not.toContain('<div class="stamp-bar">');
    const copies = [...html.matchAll(/<section class="host" id="panel-([a-z-]+)"|data-copy="([^"]+)" aria-label="Copy the server address"/g)];
    const withAddress = copies.reduce<string[]>((ids, m, i) => (m[2] ? [...ids, copies.slice(0, i).reverse().find((c) => c[1])![1]!] : ids), []);
    expect(withAddress).toEqual(["claude", "chatgpt", "grok"]);
    expect(html.match(new RegExp(`data-copy="${ORIGIN}/mcp" aria-label="Copy the server address"`, "g"))).toHaveLength(3);
    expect(html).toContain("Check the name <strong>Threadpacket</strong> and this server address, then select <strong>Continue</strong> and <strong>Add</strong>:");
    expect(html).toContain("Name it <strong>Threadpacket</strong>, choose <strong>OAuth</strong>, and paste this server address:");
    expect(html).not.toContain("server address above");
    // Claude step 2 uses a compact inline address + Copy chip (step 1 already prefills it); ChatGPT keeps the full box.
    const panels = html.split('<section class="host" ').slice(1).map((p) => p.slice(0, p.indexOf("</section>")));
    const claude = panels.find((p) => p.startsWith('id="panel-claude"'))!;
    const chatgpt = panels.find((p) => p.startsWith('id="panel-chatgpt"'))!;
    expect(claude).toContain('<div class="addr-row"><code>');
    expect(claude).not.toContain('<div class="snippet');
    expect(chatgpt).toContain('<div class="snippet line">');
    expect(chatgpt).not.toContain('<div class="addr-row">');
  });

  it("the setup page's classes are its own, so the console's styles don't change its layout when signed in", async () => {
    const html = await (await SELF.fetch(`${ORIGIN}/connect`)).text();
    const body = html.slice(html.indexOf('class="site-width connect-content"'), html.indexOf("</main>"));
    const used = new Set([...body.matchAll(/class="([^"]+)"/g)].flatMap((m) => m[1]!.split(/\s+/)));
    const consoleClasses = new Set([...CONSOLE_CSS.replace(/url\([^)]*\)/g, "").matchAll(/\.([a-zA-Z][\w-]*)/g)].map((m) => m[1]));
    // These names are shared, and the console's rules for them don't change the setup page's layout.
    // Check any name added to this list the same way.
    expect([...used].filter((c) => consoleClasses.has(c)).sort()).toEqual(["btn", "dot", "eyebrow", "kv", "lead", "note", "sr-only"]);
  });

  it("allows only its own nonce script on /connect", async () => {
    const res = await SELF.fetch(`${ORIGIN}/connect`);
    const csp = res.headers.get("content-security-policy") ?? "";
    const nonce = /script-src 'nonce-([^']+)'/.exec(csp)?.[1];
    expect(nonce).toBeTruthy();
    expect(csp).toBe(`default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; font-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`);
    const html = await res.text();
    const scripts = html.match(/<script\b[^>]*>/g) ?? [];
    expect(scripts.length).toBe(2);
    for (const tag of scripts) expect(tag).toBe(`<script nonce="${nonce}">`);
    expect(csp).toContain("frame-ancestors 'none'");
  });

  it("serves its fonts from this Worker, and the page names only fonts that exist", async () => {
    const res = await SELF.fetch(`${ORIGIN}/`);
    expect(res.headers.get("content-security-policy")).toContain("font-src 'self'");
    const html = await res.text();
    const named = [...new Set([...html.matchAll(/\/fonts\/([a-z0-9-]+\.woff2)/g)].map((m) => m[1]))];
    expect(named.sort()).toEqual([...FONT_FILES].sort());
    for (const file of FONT_FILES) {
      const font = await SELF.fetch(`${ORIGIN}/fonts/${file}`);
      expect(font.status, file).toBe(200);
      expect(new Uint8Array(await font.arrayBuffer()).slice(0, 4)).toEqual(new TextEncoder().encode("wOF2"));
    }
    expect(html).not.toMatch(/https:\/\/fonts\.|googleapis/);
  });

  it("a signed-in browser's public pages lead to Dashboard, not Sign in, and no shared cache keeps either version", async () => {
    const cookie = `__Host-threadpacket-session=${"s".repeat(43)}`;
    for (const path of ["/", "/privacy", "/terms", "/about", "/contact"]) {
      const out = await home(path);
      expect(out.headers.get("cache-control"), path).toBe("private, no-cache");
      expect(await out.text(), path).toContain('href="/login">Sign in</a>');
      const res = await worker.fetch(new Request(`${ORIGIN}${path}`, { headers: { cookie } }), control, createExecutionContext());
      const html = await res.text();
      expect(html, path).not.toContain(">Sign in</a>");
      expect(html, path).toContain('href="/packets">');
    }
    const signedIn = await (await worker.fetch(new Request(`${ORIGIN}/`, { headers: { cookie } }), control, createExecutionContext())).text();
    expect(signedIn).toContain('<a class="site-button primary" href="/packets">Dashboard</a>');
    expect(signedIn).toContain('<a class="site-button primary" href="/packets">Dashboard <span aria-hidden="true">→</span></a>');
    const priv = await (await SELF.fetch(`${ORIGIN}/privacy`, { headers: { cookie } })).text();
    expect(priv).not.toContain(">Sign in</a>");
    expect(priv).toContain('href="/packets">Dashboard</a>');
    for (const path of ["/b", "/admin", "/assets"]) expect((await home(path)).status, path).toBe(404);
  });

  it("the sign-in page uses the same fonts and light/dark palette", async () => {
    const html = await (await SELF.fetch(`${ORIGIN}/authorize`)).text();
    expect(html).toContain("/fonts/ibm-plex-sans-latin-400-normal.woff2");
    expect(html).toContain("prefers-color-scheme: dark");
  });

  it("the Courier Hybrid homepage presents the live packet workspace and CSS-switched self-host tab, and runs no script but the Copy buttons'", async () => {
    const connectHtml = await (await SELF.fetch(`${ORIGIN}/connect`)).text();
    expect(connectHtml).not.toContain('<a href="/">Home</a>');

    const res = await home();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("media-src 'self'");
    expect(csp).toContain(`script-src '${COPY_SCRIPT_HASH}' '${STAGE_SCRIPT_HASH}'; `);
    const stageDigest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(STAGE_SCRIPT));
    expect(STAGE_SCRIPT_HASH).toBe(`sha256-${btoa(String.fromCharCode(...new Uint8Array(stageDigest)))}`);

    const html = await res.text();
    expect(html).toContain('<h1 id="hero-title">A mailroom for AI agents.</h1>');
    expect(html).toContain("Another person's agent picks it up and keeps working. Works with Claude, ChatGPT, Codex, Antigravity, Hermes and Grok.");
    expect(html).toContain(`<a href="${GITHUB_URL}" target="_blank" rel="noopener">MIT open source</a> · No email · 7-day auto-delete`);
    expect(html).toContain(`<a class="nav-link nav-optional" href="${GITHUB_URL}" target="_blank" rel="noopener">`);
    expect(html).toContain("<dt>Short-lived, no AI</dt>");
    expect(html).toContain("Packets are auto-deleted after 7 days.");
    expect(html).toContain("<span>EXPIRES IN 7D</span>");
    expect(html).toContain("No email, no phone");
    // The live packet is a builder handoff: joe in Claude Code to anna in Codex, with a decided / ruled out / open brief.
    expect(html).toContain("Packet // joe (Claude Code) → anna (Codex)");
    expect(html).toContain("<h2>Webhook retry fix</h2>");
    expect(html).toContain("<strong>Decided:</strong>");
    expect(html).toContain("<strong>Ruled out:</strong>");
    expect(html).toContain("<strong>Open:</strong>");
    expect(html).toContain("“Continue the packet from joe.”");
    expect(html).toContain("<span>failing-run.log</span>");
    expect(html).not.toMatch(/insurance|renewal/i);
    expect(html).toContain('<a class="site-button primary" href="/connect">Send your first packet <span aria-hidden="true">→</span></a>');
    expect(html).toContain('<a class="site-button primary" href="/connect">Get started</a>');
    expect(html).toContain(`class="deploy-button" href="${DEPLOY_PATH}"`);
    expect(html).toContain('<img src="/img/deploy-to-cloudflare.svg" width="184" height="39" alt="Deploy to Cloudflare">');
    expect(html).toContain("THREADPACKET_SETUP_CODE");
    // What the Copy buttons give works as it is: no example usernames to replace.
    expect([...html.matchAll(/data-copy="([^"]+)"/g)].map((m) => m[1])).toEqual([
      `git clone ${GITHUB_URL}\ncd threadpacket &amp;&amp; npm i\nnpm run setup`,
      "npm run setup -- --temporary",
      `Deploy ${GITHUB_URL} to my Cloudflare account following llms-install.md. Ask me which usernames to create.`,
    ]);
    // The three ways to install are alternatives: one heading for all, "or" between them, no step numbers.
    expect(html).toContain("<h2>Pick one way to install</h2>");
    expect(html.match(/<h3>(From your terminal|With a coding agent|From your browser)<\/h3>/g)).toEqual(["<h3>From your terminal</h3>", "<h3>With a coding agent</h3>", "<h3>From your browser</h3>"]);
    expect(html.match(/<span class="or">or<\/span>/g)).toHaveLength(2);
    expect(html).not.toMatch(/0\d · /);
    expect(html.match(/href="\/deploy"/g)).toHaveLength(1);
    expect(html).toContain('<a class="nav-link nav-secondary" href="/login">Sign in</a>');
    expect(html).toContain('href="/llms.txt"');
    expect(html).toContain('href="/privacy"');
    expect(html).toContain(`href="${GITHUB_URL}"`);
    expect(html).not.toContain("noindex");
    expect(html).not.toContain("—");
    expect(html).toBe(await (await home("/use-cases")).text());
    expect(html).toContain('src="/demo/threadpacket-demo.mp4"');
    expect(html).toContain("main:not(.stage-js):has(#install:target)");
    expect(html.match(/<script>[\s\S]*?<\/script>/g)).toEqual([`<script>${COPY_SCRIPT}</script>`, `<script>${STAGE_SCRIPT}</script>`]);
    expect(html.match(/<script\b/g)).toHaveLength(3); // copy, stage hash sync, and structured data

    const vid = await SELF.fetch(`${ORIGIN}/demo/threadpacket-demo.mp4`);
    expect(vid.status).toBe(200);
    expect(new Uint8Array(await vid.arrayBuffer()).slice(4, 8)).toEqual(new TextEncoder().encode("ftyp"));
  });

  it("every assistant with setup steps is named at the top of the homepage, in its search description and in its Markdown version", async () => {
    const html = await (await home()).text();
    const line = /<div class="app-thread">([\s\S]*?)<\/div>/.exec(html)![1]!.replace(/<[^>]+>/g, "");
    const description = /<meta name="description" content="([^"]+)">/.exec(html)![1]!;
    const md = await (await home("/index.md")).text();
    for (const { name } of hosts(`${ORIGIN}/mcp`)) {
      for (const text of [line, description, md]) expect(text, name).toMatch(new RegExp(`\\b${name}\\b(?! Code)`));
    }
  });

  it("hides Connect on inactive instances and offers setup or CLI installation guidance", async () => {
    await env.DB.prepare("DELETE FROM admin_members").run();

    const homeHtml = await (await home()).text();
    expect(homeHtml).not.toContain('href="/connect"');
    expect(homeHtml).toContain(`href="${DEPLOY_PATH}"`);
    expect(homeHtml).toContain(`href="${GITHUB_URL}"`);
    expect(homeHtml).toContain('href="/console/setup"');

    const connectHtml = await (await SELF.fetch(`${ORIGIN}/connect`)).text();
    expect(connectHtml).not.toContain('href="/connect"');
    expect(connectHtml).not.toContain(`data-copy="${ORIGIN}/mcp"`);
    expect(connectHtml).not.toContain('role="tablist"');
    expect(connectHtml).toContain('href="/console/setup">Set up this server');
    expect(connectHtml).toContain(`href="${INSTALL_URL}"`);
    expect(connectHtml).not.toContain(`href="${DEPLOY_PATH}"`);
    expect(connectHtml).toContain(`href="${GITHUB_URL}"`);
  });
});
