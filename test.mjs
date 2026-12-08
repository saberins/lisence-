import {strict as assert} from "node:assert";
import {test} from "node:test";
import {DatabaseSync} from "node:sqlite";
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {addDays, authorizationDates, chinaToday, endForDays, monthBefore, reviewTeamId, saveRecord, termDays} from "./domain.mjs";
import {route} from "./api.mjs";
import {deviceRoute} from "./device-api.mjs";
import {deviceAlert, deviceDataCode, deviceTermLabel} from "./device-domain.mjs";
import {createDeviceNotifier, runDeviceNotifications} from "./device-notifications.mjs";
import {createFeishuAuth} from "./feishu-auth.mjs";
import {generateDeviceLicense} from "./license-generator.mjs";
import {runReminders, sendEmail} from "./reminders.mjs";
import {demoAccount, serve} from "./runtime.mjs";

function storage({withBackupMigration = true} = {}) {
  const sqlite = new DatabaseSync(":memory:");
  const objects = new Map();
  sqlite.exec(readFileSync(new URL("./drizzle/0000_license.sql", import.meta.url), "utf8"));
  sqlite.exec(readFileSync(new URL("./drizzle/0001_device.sql", import.meta.url), "utf8"));
  const migrateBackup = () => {
    sqlite.exec(readFileSync(new URL("./drizzle/0002_device_backup.sql", import.meta.url), "utf8"));
    sqlite.exec(readFileSync(new URL("./drizzle/0003_device_notice_policy.sql", import.meta.url), "utf8"));
  };
  if (withBackupMigration) migrateBackup();
  return {
    migrateBackup,
    objects,
    files: {put:(key, bytes) => objects.set(key, {body:bytes}), get:key => objects.get(key), delete:key => objects.delete(key)},
    all: (sql, ...args) => sqlite.prepare(sql).all(...args),
    first: (sql, ...args) => sqlite.prepare(sql).get(...args),
    run: (sql, ...args) => Number(sqlite.prepare(sql).run(...args).changes)
  };
}
const applicant = {scope:"production", id:"an", name:"安", email:"an@example.test", admin:false};
const admin = {scope:"production", id:"admin", name:"管", email:"admin@example.test", admin:true};
const other = {scope:"production", id:"lu", name:"陆", email:"lu@example.test", admin:false};
const today = chinaToday();
const terms = {start:today, end:addDays(today,10)};
const details = {type:"new", project:"座椅正反面飞拍检测", purpose:"生产", ...terms, notes:"现场验证",
  applicantName:"张安", recipientId:reviewTeamId, products:["control","vision"]};
async function call(db, account, path, data, env = {}) {
  const request = new Request(`http://localhost/api/${path}`, data ? {
    method:"POST", headers:{"x-license-action":"1", "Content-Type":"application/json"}, body:JSON.stringify(data)
  } : {});
  const response = await route(request, db, account, env, db.files);
  return {status: response.status, ...(await response.json())};
}
function issue(db, id, rev, number, account = admin) {
  return call(db, account, "review", {id, rev, number, action:"issue"});
}

const deviceEnv = {LICENSE_PRODUCTION:"1", LICENSE_AUTH_PROVIDER:"feishu",
  LICENSE_REVIEW_RECIPIENTS:JSON.stringify({ou_zhou:"周宁", ou_xu:"许晨"}),
  LICENSE_NOTIFY_BACKUP_REVIEW:"1",
  FEISHU_APP_ID:"cli_test", FEISHU_APP_SECRET:"test-secret", FEISHU_PUBLIC_ORIGIN:"https://work.example.test"};
function deviceAccount(id, name, email = "") {
  return {id:"feishu:ou_" + id, scope:"feishu:tenant:cli_test", name, email, demo:false, admin:false};
}
const owner = deviceAccount("chen", "陈晓");
const primary = deviceAccount("zhou", "周宁");
const backup = deviceAccount("xu", "许晨");
const colleague = deviceAccount("lin", "林然");
const otherMember = deviceAccount("zhao", "赵敏");
const deviceDate = new Date("2027-02-20T02:00:00Z");
const deviceForm = {device:"测试设备", email:"chen@example.test", processorId:"CPU001", serialNumber:"BIOS001",
  uuid:"f428bea5-aecf-4878-b281-c5d12d3d0977",
  recipientId:primary.id, backupId:backup.id, products:["control","magic"], start:"2027-03-02", time:"09:30",
  days:"30", end:"2027-03-31", notes:"上线验证"};
function deviceRequest(path, data) {
  return new Request(deviceEnv.FEISHU_PUBLIC_ORIGIN + "/api/" + path, data ? {method:"POST",
    headers:{"x-license-action":"1", "Content-Type":"application/json"}, body:JSON.stringify(data)} : {});
}
function deviceCall(db, account, path, data, {env = deviceEnv, clock = deviceDate, generate} = {}) {
  return deviceRoute(deviceRequest(path, data), db, account, env, {clock, generate});
}
async function submitDevice(db, data = deviceForm, id = crypto.randomUUID(), opts) {
  assert.equal((await deviceCall(db, owner, "applications", {id, data}, opts)).status, 200);
  return id;
}

test("未登录时，Sites 演示和企业飞书各自提示正确的登录方式", async () => {
  const db = storage();
  for (const [env, provider] of [[{}, "chatgpt"], [deviceEnv, "feishu"]]) {
    for (const path of ["dashboard", "review-inbox"]) {
      const response = await deviceCall(db, null, path, null, {env});
      assert.equal(response.status, 401);
      assert.equal((await response.json()).signIn, provider);
    }
  }
});

test("设备申请绑定当前账号，数据码和多产品随一张单保存，指定授权人独立可见", async () => {
  const db = storage();
  const bad = await deviceCall(db, owner, "applications", {id:crypto.randomUUID(), data:{
    ...deviceForm, email:"", processorId:"   ", serialNumber:"A".repeat(129), uuid:""
  }});
  assert.equal(bad.status,422);
  assert.deepEqual(Object.keys((await bad.json()).errors), ["email","processorId","serialNumber","uuid"]);
  assert.equal(db.first("SELECT COUNT(*) AS count FROM applications").count,0);
  const id = await submitDevice(db, {...deviceForm, applicantName:"伪造姓名", dataCode:"伪造数据码"});
  await submitDevice(db, deviceForm, id);
  const dashboard = await (await deviceCall(db, owner, "dashboard")).json();
  const [record] = dashboard.records;
  assert.equal(dashboard.records.length,1);
  assert.equal(record.state,"pending");
  assert.deepEqual(record.applicant,{name:owner.name,email:deviceForm.email});
  assert.deepEqual(record.data.products, ["control","magic"]);
  assert.equal(record.data.processorId, deviceForm.processorId);
  assert.equal(record.data.serialNumber, deviceForm.serialNumber);
  assert.equal(record.data.uuid, deviceForm.uuid);
  assert.equal(deviceTermLabel(record.data),"2027-03-02 09:30 至 2027-03-31");
  assert.equal(record.dataCode,await deviceDataCode(deviceForm));
  for (const key of ["processorId", "serialNumber", "uuid"]) {
    assert.notEqual(record.dataCode, await deviceDataCode({...deviceForm, [key]:deviceForm[key] + "2"}));
    assert.equal(await deviceDataCode({...deviceForm, [key]:" "}), "");
  }
  assert.equal(record.dataCode, await deviceDataCode({...deviceForm, processorId:" CPU001 ", data4:"旧字段"}));
  const review = await (await deviceCall(db, primary, "applications/" + id)).json();
  assert.equal(review.dataCode, record.dataCode);
  assert.equal(review.canApprove,true);
  const recordForBackup = await (await deviceCall(db, backup, "applications/" + id)).json();
  assert.equal(recordForBackup.canApprove,true);
  const backupDashboard = await (await deviceCall(db, backup, "dashboard")).json();
  assert.deepEqual(backupDashboard.records.filter(row => row.assignedReviewer && row.canApprove).map(row => row.id), [id]);
  assert.equal((await deviceCall(db, otherMember, "applications/" + id)).status,403);
  assert.equal((await deviceCall(db, {...owner, scope:"feishu:other:cli_test"}, "applications/" + id)).status,403);
  const inbox = await (await deviceCall(db, primary, "notices")).json();
  assert.deepEqual(inbox.map(notice => [notice.id,notice.event,notice.backupNotice]),[[id,"submitted",false]]);
  const backupInbox = await (await deviceCall(db, backup, "notices")).json();
  assert.deepEqual(backupInbox.map(notice => [notice.id,notice.event,notice.backupNotice]),[[id,"submitted",true]]);
  assert.deepEqual(await (await deviceCall(db, otherMember, "notices")).json(), []);
});

