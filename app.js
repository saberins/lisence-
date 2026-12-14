'use strict';

const { USERS, PRIMARY_APPROVER, BACKUP_CANDIDATES, HUNDRED_YEAR_TERM, PRODUCTS, today, dateOffset, applicationTerm,
  makeCode, licenseText, licenseFileName } = window.LicenseDomain;
const STATE_KEY = 'license-prototype-fresh-v1';
const BACKUP_SETTING_KEY = 'license-prototype-backup-selection-v1';
const RECORDS_PER_PAGE = 8;
const serverMode = location.protocol === 'http:' || location.protocol === 'https:';

const main = document.querySelector('#main-content');
const role = document.querySelector('#role');
const navigation = document.querySelector('#navigation');
const toast = document.querySelector('#toast');
let currentUser = serverMode ? null : 'lin';
let searchQuery = '';
let statusFilter = 'all';
let submittedFrom = '';
let submittedThrough = '';
let recordPage = 1;
let toastTimer;
let workbenchRequest = 0;
let workbenchPending = false;
let recordsRevision = 0;
let notificationRequest = 0;
let notifications = [];
let notificationState = 'loading';
let localBackups = [];
const approvalsInFlight = new Set();

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]);
}

function createRecordKey() {
  return Array.from(crypto.getRandomValues(new Uint32Array(4)),
    (part) => part.toString(16).padStart(8, '0')).join('');
}

function legacyRecordKey(date, sequence) {
  return `r-${Number(date).toString(36)}-${Number(sequence).toString(36)}`;
}

function normalizeRecordKey(key) {
  return key.replace(/^LIC-(\d{8})-(\d+)$/, (_, date, sequence) => legacyRecordKey(date, sequence));
}

function seedRecords() {
  const fixtures = [
    ['003', 'lin', '实训工位 03', [PRODUCTS[0], PRODUCTS[2]], 'pending', -1, 44],
    ['002', 'lin', '华东演示终端 01', [PRODUCTS[0]], 'issued', -42, 61],
    ['001', 'lin', '联调测试机 02', [PRODUCTS[1]], 'issued', -57, null],
    ['004', 'zhou', '研发演示机 04', [PRODUCTS[1]], 'pending', -2, 30],
  ];

  return fixtures.map(([sequence, applicant, device, products, status, offset, days]) => {
    const start = dateOffset(today(), offset);
    const processor = `DEMO-CPU-${sequence}`;
    const serial = `DEMO-BIOS-${sequence}`;
    const uuid = `f41e5548-153d-4531-a2fe-000000000${sequence}`;
    return {
      id: legacyRecordKey(start.replaceAll('-', ''), sequence),
      applicant, email: USERS[applicant].email, primary: PRIMARY_APPROVER, device, products, status,
      processor, serial, uuid, code: makeCode(processor, serial, uuid),
      start, time: '09:00', days, expiry: days ? dateOffset(start, days - 1) : '',
      created: `${start} 09:00`,
      issuedAt: status === 'issued' ? `${start} 10:30` : '',
      approvedBy: status === 'issued' ? PRIMARY_APPROVER : '',
      note: '用于设备授权流程演示。',
      replaces: '',
    };
  });
}

function getStorage() {
  try {
    const storage = window.localStorage;
    storage.getItem(STATE_KEY);
    return storage;
  } catch {
    return null;
  }
}

const storage = serverMode ? null : getStorage();

function loadRecords() {
  try {
    const saved = JSON.parse(storage?.getItem(STATE_KEY) ?? 'null');
    if (Array.isArray(saved)) {
      const updated = saved.map((record) => ({
        ...record,
        id: normalizeRecordKey(record.id),
        replaces: normalizeRecordKey(record.replaces || ''),
      }));
      if (updated.some((record, index) => record.id !== saved[index].id || record.replaces !== saved[index].replaces)) {
        try {
          storage.setItem(STATE_KEY, JSON.stringify(updated));
        } catch {
          // The conversion also works in memory when the browser blocks writes.
        }
      }
      return updated;
    }
  } catch {
    // Recreate the example records when the browser cannot read a saved copy.
  }
  return seedRecords();
}

let records = serverMode ? [] : loadRecords();

function saveRecords(nextRecords) {
  storage?.setItem(STATE_KEY, JSON.stringify(nextRecords));
  records = nextRecords;
  recordsRevision++;
}

function localBackupSelection() {
  if (!storage) return localBackups;
  const value = storage.getItem(BACKUP_SETTING_KEY);
  if (BACKUP_CANDIDATES.includes(value)) return [value];
  try {
    const saved = JSON.parse(value);
    return Array.isArray(saved) ? [...new Set(saved.filter((id) => BACKUP_CANDIDATES.includes(id)))] : [];
  } catch {
    return [];
  }
}

function showToast(message) {
  window.clearTimeout(toastTimer);
  toast.textContent = message;
  toast.hidden = false;
  toastTimer = window.setTimeout(() => { toast.hidden = true; }, 3500);
}

async function requestApi(path, body) {
  const options = body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  };
  let response;
  try {
    response = await fetch(`/api${path}`, options);
  } catch {
    throw new Error('无法连接测试服务，请检查网络后重试。');
  }
  if (!response.ok) {
    const { message } = await response.json().catch(() => ({}));
    const error = new Error(message || '测试服务暂时不可用，请重试。');
    error.status = response.status;
    throw error;
  }
  return response;
}

