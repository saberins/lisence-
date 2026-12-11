'use strict';

const { USERS, PRIMARY_APPROVER, PRODUCTS, today, dateOffset, applicationTerm,
  warningDate, makeCode, licenseText, licenseFileName } = window.LicenseDomain;
const STATE_KEY = 'license-prototype-fresh-v1';
const RECORDS_PER_PAGE = 8;
const serverMode = location.protocol === 'http:' || location.protocol === 'https:';

const main = document.querySelector('#main-content');
const role = document.querySelector('#role');
const navigation = document.querySelector('#navigation');
const breadcrumb = document.querySelector('#breadcrumb');
const toast = document.querySelector('#toast');
let currentUser = serverMode ? null : 'lin';
let searchQuery = '';
let statusFilter = 'all';
let submittedFrom = '';
let submittedThrough = '';
let recordPage = 1;
let toastTimer;
let workbenchRequest = 0;
let notificationRequest = 0;
let notifications = [];
let notificationState = 'loading';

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

async function refreshWorkbench() {
  const request = ++workbenchRequest;
  try {
    const response = await requestApi('/workbench');
    const data = await response.json();
    if (request !== workbenchRequest) return;
    if (currentUser !== data.user) {
      notificationRequest++;
      notifications = [];
      notificationState = 'loading';
      resetRecordFilters();
    }
    currentUser = data.user;
    records = data.records;
    render();
    if (currentUser) refreshNotifications();
  } catch {
    if (request !== workbenchRequest) return;
    if (currentUser) showToast('暂时无法刷新，请检查测试服务后重试。');
    else renderLogin('暂时无法连接测试服务。');
  }
}

function renderLogin(message = '') {
  navigation.innerHTML = '';
  breadcrumb.textContent = '测试账号登录';
  main.innerHTML = `
    <section class="panel section-pad login-panel" aria-labelledby="login-title">
      <header class="page-heading"><h1 id="login-title">登录设备授权工作台</h1><p>请选择测试身份并输入对应的测试密码。</p></header>
      <form class="login-form" id="login-form">
        <label class="field" for="login-account">测试账号
          <select class="control" id="login-account" name="account">
            ${['lin', PRIMARY_APPROVER].map((key) => `<option value="${key}">${USERS[key].name} · ${USERS[key].role}</option>`).join('')}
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
  const [page, previousKey = ''] = location.hash.slice(1).split('/');
  if (page === 'warnings') return { page, id: '' };
  if (serverMode && page === 'messages') return { page, id: '' };
  if (page === 'apply' || page === 'request') {
    const id = normalizeRecordKey(previousKey);
    if (id !== previousKey) history.replaceState(null, '', `#${page}/${id}`);
    return { page, id };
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
  return currentUser === record.applicant || currentUser === PRIMARY_APPROVER || currentUser === record.primary;
}

function canReview(record) {
  return record.status === 'pending' && currentUser === record.primary;
}

function canDownload(record) {
  return currentUser === record.applicant && record.status === 'issued';
}

function hasWarning(record, currentDate = today()) {
  return record.status === 'issued' && record.expiry && currentDate >= warningDate(record.expiry) &&
    !records.some((other) => other.replaces === record.id && other.status === 'issued');
}

function visibleWarnings(currentDate) {
  return records.filter((record) =>
    (record.applicant === currentUser || currentUser === PRIMARY_APPROVER) && hasWarning(record, currentDate));
}

function statusBadge(status) {
  if (status === 'issued') return '<span class="status status-issued">已发放</span>';
  if (status === 'rejected') return '<span class="status status-rejected">已驳回</span>';
  return '<span class="status status-pending">待审核</span>';
}

function authorizationDaysText(days) {
  return days ? `${days} 天` : '永久';
}

function pageHeader(title, description = '', badge = '') {
  return `
    <header class="page-heading">
      <a class="button button-text back-link" href="#home">返回首页</a>
      <div class="heading-line"><h1>${escapeHtml(title)}</h1>${badge}</div>
      ${description ? `<p>${escapeHtml(description)}</p>` : ''}
    </header>`;
}

