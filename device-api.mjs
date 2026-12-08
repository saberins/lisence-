import {attachment, fail, json, objectBody} from "./api.mjs";
import {addDays, chinaToday, decode, issuedReplacement, products, saveRecord, selectedProducts, termDays} from "./domain.mjs";
import {cleanDeviceApplication, deviceAlert, deviceAlertLabels, deviceAlertState, deviceApplicationErrors, deviceDataCode, deviceNoticeFragment, deviceStates, validUuid} from "./device-domain.mjs";
import {deviceNoticeCard} from "./device-cards.mjs";
import {generateDeviceLicense} from "./license-generator.mjs";

const demoMembers = [
  {id:"applicant", name:"陈晓"},
  {id:"reviewer", name:"周宁"},
  {id:"backup", name:"许晨"},
  {id:"recipient", name:"林然"},
  {id:"visitor", name:"赵敏"}
];
const demoAuthorizers = demoMembers.slice(1, 3);
const applicationSql = `SELECT a.*, CASE WHEN a.state='issued' THEN (${issuedReplacement}) END AS superseded_by
  FROM applications a WHERE a.scope=? AND json_extract(a.body, '$.deletedAt') IS NULL
  AND json_type(a.body, '$.data.device')='text'`;
const isFeishuMember = id => /^feishu:ou[-_][\w-]{1,100}$/.test(id);
const issuanceLeaseMs = 120000;
const submissionNotice = (at, notifyBackup) => ({
  id:crypto.randomUUID(), at, notifyBackup, ...(notifyBackup ? {backupDeliveryId:crypto.randomUUID()} : {})
});

export function queueDeviceExpiryNotices(db, scope, today) {
  return db.run(`INSERT OR IGNORE INTO device_deliveries(id, application_id, scope, event, recipient_id)
    SELECT lower(hex(randomblob(16))), a.id, a.scope, 'expiry', a.owner
    FROM applications a WHERE a.scope=? AND a.state='issued' AND a.remind_on<=?
      AND json_type(a.body, '$.data.device')='text' AND json_extract(a.body, '$.deletedAt') IS NULL
      AND NOT EXISTS (${issuedReplacement})
      AND NOT EXISTS (SELECT 1 FROM device_deliveries d
        WHERE d.application_id=a.id AND d.event='expiry' AND d.recipient_id=a.owner)`, scope, today);
}

function membersFrom(value) {
  if (!value) return [];
  const configured = JSON.parse(value);
  if (!configured || typeof configured !== "object" || Array.isArray(configured)) throw new Error("Expected a member directory object");
  return Object.entries(configured).map(([key, value]) => {
    const id = key.startsWith("feishu:") ? key : `feishu:${key}`;
    if (!isFeishuMember(id) || typeof value !== "string" || !value.trim() || value.trim().length > 100) {
      throw new Error("Expected an Open ID and name for each member");
    }
    return {id, name:value.trim()};
  });
}

export function deviceDirectories(env, demo = false) {
  return {authorizers:demo ? demoAuthorizers : membersFrom(env.LICENSE_REVIEW_RECIPIENTS),
    shareMembers:demo ? demoMembers : env.LICENSE_SHARE_MEMBERS ? membersFrom(env.LICENSE_SHARE_MEMBERS) : null};
}

export function deviceDemoAccount(account, request) {
  const url = new URL(request.url);
  const view = url.pathname === "/api/review-inbox" ? url.searchParams.get("view") : null;
  const id = request.headers.get("x-license-demo-identity") ?? url.searchParams.get("demoIdentity") ?? view;
  const person = demoMembers.find(member => member.id === id) ?? demoMembers[0];
  return {...person, scope:`${account.scope}:device`, demo:true,
    email:person.id === "recipient" ? "" : `${person.id}@example.test`};
}

