import {createHash, createHmac, randomBytes, timingSafeEqual} from "node:crypto";
import {objectBody} from "./api.mjs";

const authorizer = "https://accounts.feishu.cn/open-apis/authen/v1/authorize";
const tokenEndpoint = "https://accounts.feishu.cn/oauth/v3/token";
const profileEndpoint = "https://open.feishu.cn/open-apis/authen/v1/user_info";
const stateCookie = "__Host-license-feishu-state";
const clientCookie = "__Host-license-feishu-client-state";
const sessionCookie = "__Host-license-feishu-session";
const openIdPattern = /^ou[-_][a-zA-Z0-9_-]{1,100}$/;
export const feishuScope = env => `feishu:${env.FEISHU_TENANT_KEY}:${env.FEISHU_APP_ID}`;

function cookie(name, value, seconds) {
  return `${name}=${value}; Path=/; Max-Age=${seconds}; Secure; HttpOnly; SameSite=Lax`;
}
function cookieValue(request, name) {
  const prefix = name + "=";
  return request.headers.get("cookie")?.split(";").map(value => value.trim())
    .find(value => value.startsWith(prefix))?.slice(prefix.length);
}
function sameBytes(first, second) {
  return first.length === second.length && timingSafeEqual(first, second);
}
function localReturnPath(value) {
  const destination = value ?? "";
  if (/^\/review-inbox(?:\?view=(?:applicant|reviewer|backup))?$/.test(destination)) return destination;
  if (/^\/?(?:\?view=(?:applicant|reviewer))?(?:#\/authorization\/[a-zA-Z0-9%_/-]{1,220})?$/.test(destination)) {
    return destination.startsWith("/") ? destination : "/" + destination;
  }
  return "/";
}
function errorResponse(message, status, resetCookie) {
  return new Response(message, {status, headers: {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    ...(resetCookie ? {"Set-Cookie": cookie(resetCookie, "", 0)} : {})
  }});
}

export function createFeishuAuth(env, fetchFeishu = fetch) {
  const adminIds = new Set((env.FEISHU_ADMIN_OPEN_IDS ?? "").split(",").map(value => value.trim()).filter(Boolean));
  const origin = new URL(env.FEISHU_PUBLIC_ORIGIN ?? "http://invalid.local");
  const emailDomain = (env.LICENSE_EMAIL_DOMAIN ?? "").trim().toLowerCase();
  if (origin.protocol !== "https:" || origin.username || origin.password || origin.pathname !== "/" ||
      origin.search || origin.hash || !/^cli_[a-zA-Z0-9]+$/.test(env.FEISHU_APP_ID ?? "") ||
      !env.FEISHU_APP_SECRET || !env.FEISHU_TENANT_KEY || (emailDomain && !/^[a-z\d.-]+\.[a-z\d]+$/.test(emailDomain)) ||
      (env.LICENSE_SESSION_SECRET?.length ?? 0) < 32 ||
      [...adminIds].some(id => !openIdPattern.test(id))) {
    throw new Error("Configure the Feishu public HTTPS origin, app, tenant and session secret.");
  }
  const redirectUri = new URL("/auth/feishu/callback", origin).href;

  function sign(value) {
    return createHmac("sha256", env.LICENSE_SESSION_SECRET).update(value).digest("base64url");
  }
  function seal(value, purpose, seconds) {
    const payload = Buffer.from(JSON.stringify({...value, purpose, exp: Date.now() + seconds * 1000})).toString("base64url");
    return `${payload}.${sign(payload)}`;
  }
  function unseal(token, purpose) {
    if (!token || token.length > 4096) return null;
    const parts = token.split(".");
    if (parts.length !== 2 || !sameBytes(Buffer.from(parts[1]), Buffer.from(sign(parts[0])))) return null;
    try {
      const value = JSON.parse(Buffer.from(parts[0], "base64url").toString());
      return value.purpose === purpose && value.exp > Date.now() ? value : null;
    } catch {
      return null;
    }
  }
  function account(request) {
    const value = unseal(cookieValue(request, sessionCookie), "session");
    if (!value || value.tenant !== env.FEISHU_TENANT_KEY || value.app !== env.FEISHU_APP_ID) return null;
    return {
      id: `feishu:${value.openId}`, name: value.name, email: value.email, scope: feishuScope(env),
      admin: adminIds.has(value.openId), demo: false
    };
  }
  function start(url) {
    const state = randomBytes(24).toString("base64url");
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const location = new URL(authorizer);
    location.search = new URLSearchParams({
      client_id: env.FEISHU_APP_ID, redirect_uri: redirectUri, response_type: "code",
      state, code_challenge: challenge, code_challenge_method: "S256"
    });
    const scopes = env.FEISHU_AUTH_SCOPES?.trim();
    if (scopes) location.searchParams.set("scope", scopes);
    const transaction = seal({state, verifier, returnTo: localReturnPath(url.searchParams.get("return"))}, "state", 600);
    return new Response(null, {status: 303, headers: {
      Location: location.href, "Set-Cookie": cookie(stateCookie, transaction, 600), "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer"
    }});
  }
  function clientStart() {
    const state = randomBytes(24).toString("base64url");
    const transaction = seal({state}, "client-state", 300);
    return Response.json({state, appId:env.FEISHU_APP_ID, scopes:(env.FEISHU_AUTH_SCOPES ?? "").split(/\s+/).filter(Boolean)}, {headers:{
      "Set-Cookie":cookie(clientCookie, transaction, 300), "Cache-Control":"no-store"
    }});
  }
  async function callback(request, input, client = false) {
    const key = client ? clientCookie : stateCookie;
    const transaction = unseal(cookieValue(request, key), client ? "client-state" : "state");
    const {code, state} = input;
    if (!transaction || transaction.state !== state || typeof code !== "string" || !code || code.length > 3000) {
      return errorResponse("飞书授权未完成或已过期，请返回应用入口重试。", 400, key);
    }
    try {
      const tokenResponse = await fetchFeishu(tokenEndpoint, {
        method: "POST", headers: {"Content-Type":"application/x-www-form-urlencoded"},
        body: new URLSearchParams({
          grant_type: "authorization_code", client_id: env.FEISHU_APP_ID, client_secret: env.FEISHU_APP_SECRET,
          code, ...(client ? {} : {redirect_uri:redirectUri, code_verifier:transaction.verifier})
        }),
        redirect: "error", signal: AbortSignal.timeout(10000)
      });
      const token = await tokenResponse.json();
      if (!tokenResponse.ok || token.code !== 0 || typeof token.access_token !== "string") {
        return errorResponse("飞书授权码交换失败，请返回应用入口重试。", 502, key);
      }
      const profileResponse = await fetchFeishu(profileEndpoint, {
        headers: {Authorization: `Bearer ${token.access_token}`},
        redirect: "error", signal: AbortSignal.timeout(10000)
      });
      const profile = await profileResponse.json();
      if (!profileResponse.ok || profile.code !== 0 || !profile.data) {
        return errorResponse("无法读取飞书账号信息，请返回应用入口重试。", 502, key);
      }
      const {open_id, tenant_key, enterprise_email, email, name} = profile.data;
      const companyEmail = [enterprise_email, email].filter(value => typeof value === "string")
        .map(value => value.trim().toLowerCase()).find(value => value.length <= 254 &&
          /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) && (!emailDomain || value.split("@")[1] === emailDomain));
      if (tenant_key !== env.FEISHU_TENANT_KEY || !openIdPattern.test(open_id ?? "")) {
        return errorResponse("请使用已获授权的公司飞书账号。", 403, key);
      }
      const displayName = typeof name === "string" && name.trim() ? name.trim().slice(0, 80) : companyEmail || "飞书成员";
      const session = seal({openId:open_id, tenant:tenant_key, app:env.FEISHU_APP_ID, email:companyEmail || "", name:displayName}, "session", 4 * 3600);
      const headers = new Headers({"Cache-Control":"no-store", "Referrer-Policy":"no-referrer"});
      if (!client) headers.set("Location", localReturnPath(transaction.returnTo));
      headers.append("Set-Cookie", cookie(key, "", 0));
      headers.append("Set-Cookie", cookie(sessionCookie, session, 4 * 3600));
      return new Response(null, {status:client ? 204 : 303, headers});
    } catch {
      return errorResponse("飞书登录服务暂时无法连接，请返回应用入口重试。", 502, key);
    }
  }
  return {
    account,
    async handle(request) {
      const url = new URL(request.url);
      if (url.pathname === "/auth/feishu/client") {
        if (request.method === "GET") return clientStart();
        if (request.method === "POST" && request.headers.get("x-license-action") === "1") {
          return callback(request, await objectBody(request) ?? {}, true);
        }
      }
      if (request.method !== "GET") return null;
      if (url.pathname === "/auth/feishu/start") return start(url);
      if (url.pathname === "/auth/feishu/callback") return callback(request, Object.fromEntries(url.searchParams));
      return null;
    }
  };
}