function drawNavigation(page) {
  navigation.innerHTML = `
    <a class="nav-link" href="#home"${page === 'home' || page === 'request' ? ' aria-current="page"' : ''}>
      <span class="nav-icon icon-grid" aria-hidden="true"></span>授权首页
    </a>
    ${currentUser === 'lin' ? `
      <a class="nav-link" href="#apply"${page === 'apply' ? ' aria-current="page"' : ''}>
        <span class="nav-icon icon-add" aria-hidden="true"></span>新建申请
      </a>` : ''}
    <a class="nav-link" href="#warnings"${page === 'warnings' ? ' aria-current="page"' : ''}>
      <span class="nav-icon icon-warning" aria-hidden="true">!</span>到期预警
    </a>
    ${serverMode ? `
      <a class="nav-link" href="#messages"${page === 'messages' ? ' aria-current="page"' : ''}>
        <span class="nav-icon icon-message" aria-hidden="true"></span>消息卡片<span class="notification-count" id="notification-count" hidden></span>
      </a>` : ''}`;
  const pageName = { home: '首页', apply: '申请页', request: '申请详情', warnings: '到期预警', messages: '消息卡片' }[page];
  breadcrumb.innerHTML = `<a href="#home">工作台</a><span class="crumb-separator" aria-hidden="true">/</span><span aria-current="location">${pageName}</span>`;
  document.querySelector('#current-avatar').textContent = USERS[currentUser].name[0];
  updateNotificationCount();
}

function updateNotificationCount() {
  const badge = document.querySelector('#notification-count');
  if (!badge) return;
  const unread = notifications.filter((notice) => !notice.read).length;
  badge.hidden = !unread;
  badge.textContent = unread > 99 ? '99+' : String(unread);
  badge.setAttribute('aria-label', `${unread} 条未读`);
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
      const [intro, details, button] = body.elements;
      const link = new URL(button.behaviors[0].default_url);
      const tone = { blue: 'review', green: 'issued', orange: 'expiry', red: 'rejected' }[header.template];
      return `
        <li class="panel notification-card ${tone}">
          <div class="notification-header">
            <h2 class="panel-title">${escapeHtml(header.title.content)}</h2>
            ${notice.read ? '' : '<span class="notification-unread">未读</span>'}
          </div>
          <div class="notification-content">
            <p class="panel-note">${escapeHtml(intro.text.content)}</p>
            <dl class="notification-details">
              ${details.text.content.split('\n').map((line) => {
                const separator = line.indexOf('　');
                return `<div><dt>${escapeHtml(line.slice(0, separator))}</dt><dd>${escapeHtml(line.slice(separator + 1))}</dd></div>`;
              }).join('')}
            </dl>
            <div class="notification-footer">
              <span class="panel-note">${escapeHtml(notice.created)}</span>
              ${link.origin === location.origin ? `<a class="button button-primary" href="${escapeHtml(link.hash)}" data-notification-id="${escapeHtml(notice.id)}">${escapeHtml(button.text.content)}</a>` : ''}
            </div>
          </div>
        </li>`;
    }).join('');
  }
}

function renderNotifications() {
  main.innerHTML = `
    <header class="page-heading notification-heading">
      <div><h1>消息卡片</h1><p>查看分派给你的申请、发放结果和到期提醒。</p></div>
      <button class="button button-secondary" id="refresh-notifications" type="button">刷新消息</button>
    </header>
    <ul id="notification-list" class="notification-list" aria-label="设备授权消息"></ul>`;
  document.querySelector('#refresh-notifications').addEventListener('click', refreshNotifications);
  updateNotificationList();
}

function drawWarningSummary(count) {
  return `
    <a class="alert" href="#warnings">
      <div class="alert-content">
        <span class="alert-mark" aria-hidden="true">!</span>
        <span class="alert-text">有 <strong>${count} 项设备授权</strong>即将到期或已过期</span>
      </div>
      <span class="alert-action">查看预警<span aria-hidden="true"> ›</span></span>
    </a>`;
}

