import {route} from "./api.mjs";
import {deviceDemoAccount, deviceRoute} from "./device-api.mjs";

export const assetTypes = {
  "/": "text/html; charset=utf-8",
  "/style.css": "text/css; charset=utf-8",
  "/app.mjs": "text/javascript; charset=utf-8",
  "/device.html": "text/html; charset=utf-8",
  "/device-app.mjs": "text/javascript; charset=utf-8",
  "/device-domain.mjs": "text/javascript; charset=utf-8",
  "/domain.mjs": "text/javascript; charset=utf-8",
  "/review-inbox": "text/html; charset=utf-8",
  "/review-inbox.css": "text/css; charset=utf-8",
  "/review-inbox.mjs": "text/javascript; charset=utf-8"
};
export const assetFiles = {
  "/":"public/index.html", "/style.css":"public/style.css", "/app.mjs":"public/app.mjs", "/domain.mjs":"domain.mjs",
  "/device.html":"public/device.html", "/device-app.mjs":"public/device-app.mjs", "/device-domain.mjs":"device-domain.mjs",
  "/review-inbox":"public/review-inbox.html", "/review-inbox.css":"public/review-inbox.css", "/review-inbox.mjs":"public/review-inbox.mjs"
};
export function demoAccount(id, admin) {
  return {id, scope: `demo:${id}`, demo: true, admin,
    name: admin ? "演示管理员" : "演示申请人", email: "applicant@example.invalid"};
}
export function isDemoReviewer(request) {
  const view = new URL(request.url).searchParams.get("view");
  if (view === "applicant" || view === "reviewer") return view === "reviewer";
  return request.headers.get("x-license-demo-role") === "admin";
}
export async function serve(request, db, account, env, readAsset, fileStore = env.BUCKET) {
  const path = new URL(request.url).pathname;
  const useDeviceWorkflow = env.LICENSE_PRODUCTION !== "1" || env.LICENSE_AUTH_PROVIDER === "feishu";
  if (request.method === "GET" && Object.hasOwn(assetTypes, path)) {
    const asset = useDeviceWorkflow && path === "/" ? "/device.html" : path;
    const scriptSources = asset === "/device.html" && env.LICENSE_AUTH_PROVIDER === "feishu"
      ? "'self' https://lf-scm-cn.feishucdn.com/lark/op/h5-js-sdk-1.5.44.js" : "'self'";
    return new Response(await readAsset(asset), {headers: {
      "Content-Type": assetTypes[path], "Cache-Control": "no-cache",
      "Content-Security-Policy": `default-src 'none'; script-src ${scriptSources}; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'self'`,
      "X-Content-Type-Options": "nosniff", "Referrer-Policy": "same-origin"
    }});
  }
  if (path.startsWith("/api/")) {
    try {
      if (useDeviceWorkflow && path !== "/api/jobs/reminders") {
        const active = account?.demo ? deviceDemoAccount(account, request) : account;
        return await deviceRoute(request, db, active, env);
      }
      return await route(request, db, account, env, fileStore);
    } catch (error) {
      console.error("License API failed:", error.message);
      return Response.json({message: "系统暂时无法处理，请稍后再试。"}, {status: 500});
    }
  }
  return new Response("页面不存在", {status: 404, headers: {"Content-Type": "text/plain; charset=utf-8"}});
}
