#!/usr/bin/env node
/**
 * One-command Cloudflare setup & deploy for Threadpacket:
 *   1. Checks the Cloudflare login (`wrangler whoami` -> `wrangler login` if needed) and picks the account.
 *      With --temporary there is no login: Cloudflare makes a temporary account, which you claim afterwards
 *   2. Writes local deployment config to gitignored `wrangler.local.jsonc` (copied from `wrangler.jsonc`), ensuring
 *      the D1 database (`threadpacket`) and the file store (KV namespace `threadpacket-FILES`, or R2 bucket
 *      `BLOBS`) exist
 *   3. Creates the tables (`migrations/*`, through `wrangler d1 migrations apply`)
 *   4. Deploys the Worker and prints the live `/connect` URL
 *   5. Seeds the `--members` if `members` is empty, and makes the first one an admin of the console (`/console`)
 */
import crypto from "node:crypto";
import fs from "node:fs";
import readline from "node:readline/promises";
import { spawnSync } from "node:child_process";
import { parseArgs } from "node:util";

const CFG_PATH = "wrangler.local.jsonc";
const CFG_ARGS = ["-c", CFG_PATH];
const TEMPORARY_CFG_PATH = "wrangler.temporary.jsonc";
const DB_NAME = "threadpacket";
const KV_TITLE = "threadpacket-FILES";
const DB_ID = /("database_id"\s*:\s*")([^"]*)(")/;
const KV_ID = /("binding"\s*:\s*"FILES"\s*,\s*"id"\s*:\s*")([^"]*)(")/;
const ACCOUNT_ID = /^\s*"account_id"\s*:\s*"([^"]+)"/m;

const HELP = `Sets up a private Threadpacket server on Cloudflare, or updates the one this folder already set up.

  npm run setup -- --members=tim,tom

  --members=<you>,<teammate>  Usernames to create on a new server, yours first. The first one is the admin.
  --account=<name or id>      The Cloudflare account to use, when your login has more than one.
  --temporary                 No Cloudflare login: deploys to a temporary account and prints a link to claim it.
                              Cloudflare deletes the server if nobody claims it within 60 minutes.
  --help                      Shows this, and changes nothing.`;

const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);

function stop(message) {
  console.error(`\n${message}`);
  process.exit(1);
}

async function ask(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = (await rl.question(question)).trim();
  rl.close();
  return answer;
}