function renderWarnings() {
  const currentDate = today();
  const warnings = visibleWarnings(currentDate).sort((first, second) => first.expiry.localeCompare(second.expiry));
  main.innerHTML = `
    ${pageHeader('到期预警')}
    ${warnings.length ? `<ul class="panel warning-list" aria-label="设备授权到期预警">
      ${warnings.map((record) => {
        const expired = record.expiry < currentDate;
        const id = escapeHtml(record.id);
        return `
          <li class="warning-item">
            <div class="warning-device">
              <h2 class="panel-title">${escapeHtml(record.device)}</h2>
              <p class="panel-note">${escapeHtml(record.products.join('、'))}</p>
            </div>
            <div class="warning-deadline">
              <span class="status ${expired ? 'status-expired' : 'status-expiring'}">${expired ? '已过期' : '即将到期'}</span>
              <span class="panel-note">到期日 <time datetime="${escapeHtml(record.expiry)}">${escapeHtml(record.expiry)}</time></span>
            </div>
            <div class="warning-actions">
              <a class="button button-text" href="#request/${id}">查看详情<span class="sr-only"> ${escapeHtml(record.device)}</span></a>
              ${currentUser === record.applicant ? `<a class="button button-text" href="#apply/${id}">重新申请<span class="sr-only"> ${escapeHtml(record.device)}</span></a>` : ''}
            </div>
          </li>`;
      }).join('')}
    </ul>` : '<p class="panel section-pad panel-note">暂无即将到期或已过期的设备授权。</p>'}`;
}

function drawRecordRow(record) {
  const id = escapeHtml(record.id);
  return `
    <tr>
      <td class="record-device"><span class="device-name">${escapeHtml(record.device)}</span></td>
      <td data-label="申请人">${escapeHtml(USERS[record.applicant].name)}</td>
      <td data-label="授权状态">${statusBadge(record.status)}</td>
      <td data-label="提交时间" class="record-submitted"><time datetime="${escapeHtml(record.created.replace(' ', 'T'))}">${escapeHtml(record.created)}</time></td>
      <td data-label="授权天数">${escapeHtml(authorizationDaysText(record.days))}</td>
      <td class="record-actions">
        <div class="row-actions">
          ${canDownload(record) ? `<button class="button button-text" type="button" data-download="${id}">下载文件</button>` : ''}
          <a class="button button-text" href="#request/${id}">查看详情<span class="sr-only"> ${escapeHtml(record.device)}</span></a>
        </div>
      </td>
    </tr>`;
}

function resetRecordFilters() {
  searchQuery = '';
  statusFilter = 'all';
  submittedFrom = '';
  submittedThrough = '';
  recordPage = 1;
}

function updateResults({ resetPage = false } = {}) {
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
  recordPage = resetPage ? 1 : Math.min(Math.max(1, recordPage), pageCount);
  const offset = (recordPage - 1) * RECORDS_PER_PAGE;
  const pageRecords = filtered.slice(offset, offset + RECORDS_PER_PAGE);
  document.querySelector('#record-results').innerHTML = pageRecords.length
    ? pageRecords.map(drawRecordRow).join('')
    : `<tr><td colspan="6" class="empty">${invalidRange ? '请先调整提交日期范围' : '没有符合条件的申请记录'}</td></tr>`;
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
  for (const stat of document.querySelectorAll('[data-filter]')) {
    stat.setAttribute('aria-pressed', String(stat.dataset.filter === statusFilter));
  }
}