test("历史申请保留原始设备字段和数据码，仍可正常发放", async () => {
  const db = storage();
  const id = await submitDevice(db);
  db.run(`UPDATE applications SET body=json_set(
    json_remove(body,'$.data.processorId','$.data.serialNumber','$.data.uuid'),
    '$.data.data1','旧序列号','$.data.data2','旧工位','$.data.data3','旧主机','$.data.data4','旧环境',
    '$.dataCode','DC-11445566-22334455')
    WHERE id=?`, id);
  const path = "applications/" + id;
  assert.equal((await deviceCall(db, backup, path + "/approve", {})).status,200);
  const record = await (await deviceCall(db, owner, path)).json();
  assert.equal(record.data.data1,"旧序列号");
  assert.equal(record.data.data4,"旧环境");
  assert.equal(record.data.processorId, undefined);
  assert.equal(record.dataCode,"DC-11445566-22334455");
  const dashboard = await (await deviceCall(db, owner, "dashboard")).json();
  assert.equal(dashboard.records[0].dataCode, record.dataCode);
});

test("申请写入失败时申请与通知均未创建，可使用原表单重试", async () => {
  const db = storage();
  const failing = {...db, run(sql, ...args) {
    if (sql.startsWith("INSERT OR IGNORE INTO applications")) throw new Error("mock write failure");
    return db.run(sql, ...args);
  }};
  const id = crypto.randomUUID();
  const form = {...deviceForm, days:"", end:"", permanent:true, products:["vision"]};
  const failed = await serve(deviceRequest("applications", {id,data:form}), failing, owner, deviceEnv);
  assert.equal(failed.status,500);
  assert.equal(db.first("SELECT COUNT(*) AS count FROM applications").count,0);
  assert.equal(db.first("SELECT COUNT(*) AS count FROM device_deliveries").count,0);
  await submitDevice(db, form, id);
  const record = await (await deviceCall(db, owner, "applications/" + id)).json();
  assert.equal(deviceTermLabel(record.data),"永久（2027-03-02 09:30 起）");
  assert.equal(record.data.end,"");
  assert.deepEqual(record.data.products,["vision"]);
});

test("发放失败后由备选授权人立即重试，申请人和指定共享成员下载同一份文件", async () => {
  const db = storage();
  const id = await submitDevice(db);
  const path = "applications/" + id;
  assert.equal((await deviceCall(db, owner, path + "/approve", {})).status,403);
  const failure = await deviceCall(db, primary, path + "/approve", {}, {generate() {throw new Error("mock file failure");}});
  assert.equal(failure.status,503);
  assert.equal(db.first("SELECT state FROM applications WHERE id=?",id).state,"pending");
  assert.equal(db.first("SELECT COUNT(*) AS count FROM device_deliveries").count,2);
  assert.equal((await (await deviceCall(db, primary, path)).json()).canApprove,true);
  assert.equal((await deviceCall(db, backup, path + "/approve", {})).status,200);
  const [record] = (await (await deviceCall(db, owner, "dashboard")).json()).records;
  const detail = await (await deviceCall(db, owner, path)).json();
  const download = await deviceCall(db, owner, path + "/license");
  const downloadText = await download.text();
  assert.equal(record.state,"issued");
  assert.equal(detail.issuedBy,backup.id);
  assert.deepEqual(detail.history.at(-1),{date:deviceDate.toISOString(), label:"批准并发放", who:backup.name});
  assert.equal(record.downloadName,detail.downloadName);
  assert.match(download.headers.get("Content-Disposition"), /-DEMO\.txt/);
  assert.match(downloadText, new RegExp(id));
  assert.match(downloadText, /授权文件[\s\S]*超控平台、Magic AI/);
  assert.equal((await deviceCall(db, primary, path + "/license")).status,403);
  assert.equal(db.first("SELECT COUNT(*) AS count FROM device_deliveries").count,3);
  await deviceCall(db, colleague, "dashboard");
  assert.equal((await deviceCall(db, otherMember, path + "/share", {recipientId:colleague.id})).status,403);
  const share = await (await deviceCall(db, owner, path + "/share", {recipientId:colleague.id})).json();
  const sharePath = "shares/" + share.fragment.split("/").at(-1);
  assert.equal((await deviceCall(db, otherMember, sharePath)).status,403);
  assert.equal((await deviceCall(db, owner, sharePath)).status,403);
  assert.equal((await deviceCall(db, colleague, path)).status,403);
  assert.equal((await (await deviceCall(db, colleague, sharePath)).json()).filename,record.downloadName);
  assert.equal(await (await deviceCall(db, colleague, sharePath + "/license")).text(),downloadText);
  assert.equal((await deviceCall(db, colleague, sharePath, null, {clock:new Date(share.expiresAt)})).status,403);
});

test("主备同时批准只执行一次文件生成，双方均可查看实际批准人和时间", async () => {
  const db = storage();
  const id = await submitDevice(db);
  const path = "applications/" + id;
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  let generations = 0;
  const options = {async generate(record) {
    generations++;
    started.resolve();
    await release.promise;
    return generateDeviceLicense(record);
  }};
  const first = deviceCall(db, primary, path + "/approve", {}, options);
  await started.promise;
  try {
    const busy = await deviceCall(db, backup, path + "/approve", {}, options);
    assert.equal(busy.status,202);
    assert.deepEqual(await busy.json(),{id,state:"issuing"});
    const active = await (await deviceCall(db, backup, path)).json();
    assert.equal(active.issuing,true);
    assert.equal(active.assignedReviewer,true);
    assert.equal(active.canApprove,false);
    assert.equal((await deviceCall(db, owner, path + "/approve", {})).status,403);
  } finally {
    release.resolve();
  }
  assert.deepEqual(await (await first).json(),{id,state:"issued"});
  // Reopening or submitting from the original backup notification sees the result of the winner.
  assert.deepEqual(await (await deviceCall(db, backup, path + "/approve", {}, options)).json(),{id,state:"issued"});
  for (const reviewer of [primary, backup]) {
    const result = await (await deviceCall(db, reviewer, path)).json();
    assert.equal(result.state,"issued");
    assert.equal(result.canApprove,false);
    assert.equal(result.issuing,false);
    assert.equal(result.issuedBy,primary.id);
    assert.deepEqual(result.history.at(-1),{date:deviceDate.toISOString(), label:"批准并发放", who:primary.name});
    const dashboard = await (await deviceCall(db, reviewer, "dashboard")).json();
    assert.ok(!dashboard.records.some(row => row.assignedReviewer && row.state === "pending"));
  }
  assert.equal(generations,1);
  assert.equal(db.first("SELECT COUNT(*) AS count FROM device_deliveries WHERE event='issued'").count,1);
});