async function refreshWorkbench({ quiet = false } = {}) {
  if (quiet && (workbenchPending || !document.querySelector('#record-results') || document.querySelector('#reject-dialog[open]'))) return;
  const request = ++workbenchRequest;
  const revision = recordsRevision;
  workbenchPending = true;
  try {
    const response = await requestApi('/workbench');
    const data = await response.json();
    if (request !== workbenchRequest) return;
    if (currentUser === data.user && quiet) {
      if (revision === recordsRevision && !document.querySelector('#reject-dialog[open]')
          && JSON.stringify(records) !== JSON.stringify(data.records)) {
        records = data.records;
        refreshVisibleResults();
      }
      return;
    }
    if (currentUser !== data.user) {
      notificationRequest++;
      notifications = [];
      notificationState = 'loading';
      resetRecordFilters();
    }
    if (currentUser !== data.user || revision === recordsRevision) records = data.records;
    currentUser = data.user;
    render();
    if (currentUser) refreshNotifications();
  } catch {
    if (request !== workbenchRequest || quiet) return;
    if (currentUser) showToast('暂时无法刷新，请检查测试服务后重试。');
    else renderLogin('暂时无法连接测试服务。');
  } finally {
    if (request === workbenchRequest) workbenchPending = false;
  }
}

function renderLogin(message = '') {
  navigation.hidden = true;
  navigation.innerHTML = '';
  main.innerHTML = `
    <section class="panel section-pad login-panel" aria-labelledby="login-title">
      <header class="page-heading"><h1 id="login-title">登录设备授权工作台</h1><p>请选择测试身份并输入对应的测试密码。</p></header>
      <form class="login-form" id="login-form">
        <label class="field" for="login-account">测试账号
          <select class="control" id="login-account" name="account">
            ${['lin', PRIMARY_APPROVER, ...BACKUP_CANDIDATES].map((key) => `<option value="${key}">${USERS[key].name} · ${USERS[key].role}</option>`).join('')}
          </select>
        </label>
        <label class="field" for="login-password">测试密码
          <input class="control" id="login-password" name="password" type="password" autocomplete="current-password" required>
        </label>
        <p class="form-error" id="login-error" role="alert"${message ? '' : ' hidden'}>${escapeHtml(message)}</p>
        <button class="button button-primary" type="submit">登录</button>
      </form>
    </section>`;

  const form = document.querySelector('#login-form');
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = form.querySelector('button');
    button.disabled = true;
    try {
      await requestApi('/login', Object.fromEntries(new FormData(form)));
    } catch (error) {
      const errorText = form.querySelector('#login-error');
      errorText.textContent = error.message;
      errorText.hidden = false;
      button.disabled = false;
      return;
    }
    await refreshWorkbench();
  });
}

function route() {
  const [page, key = ''] = location.hash.slice(1).split('/');
  if (serverMode && page === 'messages') return { page, id: '' };
  if (page === 'backup-approver') return { page, id: '' };
  if (page === 'apply') {
    if (key) history.replaceState(null, '', '#apply');
    return { page, id: '' };
  }
  if (page === 'home' || page === 'request') {
    return { page: 'home', id: normalizeRecordKey(key) };
  }
  return { page: 'home', id: '' };
}

function go(page, id = '') {
  const destination = `#${page}${id ? `/${id}` : ''}`;
  if (location.hash === destination) {
    render();
  } else {
    location.hash = destination;
  }
}

function canView(record) {
  return currentUser === record.applicant || currentUser === PRIMARY_APPROVER || assignedToCurrentUser(record);
}

function assignedToCurrentUser(record) {
  return currentUser === record.primary || backupApproversFor(record).includes(currentUser);
}

function backupApproversFor(record) {
  return record.backups ?? (record.backup ? [record.backup] : []);
}

function canReview(record) {
  return record.status === 'pending' && assignedToCurrentUser(record);
}

function canDownload(record) {
  return currentUser === record.applicant && record.status === 'issued';
}

function statusBadge(status) {
  if (status === 'issued') return '<span class="status status-issued">已发放</span>';
  if (status === 'rejected') return '<span class="status status-rejected">已驳回</span>';
  return '<span class="status status-pending">待审核</span>';
}

function authorizationDaysText(record) {
  if (record.term === HUNDRED_YEAR_TERM) return '100 年';
  return record.days ? `${record.days} 天` : '永久';
}

function pageHeader(title, description = '') {
  return `
    <header class="page-heading">
      <a class="button button-text back-link" href="#home">返回首页</a>
      <h1>${escapeHtml(title)}</h1>
      ${description ? `<p>${escapeHtml(description)}</p>` : ''}
    </header>`;
}

function drawNavigation(page) {
  navigation.hidden = false;
  navigation.innerHTML = `
    <details class="module-menu">
      <summary class="module-trigger">
        授权中心
        ${serverMode ? '<span class="notification-count" id="notification-count" aria-hidden="true" hidden></span>' : ''}
        <span class="module-chevron" aria-hidden="true"></span>
      </summary>
      <ul class="module-links">
        <li><a class="nav-link" href="#home"${page === 'home' ? ' aria-current="page"' : ''}>
          <span class="nav-icon icon-grid" aria-hidden="true"></span>授权首页
        </a></li>
        ${currentUser === 'lin' ? `
          <li><a class="nav-link" href="#apply"${page === 'apply' ? ' aria-current="page"' : ''}>
            <span class="nav-icon icon-add" aria-hidden="true"></span>新建申请
          </a></li>` : ''}
        ${currentUser === PRIMARY_APPROVER ? `
          <li><a class="nav-link" href="#backup-approver"${page === 'backup-approver' ? ' aria-current="page"' : ''}>
            <span class="nav-icon icon-backup" aria-hidden="true"></span>添加审批人
          </a></li>` : ''}
        ${serverMode ? `
          <li><a class="nav-link" href="#messages"${page === 'messages' ? ' aria-current="page"' : ''}>
            <span class="nav-icon icon-message" aria-hidden="true"></span>消息卡片
          </a></li>` : ''}
      </ul>
    </details>`;
  document.querySelector('#current-avatar').textContent = USERS[currentUser].name[0];
  updateNotificationCount();
}