function renderHome() {
  const applicant = currentUser === 'lin';
  const visible = records.filter(canView);
  const stats = [
    ['all', '申请总数', visible.length],
    ['pending', '待审核', visible.filter((record) => record.status === 'pending').length],
    ['issued', '已发放', visible.filter((record) => record.status === 'issued').length],
  ];
  const warningCount = visibleWarnings(today()).length;

  main.innerHTML = `
    <section class="hero" aria-labelledby="home-title">
      <div>
        <h1 id="home-title">设备授权工作台</h1>
        <p>${applicant ? '提交设备授权申请、查看审核进度并下载已发放的文件。' : '查看授权申请与当前状态，处理分派给你的待审核记录。'}</p>
      </div>
      ${applicant
        ? '<a class="button button-white" href="#apply"><span class="plus" aria-hidden="true">+</span> 新建申请</a>'
        : '<button class="button button-white" type="button" id="show-pending">查看待审核</button>'}
    </section>
    <section class="stats" aria-label="按状态筛选申请">
      ${stats.map(([key, label, count]) => `
        <button class="stat" type="button" data-filter="${key}" aria-pressed="false">
          <span class="stat-icon stat-${key}" aria-hidden="true"></span>
          <span><span class="stat-label">${label}</span><strong>${count}</strong></span>
        </button>`).join('')}
    </section>
    ${warningCount ? drawWarningSummary(warningCount) : ''}
    <section class="panel" aria-labelledby="records-title">
      <div class="panel-top">
        <h2 class="panel-title" id="records-title" tabindex="-1">申请记录</h2>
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
          <div class="search"><input id="search" class="control" type="search" aria-label="搜索申请" placeholder="搜索现场名称或申请人" value="${escapeHtml(searchQuery)}"></div>
          <select id="status-filter" class="control" aria-label="授权状态筛选">
            <option value="all">全部状态</option><option value="pending">待审核</option><option value="issued">已发放</option><option value="rejected">已驳回</option>
          </select>
          ${serverMode ? '<button class="button button-secondary" id="refresh-records" type="button">刷新记录</button>' : ''}
        </div>
        <p id="submitted-error" class="date-filter-error" role="status" hidden>结束日期应等于或晚于开始日期。</p>
      </div>
      <div class="table-wrap">
        <table class="records" aria-labelledby="records-title">
          <thead><tr><th scope="col">现场名称</th><th scope="col">申请人</th><th scope="col">授权状态</th><th scope="col">提交时间</th><th scope="col">授权天数</th><th scope="col" class="row-op-heading">操作</th></tr></thead>
          <tbody id="record-results"></tbody>
        </table>
      </div>
      <div class="table-foot">
        <p id="record-count" aria-live="polite"></p>
        <nav class="record-pagination" id="record-pagination" aria-label="申请记录分页" hidden>
          <button class="button button-secondary" id="record-prev" data-page-step="-1" type="button" aria-controls="record-results">上一页</button>
          <span id="record-page"></span>
          <button class="button button-secondary" id="record-next" data-page-step="1" type="button" aria-controls="record-results">下一页</button>
        </nav>
      </div>
    </section>`;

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
  document.querySelector('#refresh-records')?.addEventListener('click', refreshWorkbench);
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
  updateResults();
}

function textField({ name, label, value = '', placeholder = '', readonly = false, autocomplete = true }) {
  return `
    <label class="field" for="${name}">
      <span>${label}${readonly ? '' : ' <span class="required" aria-hidden="true">*</span>'}</span>
      <input class="control" id="${name}" name="${name}" type="text" maxlength="100"
        value="${escapeHtml(value)}" placeholder="${escapeHtml(placeholder)}" ${readonly ? 'readonly' : 'required'}${autocomplete ? '' : ' autocomplete="off"'}>
    </label>`;
}

