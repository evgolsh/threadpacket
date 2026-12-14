/**
 * npm run setup (scripts/deploy.mjs), run end to end in an empty folder against a stand-in for `npx wrangler` that
 * keeps its accounts, databases and namespaces in a JSON file. Runs in Node: node --test test/setup-script.node.mjs
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const ROOT = path.resolve(import.meta.dirname, "..");
const ACME = { id: "a".repeat(32), name: "Acme" };
const OTHER = { id: "b".repeat(32), name: "Other" };

const FAKE_NPX = `#!${process.execPath}
const fs = require("node:fs");
const file = process.env.FAKE_STATE;
const s = JSON.parse(fs.readFileSync(file, "utf8"));
const args = process.argv.slice(3); // after "wrangler"
const cfgFile = args.includes("-c") ? args[args.indexOf("-c") + 1] : "wrangler.jsonc";
const cfg = fs.readFileSync(cfgFile, "utf8");
const pinned = /^\\s*"account_id"\\s*:\\s*"([^"]+)"/m.exec(cfg)?.[1];
const done = (out, code = 0) => { fs.writeFileSync(file, JSON.stringify(s)); process.stdout.write(out); process.exit(code); };
const fail = (err) => { fs.writeFileSync(file, JSON.stringify(s)); process.stderr.write(err); process.exit(1); };
const is = (...words) => words.every((w, i) => args[i] === w);
s.calls.push(args.join(" "));
if (s.failOn && args.join(" ").startsWith(s.failOn)) fail("Cloudflare is not answering");
if (is("whoami")) done(JSON.stringify(s.signedIn ? { loggedIn: true, accounts: s.accounts } : { loggedIn: false }), s.signedIn ? 0 : 1);
if (is("login")) { if (s.loginWorks) s.signedIn = true; done(""); }
if (!s.signedIn) fail("Not signed in");
const account = pinned ?? process.env.CLOUDFLARE_ACCOUNT_ID ?? (s.accounts.length === 1 ? s.accounts[0].id : fail("More than one account available"));
const mine = (s.in[account] ??= { d1: [], kv: [], members: [], admins: [], deploys: 0 });
if (is("d1", "list")) done(JSON.stringify(mine.d1));
if (is("d1", "create")) { const uuid = "d1d1d1d1-0000-4000-8000-00000000000" + (mine.d1.length + 1); mine.d1.push({ uuid, name: args[2] }); done('{ "d1_databases": [{ "binding": "threadpacket", "database_id": "' + uuid + '" }] }'); }
if (is("kv", "namespace", "list")) done(JSON.stringify(mine.kv));
if (is("kv", "namespace", "create")) { const id = "cafe" + String(mine.kv.length + 1).padStart(28, "0"); mine.kv.push({ id, title: args[3] }); done('{ "kv_namespaces": [{ "binding": "FILES", "id": "' + id + '" }] }'); }
if (is("d1", "migrations", "apply")) done("Migrations applied");
if (is("deploy")) {
  if (s.noSubdomain) fail("You can either deploy your worker to one or more routes by specifying them in your wrangler.local.jsonc file, or register a workers.dev subdomain here:\\nhttps://dash.cloudflare.com/" + account + "/workers/onboarding");
  mine.deploys++;
  done("Deployed https://threadpacket.acme.workers.dev");
}
if (is("d1", "execute")) {
  const q = args[args.indexOf("--command") + 1];
  if (q.startsWith("SELECT COUNT")) done(JSON.stringify([{ results: [{ n: mine.members.length }] }]));
  const handle = /VALUES \\('([^']+)'/.exec(q)[1];
  (q.includes("admin_members") ? mine.admins : mine.members).push(handle);
  done("[]");
}
fail("unexpected: " + args.join(" "));
`;

const dirs = [];
after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

function folder(state = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "threadpacket-setup-"));
  dirs.push(dir);
  fs.copyFileSync(path.join(ROOT, "wrangler.jsonc"), path.join(dir, "wrangler.jsonc"));
  fs.mkdirSync(path.join(dir, "scripts"));
  fs.writeFileSync(path.join(dir, "scripts", "assets.mjs"), "");
  fs.mkdirSync(path.join(dir, "bin"));
  fs.writeFileSync(path.join(dir, "bin", "npx"), FAKE_NPX, { mode: 0o755 });
  const stateFile = path.join(dir, "state.json");
  const write = (s) => fs.writeFileSync(stateFile, JSON.stringify(s));
  const read = () => JSON.parse(fs.readFileSync(stateFile, "utf8"));
  write({ signedIn: true, accounts: [ACME], in: {}, calls: [], ...state });
  const { CLOUDFLARE_ACCOUNT_ID: _a, CLOUDFLARE_API_TOKEN: _t, ...clean } = process.env;
  return {
    read,
    change: (fn) => { const s = read(); fn(s); write(s); },
    config: () => { try { return fs.readFileSync(path.join(dir, "wrangler.local.jsonc"), "utf8"); } catch { return null; } },
    editConfig: (fn) => { const file = path.join(dir, "wrangler.local.jsonc"); fs.writeFileSync(file, fn(fs.readFileSync(file, "utf8"))); },
    remove: (name) => fs.rmSync(path.join(dir, name)),
    setup(...args) {
      const res = spawnSync(process.execPath, [path.join(ROOT, "scripts/deploy.mjs"), ...args], {
        cwd: dir, encoding: "utf8", input: "", env: { ...clean, PATH: `${path.join(dir, "bin")}${path.delimiter}${process.env.PATH}`, FAKE_STATE: stateFile },
      });
      return { code: res.status, out: res.stdout + res.stderr };
    },
  };
}

const changes = (s) => s.calls.filter((c) => /create|deploy|apply|execute/.test(c));

test("a new server: makes its own database and file store, pins the account, and prints one code per member", () => {
  const f = folder();
  const r = f.setup("--members=tim,tom");
  assert.equal(r.code, 0, r.out);
  const acme = f.read().in[ACME.id];
  assert.deepEqual(acme.d1.map((d) => d.name), ["threadpacket"]);
  assert.deepEqual(acme.kv.map((n) => n.title), ["threadpacket-FILES"]);
  assert.deepEqual(acme.members, ["tim", "tom"]);
  assert.deepEqual(acme.admins, ["tim"]);
  assert.match(f.config(), new RegExp(`"account_id": "${ACME.id}"`));
  assert.match(f.config(), new RegExp(`"database_id": "${acme.d1[0].uuid}"`));
  assert.match(f.config(), new RegExp(`"id": "${acme.kv[0].id}"`));
  assert.match(r.out, /https:\/\/threadpacket\.acme\.workers\.dev\/connect/);
  assert.equal(r.out.match(/tp-[\w-]{16}/g).length, 2);
});

test("a KV namespace called FILES belongs to something else: it is never used", () => {
  const f = folder({ in: { [ACME.id]: { d1: [], kv: [{ id: "f".repeat(32), title: "FILES" }], members: [], admins: [], deploys: 0 } } });
  assert.equal(f.setup("--members=tim").code, 0);
  assert.doesNotMatch(f.config(), /f{32}/);
  assert.deepEqual(f.read().in[ACME.id].kv.map((n) => n.title), ["FILES", "threadpacket-FILES"]);
});

test("running it again updates the same server and keeps its members", () => {
  const f = folder();
  f.setup("--members=tim");
  const config = f.config();
  const again = f.setup();
  assert.equal(again.code, 0, again.out);
  assert.doesNotMatch(again.out, /tp-/);
  assert.match(f.setup("--members=tom").out, /added nobody/);
  const acme = f.read().in[ACME.id];
  assert.equal(f.config(), config);
  assert.deepEqual([acme.d1.length, acme.kv.length, acme.deploys, acme.members], [1, 1, 3, ["tim"]]);
});

test("without usernames, or with a bad one or an unknown option, nothing runs", () => {
  for (const args of [[], ["--members=tim,team"], ["--members=tim,tim"], ["--members=ab"], ["--members="], ["--members=,tom"], ["--members= ,tom"], ["--members=tim,,tom"], ["--members=tim,"], ["--member=tim"]]) {
    const f = folder();
    const r = f.setup(...args);
    assert.equal(r.code, 1, args.join(" "));
    assert.deepEqual(f.read().calls, []);
    assert.equal(f.config(), null);
  }
});

test("--help changes nothing", () => {
  const f = folder();
  const r = f.setup("--help");
  assert.equal(r.code, 0);
  assert.match(r.out, /--account/);
  assert.deepEqual(f.read().calls, []);
});

test("several accounts: it lists them and stops, and --account picks one by name or id", () => {
  const f = folder({ accounts: [ACME, OTHER] });
  const r = f.setup("--members=tim");
  assert.equal(r.code, 1);
  assert.match(r.out, /Acme.*\n.*Other/);
  assert.deepEqual(changes(f.read()), []);
  assert.equal(f.setup("--members=tim", "--account=nobody").code, 1);
  assert.equal(f.setup("--members=tim", "--account=other").code, 0);
  assert.deepEqual(Object.keys(f.read().in), [OTHER.id]);
  // The choice is kept, and cannot be switched under an existing server.
  assert.equal(f.setup().code, 0);
  assert.equal(f.setup(`--account=${ACME.id}`).code, 1);
  assert.equal(f.read().in[OTHER.id].deploys, 2);
});

test("a failed lookup stops before anything is created or the saved ids change", () => {
  const f = folder();
  f.setup("--members=tim");
  const config = f.config();
  for (const failOn of ["d1 list", "kv namespace list"]) {
    f.change((s) => { s.failOn = failOn; s.calls = []; });
    assert.equal(f.setup().code, 1);
    assert.equal(f.config(), config);
    assert.deepEqual(changes(f.read()), []);
  }
});

test("when the members cannot be counted, it stops and prints no codes", () => {
  const f = folder({ failOn: "d1 execute" });
  const r = f.setup("--members=tim");
  assert.equal(r.code, 1);
  assert.doesNotMatch(r.out, /tp-/);
  f.change((s) => { delete s.failOn; });
  assert.match(f.setup("--members=tim").out, /tp-/);
  assert.equal(f.read().in[ACME.id].d1.length, 1);
});

test("a server this login cannot see, or a database its account no longer has: it stops and makes no second one", () => {
  const f = folder();
  f.setup("--members=tim");
  const config = f.config();
  f.change((s) => { s.accounts = [OTHER]; s.calls = []; });
  assert.match(f.setup().out, /has no account/);
  f.change((s) => { s.accounts = [ACME]; s.in = {}; });
  const r = f.setup("--members=tim");
  assert.equal(r.code, 1);
  assert.match(r.out, /names a database that this Cloudflare account does not have/);
  assert.deepEqual(changes(f.read()), []);
  assert.equal(f.config(), config);
});

test("several accounts and a config that names none: it finds the server by its database", () => {
  const f = folder();
  f.setup("--members=tim");
  f.editConfig((raw) => raw.replace(/\n *"account_id": "[^"]*",/, ""));
  assert.doesNotMatch(f.config(), /account_id/);
  f.change((s) => { s.accounts = [OTHER, ACME]; });
  const r = f.setup();
  assert.equal(r.code, 0, r.out);
  assert.match(f.config(), new RegExp(`"account_id": "${ACME.id}"`));
  const s = f.read();
  assert.deepEqual([s.in[ACME.id].deploys, s.in[ACME.id].members, s.in[OTHER.id]?.d1 ?? []], [2, ["tim"], []]);
});

test("a new copy of the repository, in an account with a server: takes it up when its file store is known, else stops", () => {
  const f = folder();
  f.setup("--members=tim");
  f.remove("wrangler.local.jsonc");
  const r = f.setup("--members=tom");
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /already in this account/);
  assert.deepEqual(f.read().in[ACME.id].members, ["tim"]);

  f.remove("wrangler.local.jsonc");
  f.change((s) => { s.in[ACME.id].kv[0].title = "FILES"; s.calls = []; });
  for (let i = 0; i < 2; i++) {
    const stopped = f.setup("--members=tom");
    assert.equal(stopped.code, 1);
    assert.match(stopped.out, /FILES {2}\(cafe/);
    assert.equal(f.config(), null);
  }
  assert.deepEqual(changes(f.read()), []);
});

test("a new account without a workers.dev subdomain: shows where to register one, then the same command finishes", () => {
  const f = folder({ noSubdomain: true });
  const r = f.setup("--members=tim");
  assert.equal(r.code, 1);
  assert.match(r.out, new RegExp(`no workers.dev subdomain yet.*\\n  https://dash.cloudflare.com/${ACME.id}/workers/onboarding\\n$`));
  f.change((s) => { s.noSubdomain = false; });
  assert.match(f.setup("--members=tim").out, /^  tim +tp-/m);
  assert.equal(f.read().in[ACME.id].d1.length, 1);
});

test("not signed in: says how to sign in and where to make an account, then the same command finishes", () => {
  const f = folder({ signedIn: false });
  const r = f.setup("--members=tim");
  assert.equal(r.code, 1);
  assert.match(r.out, /wrangler login --device/);
  assert.match(r.out, /https:\/\/dash\.cloudflare\.com\/sign-up/);
  assert.equal(f.config(), null);
  f.change((s) => { s.loginWorks = true; });
  assert.equal(f.setup("--members=tim").code, 0);
});
