import { PRIVATE_DEFAULT_EXPIRY_HOURS, type Config } from "../env";
import { BASE_CSS, FAVICON_LINK, FILE_ICON, FONT_PRELOAD, REG_TICKS } from "./style";
import { DEPLOY_PATH, GITHUB_URL, PAGE_HEADER_CSS, pageFooter, pageHeader } from "./header";
import { CLAUDE_ICON, GITHUB_ICON, OPENAI_ICON } from "./assistant-icons";
import { discoveryHead, socialMeta } from "./meta";
import { AGENT_PROMPT, homeJsonLd } from "./agents";
import { COPY_FOOT, COPY_SCRIPT_HASH, copyButton, snippet } from "./clipboard";

const esc = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

const days = (hours: number) => `${Math.round(hours / 24)} days`;

const PAGE_CSS = `
  p,h1,h2,h3,dl,dd { margin:0; }

  /* Centered Sparse Hero */
  .hero { max-width:760px; margin:0 auto; padding:clamp(32px,4.5vh,48px) 0 34px; text-align:center; }
  .app-thread { display:inline-flex; align-items:center; flex-wrap:wrap; justify-content:center; gap:7px; padding:5px 13px; border:1px solid var(--line); border-radius:999px; background:var(--panel); font:500 11.5px/1.35 var(--mono); color:var(--muted); margin-bottom:20px; box-shadow:var(--shadow-sm); }
  .app-thread i { color:var(--accent); font-style:normal; }
  .hero h1 { font-size:clamp(38px,5.4vw,64px); font-weight:600; letter-spacing:-.048em; line-height:1.03; text-wrap:balance; }
  .hero-lead { max-width:44ch; margin:14px auto 24px; font-size:clamp(16px,1.3vw,17.5px); line-height:1.5; color:var(--muted); }
  .hero-actions { display:flex; flex-wrap:wrap; justify-content:center; align-items:center; gap:10px; }
  .hero-setup-note { margin-top:14px; font-size:12.5px; color:var(--muted); }

  /* Pure-CSS Radio Switcher inside the Tactile Dot-Grid Stage */
  .stage-radio { position:absolute; opacity:0; pointer-events:none; }
  .stage-top { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:10px 16px; margin-bottom:14px; }
  .stage-seg { display:inline-flex; background:var(--panel); border:1px solid var(--line); border-radius:999px; padding:3px; box-shadow:var(--shadow-sm); }
  .stage-seg label { cursor:pointer; font:500 12px/1 var(--sans); padding:7px 14px; border-radius:999px; color:var(--muted); user-select:none; white-space:nowrap; }
  .stage-seg label:hover { color:var(--ink); }
  .stage-caption { font:500 11px var(--mono); color:var(--muted); letter-spacing:.04em; text-transform:uppercase; }
  .stage-caption a { color:inherit; text-decoration:underline; text-underline-offset:3px; text-decoration-color:var(--line); }
  .stage-caption a:hover { color:var(--ink); text-decoration-color:currentColor; }

  #stage-live:checked ~ .dot-stage .stage-seg label[for="stage-live"],
  #stage-install:checked ~ .dot-stage .stage-seg label[for="stage-install"] { background:var(--ink); color:var(--ground); }
  #stage-live:checked ~ .dot-stage .pane-install { display:none; }
  #stage-install:checked ~ .dot-stage .pane-live { display:none; }
  /* Direct navigation to /#install opens the Self-host pane when JS is off; STAGE_SCRIPT takes over once JS runs. */
  main:not(.stage-js):has(#install:target) #stage-live:checked ~ .dot-stage .pane-live { display:none; }
  main:not(.stage-js):has(#install:target) #stage-live:checked ~ .dot-stage .pane-install { display:block; }
  main:not(.stage-js):has(#install:target) #stage-live:checked ~ .dot-stage .stage-seg label[for="stage-live"] { background:transparent; color:var(--muted); }
  main:not(.stage-js):has(#install:target) #stage-live:checked ~ .dot-stage .stage-seg label[for="stage-install"] { background:var(--ink); color:var(--ground); }

  /* Courier Workspace Card */
  .courier-window { background:var(--panel); border:1px solid var(--line); border-radius:12px; overflow:hidden; box-shadow:var(--shadow-md); }
  .courier-grid { display:grid; grid-template-columns:218px minmax(0,1fr) 294px; min-height:420px; }

  .c-left { border-right:1px solid var(--line); padding:14px 10px; display:flex; flex-direction:column; gap:3px; background:color-mix(in srgb,var(--subtle) 48%,var(--panel)); }
  .c-kicker { font:500 10px var(--mono); text-transform:uppercase; letter-spacing:.08em; color:var(--faint); padding:6px 8px 3px; }
  .c-row { padding:8px 10px; border-radius:7px; display:flex; flex-direction:column; gap:2px; }
  .c-row.on { background:var(--select); box-shadow:inset 2.5px 0 0 var(--accent); }
  .c-row strong { font-size:13px; font-weight:600; display:flex; justify-content:space-between; align-items:center; gap:6px; }
  .c-row span { font-size:11.5px; color:var(--muted); }
  .c-dot { color:var(--accent); font-size:10px; }
  .c-ok { color:var(--ok); font-size:11px; }

  .c-mid { padding:22px 26px; display:flex; flex-direction:column; gap:14px; min-width:0; }
  .c-meta { display:flex; flex-wrap:wrap; gap:6px; font:500 10.5px var(--mono); color:var(--muted); }
  .c-meta span { padding:2px 8px; border:1px solid var(--line); border-radius:4px; background:var(--ground); }
  .c-mid h2 { font-size:20px; font-weight:600; letter-spacing:-.025em; }
  .c-brief { font-size:14.5px; line-height:1.6; max-width:52ch; }
  .c-files { display:flex; flex-wrap:wrap; gap:8px; margin-top:auto; padding-top:14px; border-top:1px solid var(--line-soft); list-style:none; padding-left:0; }
  .c-files li { display:inline-flex; align-items:center; gap:7px; padding:6px 10px; border:1px solid var(--line); border-radius:6px; background:var(--ground); font:500 11.5px var(--mono); overflow-wrap:anywhere; }
  .c-files svg { width:13px; height:13px; flex:none; color:var(--accent); }
  .c-files em { font-style:normal; color:var(--faint); font-size:10.5px; }

  .c-right { border-left:1px solid var(--line); padding:15px; display:flex; flex-direction:column; gap:10px; background:color-mix(in srgb,var(--subtle) 30%,var(--panel)); }
  .chat-card { padding:10px 12px; border:1px solid var(--line); border-radius:8px; background:var(--panel); font-size:12.5px; line-height:1.48; }
  .chat-head { font:500 10.5px var(--mono); color:var(--muted); margin-bottom:5px; display:flex; align-items:center; justify-content:space-between; gap:6px; }
  .chat-app { display:inline-flex; align-items:center; gap:5px; color:var(--ink); font-weight:600; font-family:var(--sans); font-size:12px; }
  .chat-app svg { width:13px; height:13px; flex:none; }
  .chat-card.pickup { border-left:3px solid var(--accent); }
  .chat-card code { font:500 11px var(--mono); background:var(--ground); border:1px solid var(--line-soft); border-radius:4px; padding:0 4px; overflow-wrap:anywhere; }
  .receipt-line { font:500 11px var(--mono); color:var(--ok); padding:1px 4px; display:flex; align-items:center; gap:6px; }

  /* Self-host Pane inside the same Stage */
  .install-head { padding:26px 24px 0; }
  .install-head h2 { font-size:20px; font-weight:600; letter-spacing:-.025em; }
  .install-head p { margin-top:3px; font-size:13.5px; color:var(--muted); }
  /* Every option has the same three rows (name, what it needs, what to do), so they line up across. */
  .install-cols { padding:22px 24px 26px; display:grid; grid-template:repeat(3,auto) / minmax(0,1.42fr) minmax(0,1fr) minmax(0,1fr); row-gap:10px; }
  .install-box { position:relative; min-width:0; padding:0 24px; display:grid; grid-row:span 3; grid-template-rows:subgrid; }
  .install-do { display:flex; flex-direction:column; gap:12px; }
  .install-box:first-child { padding-left:0; }
  .install-box:last-child { padding-right:0; }
  .install-box + .install-box { border-left:1px solid var(--line); }
  .install-box .or { position:absolute; left:0; top:0; transform:translateX(-50%); padding:3px 0 6px; background:var(--panel); font:500 13px/1.3 var(--sans); color:var(--muted); }
  .install-box h3 { font-size:16px; font-weight:600; letter-spacing:-.02em; }
  .install-box p { font-size:12.5px; line-height:1.52; color:var(--muted); }
  .install-box p code { font:500 11px var(--mono); color:var(--ink); background:var(--subtle); border:1px solid var(--line-soft); border-radius:4px; padding:1px 4px; overflow-wrap:anywhere; }
  .install-box p .copy { min-height:0; padding:1px 4px; vertical-align:-3px; }
  .deploy-button { align-self:flex-start; line-height:0; border-radius:5px; }
  .deploy-button img { display:block; width:184px; height:39px; }
  .walkthrough-bar { padding:12px 24px 16px; border-top:1px solid var(--line-soft); font-size:12.5px; color:var(--muted); }
  .walkthrough-bar summary { cursor:pointer; font-weight:500; color:var(--ink); }
  .walkthrough-bar video { display:block; width:100%; max-width:720px; aspect-ratio:16/9; margin-top:12px; border:1px solid var(--line); border-radius:8px; background:#141413; }

  /* 3 Vertical-Hairline Facts */
  .facts { margin-top:26px; display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:24px; }
  .fact { border-left:1.5px solid var(--ink); padding-left:14px; }
  .fact dt { font:500 11px var(--mono); text-transform:uppercase; letter-spacing:.06em; color:var(--muted); margin-bottom:4px; }
  .fact dd { font-size:13.5px; line-height:1.48; color:var(--ink); max-width:34ch; }

  @media(max-width:990px) {
    .install-cols { display:block; }
    .install-box { padding:0; grid-template-rows:none; row-gap:10px; }
    .install-box + .install-box { border-left:0; border-top:1px solid var(--line); margin-top:28px; padding-top:26px; }
    .install-box .or { left:50%; transform:translate(-50%,-50%); padding:0 12px; }
  }
  @media(max-width:940px) {
    .courier-grid { grid-template-columns:1fr; }
    .c-left { border-right:0; border-bottom:1px solid var(--line); }
    .c-right { border-left:0; border-top:1px solid var(--line); }
  }
  @media(max-width:720px) {
    .hero { padding-top:24px; }
    .dot-stage { padding:14px; }
    .c-mid { padding:16px; }
    .install-head { padding:20px 16px 0; }
    .install-cols { padding:18px 16px 20px; }
    .walkthrough-bar { padding-inline:16px; }
    .facts { grid-template-columns:1fr; gap:16px; }
  }
`;