function renderApply(renewalId) {
  const original = records.find((record) => record.id === renewalId);
  if (currentUser !== 'lin' || (renewalId && (!original || !hasWarning(original) || original.applicant !== currentUser))) {
    renderUnavailable('当前账号没有权限打开这个申请表。');
    return;
  }
  const person = USERS[currentUser];
  main.innerHTML = `
    ${pageHeader(original ? '重新申请设备授权' : '新建授权申请', original ? '已带入原授权的设备标识和产品，请手动填写现场名称。' : '填写现场名称、设备标识和授权期限，选择本次申请的授权人。')}
    <form class="form-layout" id="request-form">
      <div class="form-main">
        <section class="panel section-pad form-section" aria-labelledby="person-title">
          <h2 class="panel-title" id="person-title">申请人信息</h2>
          <div class="fields">
            ${textField({ name: 'applicant', label: '申请人姓名', value: person.name, readonly: true })}
          </div>
        </section>
        <section class="panel section-pad form-section" aria-labelledby="device-title">
          <h2 class="panel-title" id="device-title">设备信息</h2>
          <div class="fields">
            ${textField({ name: 'device', label: '现场名称', placeholder: '请手动输入现场名称', autocomplete: false })}
            ${textField({ name: 'processor', label: 'ProcessorID', value: original?.processor, placeholder: '输入处理器 ID' })}
            ${textField({ name: 'serial', label: 'SerialNumber', value: original?.serial, placeholder: '输入 BIOS 序列号' })}
            ${textField({ name: 'uuid', label: 'UUID', value: original?.uuid, placeholder: '输入设备 UUID' })}
          </div>
        </section>
        <section class="panel section-pad form-section" aria-labelledby="term-title">
          <h2 class="panel-title" id="term-title">授权期限</h2>
          <div class="fields">
            <fieldset class="fieldset term-options">
              <legend>期限类型</legend>
              <div class="choices">
                <label class="choice"><input type="radio" name="term" value="fixed" checked>固定天数</label>
                <label class="choice"><input type="radio" name="term" value="permanent">永久</label>
              </div>
            </fieldset>
            <label class="field fixed-term" for="days">
              <span>授权天数 <span class="required" aria-hidden="true">*</span></span>
              <input class="control" id="days" name="days" type="number" min="1" step="1" value="${original?.days ?? 30}" required>
              <small>提交当天计为第 1 天。</small>
            </label>
          </div>
        </section>
        <section class="panel section-pad form-section" aria-labelledby="scope-title">
          <h2 class="panel-title" id="scope-title">授权范围</h2>
          <div class="fields">
            <label class="field" for="primary">
              <span>主授权人 <span class="required" aria-hidden="true">*</span></span>
              <select class="control" id="primary" name="primary" required>
                <option value="">请选择主授权人</option>
                <option value="${PRIMARY_APPROVER}"${original?.primary === PRIMARY_APPROVER ? ' selected' : ''}>${USERS[PRIMARY_APPROVER].name}</option>
              </select>
            </label>
            <fieldset class="fieldset field-full" aria-describedby="products-hint">
              <legend>申请产品 <span class="required" aria-hidden="true">*</span></legend>
              <div class="choices">${PRODUCTS.map((product) => `
                <label class="choice"><input type="checkbox" name="products" value="${product}"${original?.products.includes(product) ? ' checked' : ''}>${product}</label>`).join('')}</div>
              <p class="field-hint" id="products-hint">至少选择一项，多个产品随同一张申请提交。</p>
            </fieldset>
            <label class="field field-full" for="note"><span>申请说明（选填）</span><textarea class="control" id="note" name="note" maxlength="500" rows="3" placeholder="填写本次申请的用途或备注"></textarea></label>
          </div>
        </section>
        <p class="form-error" id="form-error" role="alert" hidden></p>
        <div class="form-actions">
          <a class="button button-secondary" href="#home">取消</a>
          <button class="button button-primary" id="submit-application" type="submit">提交申请</button>
        </div>
      </div>
      <aside class="panel section-pad form-sidebar" aria-labelledby="summary-title">
        <h2 class="panel-title" id="summary-title">申请摘要</h2>
        <dl class="summary-list">
          <div><dt>主授权人</dt><dd id="summary-primary">未选择</dd></div>
          <div><dt>所选产品</dt><dd id="summary-products">未选择</dd></div>
          <div><dt>授权期限</dt><dd id="summary-term">待填写</dd></div>
        </dl>
        <p class="panel-note divider">${serverMode ? '请使用虚构设备信息。提交后，授权人可以用自己的测试账号查看并批准。' : '请使用虚构设备信息。提交后可切换到已选的授权人体验审批。'}</p>
        <button class="button button-text" id="fill-example" type="button">填入示例数据</button>
      </aside>
    </form>`;
  connectForm(original);
}

