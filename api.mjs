import {applicationErrors, chinaToday, cleanApplication, cleanTerm, decode, issuedReplacement, reviewRecipients, reviewTeamId, saveRecord, seedDemo, termErrors} from "./domain.mjs";
import {generateLicense} from "./license-generator.mjs";
import {applicationMessage, getReviewInbox, reviewMessage, reviewRecipientIds} from "./review-inbox.mjs";
import {emailReady, runReminders} from "./reminders.mjs";

export function json(value, status = 200) {
  return Response.json(value, {status, headers: {"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"}});
}
export function fail(message, status = 400, errors) {
  return json({message, errors}, status);
}
export async function objectBody(request) {
  if (Number(request.headers.get("content-length")) > 32000) return null;
  const reader = request.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder();
  let length = 0;
  let pieces = "";
  for (;;) {
    const {done, value} = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > 32000) {
      await reader.cancel();
      return null;
    }
    pieces += decoder.decode(value, {stream: true});
  }
  try {
    const data = JSON.parse(pieces + decoder.decode());
    return data && typeof data === "object" && !Array.isArray(data) ? data : null;
  } catch {
    return null;
  }
}
function equalSecret(value, secret) {
  if (!secret || secret.length < 32 || value.length !== secret.length) return false;
  let diff = 0;
  for (let i = 0; i < secret.length; i++) diff |= value.charCodeAt(i) ^ secret.charCodeAt(i);
  return diff === 0;
}
function field(value, max) {
  return typeof value === "string" ? value.trim().slice(0, max + 1) : "";
}
const withReminder = `SELECT a.*, r.status AS reminder,
    CASE WHEN a.state='issued' THEN (${issuedReplacement}) END AS superseded_by
  FROM applications a
  LEFT JOIN reminders r ON r.application_id=a.id AND r.expires=a.expires`;

async function downloadLicense(db, account, fileStore, encodedId) {
  let id;
  try { id = decodeURIComponent(encodedId); } catch { return fail("找不到授权文件", 404); }
  const row = await db.first(`SELECT * FROM applications WHERE id=? AND scope=? AND state='issued' ${account.admin ? "" : "AND owner=?"}`,
    id, account.scope, ...(account.admin ? [] : [account.id]));
  if (!row) return fail("找不到授权文件", 404);
  const {licenseFile, deletedAt} = decode(row);
  if (!licenseFile || deletedAt) return fail("找不到授权文件", 404);
  if (!fileStore) return fail("授权文件存储暂不可用", 503);
  const stored = await fileStore.get(licenseFile.key);
  if (!stored) return fail("授权文件暂不可用，请联系授权管理员", 503);
  return attachment(stored.body, licenseFile.name, licenseFile.size);
}