test("发放保存失败时释放申请占用，旧待审申请可补发一次备选通知", async () => {
  const db = storage({withBackupMigration:false});
  const issued = await submitDevice(db);
  await deviceCall(db, primary, "applications/" + issued + "/approve", {});
  const id = await submitDevice(db);
  const path = "applications/" + id;
  const failing = {...db, run(sql, ...args) {
    if (sql.startsWith("UPDATE applications SET state=") && args[0] === "issued") throw new Error("mock file write failure");
    return db.run(sql, ...args);
  }};
  assert.equal((await deviceCall(failing, primary, path + "/approve", {})).status,503);
  db.migrateBackup();
  db.migrateBackup();
  const backupInbox = await (await deviceCall(db, backup, "notices")).json();
  assert.deepEqual(backupInbox.map(notice => notice.id),[id]);
  assert.equal((await (await deviceCall(db, backup, path)).json()).canApprove,true);
  assert.equal((await deviceCall(db, backup, path + "/approve", {})).status,200);
});

test("过期的发放请求不能覆盖重新发放的文件和审批结果", async () => {
  const db = storage();
  const id = await submitDevice(db);
  const path = "applications/" + id;
  const generated = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const staleRequest = deviceCall(db, primary, path + "/approve", {}, {async generate(record) {
    generated.resolve();
    await finish.promise;
    return {...generateDeviceLicense(record), contents:"旧请求的内容"};
  }});
  await generated.promise;
  const later = {clock:new Date(deviceDate.getTime() + 121000)};
  try {
    assert.equal((await (await deviceCall(db, backup, path, null, later)).json()).canApprove,true);
    assert.equal((await deviceCall(db, backup, path + "/approve", {}, later)).status,200);
  } finally {
    finish.resolve();
  }
  assert.equal((await (await staleRequest).json()).state,"issued");
  const finalRecord = await (await deviceCall(db, primary, path, null, later)).json();
  assert.equal(finalRecord.issuedBy,backup.id);
  assert.match(await (await deviceCall(db, owner, path + "/license", null, later)).text(), /^授权文件/);
  assert.equal(db.first("SELECT COUNT(*) AS count FROM device_deliveries WHERE event='issued'").count,1);
});

test("到期预警有自然月月末规则，补发前保留原到期提示，仅关联发放后清除", async () => {
  const db = storage();
  const original = await submitDevice(db);
  const otherId = await submitDevice(db, {...deviceForm, device:"另一台设备"});
  const permanent = await submitDevice(db, {...deviceForm, permanent:true});
  const approveDevice = (id, account = primary, opts) => deviceCall(db, account, "applications/" + id + "/approve", {}, opts);
  await approveDevice(original);
  await approveDevice(otherId);
  await approveDevice(permanent);
  const alertsOn = async day => (await (await deviceCall(db, owner, "dashboard", null,
    {clock:new Date(day + "T02:00:00Z")})).json()).records.flatMap(row => {
      const status = deviceAlert(row,day);
      return status ? [[row.id,status]] : [];
    });
  assert.deepEqual(await alertsOn("2027-02-27"),[]);
  assert.equal((await alertsOn("2027-02-28")).length,2);
  const day = {clock:new Date("2027-03-10T02:00:00Z")};
  const renewal = await submitDevice(db, {...deviceForm, reference:original, start:"2027-04-01", end:"2027-04-30"}, undefined, day);
  assert.ok((await alertsOn("2027-04-01")).some(entry => entry[0] === original && entry[1] === "授权已到期"));
  assert.equal((await approveDevice(renewal, backup, {clock:new Date("2027-04-01T02:00:00Z")})).status,200);
  assert.ok(!(await alertsOn("2027-04-01")).some(entry => entry[0] === original));
  assert.ok((await alertsOn("2027-04-01")).some(entry => entry[0] === otherId));
});

test("公司指定的主授权人可查看全企业预警摘要，默认只给本单主授权人发待审卡片", async () => {
  const db = storage();
  const env = {...deviceEnv, LICENSE_PRIMARY_REVIEWERS:"ou_lin", LICENSE_NOTIFY_BACKUP_REVIEW:"0",
    LICENSE_REVIEW_RECIPIENTS:JSON.stringify({ou_zhou:"周宁", ou_xu:"许晨", ou_lin:"林然"})};
  const opts = {env};
  const id = await submitDevice(db, deviceForm, undefined, opts);
  const path = "applications/" + id;
  db.migrateBackup();
  assert.deepEqual(db.all("SELECT recipient_id FROM device_deliveries").map(row => row.recipient_id), [primary.id]);
  const companyDashboard = await (await deviceCall(db, colleague, "dashboard", null, opts)).json();
  assert.equal(companyDashboard.account.companyScope, true);
  assert.deepEqual(companyDashboard.records, []);
  assert.deepEqual(companyDashboard.alerts, []);
  assert.equal((await deviceCall(db, colleague, path, null, opts)).status, 403);
  assert.equal((await deviceCall(db, colleague, path + "/approve", {}, opts)).status, 403);
  assert.equal((await deviceCall(db, colleague, path + "/license", null, opts)).status, 403);
  assert.equal((await deviceCall(db, {...colleague, scope:"another-tenant"}, path, null, opts)).status, 403);
  const assignedId = await submitDevice(db, {...deviceForm, backupId:colleague.id}, undefined, opts);
  assert.equal((await deviceCall(db, backup, "applications/" + assignedId, null, opts)).status, 403);
  const legacyNotice = await submitDevice(db);
  const received = [];
  await runDeviceNotifications(db, owner.scope, async row => {
    received.push([row.application_id, row.recipient_id]);
    return row.id;
  }, deviceDate);
  assert.ok(received.some(([applicationId, recipient]) => applicationId === legacyNotice && recipient === primary.id));
  assert.ok(received.every(([, recipient]) => recipient === primary.id));
  assert.deepEqual(await (await deviceCall(db, backup, "notices", null, opts)).json(), []);
  assert.equal((await (await deviceCall(db, backup, path, null, opts)).json()).canApprove, true);
  assert.equal((await deviceCall(db, primary, path + "/approve", {}, opts)).status, 200);
  const due = {env,clock:new Date("2027-02-28T02:00:00Z")};
  const {records, alerts} = await (await deviceCall(db, colleague, "dashboard", null, due)).json();
  assert.deepEqual(records.map(row => row.id), [assignedId]);
  assert.deepEqual(alerts, [{id,state:"due",ownedByMe:false,
    data:{device:deviceForm.device, end:deviceForm.end, products:deviceForm.products}}]);
  assert.equal((await deviceCall(db, colleague, path + "/alert", null, due)).status, 403);
  const otherTenant = {...colleague, scope:"another-tenant"};
  assert.deepEqual((await (await deviceCall(db, otherTenant, "dashboard", null, due)).json()).alerts, []);
});

