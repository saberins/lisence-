import {addDays, applicationFragment, daysUntil, endForDays, products, selectedProducts, termDays, validDate} from "/domain.mjs";
import {cleanDeviceApplication, deviceAlert, deviceAlertFragment, deviceAlertLabels, deviceApplicationErrors, deviceDataCode, deviceIdentifiers, deviceNoticeAction, deviceNoticeFragment, deviceNoticeTitles, deviceStates, deviceTermLabel} from "/device-domain.mjs";

const paths = {
  grid:"M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
  shield:"M12 22s7-3 7-9V5l-7-3-7 3v8c0 6 7 9 7 9Z M9 12l2 2 4-4",
  chevron:"m6 9 6 6 6-6",
  home:"M3 10l9-7 9 7v10H3z M9 20v-6h6v6",
  file:"M6 3h8l4 4v14H6z M14 3v5h4 M9 12h6 M9 16h6",
  bell:"M18 8a6 6 0 0 0-12 0c0 7-2 8-2 8h16s-2-1-2-8 M10 20a2 2 0 0 0 4 0",
  plus:"M12 5v14 M5 12h14",
  clock:"M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Z M12 6v6l4 2",
  mail:"M3 5h18v14H3z M3 7l9 6 9-6",
  link:"M10 13a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1.5 1.5 M14 11a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1.5-1.5",
  download:"M12 3v12m-4-4 4 4 4-4M5 17v4h14v-4",
  code:"M8 6 2 12l6 6m8-12 6 6-6 6m-3-15-2 18",
  search:"M10 18a8 8 0 1 0 0-16 8 8 0 0 0 0 16Zm6-2 5 5"
};
const icon = name => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name]}"/></svg>`;
const html = value => String(value ?? "").replace(/[&<>"']/g, char => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[char]);
const base = "#/authorization/";
const routes = {home:"", list:base + "records", alerts:base + "reminders", notices:base + "messages", form:base + "new"};
const titles = {home:"工作台", list:"申请记录", alerts:"到期预警", alertDetail:"预警详情", notices:"授权消息", form:"设备授权申请", detail:"申请详情", share:"授权文件分享"};
const roles = {applicant:"申请人", reviewer:"主授权人", backup:"备选授权人", recipient:"分享接收人", visitor:"其他成员"};
const app = document.querySelector("#app");
const dialog = document.querySelector("#dialog");
const dateTime = new Intl.DateTimeFormat("zh-CN", {timeZone:"Asia/Shanghai", dateStyle:"medium", timeStyle:"short", hourCycle:"h23"});
const link = (label, href, style = "", glyph) => `<a class="btn ${style}" href="${html(href)}">${glyph ? icon(glyph) : ""}${label}</a>`;
const pill = (label, style) => `<span class="pill ${style}">${html(label)}</span>`;
const itemApi = id => "/api/applications/" + encodeURIComponent(id);
const renewLink = id => base + "reapply/" + encodeURIComponent(id);
const empty = message => `<div class="empty">${message}</div>`;
const tableTerm = data => html(deviceTermLabel(data)).replace(/\d{4}-\d{2}-\d{2}(?: \d{2}:\d{2})?/g,
  date => `<span class="date-segment">${date}</span>`);
const durationLabel = data => {
  if (data.permanent) return "永久";
  const days = termDays(data.start, data.end);
  return days === null ? "—" : `${days} 天`;
};
const statePill = row => pill(row.issuing ? "正在发放" : deviceStates[row.state], row.state);
const awaitingMyReview = row => row.state === "pending" && row.assignedReviewer;
const recordsPerPage = 5;
const taskPreviewLimit = 3;
const identifierFields = Object.entries(deviceIdentifiers);
const dataCodeHint = "填写三项设备标识后自动生成";
let dashboard, view = "home", detail, alertDetail, source, formId, shared, notices, routeError;
let identity = "applicant", busy = false, routeVersion = 0, toastTimer, codeVersion = 0, refreshing = false;
const filters = {q:"", product:"", status:""};
const recordPages = {home:1, list:1};
const linkedIdentity = new URLSearchParams(location.search).get("demoIdentity");
try { identity = sessionStorage.getItem("device-identity") || identity; } catch {}
if (Object.hasOwn(roles, linkedIdentity)) identity = linkedIdentity;

async function api(path, input) {
  const headers = {"x-license-demo-identity":identity};
  if (input) Object.assign(headers, {"Content-Type":"application/json", "x-license-action":"1"});
  const response = await fetch(path, input ? {method:"POST", headers, body:JSON.stringify(input)} : {headers});
  const payload = await response.json().catch(() => null);
  if (!response.ok) throw Object.assign(new Error(payload?.message || "操作暂时无法完成，请重试。"),
    {status:response.status, fields:payload?.errors, signIn:payload?.signIn});
  return payload;
}
function setLocation(hash) {
  if (location.hash === hash) { void navigate(); return; }
  history.pushState(null, "", location.pathname + location.search + hash);
  void navigate();
}
function announce(message) {
  const toast = document.querySelector("#toast");
  toast.textContent = message;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.textContent = ""; }, 5500);
}
function options(values, selected = "") {
  return values.map(([value, label]) => `<option value="${html(value)}"${value === selected ? " selected" : ""}>${html(label)}</option>`).join("");
}
function download(label, path, style = "") {
  const query = dashboard.account.demo ? "?demoIdentity=" + encodeURIComponent(identity) : "";
  return `<a class="btn ${style}" href="${html(path + query)}" download>${label}</a>`;
}
function productsFor(record) {
  return `<div class="product-pills">${selectedProducts(record.data).map(key => pill(products[key], key)).join("")}</div>`;
}
function page(title, description = "", actions = "") {
  return `<header class="page-head"><div><h1 tabindex="-1">${title}</h1>${description ? `<p>${description}</p>` : ""}</div>${actions}</header>`;
}
function section(title, content, subtitle = "") {
  return `<section class="panel section"><header class="section-title"><h2>${title}</h2>${subtitle ? `<p>${subtitle}</p>` : ""}</header>${content}</section>`;
}
function recordsTable(records, emptyMessage = "暂无符合条件的申请记录") {
  if (!records.length) return empty(emptyMessage);
  return `<div class="table-wrap mobile-records"><table class="device-records" role="table"><thead><tr role="row">
    <th scope="col">设备 / 数据码</th><th scope="col">申请人姓名</th><th scope="col">审核状态</th><th scope="col">授权期限</th>
    <th scope="col" class="device-days">授权天数</th><th scope="col">操作</th>
    </tr></thead><tbody>${records.map(row => `<tr role="row">
      <td role="cell"><strong class="device-record-name">${html(row.data.device)}</strong><span class="data-id subline">${html(row.dataCode)}</span></td>
      <td role="cell" data-label="申请人姓名">${html(row.applicant.name)}</td>
      <td role="cell" data-label="审核状态">${statePill(row)}</td>
      <td role="cell" data-label="授权期限" class="device-term">${tableTerm(row.data)}</td>
      <td role="cell" data-label="授权天数" class="device-days">${durationLabel(row.data)}</td>
      <td role="cell" class="record-action"><div class="record-links">
        ${row.downloadName ? download("下载文件", itemApi(row.id) + "/license", "quiet") : ""}
        ${link("查看详情", applicationFragment(row.id), "quiet")}</div></td>
      </tr>`).join("")}</tbody></table></div>`;
}
function alertItems(rows) {
  if (!rows.length) return empty("暂无到期预警");
  return `<div class="device-due-list">${rows.map(row => {
    const {state} = row;
    const remaining = daysUntil(row.data.end, dashboard.today);
    const label = state === "expired" ? deviceAlertLabels.expired : remaining === 0 ? "今天到期" : `剩余 ${remaining} 天`;
    return `<article class="device-due-item">
      <div class="due-title"><h3>${html(row.data.device)}</h3>${pill(label, state === "expired" ? "failed" : "due")}</div>
      ${productsFor(row)}
      <div class="device-due-foot">到期日 <time datetime="${html(row.data.end)}">${html(row.data.end)}</time></div>
      ${row.ownedByMe ? `<div class="device-due-actions">${link("重新申请", renewLink(row.id), "device-renew-link")}
        ${link("查看预警", deviceAlertFragment(row.id), "quiet")}</div>` : ""}
    </article>`;
  }).join("")}</div>`;
}
function reviewItems(rows) {
  if (!rows.length) return empty("暂无待我审核的申请");
  return `<ul class="device-review-list">${rows.map(row => `<li>
    <div class="device-review-info"><h3>${html(row.data.device)}</h3>
      <p>${html(row.applicant.name)} · ${html(selectedProducts(row.data).map(key => products[key]).join("、"))}</p></div>
    <div class="device-review-action">${statePill(row)}${link("查看申请", applicationFragment(row.id), "quiet")}</div>
  </li>`).join("")}</ul>`;
}
const recordFilter = (label, status) =>
  `<button type="button" class="btn quiet" data-record-filter="${status}">${label}</button>`;

