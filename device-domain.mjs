import {applicationFragment, cleanTerm, endForDays, monthBefore, products, termDays, validDate} from "./domain.mjs";

export const deviceIdentifiers = {
  processorId:"ProcessorID",
  serialNumber:"SerialNumber",
  uuid:"UUID"
};
export const deviceStates = {pending: "待审核", issued: "已发放"};
export const deviceNoticeTitles = {submitted:"新的 License 授权申请", issued:"License 已发放", expiry:"License 到期预警"};
export const deviceAlertFragment = id => `#/authorization/reminders/${encodeURIComponent(id)}`;
export const deviceNoticeFragment = (event, id) => event === "expiry" ? deviceAlertFragment(id) : applicationFragment(id);
export const deviceNoticeAction = event => event === "expiry" ? "查看预警" : "查看详情";
export const deviceText = value => typeof value === "string" ? value.trim() : "";
export const validUuid = value => typeof value === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
export const validTime = value => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);

export function cleanDeviceApplication(input, account) {
  const term = cleanTerm(input);
  if (!term.permanent && !term.end && term.days) term.end = endForDays(term.start, term.days);
  return {
    device:deviceText(input.device), email:account.email || deviceText(input.email),
    ...Object.fromEntries(Object.keys(deviceIdentifiers).map(key => [key, deviceText(input[key])])),
    recipientId:deviceText(input.recipientId), backupId:deviceText(input.backupId),
    products:Array.isArray(input.products) ? [...new Set(input.products.map(deviceText))] : [],
    ...term, time:deviceText(input.time), notes:deviceText(input.notes), reference:deviceText(input.reference),
    type:input.reference ? "reapply" : "new"
  };
}

export function deviceApplicationErrors(data, recipients) {
  const errors = {};
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email) || data.email.length > 254) errors.email = "请填写有效的联系邮箱";
  if (!data.device || data.device.length > 120) errors.device = "请填写 1–120 字的设备信息";
  for (const [key, label] of Object.entries(deviceIdentifiers)) {
    if (!validDeviceIdentifier(data[key])) errors[key] = `请填写 1–128 字的 ${label}`;
  }
  const eligible = id => recipients.some(person => person.id === id);
  if (!eligible(data.recipientId)) errors.recipientId = "请选择主授权人";
  if (!eligible(data.backupId)) errors.backupId = "请选择备选授权人";
  else if (data.backupId === data.recipientId) errors.backupId = "请选择另一位授权人";
  if (!data.products.length || data.products.some(key => !Object.hasOwn(products, key))) errors.products = "请至少选择一个有效产品";
  if (!validDate(data.start)) errors.start = "请选择有效的生效日";
  if (!validTime(data.time)) errors.time = "请选择有效的生效时间";
  if (!data.permanent) {
    const count = termDays(data.start, data.end);
    if (!validDate(data.end) || (validDate(data.start) && count === null)) errors.end = "请选择等于或晚于生效日的到期日";
    if (data.days && endForDays(data.start, data.days) !== data.end) errors.days = "请输入与期限一致的正整数天数";
  }
  if (!data.notes || data.notes.length > 500) errors.notes = "请填写 1–500 字的申请说明";
  return errors;
}

function validDeviceIdentifier(value) {
  return Boolean(value) && value.length <= 128;
}

export async function deviceDataCode(data) {
  const entries = Object.keys(deviceIdentifiers).map(key => deviceText(data[key]));
  if (!entries.every(validDeviceIdentifier)) return "";
  const bytes = new TextEncoder().encode(JSON.stringify(entries));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const hex = Array.from(digest.slice(0, 8), byte => byte.toString(16).padStart(2, "0")).join("").toUpperCase();
  return `DC-${hex.slice(0, 8)}-${hex.slice(8)}`;
}

export function deviceTermLabel(data) {
  if (!validDate(data.start)) return "—";
  const start = [data.start, data.time].filter(Boolean).join(" ");
  return data.permanent ? `永久（${start} 起）` : `${start} 至 ${data.end || "—"}`;
}

export function deviceAlertState(record, today) {
  const {end, permanent} = record.data;
  if (record.state !== "issued" || permanent || !validDate(end) || monthBefore(end) > today) return "";
  if (record.supersededBy) return "renewed";
  return end < today ? "expired" : "due";
}

export const deviceAlertLabels = {due:"即将到期", expired:"授权已到期", renewed:"已重新授权"};

export function deviceAlert(record, today) {
  const state = deviceAlertState(record, today);
  return state === "renewed" ? "" : deviceAlertLabels[state] ?? "";
}