function updateNotificationCount() {
  const badge = document.querySelector('#notification-count');
  if (!badge) return;
  const unread = notifications.filter((notice) => !notice.read).length;
  badge.hidden = !unread;
  badge.textContent = unread > 99 ? '99+' : String(unread);
  const trigger = badge.closest('summary');
  if (unread) trigger.setAttribute('aria-label', `授权中心，${unread} 条未读消息`);
  else trigger.removeAttribute('aria-label');
}

async function refreshNotifications() {
  const request = ++notificationRequest;
  try {
    const response = await requestApi('/notifications');
    const data = await response.json();
    if (request !== notificationRequest) return;

    const changed = notificationState !== 'ready' || JSON.stringify(notifications) !== JSON.stringify(data.notifications);
    notifications = data.notifications;
    notificationState = 'ready';
    if (changed) {
      updateNotificationCount();
      updateNotificationList();
    }
  } catch {
    if (request !== notificationRequest || notificationState === 'ready') return;
    notificationState = 'error';
    updateNotificationList();
  }
}

function updateNotificationList() {
  const list = document.querySelector('#notification-list');
  if (!list) return;

  if (notificationState === 'loading') {
    list.innerHTML = '<p class="panel section-pad panel-note">正在读取消息卡片…</p>';
  } else if (notificationState === 'error') {
    list.innerHTML = '<p class="panel section-pad panel-note">暂时无法读取消息卡片，请刷新重试。</p>';
  } else if (!notifications.length) {
    list.innerHTML = '<p class="panel section-pad panel-note">你还没有收到设备授权消息。</p>';
  } else {
    list.innerHTML = notifications.map((notice) => {
      const { header, body } = notice.card;
      const [details, button] = body.elements;
      const link = new URL(button.behaviors[0].default_url);
      const internal = link.origin === location.origin;
      const opensApproval = link.origin === 'https://applink.feishu.cn' && link.pathname === '/client/mini_program/open';
      const href = internal ? link.hash : link.href;
      const tone = { blue: 'review', green: 'issued', red: 'rejected' }[header.template];
      return `
        <li class="panel notification-card ${tone}">
          <div class="notification-header">
            <h2 class="panel-title">${escapeHtml(header.title.content)}</h2>
            ${notice.read ? '' : '<span class="notification-unread">未读</span>'}
          </div>
          <div class="notification-content">
            <dl class="notification-details">
              ${details.text.content.split('\n').map((line) => {
                const separator = line.indexOf('　');
                return `<div><dt>${escapeHtml(line.slice(0, separator))}</dt><dd>${escapeHtml(line.slice(separator + 1))}</dd></div>`;
              }).join('')}
            </dl>
            <div class="notification-footer">
              ${internal || opensApproval ? `<a class="button button-primary" href="${escapeHtml(href)}" data-notification-id="${escapeHtml(notice.id)}">${escapeHtml(button.text.content)}</a>` : ''}
            </div>
          </div>
        </li>`;
    }).join('');
  }
}

function renderNotifications() {
  main.innerHTML = `
    <header class="page-heading notification-heading">
      <div><h1>消息卡片</h1><p>查看新申请提醒和授权发放通知。</p></div>
      <button class="button button-secondary" id="refresh-notifications" type="button">刷新消息</button>
    </header>
    <ul id="notification-list" class="notification-list" aria-label="设备授权消息"></ul>`;
  document.querySelector('#refresh-notifications').addEventListener('click', refreshNotifications);
  updateNotificationList();
}

function drawRecordCard(record) {
  const id = escapeHtml(record.id);
  const device = escapeHtml(record.device);
  const isApproving = approvalsInFlight.has(record.id);
  const disabled = isApproving ? ' disabled' : '';
  const hasFixedDays = record.term !== HUNDRED_YEAR_TERM && Boolean(record.days);
  const backupNames = backupApproversFor(record).map((id) => USERS[id]?.name || id).join('、');
  const downloadable = canDownload(record);
  const actions = canReview(record) ? `
    <button class="button button-primary" type="button" data-approve="${id}"${disabled}>${isApproving ? '正在发放' : '批准授权'}</button>
    <button class="button button-danger" type="button" data-reject="${id}" aria-haspopup="dialog"${disabled}>驳回申请</button>`
    : downloadable ? `<button class="button button-primary" type="button" data-download="${id}">下载文件</button>` : '';

  return `
    <li class="record-card${downloadable ? ' record-card-with-download' : ''}" id="record-${id}" aria-labelledby="site-label-${id} site-${id}" tabindex="-1">
      <header class="record-card-header">
        <div class="record-site">
          <span class="record-site-label" id="site-label-${id}">现场</span>
          <h3 id="site-${id}">${device}</h3>
        </div>
        ${statusBadge(record.status)}
      </header>
      <dl class="record-fields">
        ${recordField('申请人', USERS[record.applicant].name)}
        <div><dt>提交时间</dt><dd><time datetime="${escapeHtml(record.created.replace(' ', 'T'))}">${escapeHtml(record.created)}</time></dd></div>
        <div><dt>授权天数</dt><dd>
          ${escapeHtml(authorizationDaysText(record))}${hasFixedDays ? '<span class="record-term-type">固定天数</span>' : ''}
          ${record.status === 'issued' && record.expiry
            ? `<span class="record-expiry">预计到期日 <time datetime="${escapeHtml(record.expiry)}">${escapeHtml(record.expiry)}</time></span>`
            : ''}
        </dd></div>
        ${recordField('ProcessorID', record.processor)}
        ${recordField('SerialNumber', record.serial)}
        ${recordField('UUID', record.uuid)}
        ${backupNames ? recordField('已添加的审批人', backupNames) : ''}
        ${record.approvedBy ? recordField('批准人', USERS[record.approvedBy]?.name || record.approvedBy) : ''}
        ${record.rejectedBy ? recordField('驳回人', USERS[record.rejectedBy]?.name || record.rejectedBy) : ''}
        ${recordField('申请说明', record.note || '未填写', true)}
        ${record.status === 'rejected' ? recordField('驳回理由', record.rejectionReason, true) : ''}
      </dl>
      ${actions ? `<footer class="record-card-actions">${actions}</footer>` : ''}
    </li>`;
}