function viewRecord(row, account, clock) {
  if (!row) return null;
  const {deviceFile, submittedNotice, issuedNotice, licenseFile, issuanceUntil, ...record} = decode(row);
  const ownedByMe = row.owner === account.id;
  const assignedReviewer = [record.data.recipientId, record.data.backupId].includes(account.id);
  if (!(ownedByMe || assignedReviewer || record.issuedBy === account.id)) return null;
  const issuing = row.state === "pending" && issuanceUntil > clock.getTime();
  return {...record, ownedByMe, assignedReviewer, issuing, supersededBy:row.superseded_by,
    canApprove:assignedReviewer && row.state === "pending" && !issuing,
    downloadName:ownedByMe && row.state === "issued" ? deviceFile?.name : undefined};
}

function alertSummary(record, today) {
  const {device, end, products:keys} = record.data;
  return {id:record.id, data:{device, end, products:keys}, state:deviceAlertState(record, today)};
}

async function approveDevice(db, account, record, rowFor, clock, generate) {
  const {issuanceUntil, ...original} = record;
  const id = record.id;
  const approvedAt = clock.toISOString();
  const epoch = clock.getTime();
  const elapsedStart = Date.now();
  const leaseUntil = epoch + issuanceLeaseMs;
  const latestResult = async () => {
    const current = await rowFor(id);
    if (current?.state === "issued") return json({id, state:"issued"});
    if (current?.state === "pending" && decode(current).issuanceUntil > epoch + Date.now() - elapsedStart) {
      return json({id, state:"issuing"}, 202);
    }
    return fail("申请仍为待审核，请重试。", 409);
  };
  if (!(await saveRecord(db, account, {...original, issuanceUntil:leaseUntil}, record))) return latestResult();

  // The revision obtained by claiming the row also guards publication and recovery.
  const claim = {rev:record.rev + 1};
  const {data} = record;
  const next = {...original, state:"issued", issuedBy:account.id,
    authorization:{start:data.start, time:data.time, permanent:data.permanent, end:data.end || null},
    history:[...record.history, {date:approvedAt, label:"批准并发放", who:account.name}]};
  try {
    next.deviceFile = await generate(next);
    if (!next.deviceFile?.name || !next.deviceFile.contents) throw new Error("Empty license");
    const completedAt = epoch + Date.now() - elapsedStart;
    if (completedAt >= leaseUntil) throw new Error("Issuance claim expired");
    next.updated = new Date(completedAt).toISOString();
    next.issuedNotice = {id:crypto.randomUUID(), at:next.updated};
    if (!(await saveRecord(db, account, next, claim))) return latestResult();
  } catch (error) {
    console.error("License issuance failed:", error.message);
    try {
      if (!(await saveRecord(db, account, original, claim))) return await latestResult();
    } catch (rollbackError) {
      console.error("License issuance release failed:", rollbackError.message);
      return fail("文件发放暂未完成，请稍后查看申请状态。", 503);
    }
    return fail("文件发放失败，申请仍为待审核，请重试。", 503);
  }
  return json({id, state:"issued"});
}

async function directory(db, account, shareMembers) {
  if (shareMembers) return shareMembers.filter(person => person.id !== account.id);
  return db.all("SELECT member_id AS id, name FROM device_members WHERE scope=? AND member_id<>? ORDER BY name, member_id",
    account.scope, account.id);
}

function deviceDownload(record) {
  const file = record.deviceFile;
  if (!file) return fail("找不到授权文件", 404);
  const bytes = new TextEncoder().encode(file.contents);
  return attachment(bytes, file.name, bytes.length, "text/plain; charset=utf-8");
}

