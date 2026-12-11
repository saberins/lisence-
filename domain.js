'use strict';

(function defineLicenseDomain(root) {
  const USERS = {
    lin: { name: '林晓', email: 'lin.xiao@example.com', role: '申请人' },
    chen: { name: '陈远', email: 'chen.yuan@example.com', role: '主授权人' },
    xu: { name: '许婷' }, // Display name for historical approvals and rejections.
    zhou: { name: '周宁', email: 'zhou.ning@example.com', role: '申请人' },
  };
  const PRIMARY_APPROVER = 'chen';
  const PRODUCTS = ['超控平台', '总控平台', 'Magic AI'];
  const DAY = 86_400_000;

  function today() {
    return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', dateStyle: 'short' }).format();
  }

  function utcDate(date) {
    return new Date(`${date}T00:00:00Z`);
  }

  function dateOffset(date, days) {
    const shifted = new Date(utcDate(date).getTime() + days * DAY);
    if (!Number.isFinite(shifted.getTime()) || shifted.getUTCFullYear() > 9999) return '';
    return shifted.toISOString().slice(0, 10);
  }

  function applicationTerm(term, count) {
    const start = today();
    const time = '09:00';
    if (term === 'permanent') return { start, time, days: null, expiry: '' };
    if (term !== 'fixed' || !['number', 'string'].includes(typeof count)) return null;

    const days = Number(count);
    if (!Number.isSafeInteger(days) || days < 1) return null;
    const expiry = dateOffset(start, days - 1);
    return expiry ? { start, time, days, expiry } : null;
  }

  function warningDate(expiry) {
    const date = utcDate(expiry);
    const previousMonthEnd = new Date(date);
    previousMonthEnd.setUTCDate(0);
    const offset = Math.min(previousMonthEnd.getUTCDate(), date.getUTCDate());
    previousMonthEnd.setUTCDate(offset);
    return previousMonthEnd.toISOString().slice(0, 10);
  }

  function makeCode(processor, serial, uuid) {
    if (![processor, serial, uuid].every(Boolean)) return '';
    let hash = 2166136261;
    for (const character of JSON.stringify([processor, serial, uuid])) {
      hash = Math.imul(hash ^ character.codePointAt(0), 16777619);
    }
    const hex = (hash >>> 0).toString(16).toUpperCase().padStart(8, '0');
    return `DEV-${hex.slice(0, 4)}-${hex.slice(4)}`;
  }

  function termText(record) {
    const start = `${record.start} ${record.time}`;
    return record.days ? `${start} 至 ${record.expiry}` : `永久（${start} 起）`;
  }

  function licenseText(record) {
    return [
      '授权文件（演示）', `申请设备：${record.device}`,
      `授权产品：${record.products.join('、')}`, `授权期限：${termText(record)}`, '',
    ].join('\r\n');
  }

  function licenseFileName(device) {
    const safeDevice = device.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').trim();
    return `${[...safeDevice].slice(0, 60).join('') || '设备'} - 授权文件.txt`;
  }

  const domain = { USERS, PRIMARY_APPROVER, PRODUCTS, DAY, today, utcDate,
    dateOffset, applicationTerm, warningDate, makeCode, termText, licenseText, licenseFileName };
  if (typeof module === 'object' && module.exports) module.exports = domain;
  else root.LicenseDomain = domain;
})(globalThis);