function homeView() {
  const {account, records, alerts:due} = dashboard;
  const reviewer = hasReviewFilter();
  const reviews = records.filter(awaitingMyReview);
  const pendingCount = records.filter(row => row.state === "pending").length;
  const issuedCount = records.filter(row => row.state === "issued").length;
  const showAlerts = !reviewer || account.companyScope || due.length > 0;
  return page("授权工作台", account.companyScope ? "处理分派给我的申请，查看企业到期预警。" : "",
    link("新建申请", routes.form, reviewer ? "" : "primary", "plus")) +
    `<div class="device-home-tasks${reviewer && showAlerts ? " device-home-tasks-split" : ""}">
      ${reviewer ? `<section class="panel device-home-review" aria-labelledby="home-review-title">
        <header class="panel-head"><h2 id="home-review-title">${icon("clock")}待我审核 ${pill(reviews.length, "control")}</h2>
        ${recordFilter("全部待审", "mine")}</header>
        ${reviewItems(reviews.slice(0, taskPreviewLimit))}
      </section>` : ""}
      ${showAlerts ? `<section class="panel device-home-alerts" aria-labelledby="home-alerts-title">
        <header class="panel-head"><h2 id="home-alerts-title">${icon("bell")}${account.companyScope ? "企业到期预警" : "我的到期预警"} ${pill(due.length, "due")}</h2>
        ${link("全部预警", routes.alerts, "quiet")}</header>
        ${alertItems(due.slice(0, taskPreviewLimit))}
      </section>` : ""}
    </div>
    <section class="panel device-home-records" aria-labelledby="home-records-title">
      <header class="panel-head"><h2 id="home-records-title">最近申请</h2><div class="device-record-filters">
        ${!reviewer ? recordFilter(`待审核 ${pendingCount}`, "pending") : ""}
        ${recordFilter(`已发放 ${issuedCount}`, "issued")}
        ${link("全部记录", routes.list)}
      </div></header>
      <div data-record-results="home" role="region" aria-label="最近申请列表" tabindex="-1">${recordResults("home")}</div>
    </section>
    <details class="panel section device-guide"><summary>授权系统基本功能</summary><ul>
      <li>飞书登录，使用当前企业账号办理授权</li>
      <li>填写设备标识并生成数据码，选择产品后提交申请</li>
      <li>在工作台跟踪审核与发放状态</li>
      <li>由本单指定的主授权人或备选授权人批准发放</li>
      <li>下载 License 文件，或分享给指定同事</li>
      <li>查看到期预警并提交重新申请</li>
    </ul></details>`;
}
function hasReviewFilter() {
  return dashboard.records.some(row => row.assignedReviewer) || dashboard.authorizers.some(person => person.id === dashboard.account.id);
}
function filteredRecords() {
  const query = filters.q.trim().toLowerCase();
  return dashboard.records.filter(row =>
    (!query || [row.dataCode, row.code, row.data.device, row.applicant.name].some(value => value?.toLowerCase().includes(query))) &&
    (!filters.status || filters.status === row.state || (filters.status === "mine" && awaitingMyReview(row))) &&
    (!filters.product || selectedProducts(row.data).includes(filters.product)));
}
function recordResults(context) {
  const rows = context === "home" ? [...dashboard.records].sort((a, b) =>
    (b.history[0]?.date ?? b.updated).localeCompare(a.history[0]?.date ?? a.updated)) : filteredRecords();
  const pageCount = Math.ceil(rows.length / recordsPerPage);
  const currentPage = Math.max(1, Math.min(recordPages[context], pageCount));
  recordPages[context] = currentPage;
  const start = (currentPage - 1) * recordsPerPage;
  const emptyMessage = context === "home" ? "暂无申请记录" : undefined;
  const table = recordsTable(rows.slice(start, start + recordsPerPage), emptyMessage);
  if (pageCount < 2) return table;
  return table + `<nav class="device-pagination" aria-label="申请记录分页">
    <span>共 ${rows.length} 条记录</span>
    <div class="device-pagination-actions">
      <button class="btn" type="button" data-record-page="-1"${currentPage === 1 ? " disabled" : ""}>上一页</button>
      <span role="status">第 ${currentPage} / ${pageCount} 页</span>
      <button class="btn" type="button" data-record-page="1"${currentPage === pageCount ? " disabled" : ""}>下一页</button>
    </div>
  </nav>`;
}
function listView() {
  const statuses = [["","全部状态"], ...Object.entries(deviceStates)];
  if (hasReviewFilter()) statuses.push(["mine","待我审核"]);
  return page("申请记录", "", link("新建申请", routes.form, "primary", "plus")) + `<section class="panel">
    <div class="filters device-filters"><label class="device-search">${icon("search")}
      <input type="search" data-filter="q" aria-label="搜索申请" placeholder="搜索数据码、设备或申请人" value="${html(filters.q)}"></label>
      <select data-filter="product" aria-label="按产品筛选">${options([["","全部产品"], ...Object.entries(products)], filters.product)}</select>
      <select data-filter="status" aria-label="按状态筛选">${options(statuses, filters.status)}</select></div>
    <div id="filter-results" data-record-results="list" role="region" aria-label="申请记录列表" tabindex="-1">${recordResults("list")}</div></section>`;
}
function alertsView() {
  return page("到期预警", "固定期限的授权从到期日前一个自然月开始提醒。关联的新授权发放后，原预警自动清除。") +
    `<section class="panel device-alert-panel"><header class="panel-head"><h2>${dashboard.account.companyScope ? "本企业待续期设备" : "我的待续期设备"}</h2></header>${alertItems(dashboard.alerts)}</section>`;
}
function alertDetailView() {
  const {id, code, data, state} = alertDetail;
  const style = {due:"due", expired:"failed", renewed:"issued"}[state];
  return `<div class="back">${link("返回到期预警", routes.alerts, "quiet")}</div>` +
    page(html(data.device), html(code), state === "renewed" ? "" : link("重新申请", renewLink(id), "primary")) +
    `<div class="device-alert-panel">${section("到期预警",
      `<div class="device-detail-status">${pill(deviceAlertLabels[state], style)}</div>` +
      facts([["到期日", data.end]]) + `<p class="device-product-label">授权产品</p>${productsFor(alertDetail)}`)}</div>`;
}
function cardInboxUrl() {
  const recipientView = ["reviewer", "backup"].includes(dashboard.account.id) ? dashboard.account.id : "applicant";
  return "/review-inbox?view=" + recipientView;
}
function noticesView() {
  return page("授权消息", "", dashboard.account.demo ? link("打开卡片模拟器", cardInboxUrl(), "primary") : "") +
    `<div class="device-notices">${notices.length ? notices.map(notice => `<article class="panel section">
      <header class="section-title"><h2>${deviceNoticeTitles[notice.event]}</h2>
      <p>${html(dateTime.format(new Date(notice.at)))}</p></header>
      ${notice.backupNotice ? '<p class="notice">你是本单的备选授权人</p>' : ""}
      <p><strong>${html(notice.applicant)}</strong> · ${html(notice.device)}</p>
      <p class="notice-products">${html(notice.products.join("、"))}</p>
      ${notice.event === "expiry" ? `<p>到期日 <time datetime="${html(notice.end)}">${html(notice.end)}</time></p>` : ""}
      ${link(deviceNoticeAction(notice.event), deviceNoticeFragment(notice.event, notice.id), "quiet")}</article>`).join("") : `<section class="panel">${empty("暂无授权消息")}</section>`}</div>`;
}

