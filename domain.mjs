export const products = { control: "超控平台", vision: "总控平台", magic: "Magic AI" };
export const reviewTeamId = "authorization-team";
export const states = { draft: "草稿", pending: "待审核", returned: "退回补充", approved: "已批准", issued: "已签发" };
export const kinds = { new: "首次申请", reapply: "重新申请", renew: "续期", change: "变更" };
export const issuedReplacement = `SELECT replacement.id FROM applications replacement
  WHERE replacement.scope=a.scope AND replacement.owner=a.owner AND replacement.state='issued'
    AND json_extract(replacement.body, '$.data.type') IN ('reapply','renew')
    AND json_extract(replacement.body, '$.data.reference')=a.id
  ORDER BY replacement.updated DESC, replacement.id LIMIT 1`;
const projectNames = {
  seat: "座椅正反面飞拍检测",
  ironing: "熨烫机器人",
  grinding: "智能磨抛机器人",
  assembly: "智能装配机器人",
  industrial: "超级工控机"
};
const dateFormat = new Intl.DateTimeFormat("sv-SE", {timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit"});

export function selectedProducts(data) {
  const keys = data.products ?? data.instances?.map(row => row.product) ?? [];
  return [...new Set(keys)].filter(key => Object.hasOwn(products, key));
}

export function reviewRecipients(account, env) {
  const team = {id:reviewTeamId, name:account.demo ? "演示授权管理员" : "授权管理组"};
  if (account.demo) return [team];
  let configured = {};
  try { configured = JSON.parse(env.LICENSE_REVIEW_RECIPIENTS ?? "{}"); } catch {}
  const people = Object.entries(configured ?? {}).filter(([id, name]) =>
    (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(id) || /^feishu:ou[-_][a-zA-Z0-9_-]+$/.test(id)) &&
    typeof name === "string" && name.trim() && name.length <= 100);
  return [team, ...people.map(([id, name]) => ({id, name:name.trim()}))];
}

export function applicationFragment(id) {
  return `#/authorization/records/${encodeURIComponent(id)}`;
}

function iso(date) {
  return date.toISOString().slice(0, 10);
}
export function chinaToday(date = new Date()) {
  return dateFormat.format(date);
}
export function validDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && iso(date) === value;
}
export function monthBefore(value) {
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 2, 1));
  const last = new Date(Date.UTC(year, month - 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(day, last));
  return iso(date);
}
export function addDays(value, days) {
  const date = new Date(value);
  date.setUTCDate(date.getUTCDate() + days);
  return iso(date);
}
export function daysUntil(value, today) {
  return Math.round((Date.parse(value) - Date.parse(today)) / 86400000);
}
export function termDays(start, end) {
  return validDate(start) && validDate(end) && end >= start ? daysUntil(end, start) + 1 : null;
}
function positiveDays(value) {
  return /^[0-9]+$/.test(value) && Number.isSafeInteger(Number(value)) && Number(value) > 0;
}
export function endForDays(start, count) {
  const max = termDays(start, "9999-12-31");
  return max !== null && positiveDays(count) && Number(count) <= max ? addDays(start, Number(count) - 1) : "";
}
export function cleanTerm(input) {
  const permanent = input.permanent === true;
  return {start: text(input.start), end: permanent ? "" : text(input.end), permanent,
    days: permanent || input.days == null ? "" : text(String(input.days))};
}
export function termErrors(term, required, today) {
  const errors = {};
  if ((required || term.start) && !validDate(term.start)) errors.start = "请选择有效的生效日";
  if (term.permanent) return errors;
  if (term.days && !positiveDays(term.days)) errors.days = "请输入大于 0 的整数天数";
  if (term.days && !errors.days && validDate(term.start)) {
    const calculated = endForDays(term.start, term.days);
    if (!calculated) errors.days = "天数超过可选日期范围";
    else if (validDate(term.end) && calculated !== term.end) errors.days = "生效天数须与生效日、到期日一致";
  }
  if ((required || term.end) && !validDate(term.end)) errors.end = "请选择有效的到期日";
  if (validDate(term.end) && validDate(term.start) && term.end < term.start) errors.end = "到期日须等于或晚于生效日";
  if (required && validDate(term.end) && term.end < today) errors.end = "到期日不能早于今天";
  return errors;
}
export function authorizationDates(record) {
  const approval = record.history?.findLast(entry => entry.label === "批准申请");
  const date = new Date(approval?.date);
  const approvedOn = Number.isFinite(date.getTime()) ? chinaToday(date) : null;
  const authorization = record.state === "issued" ? record.authorization : null;
  const expiresOn = validDate(authorization?.end) ? authorization.end : null;
  const totalDays = termDays(authorization?.start, expiresOn);
  return {approvedOn, expiresOn, totalDays};
}
const text = value => typeof value === "string" ? value.trim() : "";
export function cleanApplication(input) {
  const reference = text(input.reference);
  return {
    type: reference ? "reapply" : "new", reference, project: text(input.project),
    applicantName: text(input.applicantName), recipientId: text(input.recipientId),
    purpose: text(input.purpose),
    ...cleanTerm(input), notes: text(input.notes),
    products: Array.isArray(input.products) ? [...new Set(input.products.map(text))] : []
  };
}
export function applicationErrors(data, submit, today, recipients) {
  const errors = {};
  const check = (key, value, max, label, required = false) => {
    if (required && !value) errors[key] = `请填写${label}`;
    else if (value.length > max) errors[key] = `${label}最多 ${max} 个字符`;
  };
  check("reference", data.reference, 80, "原申请编号");
  check("project", data.project.trim(), 100, "项目名称", submit);
  check("applicantName", data.applicantName.trim(), 60, "申请人姓名", submit);
  if ((submit || data.recipientId) && !recipients.some(recipient => recipient.id === data.recipientId)) {
    errors.recipientId = "请选择有效的申请接收人";
  }
  check("notes", data.notes, 300, "申请说明", submit);
  if (submit && !["调试", "生产", "演示"].includes(data.purpose)) errors.purpose = "请选择部署用途";
  Object.assign(errors, termErrors(data, submit, today));
  if (submit && !data.products.length) errors.products = "请至少勾选一个产品";
  if (data.products.some(key => !Object.hasOwn(products, key))) errors.products = "请选择有效的产品";
  return errors;
}