/** Syncs /#install links with the stage radio buttons so clicking Live packet still works after visiting #install. */
export const STAGE_SCRIPT = `(function () {
  var main = document.getElementById("main");
  var live = document.getElementById("stage-live");
  var install = document.getElementById("stage-install");
  if (!main || !live || !install) return;
  if (location.hash === "#install") install.checked = true;
  main.classList.add("stage-js");
  window.addEventListener("hashchange", function () {
    if (location.hash === "#install") install.checked = true;
    else if (!location.hash) live.checked = true;
  });
  document.addEventListener("click", function (event) {
    var link = event.target.closest && event.target.closest('a[href$="#install"]');
    if (link) install.checked = true;
  });
  live.addEventListener("change", function () {
    if (live.checked && location.hash === "#install" && history.replaceState) {
      history.replaceState(null, "", location.pathname + location.search);
    }
  });
})();`;

/** STAGE_SCRIPT's SHA-256 for the homepage Content-Security-Policy (verified by test/connect.test.ts). */
export const STAGE_SCRIPT_HASH = "sha256-f5r0e8qNDqCjm+QBaVrcVeVPggcxYDeGizabcEjdmCc=";

/** Works as it is: setup asks for the usernames. */
const SETUP_COMMANDS = `git clone ${GITHUB_URL}
cd threadpacket && npm i
npm run setup`;
const SETUP_WITHOUT_LOGIN = "npm run setup -- --temporary";