function field(label, key, value = "", {type = "text", max = 120, placeholder = "", wide = false, required = true, readOnly = false, choices, autocomplete} = {}) {
  const attrs = `id="field-${key}" name="${key}" aria-describedby="error-${key}"${required ? ' aria-required="true"' : ""}`;
  const control = choices ? `<select ${attrs}>${options(choices, value)}</select>`
    : type === "textarea" ? `<textarea ${attrs} maxlength="${max}" rows="4" placeholder="${placeholder}">${html(value)}</textarea>`
    : `<input ${attrs} type="${type}" value="${html(value)}" maxlength="${max}" placeholder="${placeholder}"${readOnly ? " readonly" : ""}
      ${key === "days" ? 'inputmode="numeric"' : ""}${autocomplete ? ` autocomplete="${autocomplete}"` : ""}>`;
  return `<div class="field${wide ? " wide" : ""}"><label for="field-${key}">${label}${required ? '<span class="req" aria-hidden="true">*</span>' : ""}</label>
    ${control}<p class="field-error" id="error-${key}"></p></div>`;
}
function formView() {
  const {account, authorizers, today} = dashboard;
  const draft = source?.data ?? {};
  const nextDay = validDate(draft.end) && draft.end >= today ? addDays(draft.end, 1) : today;
  const start = validDate(nextDay) ? nextDay : today;
  const people = [["","请选择授权人"], ...authorizers.map(({id, name}) => [id, name])];
  const basic = `<div class="fields">
    ${field("申请人姓名", "applicant", account.name, {readOnly:true, required:false})}
    ${field("申请人邮箱", "email", account.email, {type:"email", max:254, readOnly:Boolean(account.email), placeholder:"请输入联系邮箱"})}
    ${field("申请设备", "device", draft.device, {wide:true, placeholder:"请输入设备名称", autocomplete:"off"})}
    ${field("主授权人", "recipientId", draft.recipientId, {choices:people})}
    ${field("备选授权人", "backupId", draft.backupId, {choices:people})}
    </div>`;
  const identifierPlaceholders = {processorId:"输入处理器 ID", serialNumber:"输入 BIOS 序列号", uuid:"输入设备 UUID"};
  const data = `<div class="fields">${identifierFields.map(([key, label]) =>
    field(label, key, draft[key], {max:128, autocomplete:"off", placeholder:identifierPlaceholders[key]})).join("")}</div>
    <div class="data-preview"><span class="tile">${icon("code")}</span><div><strong id="data-code-label">设备数据码</strong>
      <output id="data-code" aria-labelledby="data-code-label" aria-live="polite" for="${identifierFields.map(([key]) => "field-" + key).join(" ")}">${dataCodeHint}</output></div></div>`;
  const productChoices = `<div class="choices" role="group" aria-label="申请产品">${Object.entries(products).map(([key, label]) =>
    `<label class="choice"><input type="checkbox" name="products" value="${key}"${selectedProducts(draft).includes(key) ? " checked" : ""} aria-describedby="error-products"><strong>${label}</strong></label>`).join("")}</div>
    <p class="field-error" id="error-products"></p>`;
  const term = `<div class="fields">
    ${field("期望生效日", "start", start, {type:"date"})}
    ${field("生效时间", "time", draft.time || "09:00", {type:"time"})}
    <label class="term-permanent device-permanent wide"><input type="checkbox" name="permanent">永久授权</label>
    </div><div class="fields" id="fixed-term">
    ${field("授权天数", "days", "", {required:false, max:8, placeholder:"请输入正整数"})}
    ${field("期望到期日", "end", "", {type:"date"})}
    <p class="field-help wide">生效日计为第 1 天，天数与到期日自动换算。</p>
    </div>`;
  return page(source ? "重新申请设备授权" : "新建设备授权申请", "", link("返回工作台", "/", "")) +
    `<form id="application-form" class="device-form" novalidate>
      <div class="form-grid"><div class="stack">
        ${source ? `<div class="notice">原申请 ${html(source.code)} · ${html(source.data.device)}<p class="field-error" id="error-reference"></p></div>` : ""}
        ${section("设备与申请人", basic)}
        ${section("设备标识", data, source && !draft.processorId ? "请补填三项设备标识，生成本次申请的数据码。" : "")}
      </div><aside class="stack">
        ${section("申请产品", productChoices, "可同时选择多个产品。")}
        ${section("授权期限", term, "时间采用北京时间。")}
        ${section("申请说明", field("申请说明", "notes", "", {type:"textarea", max:500, placeholder:"填写本次申请的原因及需要说明的事项"}))}
        <div class="panel form-actions actions"><span id="submit-error" class="field-error" role="alert"></span><button type="submit" class="btn primary">申请</button></div>
      </aside></div></form>`;
}
function formValues(node) {
  const fields = new FormData(node);
  return {...Object.fromEntries(fields), permanent:fields.has("permanent"), products:fields.getAll("products"), reference:source?.id ?? ""};
}
async function updateDataCode(node) {
  const version = ++codeVersion;
  const code = await deviceDataCode(formValues(node));
  if (node.isConnected && version === codeVersion) {
    const output = document.querySelector("#data-code");
    output.textContent = code || dataCodeHint;
    output.classList.toggle("data-id", Boolean(code));
  }
}
function updateTerm(node, changed) {
  const {permanent, start, end, days} = node.elements;
  document.querySelector("#fixed-term").hidden = permanent.checked;
  end.disabled = days.disabled = permanent.checked;
  if (changed === "days" || changed === "end") node.dataset.termBasis = changed;
  if (permanent.checked) return;
  if (node.dataset.termBasis === "days") end.value = endForDays(start.value, days.value);
  else days.value = String(termDays(start.value, end.value) ?? "");
}
function facts(items) {
  return `<dl class="facts device-facts">${items.map(([label, value, wide]) =>
    `<div${wide ? ' class="wide"' : ""}><dt>${html(label)}</dt><dd>${html(value || "—")}</dd></div>`).join("")}</dl>`;
}
function detailView() {
  const row = detail;
  const {data} = row;
  const hasIdentifiers = Object.hasOwn(data, "processorId");
  const deviceFacts = hasIdentifiers
    ? identifierFields.map(([key, label]) => [label, data[key]])
    : ["data1", "data2", "data3", "data4"].map((key, index) => [`关联数据 ${index + 1}`, data[key]]);
  const original = dashboard.records.find(record => record.id === data.reference);
  const approval = row.state === "issued" ? row.history.findLast(entry => entry.label === "批准并发放") : null;
  const approve = row.canApprove || (row.assignedReviewer && row.issuing)
    ? `<button class="btn primary" data-action="approve" type="button"${row.issuing ? " disabled" : ""}>${row.issuing ? "正在发放" : "批准授权"}</button>` : "";
  const files = row.downloadName ? section("授权文件",
    `<p class="device-filename">${icon("file")}<strong>${html(row.downloadName)}</strong></p>
    <div class="device-file-actions">${download("下载文件", itemApi(row.id) + "/license", "primary")}
    <button class="btn" data-action="share" type="button">${icon("link")}分享文件</button></div>`) : "";
  return `<div class="back">${link("返回工作台", "/", "quiet")}</div>` +
    page(html(data.device), html(row.code), approve) + `<div class="details-grid">
      <div class="stack">${section("申请信息", facts([
        ["申请人姓名", row.applicant.name], ["申请人邮箱", row.applicant.email], ["申请设备", data.device, true],
        ["主授权人", data.recipientName], ["备选授权人", data.backupName],
        ...(data.reference ? [["关联原申请", original?.code ?? data.reference, true]] : []),
        ["申请说明", data.notes, true]
      ]))}
      ${section(hasIdentifiers ? "设备标识" : "历史设备数据", facts([...deviceFacts, ["设备数据码", row.dataCode]]))}</div>
      <aside class="stack">${section("授权信息", `<div class="device-detail-status">${statePill(row)}</div>` +
        facts([["授权期限", deviceTermLabel(data), true], ...(data.permanent ? [] : [["授权天数", durationLabel(data), true]]),
          ...(approval ? [["实际批准人", approval.who], ["批准时间", dateTime.format(new Date(approval.date))]] : [])]) +
        `<p class="device-product-label">申请产品</p>${productsFor(row)}<p class="field-error" id="issue-error" role="alert"></p>`)}
        ${files}${row.ownedByMe && deviceAlert(row, dashboard.today) ? section("到期预警",
          `<div class="device-file-actions">${link("查看预警", deviceAlertFragment(row.id), "quiet")}
          ${link("重新申请", renewLink(row.id), "primary")}</div>`) : ""}
        ${section("处理记录", `<ol class="history">${[...row.history].reverse().map(entry =>
          `<li><strong>${html(entry.label)}</strong><small>${html(entry.who)} · ${html(dateTime.format(new Date(entry.date)))}</small></li>`).join("")}</ol>`)}
      </aside></div>`;
}
function shareView() {
  return page("授权文件分享") + section("下载文件",
    `<p class="device-filename">${icon("file")}<strong>${html(shared.filename)}</strong></p>
    <p class="field-help">链接有效至 ${html(dateTime.format(new Date(shared.expiresAt)))}</p>
    <div class="device-file-actions">${download("下载文件", "/api/shares/" + shared.token + "/license", "primary")}</div>`);
}
const views = {home:homeView, list:listView, alerts:alertsView, alertDetail:alertDetailView, notices:noticesView, form:formView, detail:detailView, share:shareView};
function render(focus = false) {
  const {account} = dashboard;
  const navigation = [["home","home"],["list","file"],["alerts","bell"],["notices","mail"]];
  const demoInbox = account.demo && ["applicant", "reviewer", "backup"].includes(account.id);
  const moduleOpen = app.querySelector(".device-module")?.open ?? true;
  app.innerHTML = `<div class="shell"><aside class="side">
    <a href="/" class="identity"><span class="mark">${icon("grid")}</span><strong>功能中心</strong></a>
    <nav class="nav device-nav" aria-label="功能导航">
      <details class="device-module"${moduleOpen ? " open" : ""}>
        <summary>${icon("shield")}<span>设备授权中心</span>${icon("chevron")}</summary>
        <div class="device-module-links">${navigation.map(([key, glyph]) =>
          `<a href="${key === "notices" && demoInbox ? cardInboxUrl() : routes[key] || "/"}"${view === key ? ' aria-current="page"' : ""}>${icon(glyph)}${titles[key]}</a>`).join("")}</div>
      </details>
    </nav>
    ${account.demo ? `<div class="side-bottom"><label for="demo-identity">演示身份</label>
    <select id="demo-identity">${options(dashboard.identities.map(person => [person.id, `${roles[person.id]} · ${person.name}`]), identity)}</select></div>` : ""}
    </aside><div><header class="topbar"><div class="breadcrumbs">设备授权中心 <span class="device-crumb">/</span> <strong>${titles[view]}</strong></div>
    <div class="profile"><span class="avatar" aria-hidden="true">${html(account.name.slice(0,1))}</span><span>${html(account.name)}</span></div></header>
    <main id="main" class="main">${account.demo ? '<div class="device-demo"><span></span>演示环境</div>' : ""}
    ${routeError ? page("无法打开此页面") + `<section class="panel section"><p>${html(routeError)}</p>
      <div class="device-file-actions">${link("返回工作台", "/", "primary")}</div></section>` : views[view]()}
    </main></div></div>`;
  if (!routeError && view === "form") void updateDataCode(document.querySelector("#application-form"));
  if (focus) {
    window.scrollTo({top:0});
    app.querySelector("h1")?.focus({preventScroll:true});
  }
}
async function navigate(focus = true) {
  const version = ++routeVersion;
  const hash = location.hash;
  if (hash === "#main") { app.querySelector("h1")?.focus(); return; }
  let next = Object.keys(routes).find(key => routes[key] === hash) ?? "home";
  let pageData;
  let message;
  const match = /^#\/authorization\/(records|reminders|reapply|share)\/([^/]+)$/.exec(hash);
  try {
    if (match) {
      next = {records:"detail", reminders:"alertDetail", reapply:"form", share:"share"}[match[1]];
      const id = decodeURIComponent(match[2]);
      if (next === "share") {
        pageData = await api("/api/shares/" + encodeURIComponent(id));
        pageData.token = encodeURIComponent(id);
      } else {
        if (next === "form" || next === "alertDetail") {
          pageData = await api(itemApi(id) + "/alert");
          if (next === "form" && pageData.state === "renewed") throw new Error("原授权已重新授权。");
        }
        if (next === "form" || next === "detail") pageData = await api(itemApi(id));
      }
    } else if (next === "notices") pageData = await api("/api/notices");
    else if (["home","list","alerts"].includes(next)) pageData = await api("/api/dashboard");
  } catch (error) { message = error.message; }
  if (version !== routeVersion) return;
  view = next;
  routeError = message;
  source = next === "form" ? pageData : undefined;
  if (next === "form") formId = crypto.randomUUID();
  if (next === "detail") detail = pageData;
  if (next === "alertDetail") alertDetail = pageData;
  if (next === "share") shared = pageData;
  if (next === "notices") notices = pageData;
  if (["home","list","alerts"].includes(next) && pageData) dashboard = pageData;
  render(focus);
}
async function refreshDashboard() {
  if (refreshing || busy || document.hidden || dialog.open || !["home","alerts","list"].includes(view)) return;
  const filterResults = view === "list" && document.activeElement.matches("[data-filter]") ? app.querySelector("#filter-results") : null;
  if (!filterResults && app.contains(document.activeElement) && document.activeElement.matches("input,select,button,a,summary")) return;
  const previous = dashboard;
  const version = routeVersion;
  refreshing = true;
  try {
    const next = await api("/api/dashboard");
    if (version === routeVersion && !busy && !document.hidden && !dialog.open && previous === dashboard &&
        JSON.stringify(next) !== JSON.stringify(previous)) {
      dashboard = next;
      if (filterResults?.isConnected) filterResults.innerHTML = recordResults("list");
      else render();
    }
  } catch {} finally { refreshing = false; }
}
async function refreshPendingDetail() {
  if (refreshing || busy || document.hidden || view !== "detail" || detail?.state !== "pending") return;
  const previous = detail;
  const version = routeVersion;
  refreshing = true;
  try {
    const next = await api(itemApi(previous.id));
    if (version === routeVersion && !busy && !document.hidden && previous === detail &&
        (next.state !== previous.state || next.issuing !== previous.issuing)) {
      detail = next;
      render();
    }
  } catch {} finally { refreshing = false; }
}
function showErrors(node, errors) {
  node.querySelectorAll("[aria-invalid]").forEach(control => control.removeAttribute("aria-invalid"));
  node.querySelectorAll(".field-error").forEach(target => { target.textContent = ""; });
  let first;
  for (const [key, message] of Object.entries(errors)) {
    const control = node.querySelector(`[name="${key}"]`);
    const target = document.getElementById(`error-${key}`);
    if (target) target.textContent = message;
    if (control) { control.setAttribute("aria-invalid", "true"); first ??= control; }
  }
  first?.focus();
}
async function submitForm(node) {
  const data = formValues(node);
  const errors = deviceApplicationErrors(cleanDeviceApplication(data, dashboard.account), dashboard.authorizers);
  if (Object.keys(errors).length) return showErrors(node, errors);
  const control = node.querySelector('[type="submit"]');
  busy = control.disabled = true;
  control.textContent = "正在提交";
  document.querySelector("#submit-error").textContent = "";
  try {
    await api("/api/applications", {id:formId, data});
    recordPages.home = 1;
    setLocation("");
    announce("申请已提交，等待审核。");
  } catch (error) {
    if (error.fields) showErrors(node, error.fields);
    else node.querySelector("#submit-error").textContent = error.message;
  } finally {
    busy = control.disabled = false;
    control.textContent = "申请";
  }
}
async function openShare() {
  const people = await api(itemApi(detail.id) + "/share");
  dialog.innerHTML = `<header class="modal-head"><h2 id="dialog-title">分享授权文件</h2></header>
    <div class="modal-body stack">
      ${people.length ? `<div class="field"><label for="share-person">分享给</label>
        <select id="share-person">${options([["","请选择同事"], ...people.map(person => [person.id, person.name])])}</select></div>
        <p class="field-help">指定成员登录后可下载此文件。复制链接后，可发送到飞书会话。</p>
        <div id="share-result" hidden><label for="share-url">分享链接</label><input id="share-url" type="url" readonly><p class="field-help" id="share-expiry"></p></div>`
        : "<p>当前没有可选择的成员。同事首次登录应用后即可出现在名单中。</p>"}
      <p class="field-error" id="share-error" role="alert"></p>
    </div><div class="modal-foot actions"><button class="btn" data-action="close-share" type="button">关闭</button>
    ${people.length ? '<button class="btn primary" data-action="copy-share" type="button">复制链接</button>' : ""}</div>`;
  dialog.showModal();
}
async function copyShare() {
  const recipientId = dialog.querySelector("#share-person").value;
  if (!recipientId) throw new Error("请选择一位同事。");
  const share = await api(itemApi(detail.id) + "/share", {recipientId});
  const url = new URL(share.fragment, location.origin).href;
  const input = dialog.querySelector("#share-url");
  input.value = url;
  dialog.querySelector("#share-result").hidden = false;
  dialog.querySelector("#share-expiry").textContent = "有效至 " + dateTime.format(new Date(share.expiresAt));
  try {
    await navigator.clipboard.writeText(url);
    announce("链接已复制，可粘贴到飞书会话。");
  } catch {
    input.focus();
    input.select();
    announce("请复制输入框中的分享链接。");
  }
}
document.addEventListener("input", event => {
  const input = event.target;
  if (input.dataset.filter) {
    filters[input.dataset.filter] = input.value;
    recordPages.list = 1;
    document.querySelector("#filter-results").innerHTML = recordResults("list");
  }
  const node = input.form;
  if (node?.id !== "application-form") return;
  input.removeAttribute("aria-invalid");
  const error = document.getElementById("error-" + input.name);
  if (error) error.textContent = "";
  if (Object.hasOwn(deviceIdentifiers, input.name)) void updateDataCode(node);
  if (["start","end","days","permanent"].includes(input.name)) updateTerm(node, input.name);
});
document.addEventListener("submit", event => {
  if (event.target.id !== "application-form") return;
  event.preventDefault();
  if (!busy) void submitForm(event.target);
});
document.addEventListener("change", async event => {
  if (event.target.id === "share-person") {
    dialog.querySelector("#share-result").hidden = true;
    dialog.querySelector("#share-error").textContent = "";
  }
  if (event.target.id !== "demo-identity") return;
  if (busy) { event.target.value = identity; return; }
  const value = event.target.value;
  identity = value;
  try { sessionStorage.setItem("device-identity", value); } catch {}
  try {
    const next = await api("/api/dashboard");
    if (value !== identity) return;
    recordPages.home = recordPages.list = 1;
    dashboard = next;
    await navigate();
  } catch (error) {
    identity = dashboard.account.id;
    event.target.value = identity;
    try { sessionStorage.setItem("device-identity", identity); } catch {}
    announce(error.message);
  }
});
document.addEventListener("click", async event => {
  const rootLink = event.target.closest('a[href="/"],a[href^="#/authorization/"]');
  if (rootLink && !event.ctrlKey && !event.metaKey && !event.shiftKey && event.button === 0) {
    event.preventDefault();
    if (!busy) {
      if (view === "home" && rootLink.hash === routes.list) {
        filters.q = filters.product = filters.status = "";
        recordPages.list = 1;
      }
      setLocation(rootLink.hash);
    }
    return;
  }
  const filter = event.target.closest("[data-record-filter]");
  if (filter) {
    if (!busy) {
      filters.q = filters.product = "";
      filters.status = filter.dataset.recordFilter;
      recordPages.list = 1;
      setLocation(routes.list);
    }
    return;
  }
  const pageButton = event.target.closest("[data-record-page]");
  if (pageButton) {
    if (busy || pageButton.disabled) return;
    const results = pageButton.closest("[data-record-results]");
    const context = results.dataset.recordResults;
    recordPages[context] += Number(pageButton.dataset.recordPage);
    results.innerHTML = recordResults(context);
    results.focus({preventScroll:true});
    results.scrollIntoView({block:"start"});
    return;
  }
  const control = event.target.closest("[data-action]");
  if (!control || busy) return;
  const {action} = control.dataset;
  if (action === "close-share") { dialog.close(); return; }
  busy = control.disabled = true;
  if (action === "approve") {
    control.textContent = "正在发放";
    document.querySelector("#issue-error").textContent = "";
  }
  try {
    if (action === "approve") {
      const result = await api(itemApi(detail.id) + "/approve", {});
      await navigate(false);
      if (result.state === "issued") announce("授权已发放。");
    }
    if (action === "share") await openShare();
    if (action === "copy-share") await copyShare();
  } catch (error) {
    const target = document.getElementById(action === "approve" ? "issue-error" : "share-error");
    if (target) target.textContent = error.message;
    else announce(error.message);
  } finally {
    busy = control.disabled = false;
    if (action === "approve") control.textContent = "批准授权";
  }
});
dialog.addEventListener("cancel", event => { if (busy) event.preventDefault(); });