export function bindDatabase(db) {
  return {
    async all(sql, ...args) {
      const {results} = await db.prepare(sql).bind(...args).all();
      return results;
    },
    async first(sql, ...args) {
      return db.prepare(sql).bind(...args).first();
    },
    async run(sql, ...args) {
      const result = await db.prepare(sql).bind(...args).run();
      return Number(result.meta.changes);
    }
  };
}

export function decode(row) {
  return {...JSON.parse(row.body), id: row.id, state: row.state, rev: row.rev,
    updated: row.updated, reminder: row.reminder ?? null};
}
export async function saveRecord(db, account, record, previous) {
  const {id, state, updated, rev, reminder, ...body} = record;
  const expires = body.authorization?.permanent ? null : body.authorization?.end ?? null;
  const remindOn = expires ? monthBefore(expires) : null;
  if (!previous) {
    return db.run("INSERT OR IGNORE INTO applications(id,scope,owner,state,expires,remind_on,updated,body) VALUES(?,?,?,?,?,?,?,?)",
      id, account.scope, account.id, state, expires, remindOn, updated, JSON.stringify(body));
  }
  return db.run("UPDATE applications SET state=?, expires=?, remind_on=?, updated=?, body=?, rev=rev+1 WHERE id=? AND scope=? AND rev=?",
    state, expires, remindOn, updated, JSON.stringify(body), id, account.scope, previous.rev);
}
function demoId(scope, suffix) {
  return `${scope.slice(5)}:LIC-DEMO-${suffix}`;
}
const demoProjects = [
  {suffix: "001", project: projectNames.seat, state: "issued", selected: ["control", "vision"], days: 18, updatedOffset: -10},
  {suffix: "002", project: projectNames.assembly, legacy: "仪表盘装配控制", state: "pending", selected: ["control"], days: 90, updatedOffset: -2},
  {suffix: "003", project: projectNames.grinding, legacy: "电芯外观质量检测", state: "issued", selected: ["vision"], days: 27, updatedOffset: -21},
  {suffix: "004", project: projectNames.ironing, legacy: "包装工位信号联动", state: "draft", selected: ["control"], days: 90, updatedOffset: -1},
  {suffix: "005", project: projectNames.industrial, legacy: "车门内饰装配验证", state: "issued", selected: ["control", "vision"], days: 112, updatedOffset: -33}
];
const renamedProjects = demoProjects.filter(project => project.legacy);
const seededIssuedProjects = demoProjects.filter(project => project.state === "issued");
const demoReviewer = "示例授权管理员";

