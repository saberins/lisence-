import {products, selectedProducts} from "./domain.mjs";
import {deviceNoticeAction, deviceNoticeTitles} from "./device-domain.mjs";
import deviceCardTemplate from "./cards/device-authorization-notice.json" with {type:"json"};

const deviceCardTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone:"Asia/Shanghai", dateStyle:"medium", timeStyle:"short", hourCycle:"h23"
});

export function deviceNoticeCard(record, event, recipientId, detailUrl) {
  const issued = event === "issued";
  const expiry = event === "expiry";
  const backup = event === "submitted" && recipientId === record.data.backupId;
  const fields = {
    theme:issued ? "green" : expiry || backup ? "orange" : "blue",
    title:deviceNoticeTitles[event],
    recipientHint:expiry ? "请在工作台查看当前授权状态" : issued ? "授权文件可在申请详情中下载"
      : backup ? "你是本单的备选授权人" : "你是本单的主授权人",
    applicant:record.applicant.name,
    device:record.data.device,
    productNames:selectedProducts(record.data).map(key => products[key]).join("、"),
    code:record.code,
    timeLabel:expiry ? "到期日" : issued ? "发放时间" : "提交时间",
    time:expiry ? record.data.end : deviceCardTime.format(new Date((issued ? record.issuedNotice : record.submittedNotice)?.at ?? record.updated)),
    detailUrl, actionLabel:deviceNoticeAction(event)
  };
  const card = JSON.parse(JSON.stringify(deviceCardTemplate), (_key, value) =>
    typeof value === "string" ? value.replace(/\$\{(\w+)\}/g, (_match, name) => fields[name]) : value);
  if (expiry) card.config = {enable_forward:false};
  return card;
}
