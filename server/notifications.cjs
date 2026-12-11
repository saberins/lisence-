'use strict';

const { USERS, today, termText } = require('../domain.js');
const cardTemplate = require('./设备授权通知卡片.json');

function buildNotificationCard(notice, origin) {
  const card = structuredClone(cardTemplate);
  const [intro, details, button] = card.body.elements;
  const applicantName = USERS[notice.applicant]?.name || notice.applicant;
  const deviceInfo = [
    `申请设备　${notice.device.replace(/[\r\n]+/g, ' ')}`,
    `设备数据码　${notice.code}`,
    `授权产品　${notice.products.join('、')}`,
  ];

  let destination = `/#request/${notice.requestId}`;
  if (notice.kind === 'review_requested') {
    card.header.title.content = notice.status === 'pending' ? '设备授权待审核' : '设备授权申请已处理';
    intro.text.content = `${applicantName}提交了设备授权申请，你是这张申请的主授权人。`;
    button.text.content = '查看申请';
  } else if (notice.kind === 'issued') {
    card.header.template = 'green';
    card.header.title.content = '授权已批准并发放';
    intro.text.content = '设备授权已经批准，授权文件可在申请详情中下载。';
    button.text.content = '查看结果';
  } else if (notice.kind === 'rejected') {
    card.header.template = 'red';
    card.header.title.content = '设备授权申请已驳回';
    intro.text.content = `${USERS[notice.rejectedBy]?.name || '授权人'}驳回了你的设备授权申请。`;
    button.text.content = '查看驳回原因';
  } else {
    const expired = notice.expiry < today();
    card.header.template = notice.renewed ? 'green' : 'orange';
    card.header.title.content = notice.renewed ? '设备已重新授权' : expired ? '设备授权已到期' : '设备授权即将到期';
    intro.text.content = notice.renewed ? '这台设备已发放新的授权。' : '如需继续使用，请提交新的授权申请。';
    button.text.content = notice.renewed ? '查看原授权' : '重新申请';
    if (!notice.renewed) destination = `/#apply/${notice.requestId}`;
  }

  deviceInfo.push(notice.kind === 'expiring' ? `到期日期　${notice.expiry}` : `授权期限　${termText(notice)}`);
  if (notice.kind === 'rejected') deviceInfo.push(`驳回理由　${notice.rejectionReason.replace(/[\r\n]+/g, ' ')}`);
  details.text.content = deviceInfo.join('\n');
  button.behaviors[0].default_url = new URL(destination, origin).href;

  return { id: notice.id, kind: notice.kind, created: notice.created, read: notice.read, card };
}

function queueExpiryNotices(pool, currentDate = today()) {
  return pool.query(`INSERT INTO license_notifications (request_id, recipient, kind)
    SELECT original.id, original.applicant, 'expiring'
      FROM license_requests AS original
      WHERE original.status = 'issued' AND original.expiry_date IS NOT NULL
        AND (original.expiry_date - INTERVAL '1 month')::date <= $1::date
        AND NOT EXISTS (SELECT 1 FROM license_requests WHERE replaces = original.id AND status = 'issued')
        AND NOT EXISTS (SELECT 1 FROM license_notifications
          WHERE request_id = original.id AND recipient = original.applicant AND kind = 'expiring')
    ON CONFLICT (request_id, recipient, kind) DO NOTHING`, [currentDate]);
}

module.exports = { buildNotificationCard, queueExpiryNotices };