async function seedDeviceDemo(db, account, today, notifyBackup) {
  const examples = [
    ["001", "座椅飞拍检测工控机", "issued", 14, ["control", "vision"], false],
    ["002", "智能装配机器人控制柜", "pending", 30, ["control"], false],
    ["003", "智能磨抛工位视觉主机", "issued", -3, ["vision"], false],
    ["004", "超级工控机 · 一号线", "issued", 120, ["magic"], true]
  ];
  if (await db.first("SELECT id FROM applications WHERE id=? AND scope=?", `${account.scope}-004`, account.scope)) return;
  for (const [suffix, device, state, expiresIn, keys, permanent] of examples) {
    const issued = state === "issued";
    const applicant = {id:"applicant", name:"陈晓", email:"applicant@example.test"};
    const id = `${account.scope}-${suffix}`;
    const code = `LIC-DEMO-${suffix}`;
    const start = addDays(today, issued ? -35 : 2);
    const end = permanent ? "" : addDays(today, expiresIn);
    const updated = addDays(today, -Number(suffix) - 1) + "T01:00:00.000Z";
    const data = {device, email:applicant.email, processorId:`DEMO-CPU-${suffix}`, serialNumber:`SN-DEMO-${suffix}`,
      uuid:`00000000-0000-4000-8000-000000000${suffix}`, recipientId:"reviewer", recipientName:"周宁", backupId:"backup", backupName:"许晨",
      products:keys, start, time:"09:00", end, days:String(termDays(start, end) ?? ""), permanent,
      reference:"", notes:"用于现场设备联调与生产部署。", type:"new"};
    const record = {id, code, state, data, dataCode:await deviceDataCode(data), applicant, updated,
      history:[{date:updated, label:"提交申请", who:applicant.name}]};
    if (!issued) record.submittedNotice = submissionNotice(updated, notifyBackup);
    if (issued) {
      record.deviceFile = generateDeviceLicense(record);
      record.issuedBy = "reviewer";
      record.authorization = {start, end:end || null, time:data.time, permanent};
      record.history.push({date:updated, label:"批准并发放", who:"周宁"});
    }
    await saveRecord(db, {...account, id:applicant.id}, record);
  }
}