async function addApprovalsToOlderSamples(db, account) {
  const ids = seededIssuedProjects.map(({suffix}) => demoId(account.scope, suffix));
  const rows = await db.all(`
    SELECT * FROM applications WHERE scope=? AND id IN (${ids.map(() => "?").join(",")}) AND state='issued'
      AND json_extract(body, '$.history[1].label')='登记签发'
      AND json_extract(body, '$.history[1].who')=?
  `, account.scope, ...ids, demoReviewer);
  for (const row of rows) {
    const sample = decode(row);
    if (sample.history.some(entry => entry.label === "批准申请")) continue;
    const history = [...sample.history];
    history.splice(1, 0, {date: history[1].date, label: "批准申请", who: demoReviewer});
    await saveRecord(db, account, {...sample, history}, sample);
  }
}

export async function seedDemo(db, account, today, now) {
  if (!account.demo) return;
  if (await db.first("SELECT id FROM applications WHERE scope=? LIMIT 1", account.scope)) {
    const values = renamedProjects.map(() => "(?,?,?)").join(",");
    const names = renamedProjects.flatMap(({suffix, legacy, project}) => [demoId(account.scope, suffix), legacy, project]);
    await db.run(`
      WITH names(id, old_title, new_title) AS (VALUES ${values})
      UPDATE applications SET body=json_set(applications.body, '$.data.project', names.new_title), rev=applications.rev+1
      FROM names
      WHERE applications.scope=? AND applications.id=names.id
        AND json_extract(applications.body, '$.data.project')=names.old_title
    `, ...names, account.scope);
    await addApprovalsToOlderSamples(db, account);
    return;
  }
  for (const {suffix, project, state, selected, days, updatedOffset} of demoProjects) {
    const updated = addDays(today, updatedOffset) + "T01:30:00.000Z";
    const id = demoId(account.scope, suffix);
    const code = `LIC-EX-${suffix}`;
    const start = addDays(today, -35);
    const end = addDays(today, days);
    const authorization = state === "issued" ? {start, end, number: `EX-${suffix}`} : null;
    const applicant = {name: "演示申请人", email: account.email};
    await saveRecord(db, account, {
      id, code, state, updated, authorization, applicant,
      data: {type: "new", project, code: `PRJ-${suffix}`, applicantName: applicant.name, recipientId: reviewTeamId,
        recipientName: demoReviewer, reference: "",
        purpose: "生产", start, end, notes: "用于生产部署与现场验证。",
        instances: selected.map(product => ({product, location: "一号线 · 工位 01", version: "2.4.0",
          identifier: `DEMO-${product.toUpperCase()}-${suffix}`, environment: "现场主机", detail: ""}))},
      history: state === "issued"
        ? [{date: addDays(today, -40) + "T01:30:00.000Z", label: "提交申请", who: applicant.name},
           {date: updated, label: "批准申请", who: demoReviewer},
           {date: updated, label: "登记签发", who: demoReviewer}]
        : [{date: updated, label: state === "draft" ? "保存草稿" : "提交申请", who: applicant.name}]
    });
    if (authorization && monthBefore(end) <= today) {
      await db.run("INSERT OR IGNORE INTO reminders(application_id,expires,status,updated) VALUES(?,?,?,?)",
        id, end, suffix === "001" ? "simulated" : "queued", now);
    }
  }
}
