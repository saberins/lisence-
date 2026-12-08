import {chinaToday, issuedReplacement} from "./domain.mjs";
import {deviceNoticeFragment} from "./device-domain.mjs";
import {deviceNoticeCard} from "./device-cards.mjs";
import {queueDeviceExpiryNotices} from "./device-api.mjs";

const cardEndpoint = "https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=open_id";
const tenantTokenEndpoint = "https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal";
const retryDelays = [15000, 60000, 180000, 300000, 600000];
const retryWindow = 55 * 60000;

function feishuDetailUrl(record, event, origin) {
  const url = new URL(deviceNoticeFragment(event, record.id), origin);
  const openInFeishu = new URL("https://applink.feishu.cn/client/web_url/open");
  openInFeishu.searchParams.set("mode", "window");
  openInFeishu.searchParams.set("url", url.href);
  return openInFeishu.href;
}

export function createDeviceNotifier(env, fetchFeishu = fetch) {
  let tenantToken;
  let expiresAt = 0;
  async function post(url, body, token) {
    const response = await fetchFeishu(url, {
      method:"POST", headers:{"Content-Type":"application/json; charset=utf-8", ...(token ? {Authorization:`Bearer ${token}`} : {})},
      body:JSON.stringify(body), redirect:"error", signal:AbortSignal.timeout(10000)
    });
    const result = await response.json();
    if (!response.ok || result.code !== 0) {
      const code = Number(result.code);
      if ([99991663, 99991668, 99991671, 99991677].includes(code) || response.status === 401) expiresAt = 0;
      throw new Error(`Feishu HTTP ${response.status}, code ${Number.isFinite(code) ? code : "unknown"}`);
    }
    return result;
  }
  return async (delivery, record) => {
    if (!delivery.recipient_id.startsWith("feishu:ou")) throw new Error("Missing recipient Open ID");
    if (expiresAt <= Date.now()) {
      const token = await post(tenantTokenEndpoint, {app_id:env.FEISHU_APP_ID, app_secret:env.FEISHU_APP_SECRET});
      if (!token.tenant_access_token) throw new Error("Feishu tenant token missing");
      tenantToken = token.tenant_access_token;
      expiresAt = Date.now() + Math.max(0, (Number(token.expire) - 60) * 1000 || 0);
    }
    const result = await post(cardEndpoint, {
      receive_id:delivery.recipient_id.slice("feishu:".length), msg_type:"interactive", uuid:delivery.id,
      content:JSON.stringify(deviceNoticeCard(record, delivery.event, delivery.recipient_id, feishuDetailUrl(record, delivery.event, env.FEISHU_PUBLIC_ORIGIN)))
    }, tenantToken);
    if (!result.data?.message_id) throw new Error("Feishu message ID missing");
    return result.data.message_id;
  };
}

export async function runDeviceNotifications(db, scope, deliver, clock = new Date(), {notifyBackup = false} = {}) {
  const epoch = clock.getTime();
  const wallStart = Date.now();
  const currentMs = () => epoch + Date.now() - wallStart;
  await queueDeviceExpiryNotices(db, scope, chinaToday(clock));
  await db.run(`UPDATE device_deliveries AS d SET status='cancelled'
    WHERE d.scope=? AND d.event='expiry' AND d.status IN ('queued','retry','sending') AND d.next_ms<=?
      AND EXISTS (SELECT 1 FROM applications a WHERE a.id=d.application_id AND a.scope=d.scope
        AND (json_extract(a.body, '$.deletedAt') IS NOT NULL OR EXISTS (${issuedReplacement})))`, scope, epoch);
  await db.run(`UPDATE device_deliveries SET status='failed', last_error=COALESCE(last_error, 'Retry window elapsed')
    WHERE scope=? AND status IN ('retry','sending') AND next_ms<=? AND first_ms>0 AND first_ms<=?`,
    scope, epoch, epoch - retryWindow);
  const rows = await db.all(`SELECT d.*, a.body FROM device_deliveries d JOIN applications a ON a.id=d.application_id AND a.scope=d.scope
    WHERE d.scope=? AND d.status IN ('queued','retry','sending') AND d.next_ms<=?
      AND json_extract(a.body, '$.deletedAt') IS NULL
      AND (? OR d.event<>'submitted' OR d.recipient_id=json_extract(a.body, '$.data.recipientId'))
      AND (d.event<>'expiry' OR d.recipient_id=a.owner)
    ORDER BY d.next_ms, a.updated, d.id LIMIT 20`, scope, epoch, Number(notifyBackup));
  for (const row of rows) {
    const startedAt = row.first_ms || currentMs();
    const lease = currentMs() + 60000;
    const claimed = await db.run(`UPDATE device_deliveries AS d SET status='sending', attempts=attempts+1, next_ms=?, first_ms=?
      WHERE id=? AND attempts=? AND status IN ('queued','retry','sending') AND next_ms<=?
        AND (d.event<>'expiry' OR EXISTS (SELECT 1 FROM applications a WHERE a.id=d.application_id AND a.scope=d.scope
          AND json_extract(a.body, '$.deletedAt') IS NULL AND NOT EXISTS (${issuedReplacement})))`,
    lease, startedAt, row.id, row.attempts, epoch);
    if (!claimed) continue;
    let message;
    try {
      message = await deliver(row, {...JSON.parse(row.body), id:row.application_id});
    } catch (error) {
      const delay = retryDelays[row.attempts];
      await db.run(`UPDATE device_deliveries SET status=?, next_ms=?, last_error=?
        WHERE id=? AND status='sending' AND next_ms=?`, delay ? "retry" : "failed",
        delay ? currentMs() + delay : 0, String(error.message).slice(0, 300), row.id, lease);
      continue;
    }
    await db.run(`UPDATE device_deliveries SET status='sent', next_ms=0, message_id=?, last_error=NULL
      WHERE id=? AND status='sending' AND next_ms=?`, message, row.id, lease);
  }
}
