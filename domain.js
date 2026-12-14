'use strict';

(function defineLicenseDomain(root) {
  const USERS = {
    lin: { name: '林晓', email: 'lin.xiao@example.com', role: '申请人' },
    chen: { name: '陈远', email: 'chen.yuan@example.com', role: '主审批人' },
    xu: { name: '许婷', role: '审批人' },
    gu: { name: '顾宁', role: '审批人' },
    zhou: { name: '周宁', email: 'zhou.ning@example.com', role: '申请人' },
  };
  const PRIMARY_APPROVER = 'chen';
  const BACKUP_CANDIDATES = ['xu', 'gu'];
  const HUNDRED_YEAR_TERM = 'hundred_years';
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
    let days;
    if (term === HUNDRED_YEAR_TERM) {
      const startDate = utcDate(start);
      const anniversary = new Date(startDate);
      anniversary.setUTCFullYear(anniversary.getUTCFullYear() + 100);
      days = (anniversary - startDate) / DAY;
    } else if (term === 'fixed' && ['number', 'string'].includes(typeof count)) {
      days = Number(count);
    }

    if (!Number.isSafeInteger(days) || days < 1) return null;
    const expiry = dateOffset(start, days - 1);
    return expiry ? { term, start, time: '09:00', days, expiry } : null;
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
    if (record.term === HUNDRED_YEAR_TERM) return `100 年（${start} 至 ${record.expiry}）`;
    return record.days ? `${start} 至 ${record.expiry}` : `永久（${start} 起）`;
  }

  function licenseText(record) {
    return [
      '授权文件（演示）', `申请设备：${record.device}`,
      ...(record.products.length ? [`授权产品：${record.products.join('、')}`] : []),
      `授权期限：${termText(record)}`, '',
    ].join('\r\n');
  }

  function licenseFileName(device) {
    const safeDevice = device.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').trim();
    return `${[...safeDevice].slice(0, 60).join('') || '设备'} - 授权文件.txt`;
  }

  const domain = { USERS, PRIMARY_APPROVER, BACKUP_CANDIDATES, HUNDRED_YEAR_TERM, PRODUCTS, DAY, today, utcDate,
    dateOffset, applicationTerm, makeCode, termText, licenseText, licenseFileName };
  if (typeof module === 'object' && module.exports) module.exports = domain;
  else root.LicenseDomain = domain;
})(globalThis);
