import {applicationErrors, applicationFragment, authorizationDates, addDays, chinaToday, daysUntil, endForDays, kinds, monthBefore, products, selectedProducts, states, termDays, validDate} from "/domain.mjs";

const paths = {
  mark: "M12 22s7-3 7-9V5l-7-3-7 3v8c0 6 7 9 7 9Z M9 12l2 2 4-4",
  home: "M3 10l9-7 9 7v10H3z M9 20v-6h6v6",
  file: "M6 3h8l4 4v14H6z M14 3v5h4 M9 12h6 M9 16h6",
  bell: "M18 8a6 6 0 0 0-12 0c0 7-2 8-2 8h16s-2-1-2-8 M10 20a2 2 0 0 0 4 0",
  plus: "M12 5v14 M5 12h14",
  chevron: "m9 6 6 6-6 6",
  back: "m15 18-6-6 6-6",
  arrow: "M4 12h15 M13 6l6 6-6 6",
  clock: "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Z M12 6v6l4 2",
  check: "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Z M7.5 12l3 3 6-6",
  info: "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Z M12 11v5 M12 8h.01",
  mail: "M3 5h18v14H3z M3 7l9 6 9-6",
  trash: "M4 7h16 M9 7V4h6v3 M6 7l1 13h10l1-13 M10 11v5 M14 11v5"
};
const icon = key => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[key]}"/></svg>`;
const html = value => String(value ?? "").replace(/[&<>"']/g, char => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[char]);
const button = (label, action, style = "", glyph = "", extra = "") => `<button type="button" class="btn ${style}" data-action="${action}" ${extra}>${glyph ? icon(glyph) : ""}${label}</button>`;
const app = document.querySelector("#app");
const dialog = document.querySelector("#dialog");
const viewNames = {home: "工作台", list: "申请记录", alerts: "到期提醒", form: "填写申请", detail: "申请详情", trash: "回收站"};
const navigationGroups = [
  {id:"authorization", name:"授权管理", links:[["home", "home"], ["list", "file"], ["alerts", "bell"]]}
];
const viewFragments = {
  home: "", list: "#/authorization/records", alerts: "#/authorization/reminders", trash: "#/authorization/trash"
};
const alertLabels = {queued: "待发送", sending: "发送中", retry: "等待重试", failed: "发送失败", sent: "邮件已受理", simulated: "模拟已发送"};
let dashboard, form, editing, formSource, approvalTerm, active, current = "home", toastTimeout, busy = false;
const requestedView = new URLSearchParams(location.search).get("view");
const lockedView = ["applicant", "reviewer"].includes(requestedView) ? requestedView : "";
const viewQuery = lockedView ? `?view=${lockedView}` : "";
const reviewerOnly = lockedView === "reviewer";
let role = "applicant";
try { role = sessionStorage.getItem("license-role") || role; } catch {}
let filters = {q: "", product: "", status: ""};

async function api(path, input) {
  const options = {headers: {"x-license-demo-role": role}};
  if (input) {
    options.method = "POST";
    options.headers["Content-Type"] = "application/json";
    options.headers["x-license-action"] = "1";
    options.body = JSON.stringify(input);
  }
  const response = await fetch(path + viewQuery, options);
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.message || "操作失败，请重试"), {
    fields: data.errors, status: response.status, signIn: data.signIn
  });
  return data;
}
async function loadDashboard() {
  dashboard = await api("/api/dashboard");
}
let refreshingWorkbench = false;
async function refreshWorkbench() {
  if (current !== "home" || document.hidden || busy || refreshingWorkbench) return;
  const before = dashboard;
  const previousRole = role;
  refreshingWorkbench = true;
  try {
    const next = await api("/api/dashboard");
    if (current === "home" && dashboard === before && role === previousRole && !busy &&
        JSON.stringify(next) !== JSON.stringify(before)) {
      dashboard = next;
      render();
    }
  } catch {} finally {
    refreshingWorkbench = false;
  }
}
function toast(message) {
  const area = document.querySelector("#toast");
  area.textContent = message;
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => { area.textContent = ""; }, 4800);
}
function go(view, reflectLocation = true) {
  if (reflectLocation) {
    let fragment = viewFragments[view];
    if (view === "detail") fragment = applicationFragment(active.id);
    if (view === "form") {
      fragment = formSource ? `#/authorization/${formSource.action}/${encodeURIComponent(formSource.id)}` : "#/authorization/new";
    }
    if (location.hash !== fragment) history.pushState(null, "", location.pathname + location.search + fragment);
  }
  current = view;
  render();
  window.scrollTo({top: 0});
  document.querySelector("h1")?.focus({preventScroll: true});
}
function restoreLocation() {
  const fragment = location.hash;
  const view = Object.keys(viewFragments).find(key => viewFragments[key] === fragment);
  if (view) return go(view, false);
  if (fragment === "#/authorization/new") return reviewerOnly ? go("list") : openForm(undefined, undefined, false);
  const match = /^#\/authorization\/(records|edit|reapply|renew|change)\/([^/]+)$/.exec(fragment);
  if (match) {
    let record;
    try { record = findApplication(decodeURIComponent(match[2])); } catch {}
    if (record) {
      if (match[1] === "records") return selectDetail(record.id, false);
      if (!reviewerOnly && record.ownedByMe && !record.deletedAt) {
        if (match[1] === "edit" && ["draft", "returned"].includes(record.state)) return openForm(record, undefined, false);
        if (match[1] !== "edit" && canReapply(record)) return openForm(record, "reapply", false);
        if (match[1] !== "edit" && record.state === "issued") return selectDetail(record.id, false);
      }
    }
    toast("找不到可查看或处理的申请。");
    return go("list", false);
  }
  go("home", false);
}
function pill(label, style) {
  return `<span class="pill ${style}">${html(label)}</span>`;
}
function productPills(record) {
  return `<div class="product-pills">${selectedProducts(record.data).map(key =>
    pill(products[key].replace(/平台$/, ""), key)).join("") || "—"}</div>`;
}
function endingSoon(record) {
  const date = record.authorization?.end;
  return record.state === "issued" && !record.supersededBy && validDate(date) && date >= dashboard.today && monthBefore(date) <= dashboard.today;
}
function canReapply(record) {
  return !reviewerOnly && record.state === "issued" && record.ownedByMe && !record.deletedAt && !record.supersededBy;
}
function findApplication(id) {
  return dashboard.records.find(row => row.id === id) ?? dashboard.trash.find(row => row.id === id);
}
function reminderRecords() {
  return [
    ...dashboard.records.filter(row => row.state === "issued" && validDate(row.authorization?.end)),
    ...dashboard.trash.filter(row => row.state === "issued" && validDate(row.authorization?.end) && row.authorization.end >= dashboard.today)
  ];
}
function authorizationSummary(record) {
  const {approvedOn, expiresOn, totalDays} = authorizationDates(record);
  const permanent = record.state === "issued" && record.authorization?.permanent;
  if (!approvedOn && !expiresOn && !permanent) return "—";
  const time = value => value ? `<time datetime="${html(value)}">${html(value)}</time>` : "—";
  return `<span class="authorization-dates">
    <span><span>批准日期</span><strong>${time(approvedOn)}</strong></span>
    ${expiresOn || permanent ? `<span><span>实际到期日</span><strong>${permanent ? "无到期日" : time(expiresOn)}</strong></span>
    <span><span>授权总天数</span><strong>${permanent ? "永久" : totalDays === null ? "—" : `${totalDays} 天`}</strong></span>` : ""}
    </span>`;
}
function downloadLink(record, style = "quiet") {
  return `<a class="btn ${style}" href="/api/applications/${encodeURIComponent(record.id)}/license${viewQuery}" download>${record.downloadIsDemo ? "下载演示授权文件" : "下载授权文件"}</a>`;
}
function recordsTable(records, {dateColumn = "授权期限", showApplicant = false} = {}) {
  if (!records.length) {
    return `<div class="empty">${dateColumn === "删除日期" ? "回收站为空。" : "没有符合条件的申请。"}</div>`;
  }
  const column = showApplicant ? "申请人" : "产品";
  return `<div class="table-wrap mobile-records"><table role="table"><thead><tr role="row"><th scope="col">项目 / 申请编号</th><th scope="col">${column}</th>
    <th scope="col">状态</th><th scope="col">${dateColumn}</th><th scope="col">操作</th></tr></thead><tbody>
    ${records.map(row => `<tr role="row"><td role="cell"><button class="row-link" data-action="detail" data-id="${html(row.id)}">${html(row.data.project || "未命名申请")}</button>
    <span class="subline">${html(row.code)}</span></td><td role="cell" data-label="${column}">${showApplicant
      ? html(row.data.applicantName || row.applicant?.name || "—") : productPills(row)}</td>
    <td role="cell" data-label="状态">${pill(states[row.state], row.state)}</td><td role="cell" data-label="${dateColumn}" class="nowrap">${dateColumn === "授权期限"
      ? authorizationSummary(row)
      : html(row.deletedAt ? chinaToday(new Date(row.deletedAt)) : row.updated.slice(0, 10))}</td>
    <td role="cell" class="record-action"><div class="record-links">${button("查看", "detail", "quiet", "", `data-id="${html(row.id)}"`)}
    ${dateColumn === "更新时间" && row.downloadName ? downloadLink(row) : ""}</div></td></tr>`).join("")}</tbody></table></div>`;
}
function render() {
  const account = dashboard.account;
  const tab = ["detail", "form", "trash"].includes(current) ? "list" : current;
  const groups = navigationGroups.map(group => {
    const open = app.querySelector(`#${group.id}-nav`)?.open ?? false;
    return `<details class="nav-group" id="${group.id}-nav"${open ? " open" : ""}>
      <summary>${group.name}</summary>
      <div class="nav-links">${group.links.map(([view, glyph]) =>
        `<button type="button" data-action="nav-${view}" ${tab === view ? 'aria-current="page"' : ""}>${icon(glyph)}${viewNames[view]}</button>`).join("")}</div>
    </details>`;
  }).join("");
  app.innerHTML = `<div class="shell"><aside class="side">
    <div class="identity"><span class="mark">${icon("mark")}</span><strong>授权中心</strong></div>
    <nav class="nav" aria-label="应用导航">${groups}</nav>
    ${account.demo && !lockedView ? `<div class="side-bottom"><label for="demo-role">演示身份</label>
    <select id="demo-role"><option value="applicant">申请人</option><option value="admin" ${account.admin ? "selected" : ""}>授权管理员</option></select></div>` : ""}
    </aside><div><header class="topbar">
    <div class="breadcrumbs">License 申请中心 ${icon("chevron")} <strong>${viewNames[current]}</strong></div>
    <div class="profile"><span class="avatar">${html(account.name.slice(0, 1).toUpperCase())}</span><span>${html(account.name)}${lockedView ? ` · ${reviewerOnly ? "授权人视角" : "申请人视角"}` : ""}</span></div></header>
    <main id="main" class="main">
    ${account.demo ? `<div class="demo">${icon("info")}<span>演示环境 · 示例项目采用公司项目名称。申请、授权和邮件提醒均为演示。</span></div>` : ""}
    ${({home: homeView, list: listView, alerts: alertView, form: formView, detail: detailView, trash: trashView})[current]()}
    </main></div></div>`;
}
function heading(title, description, actions = "") {
  return `<header class="page-head"><div><h1 tabindex="-1">${html(title)}</h1>${description ? `<p>${html(description)}</p>` : ""}</div>${actions}</header>`;
}
function rule() {
  return `<div class="rule"><strong>${icon("clock")}提醒规则</strong>实际到期日前一个自然月，系统向申请邮箱发送提醒。上月没有对应日期时，取上月最后一天。</div>`;
}
function homeView() {
  const records = dashboard.records;
  const due = records.filter(endingSoon).sort((a,b) => a.authorization.end.localeCompare(b.authorization.end));
  const cards = [
    ["全部申请", records.length, "", "file", ""],
    ["待审核", records.filter(row => row.state === "pending").length, "pending", "clock", "amber"],
    ["已签发", records.filter(row => row.state === "issued").length, "issued", "check", "green"],
    ["即将到期", due.length, "due", "bell", "orange"]
  ];
  const inboxView = dashboard.account.admin ? "reviewer" : "applicant";
  const inboxLink = `<a class="btn inbox-shortcut" href="/review-inbox?view=${inboxView}" target="_blank" rel="noopener">授权消息</a>`;
  return heading("授权工作台", reviewerOnly ? "查看待审核申请、签发记录和到期提醒。" : "提交 License 申请，查看审批进度和到期提醒。",
    `<div class="actions">${inboxLink}${reviewerOnly ? "" : button("新建申请", "new", "primary", "plus")}</div>`) +
    `<div class="stats">${cards.map(([label, number, filter, glyph, tint]) =>
      `<button class="stat" data-action="stat" data-filter="${filter}"><span>${label}</span><strong>${number}</strong><span class="tile ${tint}">${icon(glyph)}</span></button>`).join("")}</div>
    <div class="dash-grid"><section class="panel"><div class="panel-head"><h2>近期申请</h2>${button("全部记录", "nav-list", "quiet", "arrow")}</div>
    ${recordsTable(records.filter(row => !row.supersededBy).slice(0, 6), {showApplicant:true})}</section>
    <section class="panel"><div class="panel-head"><div><h2>${icon("bell")}即将到期</h2><p>已进入提醒周期的授权</p></div></div>
    <div class="due-list">${due.length ? due.slice(0, 4).map(row => {
      const days = daysUntil(row.authorization.end, dashboard.today);
      return `<button class="due-item" data-action="detail" data-id="${html(row.id)}">
        <span class="due-title"><strong>${html(row.data.project)}</strong>${pill(days === 0 ? "今日到期" : `${days} 天后`, "due")}</span>
        ${authorizationSummary(row)}
        <span class="due-caption">${alertLabels[row.reminder] ?? "待提醒"}</span>
        </button>`;
    }).join("") : '<div class="empty">暂无即将到期的授权。</div>'}</div>${rule()}</section></div>`;
}
function filteredRows() {
  const value = filters.q.trim().toLowerCase();
  return dashboard.records.filter(row =>
    (!value || [row.code, row.data.project, row.data.code, row.applicant.email, row.applicant.name].some(text => text?.toLowerCase().includes(value))) &&
    (!filters.product || selectedProducts(row.data).includes(filters.product)) &&
    (!filters.status || (filters.status === "my-review" ? row.state === "pending" && row.assignedToMe : row.state === filters.status)));
}
function options(map, value) {
  return Object.entries(map).map(([key, label]) => `<option value="${html(key)}" ${key === value ? "selected" : ""}>${html(label)}</option>`).join("");
}
function listView() {
  const statusOptions = {"": "全部状态", ...(dashboard.account.admin ? {"my-review":"待我审核"} : {}), ...states};
  return heading(dashboard.account.admin ? "申请管理" : "申请记录",
    dashboard.account.admin ? "处理待审核申请、批准期限和登记签发。" : "查看进度、补充资料或从授权详情重新申请。",
    `<div class="actions">${button("回收站", "nav-trash", "", "trash")}${reviewerOnly ? "" : button("新建申请", "new", "primary", "plus")}</div>`) + `<section class="panel">
    <div class="filters"><input type="search" aria-label="搜索申请" placeholder="搜索项目名称或申请编号" data-filter-key="q" value="${html(filters.q)}">
    <select aria-label="按产品筛选" data-filter-key="product">${options({"": "全部产品", ...products}, filters.product)}</select>
    <select aria-label="按状态筛选" data-filter-key="status">${options(statusOptions, filters.status)}</select></div>
    <div id="filtered">${recordsTable(filteredRows(), {dateColumn:"更新时间"})}</div></section>`;
}
function trashView() {
  return heading("回收站", "打开一条已删除的申请即可恢复。",
    button("返回申请记录", "nav-list", "", "back")) +
    `<section class="panel">${recordsTable(dashboard.trash, {dateColumn:"删除日期"})}</section>`;
}
function alertView() {
  const rows = reminderRecords().sort((a, b) => a.authorization.end.localeCompare(b.authorization.end));
  const captions = {scheduled: "未到提醒日", due: "待提醒", expired: "已到期", replaced: "已重新签发"};
  const actions = (dashboard.account.demo && dashboard.account.admin) ? button("模拟执行提醒", "run-demo", "primary", "bell") : "";
  return heading("到期提醒", "按实际到期日查看提醒时间和邮件状态。", actions) +
    `<section class="panel"><div class="panel-head"><div><h2>授权提醒记录</h2>
    <p>${dashboard.account.demo ? "演示发送写入模拟记录。" : dashboard.emailReady ? "发送状态显示邮件服务是否已受理。" : "邮件服务待配置，已到提醒日的记录会进入待发送队列。"}</p>
    </div></div>${rows.length ? `<div class="table-wrap mobile-records"><table role="table"><thead><tr role="row"><th scope="col">项目 / 申请编号</th>
    <th scope="col">产品</th><th scope="col">实际到期日</th><th scope="col">计划提醒日</th><th scope="col">提醒状态</th></tr></thead><tbody>
    ${rows.map(row => {
      const {end} = row.authorization;
      const status = row.supersededBy ? "replaced" : row.reminder ?? (end < dashboard.today ? "expired" : endingSoon(row) ? "due" : "scheduled");
      return `<tr role="row"><td role="cell"><button class="row-link" data-action="detail" data-id="${html(row.id)}">${html(row.data.project)}</button>
      <span class="subline">${html(row.code)}${row.deletedAt ? " · 申请在回收站" : ""}</span></td><td role="cell" data-label="产品">${productPills(row)}</td>
      <td role="cell" data-label="实际到期日" class="nowrap">${end}</td>
      <td role="cell" data-label="计划提醒日" class="nowrap">${monthBefore(end)}</td>
      <td role="cell" data-label="提醒状态">${pill(alertLabels[status] ?? captions[status], status)}</td></tr>`;
    }).join("")}</tbody></table></div>` : '<div class="empty">签发授权后，这里会显示提醒计划。</div>'}${rule()}</section>`;
}