function readOptions() {
  try {
    const { values } = parseArgs({
      options: {
        members: { type: "string" },
        account: { type: "string" },
        temporary: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    });
    return values;
  } catch (e) {
    return stop(`${e.message}\n\n${HELP}`);
  }
}

const options = readOptions();
if (options.help) {
  console.log(HELP);
  process.exit(0);
}
if (process.platform === "win32") stop("On Windows, run setup inside WSL, or use the Deploy to Cloudflare button in the README.");
if (options.temporary && options.account) stop("--temporary makes a new Cloudflare account, so it cannot be used with --account.");

/** The account every wrangler command runs in, once it is known. */
let accountId = null;
/** The link that turns a temporary account into the user's own, and how long it still works. */
let claim = null;

/** Runs wrangler without showing its output. */
function wrangler(args, env = {}) {
  const res = spawnSync("npx", ["wrangler", ...args, ...(options.temporary ? ["--temporary"] : [])], {
    encoding: "utf8",
    stdio: ["inherit", "pipe", "pipe"],
    maxBuffer: 32 * 1024 * 1024,
    env: { ...process.env, ...(accountId ? { CLOUDFLARE_ACCOUNT_ID: accountId } : {}), ...env },
  });
  const url = /Claim URL:\s*(https:\/\/\S+)/.exec(res.stderr ?? "")?.[1];
  if (url) claim = { url, within: /Claim within:\s*(.+)/.exec(res.stderr)?.[1]?.trim() ?? "60 minutes" };
  return { ok: res.status === 0, stdout: res.stdout ?? "", stderr: res.stderr || (res.error?.message ?? "") };
}

/** The output of a wrangler call; if it failed, prints what wrangler said and stops. */
function checked(label, res) {
  if (!res.ok) stop(`${label} failed:\n${res.stdout}${res.stderr}\nWhen that is fixed, run the same command again.`);
  return res.stdout;
}

const step = (label, args) => checked(label, wrangler(args));

function stepJson(label, args) {
  const out = step(label, args);
  try {
    return JSON.parse(out);
  } catch {
    return stop(`${label} failed: wrangler's answer could not be read.\n${out}`);
  }
}

const readConfig = () => (fs.existsSync(CFG_PATH) ? fs.readFileSync(CFG_PATH, "utf8") : fs.readFileSync("wrangler.jsonc", "utf8"));
/** An id from the config, or null while it is empty or the all-zero placeholder. */
const idIn = (raw, re) => {
  const id = re.exec(raw)?.[2] ?? "";
  return /^[0-]*$/.test(id) ? null : id;
};

function parseMembers(list) {
  const handles = list.split(",").map((h) => h.trim().toLowerCase());
  if (handles.includes("")) return { error: "A username is empty. Give your own first, then any teammates, for example tim,tom." };
  const bad = handles.filter((h) => !/^[a-z0-9][a-z0-9._-]{2,62}$/.test(h) || ["team", "all"].includes(h));
  if (bad.length) return { error: `Not a username: ${bad.join(", ")}. Use 3 to 63 of a-z, 0-9, dot, underscore and hyphen, and not team or all.` };
  if (new Set(handles).size !== handles.length) return { error: "A username is in the list twice." };
  return { handles };
}

/** The usernames for a new server. An existing one keeps its members, so there it may be left out. */
async function initialMembers() {
  if (options.members !== undefined) {
    const { handles, error } = parseMembers(options.members);
    return error ? stop(error) : handles;
  }
  if (idIn(readConfig(), DB_ID)) return [];
  if (!interactive) stop(`Say who the server is for, your own username first:\n  npm run setup -- --members=tim,tom`);
  for (;;) {
    const { handles, error } = parseMembers(await ask("Your username, then any teammates (for example tim,tom): "));
    if (handles) return handles;
    console.log(error);
  }
}

const whoami = () => {
  const res = wrangler(["whoami", "--json"]);
  try {
    const who = JSON.parse(res.stdout);
    return res.ok && who.loggedIn ? who : null;
  } catch {
    return null;
  }
};

async function acceptTemporaryTerms() {
  console.log(
    "This makes a temporary Cloudflare account for your server. Continuing means you accept Cloudflare's\n" +
      "Terms of Service (https://www.cloudflare.com/terms/) and Privacy Policy (https://www.cloudflare.com/privacypolicy/).",
  );
  if (interactive && (await ask('Type "yes" to continue: ')).toLowerCase() !== "yes") stop("Nothing was created.");
}

/** Makes the temporary account. Cloudflare can refuse the first calls for a few seconds. */
async function openTemporaryAccount() {
  console.log("Making the temporary account...");
  for (let tries = 8; ; tries--) {
    const res = wrangler(["d1", "list", "--json"]);
    if (res.ok) return;
    if (tries === 1) stop(`Cloudflare did not make a temporary account:\n${res.stderr}\nTry again in a few minutes, or run npx wrangler login and then setup without --temporary.`);
    await new Promise((done) => setTimeout(done, 3000));
  }
}

const accountList = (accounts) => accounts.map((a) => `  ${a.name}  (${a.id})`).join("\n");

/** The Cloudflare account to use: the one in the config, the one asked for, the only one, or the one chosen. */
async function chooseAccount(accounts, raw) {
  const pinned = ACCOUNT_ID.exec(raw)?.[1];
  const wanted = options.account ?? pinned ?? process.env.CLOUDFLARE_ACCOUNT_ID;
  if (wanted) {
    const found = accounts.find((a) => a.id === wanted || a.name.toLowerCase() === wanted.toLowerCase());
    if (pinned && found && found.id !== pinned) stop(`This folder's server is in another account (${pinned}, in ${CFG_PATH}). Clone the repository again for a second server.`);
    if (found) return found;
    // An API token may work in an account it cannot list.
    if (!accounts.length && /^[0-9a-f]{32}$/.test(wanted)) return { id: wanted, name: wanted };
    stop(`This Cloudflare login has no account ${wanted}. It has:\n${accountList(accounts)}\nTo use another login, run npx wrangler login.`);
  }
  if (accounts.length < 2) return accounts[0] ?? null;
  const databaseId = idIn(raw, DB_ID);
  if (databaseId) {
    for (const a of accounts) {
      const res = wrangler(["d1", "list", "--json"], { CLOUDFLARE_ACCOUNT_ID: a.id });
      if (res.ok && res.stdout.includes(databaseId)) return a;
    }
  }
  if (!interactive) {
    stop(`Your Cloudflare login has more than one account:\n${accountList(accounts)}\nRun setup again with the one to use, for example --account=${accounts[0].id}`);
  }
  console.log("Your Cloudflare login has more than one account:");
  accounts.forEach((a, i) => console.log(`  ${i + 1}. ${a.name}`));
  for (;;) {
    const picked = accounts[Number(await ask(`Which one should the server run in? (1-${accounts.length}): `)) - 1];
    if (picked) return picked;
  }
}

/** Signs in if needed, and settles which account everything below runs in. */
async function connectCloudflare() {
  if (options.temporary) {
    const signedIn = spawnSync("npx", ["wrangler", "whoami", "--json"], { encoding: "utf8", stdio: ["inherit", "pipe", "pipe"] }).status === 0;
    if (signedIn) stop("You are already signed in to Cloudflare, so you do not need --temporary. Run setup without it.");
    await acceptTemporaryTerms();
    await openTemporaryAccount();
    return;
  }
  let who = whoami();
  if (!who) {
    console.log("Signing in to Cloudflare...");
    spawnSync("npx", ["wrangler", "login"], { stdio: "inherit" });
    who = whoami();
    if (!who) {
      stop(
        "Not signed in to Cloudflare. Either sign in with npx wrangler login (or npx wrangler login --device, when the\n" +
          "browser is on another computer) and run setup again, or add --temporary to set up now and sign in later.",
      );
    }
  }
  const account = await chooseAccount(who.accounts ?? [], readConfig());
  if (!account) return;
  accountId = account.id;
  console.log(`Account:   ${account.name}`);
}

const notInThisAccount = (what) =>
  options.temporary
    ? `This folder already set up a server, and its ${what} is not in this temporary account. If you claimed that server, run npx wrangler login and then npm run setup. If it expired, delete ${CFG_PATH} and run this again.`
    : `${CFG_PATH} names a ${what} that this Cloudflare account does not have. Sign in to the account that has it with npx wrangler login. To set up a new server instead, delete ${CFG_PATH} first.`;

function ensureD1AndStore() {
  let raw = readConfig();
  const dbMatch = DB_ID.exec(raw);
  if (!dbMatch) stop(`${CFG_PATH} has no database_id. Delete the file and run setup again.`);

  // Look first and create afterwards, so a stop here leaves the account and the config as they were.
  const databases = stepJson("Listing your databases", ["d1", "list", "--json"]).map((d) => ({ id: d.uuid ?? d.database_id, name: d.name }));
  const configuredDb = idIn(raw, DB_ID);
  if (configuredDb && !databases.some((d) => d.id === configuredDb)) stop(notInThisAccount("database"));
  const foundDb = configuredDb ? null : databases.find((d) => d.name === DB_NAME);

  const usesKv = KV_ID.test(raw);
  const configuredKv = idIn(raw, KV_ID);
  let foundKv = null;
  if (usesKv) {
    const spaces = stepJson("Listing your KV namespaces", ["kv", "namespace", "list"]);
    if (configuredKv && !spaces.some((n) => n.id === configuredKv)) stop(notInThisAccount("KV namespace"));
    if (!configuredKv) foundKv = spaces.find((n) => n.title === KV_TITLE);
    if (foundDb && !foundKv) {
      stop(
        `This account already has a Threadpacket database, so its files are in a KV namespace too, but none is called ${KV_TITLE}.\n` +
          `To keep using that server, copy wrangler.jsonc to ${CFG_PATH}, put the two ids in it, and run setup again.\n` +
          `  database_id   ${foundDb.id}\n` +
          `  FILES id      one of these:\n${spaces.map((n) => `    ${n.title}  (${n.id})`).join("\n") || "    (this account has none)"}`,
      );
    }
  }

  const save = () => fs.writeFileSync(CFG_PATH, raw);
  if (accountId && !ACCOUNT_ID.test(raw)) raw = raw.replace(/"name"\s*:\s*"[^"]*"\s*,/, (name) => `${name}\n  "account_id": "${accountId}",`);
  save();

  if (!configuredDb) {
    const id = foundDb?.id ?? /database_id"?\s*[:=]\s*"([0-9a-f-]+)"/i.exec(step("Creating the database", ["d1", "create", DB_NAME]))?.[1];
    if (!id) stop(`The database was created, but its id could not be read. Put it in ${CFG_PATH} (npx wrangler d1 list shows it) and run setup again.`);
    raw = raw.replace(DB_ID, `$1${id}$3`);
    save();
    console.log(`Database:  ${DB_NAME}${foundDb ? ", already in this account: updating that server" : ""}`);
  }
  if (usesKv && !configuredKv) {
    const id = foundKv?.id ?? /"id"\s*:\s*"([0-9a-f]+)"/i.exec(step("Creating the file store", ["kv", "namespace", "create", KV_TITLE]))?.[1];
    if (!id) stop(`The file store was created, but its id could not be read. Put it in ${CFG_PATH} (npx wrangler kv namespace list shows it) and run setup again.`);
    raw = raw.replace(KV_ID, `$1${id}$3`);
    save();
    console.log(`Files:     KV namespace ${KV_TITLE}`);
  }

  const bucket = /"bucket_name"\s*:\s*"([^"]+)"/.exec(raw)?.[1];
  if (bucket && !step("Listing your buckets", ["r2", "bucket", "list"]).includes(bucket)) {
    step("Creating the bucket", ["r2", "bucket", "create", bucket]);
    console.log(`Files:     R2 bucket ${bucket}`);
  }
}