test("北京时间月末预警仅发给本人，重试保持同一张卡片，重新发放后旧链接显示已重新授权", async () => {
  const db = storage();
  const env = {...deviceEnv, LICENSE_PRIMARY_REVIEWERS:"ou_zhou", LICENSE_NOTIFY_BACKUP_REVIEW:"0"};
  const original = await submitDevice(db, deviceForm, undefined, {env});
  const second = await submitDevice(db, {...deviceForm, device:"另一台设备", products:["magic"]}, undefined, {env});
  const permanent = await submitDevice(db, {...deviceForm, permanent:true}, undefined, {env});
  for (const id of [original,second,permanent]) {
    assert.equal((await deviceCall(db, backup, `applications/${id}/approve`, {}, {env})).status, 200);
  }
  const path = "applications/" + original + "/alert";
  const clock = new Date("2027-02-27T16:00:00Z");
  const before = new Date(clock.getTime() - 1);
  assert.equal((await deviceCall(db, owner, path, null, {env,clock:before})).status,404);
  const expiryCalls = [];
  const notifier = createDeviceNotifier(env, async (url, request) => {
    if (url.includes("tenant_access_token")) return Response.json({code:0,tenant_access_token:"test",expire:7200});
    const body = JSON.parse(request.body);
    const card = JSON.parse(body.content);
    if (card.header.title.content === "License 到期预警") {
      expiryCalls.push({body, card});
      if (expiryCalls.length === 1) return Response.json({code:123}, {status:503});
    }
    return Response.json({code:0,data:{message_id:"om_" + body.uuid}});
  });
  await runDeviceNotifications(db, owner.scope, notifier, before);
  assert.equal(expiryCalls.length,0);
  assert.equal((await (await deviceCall(db, owner, path, null, {env,clock})).json()).state,"due");
  await Promise.all([runDeviceNotifications(db, owner.scope, notifier, clock), runDeviceNotifications(db, owner.scope, notifier, clock)]);
  await runDeviceNotifications(db, owner.scope, notifier, new Date(clock.getTime() + 61000));
  assert.equal(expiryCalls.length,3);
  assert.ok(expiryCalls.every(({body}) => body.receive_id === "ou_chen"));
  assert.equal(new Set(expiryCalls.map(({body}) => body.uuid)).size,2);
  assert.equal(db.first("SELECT count(*) AS count FROM device_deliveries WHERE event='expiry' AND status='sent'").count,2);
  const button = card => card.body.elements.find(element => element.tag === "button");
  const target = card => new URL(new URL(button(card).behaviors[0].default_url).searchParams.get("url")).hash;
  const card = expiryCalls.find(({card}) => target(card).endsWith(original)).card;
  assert.equal(card.config.enable_forward,false);
  assert.equal(button(card).text.content,"查看预警");
  assert.equal(target(card),"#/authorization/reminders/" + original);
  assert.ok(card.body.elements.some(element => element.text?.content === "到期日：2027-03-31"));
  const dashboard = await (await deviceCall(db, primary, "dashboard", null, {env,clock})).json();
  assert.deepEqual(new Set(dashboard.alerts.map(row => row.id)), new Set([original,second]));
  for (const account of [primary,backup,otherMember]) {
    assert.equal((await deviceCall(db, account, path, null, {env,clock})).status,403);
    assert.ok(!(await (await deviceCall(db, account, "notices", null, {env,clock})).json()).some(notice => notice.event === "expiry"));
  }
  const later = {env, clock:new Date("2027-04-01T02:00:00Z")};
  const replacement = {...deviceForm, reference:original, products:["vision"], start:"2027-04-02", end:"2027-05-01"};
  const blocked = await deviceCall(db, primary, "applications", {id:crypto.randomUUID(),data:replacement}, later);
  assert.equal(blocked.status,422);
  assert.ok((await blocked.json()).errors.reference);
  const next = await submitDevice(db, replacement, undefined, later);
  const additional = await submitDevice(db, {...replacement, reference:second, products:["magic","vision"]}, undefined, later);
  assert.equal((await (await deviceCall(db, owner, path, null, later)).json()).state,"expired");
  for (const id of [next,additional]) {
    assert.equal((await deviceCall(db, backup, `applications/${id}/approve`, {}, later)).status,200);
  }
  assert.equal((await (await deviceCall(db, owner, path, null, later)).json()).state,"renewed");
  const updated = await (await deviceCall(db, primary, "dashboard", null, later)).json();
  assert.ok(!updated.alerts.some(row => [original,second].includes(row.id)));
  const inbox = await (await deviceCall(db, owner, "review-inbox", null, later)).json();
  assert.ok(inbox.messages.some(message => message.stateLabel === "已重新授权" && new URL(button(message.card).behaviors[0].default_url).hash.endsWith(original)));
  await runDeviceNotifications(db, owner.scope, notifier, later.clock);
  assert.equal(expiryCalls.length,5);
  assert.ok(expiryCalls.slice(3).every(({card}) => [next,additional].includes(target(card).split("/").at(-1))));
});

test("主备接收独立待审卡片，单侧通知失败只补发对应消息", async () => {
  const db = storage();
  const id = await submitDevice(db);
  const calls = [];
  const failures = new Set(["ou_xu", "ou_chen"]);
  const notifier = createDeviceNotifier(deviceEnv, async (url, options) => {
    if (url.includes("tenant_access_token")) return Response.json({code:0,tenant_access_token:"test",expire:7200});
    const body = JSON.parse(options.body);
    calls.push(body);
    if (failures.delete(body.receive_id)) return Response.json({code:123}, {status:503});
    return Response.json({code:0,data:{message_id:"om_" + body.uuid}});
  });
  const options = {notifyBackup:true};
  await runDeviceNotifications(db, owner.scope, notifier, deviceDate, options);
  assert.equal(db.first("SELECT status FROM device_deliveries WHERE recipient_id=?",primary.id).status,"sent");
  assert.equal(db.first("SELECT status FROM device_deliveries WHERE recipient_id=?",backup.id).status,"retry");
  for (const reviewer of [primary, backup]) {
    const dashboard = await (await deviceCall(db, reviewer, "dashboard")).json();
    assert.ok(dashboard.records.some(row => row.id === id && row.canApprove));
  }
  await deviceCall(db, backup, "applications/" + id + "/approve", {});
  await runDeviceNotifications(db, owner.scope, notifier, new Date(deviceDate.getTime() + 1000), options);
  assert.equal(db.first("SELECT state FROM applications WHERE id=?",id).state,"issued");
  assert.ok((await deviceCall(db, owner, "applications/" + id + "/license")).ok);
  assert.equal(db.first("SELECT status FROM device_deliveries WHERE event='issued'").status,"retry");
  await runDeviceNotifications(db, owner.scope, notifier, new Date(deviceDate.getTime() + 61000), options);
  await runDeviceNotifications(db, owner.scope, notifier, new Date(deviceDate.getTime() + 121000), options);
  assert.equal(calls.length,5);
  assert.equal(calls.filter(call => call.receive_id === "ou_zhou").length,1);
  for (const recipient of ["ou_xu","ou_chen"]) {
    const deliveries = calls.filter(call => call.receive_id === recipient);
    assert.equal(deliveries.length,2);
    assert.equal(deliveries[0].uuid,deliveries[1].uuid);
  }
  assert.equal(db.first("SELECT COUNT(*) AS count FROM device_deliveries WHERE status='sent'").count,3);
  for (const message of calls) {
    const card = JSON.parse(message.content);
    const target = new URL(card.body.elements.find(element => element.tag === "button").behaviors[0].default_url);
    assert.equal(new URL(target.searchParams.get("url")).hash,"#/authorization/records/" + id);
    assert.equal(card.body.elements.some(element => element.text?.content === "你是本单的备选授权人"),message.receive_id === "ou_xu");
  }
});