function openForm(record, action = "edit", reflectLocation = true) {
  if (reviewerOnly) return go("list");
  const reapplying = action === "reapply";
  editing = reapplying ? null : record;
  formSource = record ? {id:record.id, action} : null;
  const original = record?.data;
  const savedRecipient = dashboard.recipients.find(recipient => recipient.id === original?.recipientId);
  const reference = reapplying ? record.id : original?.reference ?? "";
  form = {
    type: reference ? "reapply" : "new", reference, project: original?.project ?? "",
    purpose: original?.purpose ?? "", ...editableTerm(original, dashboard.today),
    notes: original?.notes ?? "", products: original ? selectedProducts(original) : [],
    applicantName: original?.applicantName ?? record?.applicant.name ?? dashboard.account.name,
    recipientId: savedRecipient?.id ?? (dashboard.recipients.length === 1 ? dashboard.recipients[0].id : "")
  };
  if (reapplying) {
    const end = record.authorization.end;
    const nextDay = validDate(end) && end >= dashboard.today ? addDays(end, 1) : dashboard.today;
    Object.assign(form, editableTerm({start:validDate(nextDay) ? nextDay : dashboard.today, permanent:record.authorization.permanent}));
    form.notes = "";
  }
  go("form", reflectLocation);
}
function field(label, key, value, {required = false, type = "text", placeholder = "", help = "", max = 100, select, wide = false, readonly = false, disabled = false, inputmode, autocomplete} = {}) {
  const id = `field-${key}`;
  const attrs = `id="${id}" data-key="${key}" aria-describedby="${id}-error${help ? ` ${id}-help` : ""}" ${required && !disabled ? 'aria-required="true"' : ""} ${disabled ? "disabled" : ""}`;
  const input = select ? `<select ${attrs}>${options(select, value)}</select>`
    : type === "textarea" ? `<textarea ${attrs} rows="3" maxlength="${max}" placeholder="${placeholder}">${html(value)}</textarea>`
    : `<input ${attrs} type="${type}" value="${html(value)}" maxlength="${max}" placeholder="${placeholder}" ${readonly ? "readonly" : ""} ${inputmode ? `inputmode="${inputmode}"` : ""} ${autocomplete ? `autocomplete="${autocomplete}"` : ""}>`;
  return `<div class="field ${wide ? "wide" : ""}"><label for="${id}">${required ? '<span class="req" aria-hidden="true">*</span>' : ""}${label}</label>
    ${input}<p class="field-error" id="${id}-error"></p>${help ? `<p class="field-help" id="${id}-help">${help}</p>` : ""}</div>`;
}
function editableTerm(data, defaultStart = "") {
  const start = data?.start ?? defaultStart;
  const end = data?.end ?? "";
  const days = data?.days || String(termDays(start, end) ?? "");
  return {start, end, days, permanent:data?.permanent === true, basis:days && !end ? "days" : "end"};
}
function termFields(term, prefix, startLabel, endLabel) {
  const disabled = term.permanent;
  return `<div class="fields term-fields">
    <div class="stack">
      ${field(startLabel, `${prefix}start`, term.start, {type:"date", required:true})}
      <div class="term-duration">
        ${field("生效时间（天）", `${prefix}days`, disabled ? "" : term.days,
          {inputmode:"numeric", placeholder:"输入天数", max:12, disabled})}
        <label class="term-permanent"><input type="checkbox" data-key="${prefix}permanent" ${disabled ? "checked" : ""}>永久</label>
      </div>
    </div>
    ${field(endLabel, `${prefix}end`, disabled ? "" : term.end, {type:"date", required:true, disabled})}
    <p class="field-help wide term-help">生效日计为第 1 天。勾选永久后无需选择到期日。</p>
  </div>`;
}
function updateTerm(term, input, prefix = "") {
  const key = input.dataset.key.slice(prefix.length);
  if (key === "permanent") term.permanent = input.checked;
  else term[key] = input.value;
  if (key === "days" || key === "end") term.basis = key;
  const days = document.getElementById(`field-${prefix}days`);
  const end = document.getElementById(`field-${prefix}end`);
  if (!term.permanent) {
    if (term.basis === "days") term.end = endForDays(term.start, term.days);
    else term.days = String(termDays(term.start, term.end) ?? "");
  }
  if (days !== input) days.value = term.permanent ? "" : term.days;
  if (end !== input) end.value = term.permanent ? "" : term.end;
  days.disabled = end.disabled = term.permanent;
  if (term.permanent) end.removeAttribute("aria-required");
  else end.setAttribute("aria-required", "true");
  clearFieldError(days);
  clearFieldError(end);
}
function clearFieldError(input) {
  input.removeAttribute("aria-invalid");
  const error = document.getElementById(`${input.id}-error`);
  if (error) error.textContent = "";
}
function section(title, body, sub = "") {
  return `<section class="panel section"><header class="section-title"><h2>${title}</h2>${sub ? `<p>${sub}</p>` : ""}</header>${body}</section>`;
}
function formView() {
  const original = findApplication(form.reference);
  const recipients = Object.fromEntries([["", "请选择申请接收人"], ...dashboard.recipients.map(({id, name}) => [id,name])]);
  const basics = `<div class="fields">
    ${form.reference ? field("原申请", "reference", original?.code ?? "", {readonly:true, wide:true}) : ""}
    ${field("提醒邮箱", "email", dashboard.account.email, {type: "email", readonly: true, help: "随登录账号带入。"})}
    ${field("申请人姓名", "applicantName", form.applicantName, {required:true, max:60, placeholder:"请输入申请人姓名"})}
    ${field("申请接收人", "recipientId", form.recipientId, {required:true, select:recipients})}
    ${field("项目名称", "project", form.project, {required:true, placeholder:"请输入项目名称", autocomplete:"off"})}
    ${field("部署用途", "purpose", form.purpose, {required: true, select: {"": "请选择", "调试":"调试","生产":"生产","演示":"演示"}})}
    </div>`;
  const deployment = `<div class="choices" role="group" aria-label="申请产品">${Object.entries(products).map(([key,label]) =>
    `<label class="choice"><input type="checkbox" data-product-choice="${key}" ${form.products.includes(key) ? "checked" : ""} aria-describedby="field-products-error">
    <strong>${label}</strong></label>`).join("")}</div><p class="field-error" id="field-products-error"></p>`;
  const dates = `<div class="stack">
    ${termFields(form, "", "期望生效日", "期望到期日")}
    ${field("申请说明", "notes", form.notes, {type:"textarea", required:true, max:300, wide:true,
      placeholder:"例：用于座椅正反面飞拍生产部署，需覆盖现场验证和量产阶段。"})}</div>`;
  const notes = section("填报提示", `<p class="notice">${icon("mail")} 提醒邮箱来自当前账号。授权签发后，有到期日的授权会生成提醒计划。</p>`);
  return `<div class="back">${button("返回申请记录", "nav-list", "quiet", "back")}</div>` +
    heading(editing ? "编辑申请" : "新建申请") +
    `<div class="form-grid"><div class="stack">
    ${editing?.state === "returned" ? `<p class="notice warning">退回原因：${html(editing.history.findLast(entry => entry.label === "退回补充")?.note)}</p>` : ""}
    ${section("项目信息", basics)}${section("产品与部署", deployment, "勾选需要申请的产品，可多选。")}
    ${section("授权期限", dates, "最终有效期以审批和签发记录为准。")}
    <div class="panel form-actions actions">${button("保存草稿", "save-draft")}${button("提交", "submit", "primary")}</div></div>
    <aside class="sticky">${notes}</aside></div>`;
}
function facts(items) {
  return `<dl class="facts">${items.map(([label, value, wide]) =>
    `<div ${wide ? 'class="wide"' : ""}><dt>${html(label)}</dt><dd>${html(value || "—")}</dd></div>`).join("")}</dl>`;
}
function deploymentTable(data) {
  return `<div class="table-wrap"><table><thead><tr><th scope="col">产品</th>
    <th scope="col">位置 / 环境</th><th scope="col">版本</th><th scope="col">部署标识</th></tr></thead>
    <tbody>${data.instances.map(row => `<tr><td class="nowrap">${pill(products[row.product], row.product)}</td>
    <td>${html(row.location)}<span class="subline">${html(row.environment)}</span></td><td>${html(row.version)}</td>
    <td>${html(row.identifier)}${row.detail ? `<span class="subline">${html(row.detail)}</span>` : ""}</td></tr>`).join("")}</tbody>
    </table></div>`;
}
function summary(data, account) {
  const reference = findApplication(data.reference);
  return facts([["申请类型", kinds[data.type]], ["申请人姓名", data.applicantName || account.name],
    ["申请接收人", data.recipientName], ["提醒邮箱", account.email],
    ...(data.reference ? [["原申请", reference?.code]] : []),
    ["项目名称", data.project], ["部署用途", data.purpose],
    ...(data.customer ? [["客户或组织", data.customer]] : []),
    ["申请产品", selectedProducts(data).map(key => products[key]).join("、"), true],
    ["期望生效日", data.start], ["生效时间", termLabel(data)],
    ["期望到期日", data.permanent ? "无到期日" : data.end], ["申请说明", data.notes, true]]);
}
function termLabel(term) {
  if (term.permanent) return "永久";
  const days = termDays(term.start, term.end) ?? term.days;
  return days ? `${Number(days)} 天` : "";
}
function detailView() {
  const row = active;
  const own = row.ownedByMe && !reviewerOnly;
  const auth = row.authorization;
  const note = row.state === "returned" ? row.history.findLast(entry => entry.label === "退回补充")?.note : "";
  let actions = "";
  if (own && ["draft", "returned"].includes(row.state)) {
    actions = button(row.state === "returned" ? "补充资料" : "继续编辑", "edit", "primary");
  }
  if (dashboard.account.admin && row.state === "pending") {
    actions = button("退回补充", "review-return", "warn") + button("批准期限", "review-approve", "primary");
  }
  if (dashboard.account.admin && row.state === "approved") actions = button("登记签发", "review-issue", "primary");
  if (canReapply(row)) actions = button("重新申请", "reapply", "primary");
  if (own || dashboard.account.admin) {
    actions = row.deletedAt ? button("恢复记录", "restore-record", "primary")
      : button("删除记录", "ask-delete", "warn", "trash") + actions;
  }
  const finalTerms = auth ? section(row.state === "issued" ? "已签发授权" : "批准期限",
    facts([["实际生效日", auth.start], ["授权总天数", termLabel(auth)], ["实际到期日", auth.permanent ? "无到期日" : auth.end],
    ...(row.state === "issued" ? [["授权编号", auth.number],
      ...(auth.permanent ? [["提醒状态", "无需到期提醒"]] : [["计划提醒日", monthBefore(auth.end)],
        ["提醒状态", row.supersededBy ? "已重新签发" : alertLabels[row.reminder] ?? (auth.end < dashboard.today ? "已到期" : endingSoon(row) ? "待提醒" : "未到提醒日")]])] : [])]) +
    (row.downloadName ? `<div class="license-download"><p>${html(row.downloadName)}</p>${downloadLink(row, "primary")}</div>`
      : row.state === "issued" && !row.deletedAt ? '<p class="field-help license-download">这条历史签发记录没有可下载的授权文件。</p>' : "")) : "";
  const replacement = row.supersededBy && findApplication(row.supersededBy);
  const timeline = `<ol class="history">${[...row.history].reverse().map(entry => `<li><strong>${html(entry.label)}</strong>
    <small>${html(entry.who)} · ${html(new Intl.DateTimeFormat("zh-CN", {timeZone:"Asia/Shanghai", dateStyle:"medium", timeStyle:"short"}).format(new Date(entry.date)))}</small>
    ${entry.note ? `<span>${html(entry.note)}</span>` : ""}</li>`).join("")}</ol>`;
  const back = row.deletedAt ? button("返回回收站", "nav-trash", "quiet", "back")
    : button("返回申请记录", "nav-list", "quiet", "back");
  return `<div class="back">${back}</div>` +
    heading(row.data.project || "未命名申请", `${row.code} · ${states[row.state]}`, `<div class="actions">${actions}</div>`) +
    `<div class="details-grid"><div class="stack">
    ${row.deletedAt ? '<p class="notice">这条申请已在回收站。恢复后可在申请记录中继续处理。</p>' : ""}
    ${replacement ? `<p class="notice">新授权已签发。 <button class="row-link" data-action="detail" data-id="${html(replacement.id)}">查看新申请 ${html(replacement.code)}</button></p>` : ""}
    ${note ? `<p class="notice warning">退回原因：${html(note)}</p>` : ""}
    ${section("申请信息", summary(row.data, row.applicant))}
    ${row.data.instances?.length ? section("部署实例", deploymentTable(row.data)) : ""}</div>
    <aside class="stack">${finalTerms}${section("处理记录", timeline)}</aside></div>`;
}
function showErrors(errors) {
  document.querySelectorAll(".field-error").forEach(node => { node.textContent = ""; });
  document.querySelectorAll("[aria-invalid=true]").forEach(node => node.removeAttribute("aria-invalid"));
  let first;
  for (const [key, value] of Object.entries(errors)) {
    const field = document.getElementById(`field-${key}`) ??
      (key === "products" ? app.querySelector("[data-product-choice]") : null);
    const error = document.getElementById(`field-${key}-error`);
    if (error) error.textContent = value;
    if (field) {
      field.setAttribute("aria-invalid", "true");
      first ??= field;
    }
  }
  first?.focus();
  toast("请核对标记的字段。");
}
function selectDetail(id, reflectLocation = true) {
  active = findApplication(id);
  if (!active) return go("list", reflectLocation);
  go("detail", reflectLocation);
}
function modal(title, body, confirmLabel, confirmAction, style = "primary") {
  dialog.innerHTML = `<div class="modal-head"><h2 id="dialog-title">${title}</h2></div>
    <div class="modal-body stack">${body}<p class="field-error" id="dialog-error" role="alert"></p></div>
    <div class="modal-foot actions">${button("返回", "cancel")}${button(confirmLabel, confirmAction, style)}</div>`;
  dialog.setAttribute("aria-labelledby", "dialog-title");
  dialog.showModal();
}
function review(action) {
  approvalTerm = editableTerm(active.data);
  const messages = {
    return: ["退回补充", "确认退回", field("退回原因", "review-note", "", {type:"textarea", required:true, max:300})],
    approve: ["批准授权期限", "确认批准", termFields(approvalTerm, "review-", "批准生效日", "批准到期日")],
    issue: ["登记签发", "确认签发",
      `<p class="notice">确认签发后，系统会自动生成 License 文件，申请人可在对应的申请记录中下载。</p>
      ${field("授权编号", "review-number", "", {required:true, max:80})}`]
  };
  const [title, label, body] = messages[action];
  modal(title, body, label, `confirm-${action}`);
}
async function save(action) {
  if (action === "submit") {
    const errors = applicationErrors(form, true, dashboard.today, dashboard.recipients);
    if (Object.keys(errors).length) return showErrors(errors);
  }
  try {
    const result = await api("/api/applications", {action, id: editing?.id, rev: editing?.rev, data: form});
    await loadDashboard();
    selectDetail(result.id);
    toast(action === "draft" ? "草稿已保存。" : "申请已提交，等待审核。");
  } catch (error) {
    if (error.fields) showErrors(error.fields);
    else throw error;
  }
}
async function confirmReview(action) {
  const value = key => document.getElementById(`field-review-${key}`)?.value;
  const result = await api("/api/review", {action, id:active.id, rev:active.rev,
    ...(action === "approve" ? approvalTerm : {note:value("note"), number:value("number")})});
  dialog.close();
  await loadDashboard();
  selectDetail(result.id);
  toast({return:"已退回申请。", approve:"授权期限已批准。", issue:"已签发并生成授权文件，申请人可在对应记录中下载。"}[action]);
}
function askDelete() {
  const name = html(active.data.project || "未命名申请");
  modal("删除申请记录", `<p>「${name}」将移入回收站，你可以在那里恢复。</p>
    ${active.state === "issued" && active.authorization.end >= dashboard.today
      ? '<p class="notice">这份已签发授权的到期提醒仍按原计划发送。</p>' : ""}`, "确认删除", "delete-record", "danger");
}
async function updateTrash(action) {
  const result = await api("/api/applications", {action, id: active.id, rev: active.rev});
  if (dialog.open) dialog.close();
  await loadDashboard();
  if (action === "restore") {
    selectDetail(result.id);
    toast("记录已恢复到申请列表。");
  } else {
    go("list");
    toast("记录已移入回收站。");
  }
}

