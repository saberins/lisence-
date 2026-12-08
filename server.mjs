import {createServer} from "node:http";
import {DatabaseSync} from "node:sqlite";
import {createHash, scryptSync, timingSafeEqual} from "node:crypto";
import {mkdirSync, readFileSync} from "node:fs";
import {mkdir, readFile, rm, writeFile} from "node:fs/promises";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {Readable} from "node:stream";
import {createFeishuAuth, feishuScope} from "./feishu-auth.mjs";
import {deviceDirectories} from "./device-api.mjs";
import {createDeviceNotifier, runDeviceNotifications} from "./device-notifications.mjs";
import {assetFiles, demoAccount, isDemoReviewer, serve} from "./runtime.mjs";
import {runReminders} from "./reminders.mjs";

const env = process.env;
const production = env.LICENSE_PRODUCTION === "1";
const port = Number(env.LICENSE_PORT || 5086);
const fromHere = path => fileURLToPath(new URL(path, import.meta.url));
const feishu = production && env.LICENSE_AUTH_PROVIDER === "feishu" ? createFeishuAuth(env) : null;
const notifier = feishu ? createDeviceNotifier(env) : null;
if (feishu) {
  const {authorizers} = deviceDirectories(env);
  if (new Set(authorizers.map(person => person.id)).size < 2) throw new Error("Configure at least two Feishu authorizers.");
  if (env.LICENSE_SHARE_DAYS && (!Number.isInteger(Number(env.LICENSE_SHARE_DAYS)) ||
      Number(env.LICENSE_SHARE_DAYS) < 1 || Number(env.LICENSE_SHARE_DAYS) > 365)) throw new Error("Set the share duration to 1–365 days.");
}
const basic = production && !feishu;
const accounts = basic ? JSON.parse(readFileSync(env.LICENSE_ACCOUNTS_FILE, "utf8").replace(/^\uFEFF/, "")) : {};
if (basic) {
  const users = Object.entries(accounts);
  if (!users.length || !users.some(([, user]) => user.admin === true) ||
      users.some(([address,user]) => address !== address.toLowerCase() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address) ||
        !/^[\da-f]{32}:[\da-f]{128}$/.test(user.passwordHash))) {
    throw new Error("Provide at least one valid administrator and a password hash for each account.");
  }
}
mkdirSync(fromHere("data/"), {recursive:true});
const store = new DatabaseSync(env.LICENSE_DB || fromHere(production ? "data/company.db" : "data/demo.db"));
store.exec("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;");
store.exec(readFileSync(fromHere("drizzle/0000_license.sql"), "utf8"));
store.exec(readFileSync(fromHere("drizzle/0001_device.sql"), "utf8"));
const noticeMigrations = ["0002_device_backup.sql", "0003_device_notice_policy.sql"]
  .map(file => readFileSync(fromHere(`drizzle/${file}`), "utf8")).join("\n");
store.exec(`BEGIN IMMEDIATE;\n${noticeMigrations}\nCOMMIT;`);
const db = {
  all: (sql, ...params) => store.prepare(sql).all(...params),
  first: (sql, ...params) => store.prepare(sql).get(...params),
  run: (sql, ...params) => Number(store.prepare(sql).run(...params).changes)
};
const filesDirectory = env.LICENSE_FILES_DIR || fromHere(production ? "data/company-license-files/" : "data/demo-license-files/");
const memoryFiles = new Map();
const licenseFiles = env.LICENSE_DB === ":memory:" ? {
  put: (key, bytes) => memoryFiles.set(key, {body:bytes}),
  get: key => memoryFiles.get(key),
  delete: key => memoryFiles.delete(key)
} : {
  async put(key, bytes) {
    await mkdir(filesDirectory, {recursive:true});
    await writeFile(join(filesDirectory, key), new Uint8Array(bytes), {flag:"wx"});
  },
  async get(key) {
    try { return {body:await readFile(join(filesDirectory, key))}; }
    catch (error) {
      if (error.code !== "ENOENT") throw error;
      return null;
    }
  },
  delete: key => rm(join(filesDirectory, key), {force:true})
};
const fallbackHash = "00000000000000000000000000000000:" + "0".repeat(128);
const credentialCache = new Map();
function who(request) {
  if (!production) return demoAccount("local", isDemoReviewer(request));
  const header = request.headers.get("authorization") ?? "";
  if (!header.startsWith("Basic ") || header.length > 1500) return null;
  const key = createHash("sha256").update(header).digest("hex");
  const existing = credentialCache.get(key);
  if (existing?.expires > Date.now()) return existing.account;
  const raw = Buffer.from(header.slice(6), "base64").toString("utf8");
  const separator = raw.indexOf(":");
  if (separator <= 0) return null;
  const email = raw.slice(0,separator).toLowerCase();
  const user = Object.hasOwn(accounts, email) ? accounts[email] : null;
  const [salt, hash] = (user?.passwordHash ?? fallbackHash).split(":");
  const matches = timingSafeEqual(scryptSync(raw.slice(separator+1), salt, 64), Buffer.from(hash, "hex"));
  if (!matches || !user) return null;
  const account = {id:email, email, name: user.name || email, demo:false, scope:"production", admin:user.admin === true};
  if (credentialCache.size > 1000) credentialCache.clear();
  credentialCache.set(key, {account, expires: Date.now() + 600000});
  return account;
}
let scanInProgress = false;
async function scan() {
  if (scanInProgress) return;
  scanInProgress = true;
  try {
    if (feishu) await runDeviceNotifications(db, feishuScope(env), notifier, new Date(),
      {notifyBackup:env.LICENSE_NOTIFY_BACKUP_REVIEW === "1"});
    else if (production) await runReminders(db, "production", env);
  } catch (error) {
    console.error("License background scan failed:", error.message);
  } finally {
    scanInProgress = false;
  }
}
const server = createServer(async (incoming, outgoing) => {
  try {
    const url = new URL(`http://localhost:${port}${incoming.url}`);
    const hasBody = !["GET", "HEAD"].includes(incoming.method);
    const request = new Request(url, {method: incoming.method, headers: incoming.headers,
      ...(hasBody ? {body: Readable.toWeb(incoming), duplex: "half"} : {})});
    let response = await feishu?.handle(request);
    if (!response) {
      const account = feishu ? feishu.account(request) : who(request);
      if (basic && !account && url.pathname !== "/api/jobs/reminders") {
        response = new Response("Authentication required", {status:401, headers:{
          "WWW-Authenticate": 'Basic realm="License Center", charset="UTF-8"', "Cache-Control":"no-store"
        }});
      } else {
        response = await serve(request, db, account, env, path => readFile(fromHere(assetFiles[path])), licenseFiles);
      }
    }
    const headers = Object.fromEntries(response.headers);
    const cookies = response.headers.getSetCookie();
    if (cookies.length) headers["set-cookie"] = cookies;
    outgoing.writeHead(response.status, headers);
    outgoing.end(Buffer.from(await response.arrayBuffer()));
    if (feishu && request.method === "POST" && url.pathname.startsWith("/api/applications") && response.ok) void scan();
  } catch (error) {
    console.error("License server request failed:", error.message);
    if (!outgoing.headersSent) outgoing.writeHead(500);
    outgoing.end();
  }
});
server.listen(port, "127.0.0.1", () => {
  console.log(`License Center ready at http://127.0.0.1:${port}/ (${production ? "company" : "demo"})`);
  void scan();
});
const timer = setInterval(scan, 60000);
timer.unref();