test("卡片模拟器按身份展示通知，主备卡片直达同一申请并更新发放状态", async () => {
  const db = storage();
  const local = demoAccount("device-card-preview", false);
  const env = {LICENSE_NOTIFY_BACKUP_REVIEW:"1"};
  const id = crypto.randomUUID();
  await serve(deviceRequest("applications", {id, data:{...deviceForm, recipientId:"reviewer", backupId:"backup"}}), db, local, env);
  const preview = async role => (await serve(deviceRequest("review-inbox?view=" + role), db, local, env)).json();
  const cardLink = message => new URL(message.card.body.elements.find(element => element.tag === "button").behaviors[0].default_url);
  const forApplication = inbox => inbox.messages.find(message => cardLink(message).hash === "#/authorization/records/" + id);
  const mainInbox = await preview("reviewer");
  const backupInbox = await preview("backup");
  assert.equal(mainInbox.device,true);
  assert.equal(backupInbox.view,"backup");
  const main = forApplication(mainInbox);
  const alternate = forApplication(backupInbox);
  assert.notEqual(main.id,alternate.id);
  assert.equal(main.stateLabel,"待审核");
  assert.equal(alternate.stateLabel,"待审核");
  assert.equal(main.card.header.template,"blue");
  assert.equal(alternate.card.header.template,"orange");
  assert.ok(main.card.body.elements.some(element => element.text?.content === "你是本单的主授权人"));
  assert.ok(alternate.card.body.elements.some(element => element.text?.content === "你是本单的备选授权人"));
  assert.equal(cardLink(main).searchParams.get("demoIdentity"),"reviewer");
  assert.equal(cardLink(alternate).searchParams.get("demoIdentity"),"backup");
  assert.equal(forApplication(await preview("applicant")),undefined);
  const approve = await serve(deviceRequest("applications/" + id + "/approve?demoIdentity=backup", {}), db, local, env);
  assert.equal(approve.status,200);
  assert.equal(forApplication(await preview("reviewer")).stateLabel,"已发放");
  assert.equal(forApplication(await preview("backup")).stateLabel,"已发放");
  const applicantInbox = await preview("applicant");
  const ownerCard = forApplication(applicantInbox);
  assert.equal(ownerCard.card.header.title.content,"License 已发放");
  assert.equal(cardLink(ownerCard).searchParams.get("demoIdentity"),"applicant");
  assert.equal(applicantInbox.messages.filter(message => cardLink(message).hash.startsWith("#/authorization/reminders/")).length,2);
  assert.ok(!mainInbox.messages.some(message => cardLink(message).hash.startsWith("#/authorization/reminders/")));
});

test("日历月末、闰年和北京时间换日", () => {
  assert.equal(monthBefore("2026-03-31"), "2026-02-28");
  assert.equal(monthBefore("2028-03-31"), "2028-02-29");
  assert.equal(monthBefore("2027-01-15"), "2026-12-15");
  assert.equal(chinaToday(new Date("2026-02-27T16:00:00Z")), "2026-02-28");
});

test("授权总天数按实际起止日期含首尾计算，批准日期使用北京时间", () => {
  const record = {state:"issued", authorization:{start:"2028-02-28", end:"2028-03-01"},
    history:[{label:"批准申请", date:"2028-02-27T16:05:00Z"}]};
  assert.deepEqual(authorizationDates(record), {approvedOn:"2028-02-28", expiresOn:"2028-03-01", totalDays:3});
  assert.equal(authorizationDates({...record, authorization:{start:"2028-03-01", end:"2028-03-01"}}).totalDays,1);
  assert.deepEqual(authorizationDates({...record, state:"approved"}), {approvedOn:"2028-02-28", expiresOn:null, totalDays:null});
  assert.equal(authorizationDates({...record, history:[]}).approvedOn,null);
});

test("期限天数和日期双向计算，覆盖同日、闰年和无效天数", () => {
  assert.equal(endForDays("2028-02-28", "1"),"2028-02-28");
  assert.equal(endForDays("2028-02-28", "3"),"2028-03-01");
  assert.equal(termDays("2028-02-28", "2028-03-01"),3);
  assert.equal(termDays("2028-03-01", "2028-02-29"),null);
  assert.equal(endForDays("2028-02-28", "0"),"");
  assert.equal(endForDays("2028-02-28", "2.5"),"");
  assert.equal(endForDays("9999-12-31", "2"),"");
});

test("永久期限可保存和签发，有效日期校验正确且不生成到期提醒", async () => {
  const db = storage();
  const submit = data => call(db, applicant, "applications", {action:"submit", data});
  assert.ok((await submit({...details, days:"10"})).errors.days);
  assert.ok((await submit({...details, permanent:true, start:""})).errors.start);
  const draft = await call(db, applicant, "applications", {action:"draft", data:{...details, permanent:true}});
  assert.equal(draft.status,200);
  const [saved] = (await call(db, applicant, "dashboard")).records;
  assert.equal(saved.data.permanent,true);
  assert.equal(saved.data.end,"");
  const submitted = await call(db, applicant, "applications", {id:draft.id, rev:1, action:"submit", data:saved.data});
  assert.equal(submitted.status,200);
  assert.equal((await call(db, admin, "review", {id:draft.id, rev:2, action:"approve", permanent:true, start:today})).status,200);
  assert.equal((await issue(db, draft.id, 3, "PERMANENT")).status,200);
  const [issued] = (await call(db, applicant, "dashboard")).records;
  assert.deepEqual(issued.authorization,{start:today, end:null, permanent:true, number:"PERMANENT"});
  const indexed = db.first("SELECT expires, remind_on FROM applications WHERE id=?", draft.id);
  assert.equal(indexed.expires,null);
  assert.equal(indexed.remind_on,null);
  const response = await route(new Request(`http://localhost/api/applications/${draft.id}/license`), db, applicant, {}, db.files);
  const license = await response.json();
  assert.equal(license.permanent,true);
  assert.equal(license.validUntil,null);
  assert.equal((await runReminders(db,"production",{})).queued,0);
});

test("飞书登录校验回调状态、租户和会话，并返回原申请链接", async () => {
  const origin = "https://work.example.test";
  const issuer = "https://accounts.feishu.cn";
  const env = {FEISHU_PUBLIC_ORIGIN:origin, FEISHU_APP_ID:"cli_test", FEISHU_APP_SECRET:"test-provider-secret",
    FEISHU_TENANT_KEY:"tenant-main", LICENSE_SESSION_SECRET:"test-session-secret-test-session-secret",
    LICENSE_EMAIL_DOMAIN:"example.test", FEISHU_ADMIN_OPEN_IDS:"ou_admin123"};
  const calls = [];
  let tenant = "tenant-main";
  let companyEmail = "admin@example.test";
  const auth = createFeishuAuth(env, async (url, options) => {
    calls.push({url,options});
    if (url === issuer + "/oauth/v3/token") return Response.json({code:0, access_token:"mock-access"});
    return Response.json({code:0, data:{open_id:"ou_admin123", tenant_key:tenant,
      name:"飞书测试账号", enterprise_email:companyEmail}});
  });
  const returnTo = "?view=applicant#/authorization/records/example%3Arecord";
  const query = new URLSearchParams({return:returnTo});
  const start = await auth.handle(new Request(`${origin}/auth/feishu/start?${query}`));
  assert.equal(start.status,303);
  const authorize = new URL(start.headers.get("location"));
  assert.equal(authorize.origin,issuer);
  assert.equal(authorize.searchParams.get("redirect_uri"),origin + "/auth/feishu/callback");
  const state = authorize.searchParams.get("state");
  const stateCookie = start.headers.getSetCookie()[0].split(";")[0];
  const callback = incomingState => auth.handle(new Request(`${origin}/auth/feishu/callback?code=authorized&state=${incomingState}`,
    {headers:{cookie:stateCookie}}));
  assert.equal((await callback("different-state")).status,400);
  assert.equal(calls.length,0);
  const success = await callback(state);
  assert.equal(success.status,303);
  assert.equal(success.headers.get("location"),"/" + returnTo);
  const tokenBody = calls[0].options.body;
  assert.equal(createHash("sha256").update(tokenBody.get("code_verifier")).digest("base64url"),authorize.searchParams.get("code_challenge"));
  assert.equal(calls[1].options.headers.Authorization,"Bearer mock-access");
  const signedSession = success.headers.getSetCookie().find(line => line.startsWith("__Host-license-feishu-session="));
  assert.match(signedSession,/Secure; HttpOnly; SameSite=Lax/);
  const session = signedSession.split(";")[0];
  const withSession = new Request(origin + "/api/dashboard",{headers:{cookie:session}});
  assert.deepEqual(auth.account(withSession),{
    id:"feishu:ou_admin123", name:"飞书测试账号", email:"admin@example.test", scope:"feishu:tenant-main:cli_test", admin:true, demo:false
  });
  const modified = new Request(origin + "/api/dashboard",{headers:{cookie:session+"tampered"}});
  assert.equal(auth.account(modified),null);
  tenant = "other-tenant";
  assert.equal((await callback(state)).status,403);
  tenant = "tenant-main";
  companyEmail = undefined;
  const clientUrl = origin + "/auth/feishu/client";
  const handshake = await auth.handle(new Request(clientUrl));
  const clientState = await handshake.json();
  assert.equal(clientState.appId, env.FEISHU_APP_ID);
  const clientCookie = handshake.headers.getSetCookie()[0].split(";")[0];
  const exchange = await auth.handle(new Request(clientUrl, {method:"POST", headers:{
    cookie:clientCookie, "Content-Type":"application/json", "x-license-action":"1"
  }, body:JSON.stringify({state:clientState.state,code:"webview-code"})}));
  assert.equal(exchange.status,204);
  assert.equal(calls.at(-2).options.body.get("redirect_uri"),null);
  const clientSession = exchange.headers.getSetCookie().find(line => line.startsWith("__Host-license-feishu-session=")).split(";")[0];
  assert.equal(auth.account(new Request(origin + "/api/dashboard",{headers:{cookie:clientSession}})).email,"");
});