const feishuSdk = "https://lf-scm-cn.feishucdn.com/lark/op/h5-js-sdk-1.5.44.js";
async function signInInsideFeishu() {
  if (!/Feishu|Lark/i.test(navigator.userAgent)) return false;
  const configResponse = await fetch("/auth/feishu/client");
  if (!configResponse.ok) return false;
  const config = await configResponse.json();
  const login = new Promise(resolve => {
    const timeout = setTimeout(() => resolve(false), 6000);
    const finish = value => { clearTimeout(timeout); resolve(value); };
    const script = document.createElement("script");
    script.src = feishuSdk;
    script.onerror = () => finish(false);
    script.onload = () => {
      if (!window.h5sdk?.ready) { finish(false); return; }
      window.h5sdk.ready(() => {
        if (!window.tt?.requestAccess) { finish(false); return; }
        window.tt.requestAccess({appID:config.appId, scopeList:config.scopes, state:config.state, success:finish, fail:() => finish(false)});
      });
    };
    document.head.appendChild(script);
  });
  const result = await login;
  if (!result?.code) return false;
  const response = await fetch("/auth/feishu/client", {
    method:"POST", headers:{"Content-Type":"application/json", "x-license-action":"1"},
    body:JSON.stringify({code:result.code, state:result.state || config.state})
  });
  return response.ok;
}
function loginScreen(provider) {
  const feishu = provider === "feishu";
  const href = feishu ? "/auth/feishu/start?" + new URLSearchParams({return:"/" + location.hash})
    : "/signin-with-chatgpt?" + new URLSearchParams({return_to:location.pathname + location.search + location.hash});
  const label = feishu ? "使用飞书账号登录" : "使用 ChatGPT 账号登录";
  const description = feishu ? "登录后申请授权、处理审批或下载授权文件。" : "登录 ChatGPT 后即可体验设备申请、审批和文件下载。";
  app.innerHTML = `<main id="main" class="login-shell"><section class="panel">
    <span class="mark">${icon("shield")}</span><h1>License 设备授权</h1>
    <p>${description}</p><a class="btn primary" href="${html(href)}"${feishu ? "" : ' target="_top"'}>${label}</a></section></main>`;
}
try {
  dashboard = await api("/api/dashboard");
} catch (error) {
  if (error.status === 401 && ["feishu", "chatgpt"].includes(error.signIn)) {
    loginScreen(error.signIn);
    if (error.signIn === "feishu") {
      try {
        if (await signInInsideFeishu()) dashboard = await api("/api/dashboard");
      } catch {}
    }
  } else {
    app.innerHTML = `<main class="login-shell"><section class="panel"><h1>授权中心暂时无法打开</h1><p>${html(error.message)}</p></section></main>`;
  }
}
if (dashboard) {
  if (dashboard.account.demo && linkedIdentity === dashboard.account.id) {
    try { sessionStorage.setItem("device-identity", identity); } catch {}
    const address = new URL(location.href);
    address.searchParams.delete("demoIdentity");
    history.replaceState(history.state, "", address);
  }
  window.addEventListener("popstate", () => void navigate());
  window.addEventListener("hashchange", () => void navigate());
  document.addEventListener("visibilitychange", refreshDashboard);
  document.addEventListener("visibilitychange", refreshPendingDetail);
  setInterval(refreshDashboard, 30000);
  setInterval(refreshPendingDetail, 2000);
  await navigate(false);
}