document.addEventListener("input", event => {
  const el = event.target;
  if (el.dataset.filterKey) {
    filters[el.dataset.filterKey] = el.value;
    document.querySelector("#filtered").innerHTML = recordsTable(filteredRows(), {dateColumn:"更新时间"});
  }
  const key = el.dataset.key;
  if (!key || el.readOnly) return;
  const termKeys = ["start", "end", "days", "permanent"];
  if (dialog.contains(el)) {
    if (termKeys.includes(key.slice(7))) updateTerm(approvalTerm, el, "review-");
    return;
  }
  if (current !== "form") return;
  if (termKeys.includes(key)) updateTerm(form, el);
  else form[key] = el.value;
  clearFieldError(el);
});
document.addEventListener("change", async event => {
  const el = event.target;
  if (el.id === "demo-role") {
    if (busy) return;
    role = el.value;
    try { sessionStorage.setItem("license-role", role); } catch {}
    try {
      await loadDashboard();
      filters = {q: "", product: "", status: ""};
      go("home");
    } catch (error) { toast(error.message); }
  }
  if (current === "form" && el.dataset.productChoice) {
    form.products = [...app.querySelectorAll("[data-product-choice]:checked")].map(input => input.dataset.productChoice);
    app.querySelector("[data-product-choice][aria-invalid]")?.removeAttribute("aria-invalid");
    document.getElementById("field-products-error").textContent = "";
  }
});
document.addEventListener("click", async event => {
  const control = event.target.closest("[data-action]");
  if (!control || busy) return;
  const {action, id, filter} = control.dataset;
  if (action.startsWith("nav-")) {
    if (action === "nav-list" && current === "home") filters = {q: "", product: "", status: ""};
    go(action.slice(4));
    if (action === "nav-home") void refreshWorkbench();
    return;
  }
  if (action === "stat") {
    filters = {q: "", product: "", status: filter === "due" ? "" : filter};
    return go(filter === "due" ? "alerts" : "list");
  }
  if (action === "new") return openForm();
  if (action === "detail") return selectDetail(id);
  if (action === "edit") return openForm(active);
  if (action === "reapply") return openForm(active, "reapply");
  if (action === "cancel") return dialog.close();
  if (action.startsWith("review-")) return review(action.slice(7));
  if (action === "ask-delete") return askDelete();
  busy = true;
  control.disabled = true;
  try {
    if (action === "submit" || action === "save-draft") await save(action === "submit" ? "submit" : "draft");
    if (action === "delete-record" || action === "restore-record") await updateTrash(action === "delete-record" ? "delete" : "restore");
    if (action.startsWith("confirm-")) await confirmReview(action.slice(8));
    if (action === "run-demo") {
      const result = await api("/api/jobs/reminders", {});
      await loadDashboard();
      go("alerts");
      toast(`模拟检查完成，新增 ${result.simulated} 条发送记录。`);
    }
  } catch (error) {
    const node = dialog.open ? document.querySelector("#dialog-error") : null;
    if (node) node.textContent = error.message;
    else toast(error.message);
  } finally {
    busy = false;
    control.disabled = false;
  }
});
dialog.addEventListener("cancel", event => { if (busy) event.preventDefault(); });

try {
  await loadDashboard();
  window.addEventListener("popstate", restoreLocation);
  document.addEventListener("visibilitychange", refreshWorkbench);
  setInterval(refreshWorkbench, 30000);
  restoreLocation();
} catch (error) {
  if (error.signIn === "feishu") {
    const signInUrl = "/auth/feishu/start?" + new URLSearchParams({return:viewQuery + location.hash});
    app.innerHTML = `<main class="login-shell"><section class="panel section">
      <h1>授权中心</h1><p>使用公司飞书账号查看和处理申请。</p>
      <a class="btn primary" href="${html(signInUrl)}">使用飞书账号登录</a>
      </section></main>`;
  } else {
    app.innerHTML = `<div class="loading" role="alert"><h1>申请中心暂时无法打开</h1><p>${html(error.message)}</p></div>`;
  }
}