test("到期邮件附带直达本人申请详情的链接", async () => {
  const record = {id:"license:001", code:"LIC-001", applicant, data:details, authorization:{...terms, number:"AUTH-001"}};
  const env = {RESEND_API_KEY:"test", REMINDER_FROM:"alerts@example.test", LICENSE_APP_URL:"https://work.example.test/"};
  const delivery = await sendEmail(env, record, async (_url, request) => {
    const message = JSON.parse(request.body);
    assert.deepEqual(message.to,[applicant.email]);
    assert.ok(message.text.endsWith("https://work.example.test/#/authorization/records/license%3A001"));
    return Response.json({id:"mock-email"});
  });
  assert.equal(delivery,"mock-email");
});

test("新示例采用公司项目名称，历史示例更新时保留签发信息和用户自填项目", async () => {
  const db = storage();
  const account = demoAccount("local", false);
  const initial = await call(db, account, "dashboard");
  assert.deepEqual(new Set(initial.records.map(row => row.data.project)), new Set(
    ["座椅正反面飞拍检测", "熨烫机器人", "智能磨抛机器人", "智能装配机器人", "超级工控机"]
  ));
  const grinding = initial.records.find(row => row.code === "LIC-EX-003");
  const draft = initial.records.find(row => row.code === "LIC-EX-004");
  const seat = initial.records.find(row => row.code === "LIC-EX-001");
  db.run("UPDATE applications SET body=json_remove(body,'$.history[1]') WHERE id=?", seat.id);
  db.run("UPDATE applications SET body=json_set(body, '$.data.project', ?) WHERE id=?",
    "电芯外观质量检测", grinding.id);
  db.run("UPDATE applications SET body=json_set(body, '$.data.project', ?) WHERE id=?", "本人修改的项目", draft.id);
  const userRecord = {id:"older-personal-draft", code:"LIC-OLDER", state:"draft", updated:today,
    data:{...details, project:"电芯外观质量检测"}, applicant:account, history:[]};
  await saveRecord(db, account, userRecord);
  const after = (await call(db, account, "dashboard")).records;
  const restored = after.find(row => row.id === grinding.id);
  assert.deepEqual(after.find(row => row.id === seat.id), {...seat, rev:seat.rev+1});
  assert.deepEqual(restored, {...grinding, rev:grinding.rev+1});
  assert.equal(after.find(row => row.id === draft.id).data.project, "本人修改的项目");
  assert.equal(after.find(row => row.id === userRecord.id).data.project, "电芯外观质量检测");
  assert.equal((await call(db, account, "dashboard")).records.find(row => row.id === grinding.id).rev, restored.rev);
  const update = await call(db, account, "applications", {id:userRecord.id, rev:1, action:"draft", data:userRecord.data});
  assert.equal(update.status,200);
  const priorDeployment = draft.data.instances[0];
  const updatedSample = await call(db, account, "applications", {id:draft.id, rev:1, action:"draft", data:{...details, products:["control","magic"]}});
  assert.equal(updatedSample.status,200);
  const retained = (await call(db, account, "dashboard")).records.find(row => row.id === draft.id);
  assert.deepEqual(retained.data.instances,[priorDeployment]);
  assert.deepEqual(retained.data.products,["control","magic"]);
});

test("手填项目、必填姓名和所选接收人参与校验与站内分配", async () => {
  const db = storage();
  const reviewer = {...admin, id:"feishu:ou_auditor", email:"review@example.test"};
  const env = {LICENSE_REVIEW_RECIPIENTS:JSON.stringify({[reviewer.id]:"李工"})};
  const form = {...details, project:"自定义项目 Z-101", code:"PRJ-REMOVED", products:["magic"], recipientId:reviewer.id};
  const incomplete = await call(db, applicant, "applications", {action:"submit", data:{...form, applicantName:"  ", recipientId:"unlisted"}},env);
  assert.equal(incomplete.status,422);
  assert.ok(incomplete.errors.applicantName && incomplete.errors.recipientId);
  const submitted = await call(db, applicant, "applications", {action:"submit", data:form},env);
  assert.equal(submitted.status,200);
  const result = await call(db, reviewer, "dashboard", undefined, env);
  const row = result.records.find(record=>record.id===submitted.id);
  assert.equal(row.applicant.name,"张安");
  assert.equal(row.data.recipientName,"李工");
  assert.equal(row.data.project,"自定义项目 Z-101");
  assert.equal(row.data.code,undefined);
  assert.deepEqual(row.data.products,["magic"]);
  assert.equal(row.data.instances,undefined);
  assert.equal(row.assignedToMe,true);
  assert.equal((await call(db, admin, "dashboard", undefined, env)).records[0].assignedToMe,false);
});

test("重新申请可关联本人历史授权，其他申请人无法建立关联", async () => {
  const db = storage();
  const legacy = {...details, project:"早期登记项目"};
  await saveRecord(db, applicant, {id:"older-issued", code:"LIC-OLDER", state:"issued", updated:today,
    data:legacy, applicant, authorization:{...terms, number:"EX-OLDER"}, history:[]});
  const request = {action:"submit", data:{...legacy, reference:"older-issued"}};
  assert.equal((await call(db, applicant, "applications", request)).status,200);
  const unauthorized = await call(db, other, "applications", request);
  assert.equal(unauthorized.status,422);
  assert.ok(unauthorized.errors.reference);
});