function recordField(label, value, fullWidth = false) {
  return `
    <div${fullWidth ? ' class="record-note"' : ''}>
      <dt>${label}</dt><dd>${escapeHtml(value || '—')}</dd>
    </div>`;
}

function focusRecord(id) {
  const card = document.getElementById(`record-${id}`);
  if (!card) return false;
  card.focus();
  return true;
}

function resetRecordFilters() {
  searchQuery = '';
  statusFilter = 'all';
  submittedFrom = '';
  submittedThrough = '';
  recordPage = 1;
}

function updateResults({ resetPage = false, targetId = '' } = {}) {
  const query = searchQuery.trim().toLowerCase();
  const invalidRange = Boolean(submittedFrom && submittedThrough && submittedFrom > submittedThrough);
  const filtered = records.filter((record) => {
    const submittedOn = record.created.slice(0, 10);
    return !invalidRange && canView(record) &&
      (statusFilter === 'all' || record.status === statusFilter) &&
      (!submittedFrom || submittedOn >= submittedFrom) && (!submittedThrough || submittedOn <= submittedThrough) &&
      [record.device, USERS[record.applicant].name]
        .some((value) => value.toLowerCase().includes(query));
  });
  const pageCount = Math.max(1, Math.ceil(filtered.length / RECORDS_PER_PAGE));
  const targetIndex = targetId ? filtered.findIndex((record) => record.id === targetId) : -1;
  if (targetIndex !== -1) recordPage = Math.floor(targetIndex / RECORDS_PER_PAGE) + 1;
  recordPage = resetPage ? 1 : Math.min(Math.max(1, recordPage), pageCount);
  const offset = (recordPage - 1) * RECORDS_PER_PAGE;
  const pageRecords = filtered.slice(offset, offset + RECORDS_PER_PAGE);
  document.querySelector('#record-results').innerHTML = pageRecords.map(drawRecordCard).join('');
  const empty = document.querySelector('#record-empty');
  empty.hidden = Boolean(pageRecords.length);
  empty.textContent = invalidRange ? '请先调整提交日期范围' : '没有符合条件的申请记录';
  document.querySelector('#record-count').textContent = filtered.length
    ? `显示第 ${offset + 1}–${offset + pageRecords.length} 条，共 ${filtered.length} 条记录`
    : '共 0 条记录';
  document.querySelector('#record-pagination').hidden = !filtered.length;
  document.querySelector('#record-page').textContent = `第 ${recordPage} / ${pageCount} 页`;
  document.querySelector('#record-prev').disabled = recordPage === 1;
  document.querySelector('#record-next').disabled = recordPage === pageCount;
  document.querySelector('#status-filter').value = statusFilter;
  document.querySelector('#submitted-through').setAttribute('aria-invalid', String(invalidRange));
  document.querySelector('#submitted-error').hidden = !invalidRange;
  document.querySelector('#clear-submitted').disabled = !submittedFrom && !submittedThrough;
}

function refreshVisibleResults() {
  if (!document.querySelector('#record-results') || document.querySelector('#reject-dialog[open]')) return;
  const activeCard = document.activeElement?.closest('.record-card');
  updateResults();
  if (activeCard) {
    const focusTarget = document.getElementById(activeCard.id) ?? document.querySelector('#records-title');
    focusTarget.focus({ preventScroll: true });
  }
}

