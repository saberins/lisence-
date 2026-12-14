'use strict';

const { USERS } = require('../domain.js');
const approvalTemplate = require('./设备授权审批卡片.json');

function approvalLink(recordLink, instanceCode) {
  if (!instanceCode) return { type: 'open_url', default_url: recordLink };

  const mobile = new URL('https://applink.feishu.cn/client/mini_program/open');
  mobile.searchParams.set('appId', 'cli_9cb844403dbb9108');
  const instance = new URLSearchParams({ instanceId: instanceCode });
  mobile.searchParams.set('path', `pages/detail/index?${instance}`);

  const desktop = new URL(mobile);
  desktop.searchParams.set('mode', 'appCenter');
  desktop.searchParams.set('path', `pc/pages/in-process/index?${instance}`);
  return { type: 'open_url', default_url: mobile.href, pc_url: desktop.href };
}

function buildNotificationCard(notice, origin) {
  const card = structuredClone(approvalTemplate);
  const [details, button] = card.body.elements;
  const values = {
    申请人姓名: USERS[notice.applicant]?.name || notice.applicant,
    设备现场: notice.device.replace(/[\r\n]+/g, ' '),
    申请时间: notice.requestCreated,
  };
  details.text.content = details.text.content.replace(/\{\{([^}]+)\}\}/g, (_, key) => values[key] ?? '—');

  if (notice.status === 'issued') {
    card.header.template = 'green';
    card.header.title.content = '设备授权已发放';
  } else if (notice.status === 'rejected') {
    card.header.template = 'red';
    card.header.title.content = '设备授权申请已驳回';
  }
  const recordLink = new URL(`/#home/${notice.requestId}`, origin).href;
  button.behaviors[0] = approvalLink(recordLink, notice.approvalInstanceCode);
  return { id: notice.id, kind: notice.kind, created: notice.created, read: notice.read, card };
}

module.exports = { buildNotificationCard };