/** Deploys the Worker. An unclaimed temporary account takes no scheduled jobs, so there the hourly cleanup is left out. */
function deployWorker() {
  if (options.temporary) fs.writeFileSync(TEMPORARY_CFG_PATH, readConfig().replace(/"crons"\s*:\s*\[[^\]]*\]/, ""));
  const res = wrangler(["deploy", "-c", options.temporary ? TEMPORARY_CFG_PATH : CFG_PATH]);
  fs.rmSync(TEMPORARY_CFG_PATH, { force: true });
  const registerPage = /https:\/\/dash\.cloudflare\.com\/\w+\/workers\/onboarding/.exec(res.stdout + res.stderr)?.[0];
  if (!res.ok && registerPage) stop(`This Cloudflare account has no workers.dev subdomain yet. Register one on this page, then run the same command again:\n  ${registerPage}`);
  return checked("Deploying the Worker", res);
}

const sql = (label, command) => stepJson(label, ["d1", "execute", "DB", "--remote", ...CFG_ARGS, "--json", "--command", command]);

/** Adds the members to a server that has none. Returns their access codes, or null when it already has members. */
function seedMembersIfEmpty(handles) {
  const count = sql("Checking the members", "SELECT COUNT(*) AS n FROM members;")?.[0]?.results?.[0]?.n;
  if (typeof count !== "number") stop("Checking the members failed: the database gave no count. Run the same command again.");
  if (count > 0) return null;
  const seeded = [];
  for (const handle of handles) {
    const code = `tp-${crypto.randomBytes(12).toString("base64url")}`;
    const salt = crypto.createHash("sha256").update(crypto.randomBytes(16)).digest("hex");
    const hash = crypto.pbkdf2Sync(code, salt, 100_000, 32, "sha256").toString("hex");
    const lookup = crypto.createHash("sha256").update(code).digest("hex").slice(0, 4);
    const now = new Date().toISOString();
    sql(
      `Adding member ${handle}`,
      `INSERT OR IGNORE INTO members (handle, code_salt, code_hash, code_lookup, created_at) VALUES ('${handle}', '${salt}', '${hash}', '${lookup}', '${now}');`,
    );
    seeded.push({ handle, code });
  }
  if (seeded.length) sql(`Making ${seeded[0].handle} an admin`, `INSERT OR IGNORE INTO admin_members (handle) VALUES ('${seeded[0].handle}');`);
  return seeded;
}