function connectForm(original) {
  const form = document.querySelector('#request-form');
  const fields = form.elements;
  const errorText = document.querySelector('#form-error');

  function selectedProducts() {
    return new FormData(form).getAll('products');
  }

  function syncSummary() {
    const permanent = fields.term.value === 'permanent';
    fields.days.disabled = permanent;
    fields.days.closest('.fixed-term').hidden = permanent;
    document.querySelector('#summary-primary').textContent = USERS[fields.primary.value]?.name || '未选择';
    document.querySelector('#summary-products').textContent = selectedProducts().join('、') || '未选择';
    document.querySelector('#summary-term').textContent = permanent
      ? '永久' : fields.days.validity.valid ? `${fields.days.valueAsNumber} 天` : '待填写';
  }

  function syncForm() {
    errorText.hidden = true;
    syncSummary();
  }

  form.addEventListener('input', syncForm);
  form.addEventListener('change', syncForm);
  document.querySelector('#fill-example').addEventListener('click', () => {
    fields.processor.value ||= 'DEMO-CPU-005';
    fields.serial.value ||= 'DEMO-BIOS-005';
    fields.uuid.value ||= 'f41e5548-153d-4531-a2fe-000000000005';
    fields.primary.value ||= PRIMARY_APPROVER;
    if (!selectedProducts().length) {
      form.querySelector(`input[value="${PRODUCTS[0]}"]`).checked = true;
      form.querySelector(`input[value="${PRODUCTS[2]}"]`).checked = true;
    }
    fields.note.value ||= '用于试点设备的授权流程演示。';
    errorText.hidden = true;
    syncSummary();
    showToast(fields.device.value.trim() ? '已补填示例数据' : '已补填示例数据，请手动输入现场名称');
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const products = selectedProducts();
    const device = fields.device.value.trim();
    const processor = fields.processor.value.trim();
    const serial = fields.serial.value.trim();
    const uuid = fields.uuid.value.trim();
    if (!products.length || !device || !processor || !serial || !uuid) {
      errorText.textContent = !products.length ? '请至少选择一个申请产品。' : '请填写现场名称和三项设备标识。';
      errorText.hidden = false;
      return;
    }
    const transcribed = Object.fromEntries(new FormData(form));
    if (transcribed.primary !== PRIMARY_APPROVER) {
      errorText.textContent = '请选择名单中的授权人。';
      errorText.hidden = false;
      return;
    }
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
        const response = await requestApi('/requests', { ...transcribed, products, replaces: original?.id || '' });
        ({ record } = await response.json());
        records = [record, ...records];
      } else {
        record = {
          id: createRecordKey(), applicant: currentUser, device, processor, serial, uuid,
          code: makeCode(processor, serial, uuid),
          primary: transcribed.primary, products, status: 'pending',
          ...term, note: transcribed.note.trim(),
          created: timeStamp(), issuedAt: '', approvedBy: '', replaces: original?.id || '',
        };
        saveRecords([record, ...records]);
      }
      resetRecordFilters();
      go('request', record.id);
      showToast('申请已提交，等待授权人审核');
    } catch (error) {
      button.disabled = false;
      errorText.textContent = serverMode ? `${error.message} 已填写内容仍保留。` : '浏览器暂时无法保存，请重试。已填写内容仍保留。';
      errorText.hidden = false;
    }
  });

  syncSummary();
}

function timeStamp() {
  return `${today()} ${new Date().toTimeString().slice(0, 5)}`;
}

function detailField(label, value, className = '') {
  return `<div${className ? ` class="${className}"` : ''}><dt>${label}</dt><dd${className ? ' class="note-text"' : ''}>${escapeHtml(value || '—')}</dd></div>`;
}

