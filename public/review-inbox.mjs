const feed = document.querySelector("#feed");
const accountLabel = document.querySelector("#account");
const connection = document.querySelector("#connection");
const status = document.querySelector("#message-status");
const views = document.querySelector(".inbox-views");
const navigation = document.querySelector(".inbox-nav");
const feedTitle = document.querySelector("#feed-title");
const subtitle = document.querySelector("#inbox-subtitle");
const requested = new URLSearchParams(location.search).get("view");
const view = ["applicant", "reviewer", "backup"].includes(requested) ? requested : "auto";
const deviceViewNames = {applicant:"申请人", reviewer:"主授权人", backup:"备选授权人"};
let previousIds;
let previousMessages;
let loading = false;

function node(tag, className, value) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (value) element.textContent = value;
  return element;
}

function renderMessage({card, state, stateLabel}) {
  const article = node("article", "message");
  if (["blue", "orange", "green"].includes(card.header.template)) article.classList.add(`message-${card.header.template}`);
  const header = node("header", "message-heading");
  header.append(node("h3", "", card.header.title.content));
  if (stateLabel) {
    const stateClass = state === "issued" || state === "renewed" ? " issued" : "";
    header.append(node("span", "message-state" + stateClass, stateLabel));
  }
  const details = node("dl", "message-details");
  const body = node("div", "message-body");
  for (const field of card.body.elements.filter(element => element.tag === "div")) {
    const text = field.text.content;
    const divider = text.indexOf("：");
    if (divider === -1) body.append(node("p", "message-role", text));
    else details.append(node("dt", "", text.slice(0, divider)), node("dd", "", text.slice(divider + 1)));
  }
  const detail = card.body.elements.find(element => element.tag === "button" && element.type === "primary");
  const link = node("a", "open-request", detail.text.content);
  const destination = new URL(detail.behaviors[0].default_url);
  link.href = `/${destination.search}${destination.hash}`;
  body.append(details, link);
  article.append(header, body);
  return article;
}

async function refreshInbox() {
  if (loading) return;
  loading = true;
  try {
    const response = await fetch(`/api/review-inbox?view=${view}`, {headers:{"x-license-demo-role":"admin"}});
    const data = await response.json();
    if (response.status === 401 || response.status === 403) {
      previousIds = undefined;
      previousMessages = undefined;
      status.textContent = "";
      accountLabel.hidden = views.hidden = navigation.hidden = true;
      if (data.signIn === "feishu" || data.signIn === "chatgpt") {
        const feishu = data.signIn === "feishu";
        const login = node("a", "open-request", feishu ? "使用飞书账号登录" : "使用 ChatGPT 账号登录");
        const returnPath = "/review-inbox" + (view === "auto" ? "" : `?view=${view}`);
        login.href = feishu ? "/auth/feishu/start?" + new URLSearchParams({return:returnPath})
          : "/signin-with-chatgpt?" + new URLSearchParams({return_to:returnPath});
        if (!feishu) login.target = "_top";
        connection.textContent = "请登录";
        const prompt = node("p", "empty");
        prompt.append(login);
        feed.replaceChildren(prompt);
        return;
      }
    }
    if (!response.ok) throw new Error(data.message);
    const simulated = data.device && data.account.demo;
    subtitle.textContent = simulated ? "设备授权卡片模拟器" : data.device ? "设备授权中心" : "License 申请中心";
    accountLabel.textContent = data.account.demo ? `${simulated ? "本地模拟" : "体验模式"} · ${data.account.name}` : data.account.name;
    accountLabel.hidden = false;
    views.hidden = !data.canReview;
    navigation.hidden = false;
    const applicantView = data.view === "applicant";
    feedTitle.textContent = simulated ? `${deviceViewNames[data.view]}消息` : applicantView ? "我的申请通知" : "收到的授权消息";
    views.dataset.roles = simulated ? "3" : "2";
    for (const choice of views.querySelectorAll("[data-view]")) {
      choice.hidden = choice.dataset.view === "backup" && !simulated;
      if (choice.dataset.view !== "backup") {
        choice.textContent = simulated ? deviceViewNames[choice.dataset.view] : choice.dataset.view === "applicant" ? "申请人消息" : "授权人消息";
      }
      if (choice.dataset.view === data.view) choice.setAttribute("aria-current", "page");
      else choice.removeAttribute("aria-current");
    }
    navigation.dataset.links = data.device ? "3" : "2";
    for (const link of navigation.querySelectorAll("[data-section]")) {
      const home = link.dataset.section === "home";
      link.hidden = home && !data.device;
      const target = new URL("/", location.origin);
      if (simulated) target.searchParams.set("demoIdentity", data.view);
      else if (!data.device) target.searchParams.set("view", data.view);
      if (!home) target.hash = `/authorization/${link.dataset.section}`;
      link.href = target.href;
    }
    connection.textContent = "自动更新";
    const ids = data.messages.map(message => message.id);
    const messages = JSON.stringify(data.messages);
    if (messages === previousMessages) return;
    const newCount = previousIds ? ids.filter(id => !previousIds.includes(id)).length : 0;
    previousIds = ids;
    previousMessages = messages;
    const emptyMessage = simulated && data.view === "backup" && !data.notifyBackup
      ? "待审卡片默认发送给主授权人。备选授权人可在工作台处理指派给自己的申请。"
      : "暂无授权消息。";
    feed.replaceChildren(...(ids.length ? data.messages.map(renderMessage) : [node("p", "empty", emptyMessage)]));
    status.textContent = newCount ? `收到 ${newCount} 条新的申请消息` : "";
  } catch (error) {
    connection.textContent = "等待连接";
    if (!previousIds) feed.replaceChildren(node("p", "empty", error.message || "暂时无法加载申请消息"));
  } finally {
    loading = false;
  }
}

void refreshInbox();
setInterval(refreshInbox, 8000);
document.addEventListener("visibilitychange", refreshInbox);