const handles = await initialMembers();
await connectCloudflare();
ensureD1AndStore();

const migrated = step("Preparing the database", ["d1", "migrations", "apply", "DB", "--remote", ...CFG_ARGS]);
console.log(migrated.includes("No migrations to apply") ? "Schema:    up to date" : "Schema:    ready");

const assets = spawnSync(process.execPath, ["scripts/assets.mjs"], { encoding: "utf8" });
if (assets.status !== 0) stop(`Building the static files failed:\n${assets.stdout ?? ""}${assets.stderr ?? ""}`);

console.log("Deploying...");
const deployOut = deployWorker();
const publicUrl = /https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev/i.exec(deployOut)?.[0] ?? "https://threadpacket.<your-subdomain>.workers.dev";

const seeded = seedMembersIfEmpty(handles);

console.log(`\nThreadpacket is live at ${publicUrl}`);
console.log(`  Server address for assistants:  ${publicUrl}/mcp`);
console.log(`  Setup for each assistant:       ${publicUrl}/connect`);
console.log(`  Console:                        ${publicUrl}/console`);
console.log(`  Local config (gitignored):      ${CFG_PATH}`);
if (seeded?.length) {
  console.log("\nSign-in details, shown once. Save them in a password manager:");
  for (const m of seeded) console.log(`  ${m.handle.padEnd(16)} ${m.code}`);
  console.log(`\n${seeded[0].handle} is the console's admin. Add members or reset a code in the console, or with npm run member:add -- <username>.`);
} else if (seeded) {
  console.log("\nThis server has no members yet. Add yourself with: npm run setup -- --members=<you>");
} else if (handles.length) {
  console.log("\nThis server already has members, so --members added nobody. Add people in the console, or with npm run member:add -- <username>.");
}
if (claim) {
  console.log(`\nKeep this server: claim it within ${claim.within}, or Cloudflare deletes it. Open this link, then sign in or sign up (free):`);
  console.log(`  ${claim.url}`);
  console.log("Anyone with the link can take the server, so do not share it.");
  console.log("After you claim it, run these two in this folder. They turn on the hourly cleanup and let you update the server:");
  console.log("  npx wrangler login");
  console.log("  npm run setup");
}
console.log("");