function renderHome(targetId) {
  const applicant = currentUser === 'lin';
  if (targetId) resetRecordFilters();

  main.innerHTML = `
    <section class="panel records-panel" aria-labelledby="records-title">
      <div class="panel-top">
        <h1 class="panel-title" id="records-title" tabindex="-1">申请记录</h1>
        ${applicant
          ? '<a class="button button-primary new-application" href="#apply"><span class="plus" aria-hidden="true">+</span> 新建申请</a>'
          : '<button class="button button-secondary" type="button" id="show-pending">查看待审核</button>'}
      </div>
      <div class="record-tools">
        <div class="date-filter" role="group" aria-label="按提交日期筛选">
          <span class="date-filter-label">提交日期</span>
          <div class="date-range">
            <input class="control" id="submitted-from" type="date" aria-label="提交开始日期" value="${escapeHtml(submittedFrom)}">
            <span aria-hidden="true">至</span>
            <input class="control" id="submitted-through" type="date" aria-label="提交结束日期" aria-describedby="submitted-error" value="${escapeHtml(submittedThrough)}">
          </div>
          <button class="button button-text" id="clear-submitted" type="button">清除日期</button>
        </div>
        <div class="filters">
          <div class="search"><input id="search" class="control" type="search" aria-label="搜索申请" placeholder="搜索现场或申请人" value="${escapeHtml(searchQuery)}"></div>
          <select id="status-filter" class="control" aria-label="授权状态筛选">
            <option value="all">全部状态</option><option value="pending">待审核</option><option value="issued">已发放</option><option value="rejected">已驳回</option>
          </select>
        </div>
        <p id="submitted-error" class="date-filter-error" role="status" hidden>结束日期应等于或晚于开始日期。</p>
      </div>
      <ul class="record-list" id="record-results" aria-labelledby="records-title"></ul>
      <p class="record-empty" id="record-empty" hidden></p>
      <div class="record-footer">
        <p id="record-count" aria-live="polite"></p>
        <nav class="record-pagination" id="record-pagination" aria-label="申请记录分页" hidden>
          <button class="button button-secondary" id="record-prev" data-page-step="-1" type="button" aria-controls="record-results">上一页</button>
          <span id="record-page"></span>
          <button class="button button-secondary" id="record-next" data-page-step="1" type="button" aria-controls="record-results">下一页</button>
        </nav>
      </div>
    </section>
    ${applicant ? '' : rejectionDialog()}`;

  document.querySelector('#search').addEventListener('input', (event) => {
    searchQuery = event.target.value;
    updateResults({ resetPage: true });
  });
  document.querySelector('#status-filter').addEventListener('change', (event) => {
    statusFilter = event.target.value;
    updateResults({ resetPage: true });
  });
  const startField = document.querySelector('#submitted-from');
  const endField = document.querySelector('#submitted-through');
  function applyDates() {
    submittedFrom = startField.value;
    submittedThrough = endField.value;
    updateResults({ resetPage: true });
  }
  startField.addEventListener('change', applyDates);
  endField.addEventListener('change', applyDates);
  document.querySelector('#clear-submitted').addEventListener('click', () => {
    startField.value = '';
    endField.value = '';
    applyDates();
    startField.focus();
  });
  document.querySelector('#show-pending')?.addEventListener('click', () => {
    statusFilter = 'pending';
    updateResults({ resetPage: true });
    document.querySelector('#status-filter').focus();
  });
  const pager = document.querySelector('#record-pagination');
  pager.addEventListener('click', (event) => {
    const button = event.target.closest('[data-page-step]');
    if (!button || button.disabled) return;
    recordPage += Number(button.dataset.pageStep);
    updateResults();
    const heading = document.querySelector('#records-title');
    if (heading.getBoundingClientRect().top < 0) {
      heading.focus();
    } else if (button.disabled) {
      pager.querySelector('button:not(:disabled)')?.focus();
    }
  });
  if (!applicant) connectReviewActions();
  updateResults({ targetId });
  if (targetId) {
    history.replaceState(null, '', '#home');
    if (!focusRecord(targetId)) showToast('申请记录不存在，或当前账号没有查看权限。');
  }
}

function textField({ name, label, placeholder = '', autocomplete = true }) {
  return `
    <label class="field" for="${name}">
      <span>${label} <span class="required" aria-hidden="true">*</span></span>
      <input class="control" id="${name}" name="${name}" type="text" maxlength="100"
        placeholder="${escapeHtml(placeholder)}" required${autocomplete ? '' : ' autocomplete="off"'}>
    </label>`;
}

function renderBackupSettings() {
  if (currentUser !== PRIMARY_APPROVER) {
    renderUnavailable('只有主审批人可以添加审批人。');
    return;
  }

  main.innerHTML = `
    <div class="application-page">
      ${pageHeader('添加审批人', '保存后，新申请会发给主审批人及你添加的审批人，任一人均可审批。')}
      <form class="panel section-pad form-layout" id="backup-form">
        <fieldset class="fieldset backup-selection" id="backup-selection" disabled>
          <legend>选择审批人</legend>
          <div class="backup-options" id="backup-options">
            <p class="panel-note">正在读取名单…</p>
          </div>
          <button class="button button-secondary add-backup" id="add-backup" type="button">
            <span class="plus" aria-hidden="true">+</span> 添加审批人
          </button>
        </fieldset>
        <template id="backup-option-template">
          <div class="backup-option">
            <label class="field"><span></span><select class="control" name="backupApprovers"></select></label>
            <button class="button button-text" data-remove-backup type="button">移除</button>
          </div>
        </template>
        <p class="form-error" id="backup-error" role="alert" hidden></p>
        <div class="form-actions">
          <button class="button button-secondary" id="retry-backup" type="button" hidden>重新读取</button>
          <button class="button button-primary" id="save-backup" type="submit" disabled>保存设置</button>
        </div>
      </form>
    </div>`;

  const form = document.querySelector('#backup-form');
  const selection = form.querySelector('#backup-selection');
  const options = form.querySelector('#backup-options');
  const template = form.querySelector('#backup-option-template');
  const add = form.querySelector('#add-backup');
  const save = form.querySelector('#save-backup');
  const retry = form.querySelector('#retry-backup');
  const errorText = form.querySelector('#backup-error');
  let candidates = [];

  function showError(message) {
    errorText.textContent = message;
    errorText.hidden = false;
  }

  function createOption(value = '') {
    const row = template.content.firstElementChild.cloneNode(true);
    const select = row.querySelector('select');
    select.add(new Option('无', ''));
    for (const { id, name } of candidates) select.add(new Option(name, id));
    select.value = value;
    return row;
  }

  function updateOptions() {
    const selects = [...options.querySelectorAll('select')];
    const chosen = new Set(selects.map((select) => select.value));
    selects.forEach((select, index) => {
      const label = `审批人 ${index + 1}`;
      select.parentElement.querySelector('span').textContent = label;
      const remove = select.closest('.backup-option').querySelector('[data-remove-backup]');
      remove.hidden = selects.length === 1;
      remove.setAttribute('aria-label', `移除${label}`);
      for (const option of select.options) {
        option.disabled = Boolean(option.value && option.value !== select.value && chosen.has(option.value));
      }
    });
    add.disabled = selects.length >= candidates.length;
  }

  function showOptions(values) {
    options.replaceChildren(...(values.length ? values : ['']).map(createOption));
    updateOptions();
  }

  async function loadSettings() {
    errorText.hidden = true;
    retry.hidden = true;
    try {
      const data = serverMode ? await (await requestApi('/backup-approver')).json() : {
        backupApprovers: localBackupSelection(),
        candidates: BACKUP_CANDIDATES.map((id) => ({ id, name: USERS[id].name })),
      };
      candidates = data.candidates;
      showOptions(data.backupApprovers);
      selection.disabled = false;
      save.disabled = false;
    } catch (error) {
      options.textContent = '';
      showError(serverMode ? error.message : '暂时无法读取审批人设置，请重试。');
      retry.hidden = false;
    }
  }

  retry.addEventListener('click', loadSettings);
  add.addEventListener('click', () => {
    const row = createOption();
    options.append(row);
    updateOptions();
    row.querySelector('select').focus();
  });
  options.addEventListener('change', () => {
    errorText.hidden = true;
    updateOptions();
  });
  options.addEventListener('click', (event) => {
    const remove = event.target.closest('[data-remove-backup]');
    if (!remove) return;
    remove.closest('.backup-option').remove();
    updateOptions();
    options.querySelector('select')?.focus();
  });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (save.disabled) return;
    const backupApprovers = new FormData(form).getAll('backupApprovers').filter(Boolean);
    save.disabled = true;
    selection.disabled = true;
    errorText.hidden = true;
    try {
      if (serverMode) await requestApi('/backup-approver', { backupApprovers });
      else {
        storage?.setItem(BACKUP_SETTING_KEY, JSON.stringify(backupApprovers));
        localBackups = backupApprovers;
      }
      showOptions(backupApprovers);
      if (form.isConnected) showToast('审批人设置已保存');
    } catch (error) {
      showError(serverMode ? error.message : '暂时无法保存审批人设置，请重试。');
    } finally {
      selection.disabled = false;
      save.disabled = false;
    }
  });
  loadSettings();
}