export function attachment(contents, name, size, contentType = "application/octet-stream") {
  const fallback = name.replace(/[^a-zA-Z0-9_.-]/g, "_");
  const encoded = encodeURIComponent(name).replace(/[!'()*]/g, character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
  return new Response(contents, {headers: {
    "Content-Type":contentType, "Content-Length":String(size),
    "Content-Disposition":`attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`,
    "Cache-Control":"private, no-store", "X-Content-Type-Options":"nosniff"
  }});
}

export async function route(request, db, account, env, fileStore = env.BUCKET) {
  const url = new URL(request.url);
  const path = url.pathname;
  const clock = new Date();
  const today = chinaToday(clock);
  const now = clock.toISOString();
  if (request.method === "POST" && path === "/api/jobs/reminders") {
    const demoAdmin = account?.demo && account?.admin && request.headers.get("x-license-action") === "1";
    const canRunProduction = env.LICENSE_PRODUCTION === "1" &&
      equalSecret(request.headers.get("Authorization") ?? "", `Bearer ${env.REMINDER_JOB_TOKEN ?? ""}`) &&
      (env.REMINDER_JOB_TOKEN?.length ?? 0) >= 32;
    if (!demoAdmin && !canRunProduction) return fail("此操作需要任务授权", 403);
    return json(await runReminders(db, demoAdmin ? account.scope : "production", env, {clock}));
  }
  if (!account) return fail("请登录后继续", 401);
  const view = url.searchParams.get("view");
  if (view === "reviewer" && !account.admin) return fail("请使用授权管理员账号", 403);
  if (request.method === "GET" && path === "/api/review-inbox") {
    const inboxView = view === "auto" && !account.admin ? "applicant" : view === "applicant" ? "applicant" : "reviewer";
    if (inboxView === "reviewer" && !account.admin) return fail("请使用授权管理员账号查看申请消息", 403);
    const origin = env.LICENSE_APP_URL || env.FEISHU_PUBLIC_ORIGIN || new URL("/", url).href;
    return json({view:inboxView, canReview:Boolean(account.admin || account.demo),
      account:{name:account.name, demo:account.demo}, messages:await getReviewInbox(db, account, origin, inboxView)});
  }
  if (view === "applicant" && account.admin) account = {...account, admin:false};
  const download = /^\/api\/applications\/([^/]+)\/license$/.exec(path);
  if (request.method === "GET" && download) return downloadLicense(db, account, fileStore, download[1]);
  if (request.method === "GET" && path === "/api/dashboard") {
    await seedDemo(db, account, today, now);
    const rows = await db.all(`${withReminder} WHERE a.scope=? ${account.admin ? "" : "AND a.owner=?"} ORDER BY a.updated DESC, a.id`,
      account.scope, ...(account.admin ? [] : [account.id]));
    const records = rows.map(row => {
      const {licenseFile, reviewMessages, applicantMessages, ...record} = decode(row);
      const recipient = record.data.recipientId || reviewTeamId;
      return {...record, supersededBy: row.superseded_by, ownedByMe: row.owner === account.id,
        ...(licenseFile && row.state === "issued" && !record.deletedAt
          ? {downloadName:licenseFile.name, downloadIsDemo:licenseFile.demo === true} : {}),
        assignedToMe: account.admin && reviewRecipientIds(account).includes(recipient)};
    });
    return json({account: {name: account.name, email: account.email, admin: account.admin, demo: account.demo},
      emailReady: emailReady(env), today, recipients: reviewRecipients(account, env), records: records.filter(record => !record.deletedAt),
      trash: records.filter(record => record.deletedAt)});
  }
  if (request.method !== "POST" || request.headers.get("x-license-action") !== "1" ||
      !["/api/applications", "/api/review"].includes(path)) return fail("接口不存在", 404);
  if (path === "/api/review" && !account.admin) return fail("仅授权管理员可处理申请", 403);
  const input = await objectBody(request);
  if (!input) return fail("请求内容无效");
  const row = input.id && typeof input.id === "string"
    ? await db.first("SELECT * FROM applications WHERE id=? AND scope=?", input.id, account.scope)
    : null;
  const previous = row ? decode(row) : null;
  if (input.id && (!previous || (!account.admin && row.owner !== account.id))) return fail("找不到该申请", 404);
  if (previous && previous.rev !== input.rev) return fail("申请已更新，请刷新后重试", 409);

  if (path === "/api/applications") {
    if (input.action === "delete" || input.action === "restore") {
      if (!previous) return fail("找不到该申请", 404);
      const deleting = input.action === "delete";
      if (deleting === Boolean(previous.deletedAt)) return json({id: previous.id, code: previous.code});
      const label = deleting ? "移入回收站" : "恢复申请记录";
      const record = {...previous, updated: now, deletedAt: deleting ? now : null,
        history: [...previous.history, {date: now, label, who: account.name}]};
      if (!(await saveRecord(db, account, record, previous))) return fail("申请已更新，请刷新后重试", 409);
      return json({id: record.id, code: record.code});
    }
    if (view === "reviewer") return fail("请从申请人视角提交或编辑申请", 403);
    if (previous?.deletedAt) return fail("请先从回收站恢复这条申请", 409);
    if (previous && (row.owner !== account.id || !["draft", "returned"].includes(row.state))) {
      return fail("当前申请不可编辑", 403);
    }
    if (input.action !== "submit" && input.action !== "draft") return fail("请选择保存或提交");
    if (!input.data || typeof input.data !== "object") return fail("缺少申请信息");
    const data = cleanApplication({...input.data, reference: previous ? previous.data.reference : input.data.reference});
    const submit = input.action === "submit";
    const recipients = reviewRecipients(account, env);
    const errors = applicationErrors(data, submit, today, recipients);
    if (data.reference && !errors.reference) {
      const original = await db.first("SELECT id FROM applications WHERE id=? AND owner=? AND scope=? AND state='issued'",
        data.reference, account.id, account.scope);
      if (!original) errors.reference = "找不到本人已签发的原申请";
    }
    if (Object.keys(errors).length) return fail("请核对标记的字段", 422, errors);
    const id = previous?.id ?? crypto.randomUUID();
    const code = previous?.code ?? `LIC-${today.slice(0,4)}-${id.replaceAll("-", "").slice(0,10).toUpperCase()}`;
    const state = submit ? "pending" : previous?.state ?? "draft";
    const label = submit ? (previous?.state === "returned" ? "补充后提交" : "提交申请") : "保存草稿";
    data.recipientName = recipients.find(recipient => recipient.id === data.recipientId)?.name ?? "";
    const legacyInstances = previous?.data.instances?.filter(instance => data.products.includes(instance.product));
    if (legacyInstances?.length) data.instances = legacyInstances;
    if (previous?.data.customer) data.customer = previous.data.customer;
    if (previous?.data.code) data.code = previous.data.code;
    const record = {id, code, state, data, updated: now, authorization: null,
      applicant: {name: data.applicantName || account.name, email: account.email},
      history: [...(previous?.history ?? []), {date: now, label, who: account.name}]};
    if (previous?.reviewMessages) record.reviewMessages = previous.reviewMessages;
    if (previous?.applicantMessages) record.applicantMessages = previous.applicantMessages;
    if (submit) {
      const resubmitted = previous?.state === "returned";
      record.reviewMessages = [...(record.reviewMessages ?? []), reviewMessage(record, resubmitted)];
      record.applicantMessages = [...(record.applicantMessages ?? []),
        applicationMessage(record, resubmitted ? "申请已重新提交" : "申请已提交", "提交时间")];
    }
    if (!(await saveRecord(db, account, record, previous))) return fail("申请已更新，请刷新后重试", 409);
    return json({id, code});
  }

  if (!previous) return fail("找不到该申请", 404);
  if (previous.deletedAt) return fail("请先从回收站恢复这条申请", 409);
  const nextStates = {return: ["pending", "returned", "退回补充"], approve: ["pending", "approved", "批准申请"],
    issue: ["approved", "issued", "登记签发"]};
  if (!Object.hasOwn(nextStates, input.action) || nextStates[input.action][0] !== row.state) {
    return fail("当前状态无法执行该操作", 409);
  }
  const [, state, label] = nextStates[input.action];
  const note = field(input.note, 300);
  if ((input.action === "return" && !note) || note.length > 300) return fail("请填写 1–300 字的退回原因");
  let authorization = previous.authorization;
  if (input.action === "approve") {
    const term = cleanTerm(input);
    const message = Object.values(termErrors(term, true, today))[0];
    if (message) return fail(message);
    authorization = term.permanent ? {start:term.start, end:null, permanent:true} : {start:term.start, end:term.end};
  }
  if (input.action === "issue") {
    const number = field(input.number, 80);
    if (!number || number.length > 80) return fail("请填写授权编号，最多 80 字");
    if (!authorization || (!authorization.permanent && authorization.end < today)) return fail("批准的授权期限已经结束", 409);
    authorization = {...authorization, number};
  }
  const record = {...previous, updated: now, state, authorization,
    history: [...previous.history, {date: now, label, who: account.name, ...(note ? {note} : {})}]};
  let generatedKey;
  if (input.action === "issue") {
    if (!fileStore) return fail("授权文件存储暂不可用", 503);
    const {name, bytes, demo} = await generateLicense(record);
    generatedKey = crypto.randomUUID();
    await fileStore.put(generatedKey, bytes);
    record.licenseFile = {key:generatedKey, name, size:bytes.byteLength, demo};
    record.applicantMessages = [...(record.applicantMessages ?? []), applicationMessage(record, "授权已签发", "签发时间")];
    record.reviewMessages = [...(record.reviewMessages ?? []), {
      ...applicationMessage(record, "授权已签发并下发", "签发时间"), recipientId:account.id
    }];
  }
  if (!(await saveRecord(db, account, record, previous))) {
    if (generatedKey) await fileStore.delete(generatedKey);
    return fail("申请已更新，请刷新后重试", 409);
  }
  return json({id: record.id, code: record.code});
}