export async function deviceRoute(request, db, account, env, {clock = new Date(), generate = generateDeviceLicense} = {}) {
  if (!account) {
    const login = env.LICENSE_AUTH_PROVIDER === "feishu"
      ? {message:"请使用飞书账号登录", signIn:"feishu"}
      : {message:"请登录 ChatGPT 后体验授权工作台", signIn:"chatgpt"};
    return json(login, 401);
  }
  const url = new URL(request.url);
  const path = url.pathname;
  const today = chinaToday(clock);
  const now = clock.toISOString();
  const {authorizers, shareMembers} = deviceDirectories(env, account.demo);
  const companyScope = account.demo ? account.id === "reviewer" : authorizers.some(person => person.id === account.id) &&
    (env.LICENSE_PRIMARY_REVIEWERS ?? "").split(",").map(id => id.trim()).some(id => id === account.id || `feishu:${id}` === account.id);
  const notifyBackup = env.LICENSE_NOTIFY_BACKUP_REVIEW === "1";
  const visible = row => viewRecord(row, account, clock);
  const rowFor = id => db.first(`${applicationSql} AND a.id=?`, account.scope, id);
  const denied = () => fail("当前账号无权查看该申请，或记录不存在。", 403);

  if (request.method === "GET" && path === "/api/dashboard") {
    if (account.demo) await seedDeviceDemo(db, account, today, notifyBackup);
    else await db.run(`INSERT INTO device_members(scope,member_id,name) VALUES(?,?,?)
      ON CONFLICT(scope,member_id) DO UPDATE SET name=excluded.name WHERE name<>excluded.name`, account.scope, account.id, account.name);
    const [rows, alertRows] = await Promise.all([
      db.all(`${applicationSql}
      AND (a.owner=? OR json_extract(a.body, '$.data.recipientId')=?
        OR json_extract(a.body, '$.data.backupId')=? OR json_extract(a.body, '$.issuedBy')=?)
      ORDER BY a.updated DESC, a.id`, account.scope, account.id, account.id, account.id, account.id),
      db.all(`${applicationSql} AND (a.owner=? OR ?) AND a.state='issued' AND a.remind_on<=?
        ORDER BY a.expires, a.id`, account.scope, account.id, Number(companyScope), today)
    ]);
    const alerts = alertRows.map(row => ({
      ...alertSummary({...decode(row), supersededBy:row.superseded_by}, today),
      ownedByMe:row.owner === account.id
    })).filter(alert => alert.state === "due" || alert.state === "expired");
    return json({account:{id:account.id, name:account.name, email:account.email, demo:account.demo, companyScope},
      ...(account.demo ? {identities:demoMembers} : {}), today, authorizers, records:rows.map(visible).filter(Boolean), alerts});
  }
  if (request.method === "GET" && ["/api/notices", "/api/review-inbox"].includes(path)) {
    if (account.demo) {
      await seedDeviceDemo(db, account, today, notifyBackup);
      await queueDeviceExpiryNotices(db, account.scope, today);
    }
    const rows = await db.all(`SELECT a.id, a.state, a.updated, a.body, d.id AS delivery_id, d.event, d.status,
      CASE WHEN d.event='expiry' THEN (${issuedReplacement}) END AS superseded_by,
      CASE d.event WHEN 'submitted' THEN json_extract(a.body, '$.submittedNotice.at')
        WHEN 'issued' THEN json_extract(a.body, '$.issuedNotice.at')
        WHEN 'expiry' THEN strftime('%Y-%m-%dT%H:%M:%fZ', a.remind_on, '-8 hours') END AS notice_at
      FROM device_deliveries d JOIN applications a ON a.id=d.application_id AND a.scope=d.scope
      WHERE d.scope=? AND d.recipient_id=? AND d.status<>'cancelled' AND json_extract(a.body, '$.deletedAt') IS NULL
        AND (? OR d.status='sent' OR d.event<>'submitted' OR d.recipient_id=json_extract(a.body, '$.data.recipientId'))
        AND (d.event<>'expiry' OR d.recipient_id=a.owner)
      ORDER BY notice_at DESC, d.id LIMIT 60`, account.scope, account.id, Number(notifyBackup));
    if (path === "/api/review-inbox") {
      const appUrl = new URL("/", env.FEISHU_PUBLIC_ORIGIN || url.origin);
      if (account.demo) appUrl.searchParams.set("demoIdentity", account.id);
      const messages = rows.map(row => {
        const record = decode(row);
        const state = row.event === "expiry" ? deviceAlertState({...record, supersededBy:row.superseded_by}, today)
          : row.state === "pending" && record.issuanceUntil > clock.getTime() ? "issuing" : row.state;
        const detailUrl = new URL(deviceNoticeFragment(row.event, row.id), appUrl).href;
        return {id:row.delivery_id, state, stateLabel:state === "issuing" ? "正在发放" : deviceAlertLabels[state] ?? deviceStates[state],
          card:deviceNoticeCard(record, row.event, account.id, detailUrl)};
      });
      return json({device:true, view:account.demo ? account.id : "auto", canReview:account.demo, notifyBackup,
        account:{name:account.name, demo:account.demo}, messages});
    }
    return json(rows.map(row => {
      const {data, applicant, code} = JSON.parse(row.body);
      return {id:row.id, deliveryId:row.delivery_id, event:row.event, status:row.status,
        backupNotice:row.event === "submitted" && data.backupId === account.id,
        at:row.notice_at ?? row.updated, end:data.end,
        device:data.device, products:selectedProducts(data).map(key => products[key]), applicant:applicant.name, code};
    }));
  }
  const shared = /^\/api\/shares\/([^/]+)(\/license)?$/.exec(path);
  if (request.method === "GET" && shared) {
    const share = await db.first(`SELECT application_id, expires_ms FROM device_shares
      WHERE id=? AND scope=? AND recipient_id=? AND expires_ms>?`, shared[1], account.scope, account.id, clock.getTime());
    if (!share || (shareMembers && !shareMembers.some(person => person.id === account.id))) {
      return fail("当前账号无权访问此分享，或链接已过期。", 403);
    }
    const row = await rowFor(share.application_id);
    if (row?.state !== "issued") return fail("授权文件已不可用", 404);
    const record = decode(row);
    if (shared[2]) return deviceDownload(record);
    return json({filename:record.deviceFile?.name, expiresAt:new Date(share.expires_ms).toISOString()});
  }

  const item = /^\/api\/applications\/([^/]+)(?:\/(license|approve|share|alert))?$/.exec(path);
  let itemId;
  try { if (item) itemId = decodeURIComponent(item[1]); } catch { return denied(); }
  if (request.method === "GET" && item) {
    const row = await rowFor(itemId);
    const record = visible(row);
    if (!record) return denied();
    if (item[2] === "alert") {
      if (!record.ownedByMe) return denied();
      const alert = alertSummary(record, today);
      if (!alert.state) return fail("当前授权没有到期预警。", 404);
      return json({...alert, code:record.code});
    }
    if (item[2] === "license") return record.downloadName ? deviceDownload(decode(row)) : denied();
    if (item[2] === "share" && record.downloadName) return json(await directory(db, account, shareMembers));
    if (!item[2]) return json(record);
    return denied();
  }
  if (request.method !== "POST" || request.headers.get("x-license-action") !== "1") return fail("接口不存在", 404);
  const input = await objectBody(request);
  if (!input) return fail("请求内容无效");
  if (path === "/api/applications") {
    if (!validUuid(input.id) || !input.data || typeof input.data !== "object") return fail("缺少有效申请信息");
    const previous = await rowFor(input.id);
    if (previous) return previous.owner === account.id ? json({id:previous.id}) : fail("请重新打开申请表", 409);
    const data = cleanDeviceApplication(input.data, account);
    const errors = deviceApplicationErrors(data, authorizers);
    if (data.reference) {
      const original = visible(await rowFor(data.reference));
      if (!original?.ownedByMe || !deviceAlert(original, today)) errors.reference = "原授权当前无法重新申请";
    }
    if (Object.keys(errors).length) return fail("请核对标记的字段", 422, errors);
    data.recipientName = authorizers.find(person => person.id === data.recipientId).name;
    data.backupName = authorizers.find(person => person.id === data.backupId).name;
    data.days = data.permanent ? "" : String(termDays(data.start, data.end));
    const id = input.id;
    const record = {id, data, code:`LIC-${today.slice(0, 4)}-${id.replaceAll("-", "").slice(0, 12).toUpperCase()}`,
      dataCode:await deviceDataCode(data), state:"pending", updated:now, applicant:{name:account.name, email:data.email},
      history:[{date:now, label:"提交申请", who:account.name}], submittedNotice:submissionNotice(now, notifyBackup)};
    if (!(await saveRecord(db, account, record)) && (await rowFor(id))?.owner !== account.id) return fail("保存冲突，请重新打开申请表", 409);
    return json({id});
  }
  if (!item) return fail("接口不存在", 404);
  const row = await rowFor(itemId);
  const summary = visible(row);
  if (!summary) return denied();
  const record = decode(row);
  if (item[2] === "share") {
    if (!summary.downloadName) return denied();
    const recipient = (await directory(db, account, shareMembers)).find(person => person.id === input.recipientId);
    if (!recipient) return fail("请选择有权使用应用的同事", 422);
    const existing = await db.first(`SELECT id, expires_ms FROM device_shares
      WHERE scope=? AND application_id=? AND recipient_id=? AND expires_ms>? ORDER BY expires_ms DESC LIMIT 1`,
      account.scope, record.id, recipient.id, clock.getTime());
    const value = existing ?? {
      id:crypto.randomUUID(), expires_ms:clock.getTime() + (Number(env.LICENSE_SHARE_DAYS) || 7) * 86400000
    };
    if (!existing) await db.run("INSERT INTO device_shares(id,scope,application_id,recipient_id,expires_ms) VALUES(?,?,?,?,?)",
      value.id, account.scope, record.id, recipient.id, value.expires_ms);
    return json({fragment:`#/authorization/share/${value.id}`, expiresAt:new Date(value.expires_ms).toISOString()});
  }
  if (item[2] !== "approve") return fail("接口不存在", 404);
  if (!summary.assignedReviewer) return fail("当前账号无权批准该申请。", 403);
  if (row.state === "issued") return json({id:record.id, state:"issued"});
  if (summary.issuing) return json({id:record.id, state:"issuing"}, 202);
  if (!summary.canApprove) return fail("当前申请无法批准。", 409);
  return approveDevice(db, account, record, rowFor, clock, generate);
}