/** The homepage, served by the hosted service (a private install redirects "/" to /connect). */
export function useCasesPage(cfg: Config, opts: { active?: boolean; signedIn?: boolean } = {}): string {
  const active = opts.active ?? true;
  const open = cfg.mode === "control" && active;
  const ttlHours = open ? cfg.defaultExpiryHours : PRIVATE_DEFAULT_EXPIRY_HOURS;
  const ttl = days(ttlHours);
  const ttlDays = Math.round(ttlHours / 24);
  const heroActions = open && opts.signedIn
    ? `<a class="site-button primary" href="/packets">Dashboard <span aria-hidden="true">→</span></a><a class="site-button" href="/connect">Assistant setup</a>`
    : open
      ? `<a class="site-button primary" href="/connect">Send your first packet <span aria-hidden="true">→</span></a><a class="site-button" href="/join">Create a team</a>`
      : `<a class="site-button primary" href="#install"><span>Self-host Threadpacket</span> <span aria-hidden="true">↓</span></a><a class="site-button" href="${GITHUB_URL}" target="_blank" rel="noopener">${GITHUB_ICON}<span>GitHub</span></a>`;
  const setupNote = !open
    ? `<p class="hero-setup-note">Deployed this server? <a href="/console/setup">Complete initial setup ↗</a></p>`
    : "";

  const title = "Threadpacket: Share Context and Files Between AI Agents (MCP)";
  const description =
    "Send a brief and original files between Claude, ChatGPT, Claude Code, Codex, Cursor, Antigravity, Hermes, and Grok. Free, open-source MCP server. No email, 7-day auto-delete.";

  return `<!doctype html><html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<meta name="keywords" content="Threadpacket, MCP server, hand off Claude Code to Codex, share context between Claude and ChatGPT, send files between AI agents, remote MCP OAuth, Model Context Protocol">
<link rel="canonical" href="${esc(cfg.publicUrl)}/">
${discoveryHead(cfg, "/")}${socialMeta(cfg, title, description, "/")}
${FAVICON_LINK}${FONT_PRELOAD}
${homeJsonLd(cfg)}
<style>${BASE_CSS}${PAGE_HEADER_CSS}${PAGE_CSS}</style></head><body>
${pageHeader("use-cases", { active, mode: cfg.mode, signedIn: opts.signedIn })}
<main id="main" class="site-width">
  <span id="install" aria-hidden="true"></span>
  <section class="hero" aria-labelledby="hero-title">
    <div class="app-thread">Claude <i>→</i> ChatGPT <i>·</i> Codex <i>·</i> Claude Code <i>·</i> Antigravity <i>·</i> Hermes <i>·</i> Grok</div>
    <h1 id="hero-title">A mailroom for AI agents.</h1>
    <p class="hero-lead">Your agent packs a brief and the original files. Another person's agent picks it up and keeps working. Works with Claude, ChatGPT, Codex, Antigravity, Hermes and Grok.</p>
    <div class="hero-actions">${heroActions}</div>
    ${setupNote}
  </section>

  <input class="stage-radio" type="radio" name="stage" id="stage-live" ${open ? "checked" : ""}>
  <input class="stage-radio" type="radio" name="stage" id="stage-install" ${open ? "" : "checked"}>

  <section class="dot-stage" aria-label="Threadpacket workspace and self-hosting">
    ${REG_TICKS}
    <div class="stage-top">
      <div class="stage-seg" role="group" aria-label="Preview mode">
        <label for="stage-live">Live packet</label>
        <label for="stage-install">Self-host (Cloudflare)</label>
      </div>
      <span class="stage-caption"><a href="${GITHUB_URL}" target="_blank" rel="noopener">MIT open source</a> · ${open ? "No email · " : ""}${ttlDays}-day auto-delete</span>
    </div>

    <div class="courier-window pane-live">
      <div class="stamp-bar">
        <span>Packet // joe (Claude Code) → anna (Codex)</span>
        <span>2 files · expires in ${esc(ttl)}</span>
      </div>
      <div class="courier-grid">
        <aside class="c-left" aria-label="Packets inbox">
          <div class="c-kicker">Packets · smiths</div>
          <div class="c-row on">
            <strong><span>Webhook retry fix</span><span class="c-dot" aria-hidden="true">●</span></strong>
            <span>From joe · 2 files</span>
          </div>
          <div class="c-row">
            <strong><span>Flaky sign-in test</span><span class="c-dot" aria-hidden="true">●</span></strong>
            <span>From anna · 1 file</span>
          </div>
          <div class="c-kicker">Picked up</div>
          <div class="c-row">
            <strong><span>Rate limit plan</span><span class="c-ok" aria-hidden="true">✓</span></strong>
            <span>anna in Codex · 1 h ago</span>
          </div>
          <div class="c-kicker">Ready to send</div>
          <div class="c-row">
            <strong><span>error-screen.png</span></strong>
            <span>Uploaded from phone</span>
          </div>
        </aside>

        <article class="c-mid">
          <div class="c-meta">
            <span>FROM: joe</span>
            <span>TO: anna</span>
            <span>EXPIRES IN ${ttlDays}D</span>
          </div>
          <h2>Webhook retry fix</h2>
          <p class="c-brief"><strong>Decided:</strong> retry failed webhooks 3 times with backoff, keyed by event ID so nothing runs twice. <strong>Ruled out:</strong> a queue service for one endpoint. <strong>Open:</strong> should a 409 count as delivered? Next: the migration and a replay test.</p>
          <ul class="c-files" aria-label="Original files in the packet">
            <li>${FILE_ICON}<span>retry-plan.md</span><em>3.4 KB</em></li>
            <li>${FILE_ICON}<span>failing-run.log</span><em>18 KB</em></li>
          </ul>
        </article>

        <aside class="c-right" aria-label="Cross-assistant conversation">
          <div class="chat-card">
            <div class="chat-head"><b class="chat-app">${CLAUDE_ICON}Claude Code</b><span>joe</span></div>
            <p>“Send a packet to anna with the plan and the failing log. She’s finishing it in Codex.”</p>
          </div>
          <div class="receipt-line"><span aria-hidden="true">✓</span><span>threadpacket_send · Webhook retry fix</span></div>
          <div class="chat-card pickup">
            <div class="chat-head"><b class="chat-app">${OPENAI_ICON}Codex</b><span>anna</span></div>
            <p>“Continue the packet from joe.”</p>
          </div>
          <div class="chat-card">
            <div class="chat-head"><b class="chat-app">${OPENAI_ICON}Codex</b><span>reply</span></div>
            <p>Found it in <code>failing-run.log</code>: the second delivery reuses event ID evt_829. Added the check and a test that replays it.</p>
          </div>
        </aside>
      </div>
    </div>

    <div class="courier-window pane-install">
      <div class="stamp-bar">
        <span>Private server // your Cloudflare account (free plan)</span>
        <span>MIT open source</span>
      </div>
      <div class="install-head">
        <h2>Pick one way to install</h2>
        <p>All three set up the same private server.</p>
      </div>
      <div class="install-cols">
        <article class="install-box">
          <h3>From your terminal</h3>
          <p>Requires Git, Node.js 22+, and a free Cloudflare account. Setup asks which usernames to create.</p>
          <div class="install-do">
            ${snippet("terminal", SETUP_COMMANDS, "Copy the setup commands", { bar: true })}
            <p>No Cloudflare login yet? Run <span class="whole"><code>${SETUP_WITHOUT_LOGIN}</code>${copyButton(SETUP_WITHOUT_LOGIN, "Copy the setup command without a Cloudflare login", { icon: true })}</span> to deploy first and claim a new Cloudflare account within 60 minutes.</p>
          </div>
        </article>
        <article class="install-box">
          <span class="or">or</span>
          <h3>With a coding agent</h3>
          <p>Paste into a coding agent that can run terminal commands (Claude Code, Codex, Antigravity, Gemini CLI, or Hermes):</p>
          <div class="install-do">
            ${snippet("prompt", AGENT_PROMPT, "Copy the prompt", { bar: true })}
          </div>
        </article>
        <article class="install-box">
          <span class="or">or</span>
          <h3>From your browser</h3>
          <p>Requires a Cloudflare account and a GitHub or GitLab account.</p>
          <div class="install-do">
            <a class="deploy-button" href="${DEPLOY_PATH}" target="_blank" rel="noopener"><img src="/img/deploy-to-cloudflare.svg" width="184" height="39" alt="Deploy to Cloudflare"></a>
            <p>Set <code>THREADPACKET_SETUP_CODE</code> to any 12+ character secret (for example from a password manager), then finish at <code>/console/setup</code>.</p>
          </div>
        </article>
      </div>
      <details class="walkthrough-bar" id="walkthrough">
        <summary>Watch 29-second private-server walkthrough</summary>
        <video muted loop playsinline controls preload="none" src="/demo/threadpacket-demo.mp4" aria-label="Threadpacket walkthrough"></video>
      </details>
    </div>
  </section>

  <dl class="facts">
    <div class="fact">
      <dt>Brief and original files</dt>
      <dd>PDFs, scans, and notes arrive byte-for-byte alongside your decisions.</dd>
    </div>
    <div class="fact">
      <dt>No email, no phone</dt>
      <dd>Just a username and an access code. No email address, phone, or Google login.</dd>
    </div>
    <div class="fact">
      <dt>Short-lived, no AI</dt>
      <dd>Packets are auto-deleted after ${esc(ttl)}. Threadpacket makes no model calls.</dd>
    </div>
  </dl>
</main>${pageFooter({ active, mode: cfg.mode, signedIn: opts.signedIn })}${COPY_FOOT}<script>${STAGE_SCRIPT}</script></body></html>`;
}

export function useCasesHeaders(): Record<string, string> {
  return {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "private, no-cache",
    "referrer-policy": "same-origin",
    "x-content-type-options": "nosniff",
    "content-security-policy":
      `default-src 'none'; style-src 'unsafe-inline'; script-src '${COPY_SCRIPT_HASH}' '${STAGE_SCRIPT_HASH}'; font-src 'self'; img-src 'self' data:; media-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  };
}