test("申请消息只发给选择的授权人，重新提交保留各次快照", async () => {
  const db = storage();
  const reviewer = {...admin, id:"feishu:ou_inbox_reviewer", email:"reviewer@example.test"};
  const env = {LICENSE_APP_URL:"https://work.example.test/",
    LICENSE_REVIEW_RECIPIENTS:JSON.stringify({[reviewer.id]:"何工", [admin.email]:"授权主管"})};
  const getInbox = async account => call(db, account, "review-inbox", undefined, env);
  const data = {...details, applicantName:"姓名 <演示>", project:"飞拍测试", products:["control", "magic"], recipientId:reviewer.id};
  const draft = await call(db, applicant, "applications", {action:"draft", data}, env);
  assert.deepEqual((await getInbox(reviewer)).messages,[]);
  assert.equal((await getInbox(applicant)).status,403);
  const submitted = await call(db, applicant, "applications", {id:draft.id, rev:1, action:"submit", data}, env);
  assert.equal(submitted.status,200);
  assert.deepEqual((await getInbox(admin)).messages,[]);
  assert.deepEqual((await getInbox({...reviewer, scope:"other"})).messages,[]);
  const [notification] = (await getInbox(reviewer)).messages;
  assert.equal(notification.card.schema,"2.0");
  assert.equal(notification.card.header.title.content,"收到新的授权申请");
  const fields = notification.card.body.elements.filter(element => element.tag === "div").map(element => element.text.content);
  assert.deepEqual(fields.slice(0,3),["申请人：姓名 <演示>","项目名称：飞拍测试","申请产品：超控平台、Magic AI"]);
  assert.match(fields[3],/^申请时间：.+\d{2}:\d{2}$/);
  const links = notification.card.body.elements.filter(element => element.tag === "button").map(element => element.behaviors[0].default_url);
  assert.deepEqual(links,[`https://work.example.test/?view=reviewer#/authorization/records/${draft.id}`,
    "https://work.example.test/?view=reviewer#/authorization/records", "https://work.example.test/?view=reviewer#/authorization/reminders"]);
  assert.equal((await call(db, reviewer, "review", {id:draft.id, rev:2, action:"return", note:"补充信息"}, env)).status,200);
  const updated = {...data, project:"补充后的项目", recipientId:admin.email};
  assert.equal((await call(db, applicant, "applications", {id:draft.id, rev:3, action:"draft", data:updated}, env)).status,200);
  assert.deepEqual((await getInbox(admin)).messages,[]);
  assert.equal((await call(db, applicant, "applications", {id:draft.id, rev:4, action:"submit", data:updated}, env)).status,200);
  assert.deepEqual((await getInbox(reviewer)).messages,[notification]);
  assert.equal((await getInbox(admin)).messages[0].card.header.title.content,"授权申请补充后提交");
});

test("申请人只收到本人的提交与签发通知，从消息入口进入时保持角色权限", async () => {
  const db = storage();
  const published = await call(db, applicant, "applications?view=applicant", {action:"submit", data:details});
  assert.equal(published.status,200);
  const inbox = async account => call(db, account, "review-inbox?view=applicant");
  const titles = messages => messages.map(message => message.card.header.title.content);
  const applicantInbox = await inbox(applicant);
  assert.equal(applicantInbox.view,"applicant");
  assert.equal(applicantInbox.canReview,false);
  assert.equal((await call(db, applicant, "review-inbox?view=auto")).view,"applicant");
  assert.deepEqual(titles(applicantInbox.messages),["申请已提交"]);
  assert.deepEqual((await inbox(other)).messages,[]);
  assert.deepEqual((await inbox(admin)).messages,[]);
  assert.equal((await inbox(admin)).canReview,true);
  assert.equal((await call(db, applicant, "dashboard?view=reviewer")).status,403);
  const restricted = await call(db, admin, "dashboard?view=applicant");
  assert.equal(restricted.account.admin,false);
  assert.equal(restricted.records.length,0);
  const review = {id:published.id, rev:1, action:"approve", ...terms};
  assert.equal((await call(db, admin, "review?view=applicant", review)).status,403);
  assert.equal((await call(db, admin, "applications?view=reviewer", {action:"submit", data:details})).status,403);
  assert.equal((await call(db, admin, "review?view=reviewer", review)).status,200);
  assert.deepEqual(titles((await inbox(applicant)).messages),["申请已提交"]);
  assert.equal((await call(db, admin, "review?view=reviewer", {id:published.id, rev:2, action:"issue", number:"INBOX-01"})).status,200);
  const {messages} = await inbox(applicant);
  assert.deepEqual(titles(messages),["授权已签发", "申请已提交"]);
  const actions = messages[0].card.body.elements.filter(item => item.tag === "button");
  assert.equal(actions[0].behaviors[0].default_url,`http://localhost/?view=applicant#/authorization/records/${published.id}`);
  const reviewerMessages = (await call(db,admin,"review-inbox?view=reviewer")).messages;
  assert.deepEqual(titles(reviewerMessages),["授权已签发并下发", "收到新的授权申请"]);
  assert.ok(reviewerMessages[0].card.body.elements.some(item => item.behaviors?.[0].default_url ===
    `http://localhost/?view=reviewer#/authorization/records/${published.id}`));
  assert.deepEqual(titles((await call(db,{...other, admin:true},"review-inbox?view=reviewer")).messages),["收到新的授权申请"]);
  assert.equal((await call(db, admin, `applications/${published.id}/license?view=applicant`)).status,404);
});

test("双产品提交、退回修改、审批和签发按权限完成", async () => {
  const db = storage();
  const invalid = await call(db, applicant, "applications", {action:"submit", data:{...details,
    end:addDays(today,-1), products:["control","unknown"]}});
  assert.equal(invalid.status,422);
  assert.ok(invalid.errors.end && invalid.errors.products);
  const draft = await call(db, applicant, "applications", {action:"draft", data:{type:"new"}});
  assert.equal(draft.status,200);
  const app = await call(db, applicant, "applications", {id:draft.id, rev:1, action:"submit", data:details});
  assert.equal(app.status,200);
  assert.equal((await call(db, other, "dashboard")).records.length,0);
  assert.equal((await call(db, applicant, "review",{id:app.id, rev:2, action:"approve", ...terms})).status,403);
  assert.equal((await call(db, admin, "review",{id:app.id, rev:2, action:"return", note:"核对软件版本"})).status,200);
  assert.equal((await call(db, applicant, "applications",{id:app.id, rev:2, action:"submit", data:details})).status,409);
  assert.equal((await call(db, applicant, "applications",{id:app.id, rev:3, action:"submit", data:details})).status,200);
  assert.equal((await call(db, admin, "review",{id:app.id, rev:4, action:"approve", ...terms})).status,200);
  assert.equal((await issue(db, app.id, 5, "CO-001")).status,200);
  const [record] = (await call(db, applicant, "dashboard")).records;
  assert.equal(record.authorization.number,"CO-001");
  assert.equal(record.ownedByMe,true);
  assert.equal((await call(db, admin, "dashboard")).records[0].ownedByMe,false);
  assert.equal(record.history.length,6);
});