function renderApply() {
  if (currentUser !== 'lin') {
    renderUnavailable('当前账号没有权限打开这个申请表。');
    return;
  }
  main.innerHTML = `
    <div class="application-page">
      ${pageHeader('新建授权申请', '填写设备标识、现场和授权期限。')}
      <form class="form-layout" id="request-form">
        <section class="panel section-pad form-section" aria-labelledby="device-title">
          <div class="form-section-heading">
            <h2 class="panel-title" id="device-title">设备信息</h2>
            <button class="button button-text" id="fill-example" type="button">填入示例数据</button>
          </div>
          <div class="fields">
            ${textField({ name: 'processor', label: 'ProcessorID', placeholder: '输入处理器 ID' })}
            ${textField({ name: 'serial', label: 'SerialNumber', placeholder: '输入 BIOS 序列号' })}
            ${textField({ name: 'uuid', label: 'UUID', placeholder: '输入设备 UUID' })}
            ${textField({ name: 'device', label: '现场', placeholder: '请手动输入现场', autocomplete: false })}
          </div>
        </section>
        <section class="panel section-pad form-section" aria-labelledby="term-title">
          <h2 class="panel-title" id="term-title">授权期限</h2>
          <div class="fields">
            <fieldset class="fieldset term-options">
              <legend>期限类型</legend>
              <div class="choices">
                <label class="choice"><input type="radio" name="term" value="fixed" checked>固定天数</label>
                <label class="choice"><input type="radio" name="term" value="${HUNDRED_YEAR_TERM}">100 年</label>
              </div>
            </fieldset>
            <label class="field fixed-term" for="days">
              <span>授权天数 <span class="required" aria-hidden="true">*</span></span>
              <input class="control" id="days" name="days" type="number" min="1" step="1" value="30" required>
              <small>提交当天计为第 1 天。</small>
            </label>
          </div>
        </section>
        <section class="panel section-pad form-section" aria-labelledby="note-title">
          <h2 class="panel-title" id="note-title"><label for="note">申请说明（选填）</label></h2>
          <textarea class="control" id="note" name="note" maxlength="500" rows="3" placeholder="填写本次申请的用途或备注"></textarea>
        </section>
        <p class="form-error" id="form-error" role="alert" hidden></p>
        <div class="form-actions">
          <a class="button button-secondary" href="#home">取消</a>
          <button class="button button-primary" id="submit-application" type="submit">提交申请</button>
        </div>
      </form>
    </div>`;
  connectForm();
}

