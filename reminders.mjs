import {applicationFragment, chinaToday, decode, issuedReplacement, products, selectedProducts} from "./domain.mjs";

const currentAuthorization = `NOT EXISTS (${issuedReplacement})`;
const currentReminder = `EXISTS (SELECT 1 FROM applications a WHERE a.id=reminders.application_id AND ${currentAuthorization})`;

export function emailReady(env) {
  return Boolean(env.RESEND_API_KEY && env.REMINDER_FROM);
}
export async function sendEmail(env, record, fetchEmail = fetch) {
  const names = selectedProducts(record.data).map(key => products[key]).join("、");
  const {end, number} = record.authorization;
  const subject = `【License 到期提醒】${record.data.project} · ${end}`;
  let detailsUrl;
  if (env.LICENSE_APP_URL) {
    const url = new URL(env.LICENSE_APP_URL);
    url.hash = applicationFragment(record.id);
    detailsUrl = url.href;
  }
  const text = [
    `${record.applicant.name}，您好：`, "",
    `您申请的 ${names} License 将于 ${end} 到期。`,
    `项目：${record.data.project}`, `申请编号：${record.code}`, `授权编号：${number}`, "",
    "如需继续使用，请打开申请详情并点击「重新申请」。",
    ...(detailsUrl ? [detailsUrl] : [])
  ].join("\n");
  const response = await fetchEmail("https://api.resend.com/emails", {
    method: "POST",
    headers: {Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json",
      "Idempotency-Key": `license-reminder/${record.id}/${end}`},
    body: JSON.stringify({from: env.REMINDER_FROM, to: [record.applicant.email], subject, text}),
    signal: AbortSignal.timeout(12000)
  });
  if (!response.ok) throw new Error(`Email provider returned ${response.status}`);
  const {id} = await response.json();
  if (!id) throw new Error("Email provider did not return a message ID");
  return id;
}

export async function runReminders(db, scope, env, {clock = new Date(), deliver = sendEmail} = {}) {
  const demo = scope.startsWith("demo:");
  const now = clock.toISOString();
  const epoch = clock.getTime();
  const today = chinaToday(clock);
  const result = {queued: 0, sent: 0, simulated: 0, failed: 0};
  const due = await db.all(`
    SELECT a.* FROM applications a
    LEFT JOIN reminders r ON a.id=r.application_id AND a.expires=r.expires
    WHERE a.scope=? AND a.state='issued' AND a.remind_on<=? AND a.expires>=?
      AND ${currentAuthorization}
      AND (r.status IS NULL OR (r.status IN ('queued','retry','sending') AND r.next_attempt<=?))
    ORDER BY a.remind_on LIMIT 50
  `, scope, today, today, epoch);
  for (const row of due) {
    const record = decode(row);
    const end = row.expires;
    result.queued += await db.run(
      "INSERT OR IGNORE INTO reminders(application_id,expires,status,updated) VALUES(?,?,'queued',?)", row.id, end, now);
    if (demo) {
      result.simulated += await db.run(
        `UPDATE reminders SET status='simulated', updated=? WHERE application_id=? AND expires=? AND status='queued' AND ${currentReminder}`,
        now, row.id, end);
      continue;
    }
    if (!emailReady(env)) continue;
    result.failed += await db.run(`
      UPDATE reminders SET status='failed', updated=? WHERE application_id=? AND expires=?
        AND status IN ('queued','retry','sending') AND next_attempt<=?
        AND first_attempt>0 AND (first_attempt<? OR attempts>=8)
    `, now, row.id, end, epoch, epoch - 23 * 3600000);
    const claimed = await db.run(`
      UPDATE reminders SET status='sending', attempts=attempts+1, updated=?, next_attempt=?,
        first_attempt=CASE WHEN first_attempt=0 THEN ? ELSE first_attempt END
      WHERE application_id=? AND expires=? AND status IN ('queued','retry','sending') AND next_attempt<=?
        AND ${currentReminder}
    `, now, epoch + 300000, epoch, row.id, end, epoch);
    if (!claimed) continue;
    let delivery;
    try {
      delivery = await deliver(env, record);
    } catch (error) {
      console.error("License email submission failed:", error.message);
      await db.run("UPDATE reminders SET status='retry', updated=?, next_attempt=? WHERE application_id=? AND expires=? AND status='sending' AND next_attempt=?",
        now, epoch + 15 * 60000, row.id, end, epoch + 300000);
      continue;
    }
    result.sent += await db.run(
      "UPDATE reminders SET status='sent', updated=?, delivery_id=? WHERE application_id=? AND expires=? AND status='sending' AND next_attempt=?",
      now, delivery, row.id, end, epoch + 300000);
  }
  return result;
}