test("签发自动生成演示文件，下载核对申请人权限", async () => {
  const db = storage();
  const {id} = await call(db, applicant, "applications", {action:"submit", data:details});
  const path = `applications/${id}/license`;
  const download = account => route(new Request(`http://localhost/api/${path}`), db, account, {}, db.files);
  assert.equal((await download(applicant)).status,404);
  const approvedTerms = {start:today, end:addDays(terms.end,5)};
  assert.equal((await call(db, admin, "review", {id, rev:1, action:"approve", ...approvedTerms})).status,200);
  assert.equal((await download(applicant)).status,404);
  assert.equal(db.objects.size,0);

  assert.equal((await issue(db, id, 2, "AUTH", applicant)).status,403);
  const put = db.files.put;
  db.files.put = () => { throw new Error("test storage unavailable"); };
  await assert.rejects(issue(db,id,2,"AUTH"), /test storage unavailable/);
  assert.equal((await download(applicant)).status,404);
  db.files.put = put;

  const signed = await Promise.all([issue(db,id,2,"AUTH"), issue(db,id,2,"AUTH")]);
  assert.deepEqual(signed.map(result => result.status).sort(), [200,409]);
  assert.equal(db.objects.size,1);
  const [record] = (await call(db, applicant, "dashboard")).records;
  assert.equal(record.downloadName,`${record.code}-DEMO.lic`);
  assert.equal(record.downloadIsDemo,true);
  assert.ok(!Object.hasOwn(record,"licenseFile"));
  assert.equal((await download(other)).status,404);
  assert.equal((await download({...admin, scope:"other"})).status,404);
  assert.equal((await download(null)).status,401);
  const response = await download(applicant);
  assert.equal(response.status,200);
  assert.equal(response.headers.get("Content-Type"),"application/octet-stream");
  assert.equal(response.headers.get("Cache-Control"),"private, no-store");
  assert.ok(response.headers.get("Content-Disposition").endsWith(encodeURIComponent(record.downloadName)));
  assert.deepEqual(await response.json(), {
    format:"license-demo", version:1, applicationCode:record.code, licenseNumber:"AUTH",
    project:details.project, products:details.products, validFrom:approvedTerms.start, validUntil:approvedTerms.end,
    permanent:false, issuedAt:record.updated
  });
  assert.equal((await call(db, applicant, "applications", {id, rev:3, action:"delete"})).status,200);
  assert.equal((await download(applicant)).status,404);
  assert.equal((await call(db, applicant, "applications", {id, rev:4, action:"restore"})).status,200);
  assert.equal((await download(applicant)).status,200);
});

test("旧授权在关联的新申请签发后退出工作台提醒，原记录可追溯", async () => {
  const db = storage();
  const original = {id:"ending", state:"issued", updated:today, code:"OLD", applicant,
    data:details, authorization:{...terms, number:"OLD-AUTH"}, history:[]};
  await saveRecord(db, applicant, original);
  const nextTerms = {start:addDays(terms.end,1), end:addDays(terms.end,90)};
  const getOriginal = async () => (await call(db, applicant, "dashboard")).records.find(record => record.id === original.id);
  const otherApplication = await call(db, applicant, "applications", {action:"submit", data:{...details, ...nextTerms}});
  assert.equal((await call(db, admin, "review", {id:otherApplication.id, rev:1, action:"approve", ...nextTerms})).status,200);
  assert.equal((await issue(db, otherApplication.id, 2, "UNLINKED")).status,200);
  assert.equal((await getOriginal()).supersededBy,null);

  const nextData = {...details, ...nextTerms, reference:original.id};
  const draft = await call(db, applicant, "applications", {action:"draft", data:nextData});
  assert.equal(draft.status,200);
  const pending = await call(db, applicant, "applications", {id:draft.id, rev:1, action:"submit", data:{...nextData, reference:""}});
  assert.equal(pending.status,200);
  const result = (await call(db, applicant, "dashboard")).records.find(record => record.id === pending.id);
  assert.equal(result.data.reference,original.id);
  assert.equal(result.data.type,"reapply");
  assert.equal((await getOriginal()).supersededBy,null);
  assert.equal((await call(db, admin, "review", {id:pending.id, rev:2, action:"approve", ...nextTerms})).status,200);
  assert.equal((await getOriginal()).supersededBy,null);
  assert.equal((await runReminders(db,"production",{})).queued,1);
  assert.equal((await issue(db, pending.id, 3, "NEW-AUTH")).status,200);
  const retired = await getOriginal();
  assert.equal(retired.supersededBy,pending.id);
  assert.deepEqual(retired.authorization,original.authorization);

  const sent = [];
  const deliver = async (_env, record) => { sent.push(record.id); return "test-message"; };
  const env = {RESEND_API_KEY:"test", REMINDER_FROM:"alerts@example.test"};
  assert.equal((await runReminders(db,"production",env,{deliver})).sent,0);
  const clock = new Date(monthBefore(nextTerms.end) + "T01:00:00Z");
  assert.equal((await runReminders(db,"production",env,{clock,deliver})).sent,2);
  assert.deepEqual(sent.sort(),[pending.id,otherApplication.id].sort());
});

test("删除和恢复受申请权限控制，已签发授权在回收站仍按原计划提醒", async () => {
  const db = storage();
  const issued = {id:"issued-trash", code:"LIC-TRASH", state:"issued", updated:today, data:details,
    applicant, authorization:{...terms, number:"AUTH-TRASH"}, history:[]};
  await saveRecord(db, applicant, issued);
  const remove = {id:issued.id, rev:1, action:"delete"};
  assert.equal((await call(db, other, "applications", remove)).status,404);
  assert.equal((await call(db, applicant, "applications", remove)).status,200);
  const removed = await call(db, applicant, "dashboard");
  assert.equal(removed.records.length,0);
  assert.equal(removed.trash.length,1);
  assert.ok(removed.trash[0].deletedAt);
  assert.equal(removed.trash[0].history.at(-1).label,"移入回收站");
  assert.equal((await call(db, other, "dashboard")).trash.length,0);
  const reviewInTrash = await call(db, admin, "review", {id:issued.id, rev:2, action:"return", note:"测试"});
  assert.equal(reviewInTrash.status,409);
  assert.equal(reviewInTrash.message,"请先从回收站恢复这条申请");
  assert.equal((await call(db, applicant, "applications",{id:issued.id, rev:2, action:"draft", data:details})).status,409);

  const scan = await runReminders(db, "production", {RESEND_API_KEY:"test", REMINDER_FROM:"alerts@example.test"}, {
    deliver: async (_env, record) => {
      assert.equal(record.authorization.number,issued.authorization.number);
      return "delivery-trash";
    }
  });
  assert.equal(scan.sent,1);
  assert.equal((await call(db, admin, "applications", {id:issued.id, rev:1, action:"restore"})).status,409);
  assert.equal((await call(db, admin, "applications", {id:issued.id, rev:2, action:"restore"})).status,200);
  const restored = await call(db, applicant, "dashboard");
  assert.equal(restored.trash.length,0);
  assert.deepEqual(restored.records[0].authorization,issued.authorization);
  assert.equal(restored.records[0].reminder,"sent");
  assert.equal(restored.records[0].history.at(-1).label,"恢复申请记录");
});

test("后台独立执行，按实际日期发送并阻止重复，失败后可重试", async () => {
  const db = storage();
  const make = (id, state, end) => saveRecord(db, applicant, {id, state, updated:"2026-02-01", code:"LIC-10",
    authorization:{number:"AUTH-10",start:"2026-02-01",end}, data:{...details,end:"2026-02-03"},
    applicant, history:[]});
  await make("due","issued","2026-03-31");
  await make("unissued","approved","2026-03-31");
  await make("expired","issued","2026-02-26");
  const env = {RESEND_API_KEY:"test", REMINDER_FROM:"alerts@example.test"};
  const opts = {clock:new Date("2026-02-27T16:00:00Z"), deliver:async (_env, record) => {
    assert.equal(record.id,"due");
    assert.equal(record.applicant.email,applicant.email);
    return "delivery-10";
  }};
  assert.equal((await runReminders(db,"production",env,{...opts,clock:new Date("2026-02-27T15:59:59Z")})).sent,0);
  assert.equal((await runReminders(db,"production",{},opts)).queued,1);
  assert.equal((await runReminders(db,"production",env,{...opts,deliver:async () => { throw new Error("mock outage"); }})).sent,0);
  assert.equal((await runReminders(db,"production",env,opts)).sent,0);
  const retry = {...opts,clock:new Date("2026-02-27T16:15:00Z")};
  const scans = await Promise.all([runReminders(db,"production",env,retry),runReminders(db,"production",env,retry)]);
  assert.equal(scans.reduce((sum,result) => sum+result.sent,0),1);
  assert.equal(db.first("SELECT delivery_id FROM reminders").delivery_id,"delivery-10");
  assert.equal((await runReminders(db,"production",env,retry)).sent,0);
});