function connectForm() {
  const form = document.querySelector('#request-form');
  const fields = form.elements;
  const errorText = document.querySelector('#form-error');

  function syncTerm() {
    const hundredYears = fields.term.value === HUNDRED_YEAR_TERM;
    fields.days.disabled = hundredYears;
    fields.days.closest('.fixed-term').hidden = hundredYears;
  }

  form.addEventListener('input', (event) => {
    errorText.hidden = true;
    if (event.target.name === 'term') syncTerm();
  });
  document.querySelector('#fill-example').addEventListener('click', () => {
    fields.processor.value ||= 'DEMO-CPU-005';
    fields.serial.value ||= 'DEMO-BIOS-005';
    fields.uuid.value ||= 'f41e5548-153d-4531-a2fe-000000000005';
    fields.note.value ||= '用于试点设备的授权流程演示。';
    errorText.hidden = true;
    showToast(fields.device.value.trim() ? '已补填示例数据' : '已补填示例数据，请手动输入现场');
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const device = fields.device.value.trim();
    const processor = fields.processor.value.trim();
    const serial = fields.serial.value.trim();
    const uuid = fields.uuid.value.trim();
    if (!device || !processor || !serial || !uuid) {
      errorText.textContent = '请填写现场和三项设备标识。';
      errorText.hidden = false;
      return;
    }
    const transcribed = Object.fromEntries(new FormData(form));
    const term = applicationTerm(transcribed.term, transcribed.days);
    if (!term) {
      errorText.textContent = '请填写有效的授权天数。';
      errorText.hidden = false;
      return;
    }
    const button = document.querySelector('#submit-application');
    if (button.disabled) return;
    button.disabled = true;
    try {
      let record;
      if (serverMode) {
        const response = await requestApi('/requests', transcribed);
        ({ record } = await response.json());
        saveRecords([record, ...records]);
      } else {
        record = {
          id: createRecordKey(), applicant: currentUser, device, processor, serial, uuid,
          code: makeCode(processor, serial, uuid),
          primary: PRIMARY_APPROVER, backups: localBackupSelection(), products: [], status: 'pending',
          ...term, note: transcribed.note.trim(),
          created: timeStamp(), issuedAt: '', approvedBy: '', replaces: '',
        };
        saveRecords([record, ...records]);
      }
      resetRecordFilters();
      go('home', record.id);
      showToast('申请已提交，等待审批人审核');
    } catch (error) {
      button.disabled = false;
      errorText.textContent = serverMode ? `${error.message} 已填写内容仍保留。` : '浏览器暂时无法保存，请重试。已填写内容仍保留。';
      errorText.hidden = false;
    }
  });

  syncTerm();
}

function timeStamp() {
  return `${today()} ${new Date().toTimeString().slice(0, 5)}`;
}

function rejectionDialog() {
  return `
    <dialog class="review-dialog" id="reject-dialog" aria-labelledby="reject-title" aria-describedby="reject-target">
      <h2 class="panel-title" id="reject-title">驳回申请</h2>
      <p class="panel-note" id="reject-target"></p>
      <form id="reject-form">
        <label class="field" for="reject-reason">
          <span>驳回理由 <span class="required" aria-hidden="true">*</span></span>
          <textarea class="control" id="reject-reason" name="reason" maxlength="500" required autofocus rows="4" placeholder="说明需要申请人补充或修改的内容"></textarea>
        </label>
        <p class="form-error" id="reject-error" role="alert" hidden></p>
        <div class="form-actions">
          <button class="button button-secondary" id="cancel-reject" type="button">取消</button>
          <button class="button button-danger" id="submit-reject" type="submit">确认驳回</button>
        </div>
      </form>
    </dialog>`;
}

async function approveRecord(button) {
  const id = button.dataset.approve;
  const record = records.find((item) => item.id === id);
  if (!record || !canReview(record) || approvalsInFlight.has(id)) return;

  const reviewer = currentUser;
  approvalsInFlight.add(id);
  button.disabled = true;
  button.parentElement.querySelector('[data-reject]').disabled = true;
  button.textContent = '正在发放';
  let message;
  let conflict = false;
  try {
    let alreadyIssued = false;
    if (serverMode) {
      const response = await requestApi(`/requests/${id}/approve`, {});
      const result = await response.json();
      alreadyIssued = result.alreadyIssued;
      replaceRecord(result.record);
    } else {
      replaceRecord({ ...record, status: 'issued', issuedAt: timeStamp(), approvedBy: reviewer });
    }
    message = alreadyIssued ? '该申请已发放' : '授权已发放，申请人可以下载文件';
  } catch (error) {
    conflict = error.status === 409;
    message = serverMode ? error.message : '暂时无法保存发放结果，请重试';
  } finally {
    approvalsInFlight.delete(id);
  }
  if (conflict && currentUser === reviewer) await refreshWorkbench();
  if (currentUser === reviewer) showReviewOutcome(id, message);
}

function connectReviewActions() {
  const dialog = document.querySelector('#reject-dialog');
  const form = document.querySelector('#reject-form');
  const reasonInput = document.querySelector('#reject-reason');
  const errorText = document.querySelector('#reject-error');
  const cancel = document.querySelector('#cancel-reject');
  const submit = document.querySelector('#submit-reject');
  let rejectionId = '';

  document.querySelector('#record-results').addEventListener('click', (event) => {
    const approveButton = event.target.closest('[data-approve]');
    if (approveButton) {
      approveRecord(approveButton);
      return;
    }
    const rejectButton = event.target.closest('[data-reject]');
    if (!rejectButton) return;
    const record = records.find((item) => item.id === rejectButton.dataset.reject);
    if (!record || !canReview(record) || approvalsInFlight.has(record.id)) return;
    rejectionId = record.id;
    dialog.querySelector('#reject-target').textContent = record.device;
    form.reset();
    errorText.hidden = true;
    dialog.showModal();
  });
  cancel.addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', (event) => { if (submit.disabled) event.preventDefault(); });
  reasonInput.addEventListener('input', () => { errorText.hidden = true; });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const id = rejectionId;
    const record = records.find((item) => item.id === id);
    if (submit.disabled) return;
    if (!record || !canReview(record)) {
      dialog.close();
      refreshVisibleResults();
      showToast('这张申请已处理，请查看最新状态。');
      return;
    }
    const rejectionReason = reasonInput.value.trim();
    if (!rejectionReason) {
      errorText.textContent = '请填写驳回理由。';
      errorText.hidden = false;
      reasonInput.focus();
      return;
    }

    const reviewer = currentUser;
    submit.disabled = true;
    cancel.disabled = true;
    reasonInput.readOnly = true;
    try {
      let alreadyRejected = false;
      if (serverMode) {
        const response = await requestApi(`/requests/${id}/reject`, { reason: rejectionReason });
        const result = await response.json();
        alreadyRejected = result.alreadyRejected;
        replaceRecord(result.record);
      } else {
        replaceRecord({ ...record, status: 'rejected', rejectedAt: timeStamp(), rejectedBy: reviewer, rejectionReason });
      }
      dialog.close();
      if (currentUser === reviewer) showReviewOutcome(id, alreadyRejected ? '该申请已驳回' : '申请已驳回');
    } catch (error) {
      if (error.status === 409) {
        dialog.close();
        if (currentUser === reviewer) {
          await refreshWorkbench();
          showToast(error.message);
        }
      } else {
        errorText.textContent = serverMode ? error.message : '暂时无法保存驳回结果，请重试。';
        errorText.hidden = false;
      }
    } finally {
      submit.disabled = false;
      cancel.disabled = false;
      reasonInput.readOnly = false;
    }
  });
}

