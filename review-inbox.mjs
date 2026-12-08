import {applicationFragment, products, reviewTeamId, selectedProducts} from "./domain.mjs";
import reviewCardTemplate from "./cards/authorization-review.json" with {type:"json"};

const reviewDateFormat = new Intl.DateTimeFormat("zh-CN", {
  timeZone:"Asia/Shanghai", dateStyle:"medium", timeStyle:"short", hourCycle:"h23"
});

export function reviewRecipientIds(account) {
  return [reviewTeamId, account.id, account.email ?? ""];
}

export function reviewMessage(record, resubmitted) {
  return {...applicationMessage(record, resubmitted ? "授权申请补充后提交" : "收到新的授权申请", "申请时间"),
    recipientId:record.data.recipientId};
}

export function applicationMessage(record, title, timeLabel) {
  return {
    id:`${record.id}:${record.history.length}`,
    occurredAt:record.updated, title, timeLabel,
    applicant:record.applicant.name,
    project:record.data.project,
    products:selectedProducts(record.data).map(key => products[key]).join("、"),
    code:record.code
  };
}

export async function getReviewInbox(db, account, appUrl, view) {
  const reviewerView = view === "reviewer";
  const messagePath = reviewerView ? "$.reviewMessages" : "$.applicantMessages";
  const recipientFilter = reviewerView ? "json_extract(entry.value, '$.recipientId') IN (?,?,?)" : "a.owner=?";
  const rows = await db.all(`SELECT a.id AS application_id, entry.value AS notice
    FROM applications a JOIN json_each(a.body, ?) entry
    WHERE a.scope=? AND json_extract(a.body, '$.deletedAt') IS NULL
      AND ${recipientFilter}
    ORDER BY COALESCE(json_extract(entry.value, '$.occurredAt'), json_extract(entry.value, '$.submittedAt')) DESC,
      a.id, CAST(entry.key AS INTEGER) DESC LIMIT 50`, messagePath, account.scope,
    ...(reviewerView ? reviewRecipientIds(account) : [account.id]));
  const center = new URL(appUrl);
  center.searchParams.set("view", view);
  const urlWith = fragment => new URL(fragment, center).href;
  return rows.map(row => {
    const notice = JSON.parse(row.notice);
    const values = {...notice, timeLabel:notice.timeLabel ?? "申请时间",
      time:reviewDateFormat.format(new Date(notice.occurredAt ?? notice.submittedAt)),
      detailUrl:urlWith(applicationFragment(row.application_id)),
      recordsUrl:urlWith("#/authorization/records"), remindersUrl:urlWith("#/authorization/reminders")};
    const card = JSON.parse(JSON.stringify(reviewCardTemplate), (_key, value) =>
      typeof value === "string" ? value.replace(/\$\{(\w+)\}/g, (_match, name) => values[name]) : value);
    return {id:notice.id, card};
  });
}