function renderRequest(id) {
  const record = records.find((item) => item.id === id);
  if (!record || !canView(record)) {
    renderUnavailable('申请记录不存在，或当前账号没有查看权限。');
    return;
  }
  const owner = currentUser === record.applicant;
  const pending = record.status === 'pending';
  const issued = record.status === 'issued';
  const rejected = record.status === 'rejected';
  const canDecide = canReview(record);
  const previous = records.find((item) => item.id === record.replaces);
  main.innerHTML = `
    ${pageHeader('申请详情', `提交于 ${record.created}`, statusBadge(record.status))}
    <div class="detail-grid">
      <div class="detail-main">
        <section class="panel section-pad detail-section" aria-labelledby="requester-title">
          <h2 class="panel-title" id="requester-title">申请信息</h2>
          <dl class="details">
            ${detailField('申请人姓名', USERS[record.applicant].name)}
            ${detailField('申请产品', record.products.join('、'))}
            ${detailField('授权天数', authorizationDaysText(record.days))}
            ${previous ? detailField('关联原授权', `${previous.device} · ${authorizationDaysText(previous.days)}`, 'field-full') : ''}
            ${detailField('申请说明', record.note || '未填写', 'field-full')}
          </dl>
        </section>
        <section class="panel section-pad detail-section" aria-labelledby="hardware-title">
          <h2 class="panel-title" id="hardware-title">设备信息</h2>
          <dl class="details">
            ${detailField('现场名称', record.device)}
            ${detailField('ProcessorID', record.processor)}
            ${detailField('SerialNumber', record.serial)}
            ${detailField('UUID', record.uuid)}
          </dl>
        </section>
      </div>
      <aside class="detail-side" aria-labelledby="delivery-title">
        <section class="panel section-pad">
          <h2 class="panel-title" id="delivery-title">审批与交付</h2>
          <dl class="summary-list">
            ${detailField('主授权人', USERS[record.primary].name)}
            ${issued ? detailField('批准人', USERS[record.approvedBy]?.name) + detailField('发放时间', record.issuedAt) : ''}
            ${rejected ? detailField('驳回人', USERS[record.rejectedBy]?.name) + detailField('驳回时间', record.rejectedAt) + detailField('驳回理由', record.rejectionReason, 'field-full') : ''}
          </dl>
          ${rejected ? '' : `<div class="detail-notice divider">
            ${canDecide ? `<div class="review-actions">
              <button class="button button-primary" id="approve" type="button">批准授权</button>
              <button class="button button-danger" id="reject" type="button" aria-haspopup="dialog">驳回申请</button>
            </div>` : ''}
            ${pending && owner ? `<p class="panel-note">${serverMode ? '申请已提交，等待授权人审核。' : `申请已提交。切换到${escapeHtml(USERS[record.primary].name)}即可体验审核。`}</p>` : ''}
            ${serverMode && pending && owner ? '<button class="button button-secondary" id="refresh-request" type="button">刷新审核状态</button>' : ''}
            ${pending && !owner && !canDecide ? '<p class="panel-note">请由本单的授权人审核。</p>' : ''}
            ${canDownload(record) ? `<p class="panel-note">已生成演示授权文件（TXT）。</p><button class="button button-primary" type="button" data-download="${escapeHtml(record.id)}">下载文件</button>` : ''}
            ${issued && !owner ? '<p class="panel-note">文件已发放，申请人可以下载。</p>' : ''}
          </div>`}
        </section>
      </aside>
    </div>
    ${canDecide ? `
      <dialog class="review-dialog" id="reject-dialog" aria-labelledby="reject-title" aria-describedby="reject-target">
        <h2 class="panel-title" id="reject-title">驳回申请</h2>
        <p class="panel-note" id="reject-target">${escapeHtml(record.device)}</p>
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
      </dialog>` : ''}`;

  document.querySelector('#refresh-request')?.addEventListener('click', refreshWorkbench);
  const rejectButton = document.querySelector('#reject');
  document.querySelector('#approve')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    const currentRecord = records.find((item) => item.id === id);
    if (!currentRecord || !canReview(currentRecord)) return;
    button.disabled = true;
    rejectButton.disabled = true;
    button.textContent = '正在发放';
    try {
      let alreadyIssued = false;
      if (serverMode) {
        const response = await requestApi(`/requests/${id}/approve`, {});
        const result = await response.json();
        alreadyIssued = result.alreadyIssued;
        replaceRecord(result.record);
      } else {
        replaceRecord({ ...currentRecord, status: 'issued', issuedAt: timeStamp(), approvedBy: currentUser });
      }
      showReviewOutcome(id, alreadyIssued ? '该申请已发放' : '授权已发放，申请人可以下载文件');
    } catch (error) {
      button.disabled = false;
      rejectButton.disabled = false;
      button.textContent = '批准授权';
      if (error.status === 409) await refreshWorkbench();
      showToast(serverMode ? error.message : '暂时无法保存发放结果，请重试');
    }
  });
  if (rejectButton) connectRejection(id, rejectButton);
}