function showReviewOutcome(id, message) {
  if (document.querySelector('#record-results')) {
    updateResults();
    if (!focusRecord(id)) document.querySelector('#records-title').focus();
  }
  showToast(message);
}

function replaceRecord(record) {
  saveRecords(records.map((item) => item.id === record.id ? record : item));
}

async function downloadFile(id) {
  const record = records.find((item) => item.id === id);
  if (!record || !canDownload(record)) return;
  let file;
  try {
    file = serverMode ? await (await requestApi(`/requests/${id}/file`)).blob()
      : new Blob([licenseText(record)], { type: 'text/plain;charset=utf-8' });
  } catch (error) {
    showToast(error.message);
    return;
  }
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = licenseFileName(record.device);
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast('演示文件已开始下载');
}

function renderUnavailable(message) {
  main.innerHTML = `${pageHeader('暂时无法打开')}
    <section class="panel section-pad"><p class="panel-note">${escapeHtml(message)}</p></section>`;
}

function render() {
  if (serverMode) {
    document.querySelector('#server-identity').hidden = !currentUser;
    document.querySelector('#current-avatar').hidden = !currentUser;
    if (!currentUser) {
      renderLogin();
      return;
    }
    const user = USERS[currentUser];
    document.querySelector('#account-name').textContent = `${user.name} · ${user.role}`;
  }
  const { page, id } = route();
  drawNavigation(page);
  if (page === 'apply') renderApply();
  if (page === 'backup-approver') renderBackupSettings();
  if (page === 'home') renderHome(id);
  if (page === 'messages') renderNotifications();
}

document.querySelector('.skip-link').addEventListener('click', (event) => {
  event.preventDefault();
  main.focus();
});

document.addEventListener('click', (event) => {
  const menu = navigation.querySelector('.module-menu[open]');
  if (!menu) return;
  const link = event.target.closest('a');
  if (!menu.contains(event.target)) menu.open = false;
  else if (link) {
    menu.open = false;
    menu.querySelector('summary').focus();
  }
});

navigation.addEventListener('keydown', (event) => {
  const menu = navigation.querySelector('.module-menu[open]');
  if (event.key !== 'Escape' || !menu) return;
  event.preventDefault();
  menu.open = false;
  menu.querySelector('summary').focus();
});

main.addEventListener('click', (event) => {
  const download = event.target.closest('[data-download]');
  if (download) downloadFile(download.dataset.download);
  const notice = event.target.closest('[data-notification-id]');
  if (notice) {
    const account = currentUser;
    requestApi(`/notifications/${notice.dataset.notificationId}/read`, {}).then(() => {
      if (account === currentUser) refreshNotifications();
    }).catch(() => {});
  }
});

role.value = currentUser;
role.addEventListener('change', () => {
  if (serverMode) return;
  currentUser = role.value;
  resetRecordFilters();
  toast.hidden = true;
  const { page } = route();
  if ((page === 'apply' && currentUser !== 'lin') || (page === 'backup-approver' && currentUser !== PRIMARY_APPROVER)) go('home');
  else render();
});

window.addEventListener('hashchange', async () => {
  window.scrollTo(0, 0);
  if (serverMode) await refreshWorkbench();
  else render();
  if (!main.contains(document.activeElement)) main.focus({ preventScroll: true });
});

if (serverMode) {
  document.querySelector('#prototype-identity').hidden = true;
  document.querySelector('#current-avatar').hidden = true;
  document.querySelector('#workspace-mode').textContent = '局域网测试';
  document.querySelector('#sign-out').addEventListener('click', async () => {
    try {
      await requestApi('/logout', {});
      workbenchRequest++;
      workbenchPending = false;
      notificationRequest++;
      currentUser = null;
      records = [];
      notifications = [];
      notificationState = 'loading';
      resetRecordFilters();
      render();
    } catch (error) {
      showToast(error.message);
    }
  });
  main.innerHTML = '<p class="panel-note">正在连接测试服务…</p>';
  refreshWorkbench();
  window.setInterval(() => {
    if (!currentUser) return;
    refreshNotifications();
    refreshWorkbench({ quiet: true });
  }, 5000);
} else {
  window.addEventListener('storage', (event) => {
    if (event.key !== STATE_KEY || !storage) return;
    records = loadRecords();
    const dialog = document.querySelector('#reject-dialog[open]');
    if (dialog) dialog.addEventListener('close', refreshVisibleResults, { once: true });
    else refreshVisibleResults();
  });
  render();
}