function connectRejection(id, rejectButton) {
  const dialog = document.querySelector('#reject-dialog');
  const form = document.querySelector('#reject-form');
  const reasonInput = document.querySelector('#reject-reason');
  const errorText = document.querySelector('#reject-error');
  const cancel = document.querySelector('#cancel-reject');
  const submit = document.querySelector('#submit-reject');

  rejectButton.addEventListener('click', () => dialog.showModal());
  cancel.addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', (event) => { if (submit.disabled) event.preventDefault(); });
  reasonInput.addEventListener('input', () => { errorText.hidden = true; });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const record = records.find((item) => item.id === id);
    if (submit.disabled || !record || !canReview(record)) return;
    const rejectionReason = reasonInput.value.trim();
    if (!rejectionReason) {
      errorText.textContent = '请填写驳回理由。';
      errorText.hidden = false;
      reasonInput.focus();
      return;
    }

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
        replaceRecord({ ...record, status: 'rejected', rejectedAt: timeStamp(), rejectedBy: currentUser, rejectionReason });
      }
      dialog.close();
      showReviewOutcome(id, alreadyRejected ? '该申请已驳回' : '申请已驳回');
    } catch (error) {
      if (error.status === 409) {
        dialog.close();
        await refreshWorkbench();
        showToast(error.message);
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
  const currentRoute = route();
  if (currentRoute.page === 'request' && currentRoute.id === id) {
    renderRequest(id);
    const title = document.querySelector('#delivery-title');
    title?.setAttribute('tabindex', '-1');
    title?.focus();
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
  if (page === 'apply') renderApply(id);
  if (page === 'request') renderRequest(id);
  if (page === 'home') renderHome();
  if (page === 'warnings') renderWarnings();
  if (page === 'messages') renderNotifications();
}

document.querySelector('.skip-link').addEventListener('click', (event) => {
  event.preventDefault();
  main.focus();
});

main.addEventListener('click', (event) => {
  const filter = event.target.closest('[data-filter]');
  if (filter) {
    statusFilter = filter.dataset.filter;
    updateResults({ resetPage: true });
  }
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
  if (route().page === 'apply' && currentUser !== 'lin') go('home');
  else render();
});

window.addEventListener('hashchange', async () => {
  if (serverMode) await refreshWorkbench();
  else render();
  window.scrollTo(0, 0);
  main.focus({ preventScroll: true });
});

if (serverMode) {
  document.querySelector('#prototype-identity').hidden = true;
  document.querySelector('#current-avatar').hidden = true;
  document.querySelector('#workspace-mode').textContent = '局域网测试';
  document.querySelector('#sign-out').addEventListener('click', async () => {
    try {
      await requestApi('/logout', {});
      workbenchRequest++;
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
  window.setInterval(() => { if (currentUser) refreshNotifications(); }, 8000);
} else {
  render();
}
