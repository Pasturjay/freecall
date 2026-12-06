const views = {
  overview: {
    title: "Good morning, Jamie",
    subtitle: "Here’s what’s happening with your calls today.",
    eyebrow: "MONDAY, OCTOBER 21, 2024",
  },
  queue: {
    title: "Live call queue",
    subtitle: "See who’s waiting and help your team pick up.",
    eyebrow: "CALLS · 2 WAITING",
  },
  team: {
    title: "Your team",
    subtitle: "Manage availability and make sure every call gets answered.",
    eyebrow: "TEAM · 3 MEMBERS",
  },
  voicemail: {
    title: "Voicemail",
    subtitle: "Messages from customers who couldn’t reach your team.",
    eyebrow: "MESSAGES · 3 NEW",
  },
  callbacks: {
    title: "Callback requests",
    subtitle: "Give missed callers an easy way to hear back from you.",
    eyebrow: "FOLLOW UP",
  },
  reports: {
    title: "Call reports",
    subtitle: "Understand how your team is helping customers.",
    eyebrow: "REPORTS · LAST 7 DAYS",
  },
  widget: {
    title: "Your website button",
    subtitle: "Let visitors call your team directly from your website.",
    eyebrow: "SHARE FREECALL",
  },
};

const detailView = document.querySelector("#detail-view");
const overviewView = document.querySelector("#overview-view");
const toast = document.querySelector("#toast");
const dialog = document.querySelector("#caller-dialog");
let toastTimer;
let queueCount = 2;
let voicemailCount = 3;
const completedCalls = new Set();
const completedCallerNames = new Set();
const resolvedVoicemails = new Set();
const callbackRequests = [
  { id: "request-1", name: "Chris Martin", details: "Requested today at 10:05 AM · Phone ending in 0148", completed: false },
  { id: "request-2", name: "Jordan Taylor", details: "Requested yesterday at 3:21 PM · Phone ending in 8890", completed: false },
];

function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]);
}

function getCallUrl() {
  const url = new URL(window.location.href);
  url.search = "";
  url.searchParams.set("call", "northstar");
  return url.toString();
}

function refreshShareLinks() {
  document.querySelectorAll("[data-share-link]").forEach((element) => {
    element.textContent = getCallUrl().replace(/^https?:\/\//, "");
  });
}

function notify(message) {
  toast.textContent = message;
  toast.classList.add("visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("visible"), 2600);
}

function createTextElement(tag, className, text) {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = text;
  return element;
}

function makeDetailRow(title, description, action, label, disabled = false) {
  return `<div class="detail-row"><div><strong>${escapeHTML(title)}</strong><br><span>${escapeHTML(description)}</span></div><button class="detail-action" type="button" data-action="${action}" data-name="${escapeHTML(title)}" ${disabled ? "disabled" : ""}>${escapeHTML(label)}</button></div>`;
}

function renderDetail(view) {
  const callQueue = [
    ["Maya Patel", "Appointment question · Waiting 00:32 · Ringing 2 teammates"],
    ["Robert Wilson", "Billing question · Waiting 01:08 · Ringing 2 teammates"],
  ].filter(([name]) => !completedCallerNames.has(name));
  const rows = {
    queue: callQueue.map(([name, description]) => makeDetailRow(name, description, "pickup", "Pick up call")),
    team: [
      makeDetailRow("Jamie Morgan", "Administrator · Available for calls", "availability", "Set away"),
      makeDetailRow("Alex Lee", "Team member · Available for calls", "availability", "Set away"),
      makeDetailRow("Taylor Kim", "Team member · Away", "availability", "Set available"),
      makeDetailRow("Call recording", "Recording is optional and currently enabled for the team.", "recording", "Turn off"),
    ],
    voicemail: [
      ["Olivia Garcia", "Today, 10:14 AM · 0:32 · New message"],
      ["Noah Davis", "Today, 9:38 AM · 0:18 · New message"],
      ["Ava Johnson", "Yesterday, 4:51 PM · 0:44 · New message"],
    ].map(([name, details]) => {
      const reviewed = resolvedVoicemails.has(name);
      return makeDetailRow(name, reviewed ? details.replace("New message", "Reviewed") : details, "voicemail", reviewed ? "Reviewed" : "Mark reviewed", reviewed);
    }),
    callbacks: callbackRequests.map((request) => `<div class="detail-row"><div><strong>${escapeHTML(request.name)}</strong><br><span>${escapeHTML(request.details)}</span></div><button class="detail-action" type="button" data-action="callback" data-request="${escapeHTML(request.id)}" ${request.completed ? "disabled" : ""}>${request.completed ? "Called" : "Mark called"}</button></div>`),
  };
  const content = view === "reports"
    ? `<div class="detail-card"><h2>Calls answered each day</h2><p>128 calls in the last 7 days · 93% answered by your team</p><div class="report-bars">${[45, 70, 56, 88, 62, 100, 77].map((height, index) => `<div class="report-bar" style="height:${height}%"><span>${["M", "T", "W", "T", "F", "S", "S"][index]}</span></div>`).join("")}</div></div><div class="detail-card"><h2>Team performance</h2>${makeDetailRow("Jamie Morgan", "46 calls · Average call 3m 18s", "report", "View details")}${makeDetailRow("Alex Lee", "39 calls · Average call 2m 54s", "report", "View details")}</div>`
    : view === "widget"
      ? `<div class="detail-card"><h2>Give customers a one-tap way to call</h2><p>Add this button to your website. Visitors can call from their browser—no app or signup needed.</p><div class="widget-code" id="widget-code"></div><button class="button button-dark" style="margin-top:12px" type="button" data-action="copy-widget">Copy website button code</button><div class="detail-row" style="margin-top:18px"><div><strong>Share your call link</strong><br><span data-share-link></span></div><button class="detail-action" type="button" data-action="copy-link">Copy link</button></div></div>`
      : `<div class="detail-card"><h2>${view === "queue" ? "Waiting for your team" : view === "team" ? "Team availability and call settings" : view === "voicemail" ? "Recent messages" : "Needs a follow-up"}</h2><p>${view === "queue" ? "Calls ring available teammates so anyone can pick up." : view === "team" ? "Teammates can answer calls together. Recording can be turned off at any time." : view === "voicemail" ? "Review messages and follow up when you’re ready." : "Call customers back at a time that works for them."}</p><div class="detail-list">${(rows[view] || []).map((row) => row).join("")}${view === "team" ? '<button class="invite-button" type="button" data-action="invite">＋ Invite a teammate</button>' : ""}</div></div>`;
  detailView.innerHTML = content;
  refreshShareLinks();
  const widgetCode = detailView.querySelector("#widget-code");
  if (widgetCode) {
    widgetCode.textContent = `<a href="${getCallUrl()}">Call Northstar Dental for free</a>`;
  }
}

function showView(view) {
  const config = views[view] || views.overview;
  document.querySelectorAll(".nav-link").forEach((item) => item.classList.toggle("active", item.dataset.view === view));
  document.querySelector("#page-title").textContent = config.title;
  document.querySelector("#page-subtitle").textContent = config.subtitle;
  document.querySelector("#heading-eyebrow").textContent = config.eyebrow;
  document.querySelector("#breadcrumb-current").textContent = view === "overview" ? "Overview" : config.title;
  overviewView.hidden = view !== "overview";
  detailView.hidden = view === "overview";
  if (view !== "overview") renderDetail(view);
}

function finishCall(button) {
  const callRow = button.closest("[data-call]");
  const caller = button.dataset.caller || button.dataset.name || callRow?.querySelector(".caller-info strong")?.textContent || button.dataset.name;
  const callId = callRow?.dataset.call || caller;
  if (!completedCalls.has(callId)) {
    completedCalls.add(callId);
    completedCallerNames.add(caller);
    queueCount = Math.max(0, queueCount - 1);
    const navCount = document.querySelector('[data-view="queue"] .nav-count');
    if (navCount) navCount.textContent = queueCount;
    if (views.queue) views.queue.eyebrow = `CALLS · ${queueCount} WAITING`;
    if (document.querySelector("#breadcrumb-current")?.textContent === views.queue.title) {
      document.querySelector("#heading-eyebrow").textContent = views.queue.eyebrow;
    }
  }
  if (callRow) {
    const callerInfo = createTextElement("div", "caller-info", "");
    callerInfo.append(createTextElement("strong", "", caller), createTextElement("span", "", "Connected to Jamie Morgan"));
    const waitInfo = createTextElement("div", "wait-info", "");
    waitInfo.append(createTextElement("span", "", "IN CALL"), createTextElement("strong", "", "00:01"));
    const ringingInfo = createTextElement("div", "ringing-info", "");
    ringingInfo.append(createTextElement("small", "", "Recording enabled"));
    const endButton = createTextElement("button", "button button-small button-green", "End call");
    endButton.dataset.action = "end-call";
    callRow.replaceChildren(
      createTextElement("div", "caller-avatar avatar-violet", "✓"),
      callerInfo,
      waitInfo,
      ringingInfo,
      endButton,
    );
  } else {
    button.textContent = "In call";
    button.disabled = true;
    const description = button.closest(".detail-row")?.querySelector("span");
    if (description) description.textContent = "Connected to Jamie Morgan · Preview call";
  }
  notify(`Connected with ${caller}. This is a preview call.`);
}

document.addEventListener("click", async (event) => {
  const viewButton = event.target.closest("[data-view]");
  if (viewButton) {
    showView(viewButton.dataset.view);
    return;
  }
  const button = event.target.closest("[data-action]");
  if (!button) return;
  switch (button.dataset.action) {
    case "preview":
      document.querySelector("#call-cta-label").textContent = "Call Northstar Dental";
      document.querySelector("#callback-form").hidden = true;
      document.querySelector(".callback-cta").hidden = false;
      dialog.showModal();
      break;
    case "close-dialog":
      dialog.close();
      break;
    case "start-call":
      document.querySelector("#call-cta-label").textContent = "Connecting your preview…";
      button.disabled = true;
      setTimeout(() => {
        document.querySelector("#call-cta-label").textContent = "Preview call connected";
        button.disabled = false;
        notify("Preview only — connect a phone system to route live calls.");
      }, 700);
      break;
    case "show-callback":
      document.querySelector("#callback-form").hidden = false;
      button.hidden = true;
      document.querySelector("#callback-name").focus();
      break;
    case "pickup":
      finishCall(button);
      break;
    case "end-call":
      button.closest(".call-row")?.remove();
      notify("Call ended.");
      break;
    case "availability":
      button.textContent = button.textContent === "Set away" ? "Set available" : "Set away";
      button.closest(".detail-row").querySelector("span").textContent = button.textContent === "Set away" ? "Team member · Available for calls" : "Team member · Away";
      notify("Team availability updated.");
      break;
    case "recording":
      button.textContent = button.textContent === "Turn off" ? "Turn on" : "Turn off";
      button.closest(".detail-row").querySelector("span").textContent = button.textContent === "Turn on" ? "Recording is optional and currently off for the team." : "Recording is optional and currently enabled for the team.";
      notify(`Call recording ${button.textContent === "Turn on" ? "turned off" : "turned on"}.`);
      break;
    case "voicemail":
      if (!resolvedVoicemails.has(button.dataset.name)) {
        resolvedVoicemails.add(button.dataset.name);
        voicemailCount = Math.max(0, voicemailCount - 1);
        const navCount = document.querySelector('[data-view="voicemail"] .nav-count');
        if (navCount) navCount.textContent = voicemailCount;
      }
      button.textContent = "Reviewed";
      button.disabled = true;
      notify("Voicemail marked as reviewed.");
      break;
    case "callback":
      {
        const request = callbackRequests.find((item) => item.id === button.dataset.request);
        if (request) request.completed = true;
      }
      button.textContent = "Called";
      button.disabled = true;
      notify("Callback marked as complete.");
      break;
    case "copy-link":
      await copyText(getCallUrl(), "Call link copied.");
      break;
    case "copy-widget":
      await copyText(`<a href="${getCallUrl()}">Call Northstar Dental for free</a>`, "Website button code copied.");
      break;
    case "invite":
      notify("Invite link copied. Share it with your teammate.");
      break;
    case "help":
      notify("Help center is coming soon.");
      break;
    case "report":
      notify("Call details are available in your full report.");
      break;
  }
});

async function copyText(text, message) {
  try {
    await navigator.clipboard.writeText(text);
    notify(message);
  } catch {
    const input = document.createElement("textarea");
    input.value = text;
    input.style.position = "fixed";
    input.style.opacity = "0";
    document.body.append(input);
    input.select();
    const copied = document.execCommand("copy");
    input.remove();
    notify(copied ? message : "Select and copy the link from the website button panel.");
  }
}

document.querySelector("#callback-form").addEventListener("submit", (event) => {
  event.preventDefault();
  if (!event.currentTarget.reportValidity()) return;
  const formData = new FormData(event.currentTarget);
  const name = formData.get("name");
  const phone = formData.get("phone");
  callbackRequests.unshift({
    id: `request-${Date.now()}`,
    name,
    details: `Just now · Phone ${phone}`,
    completed: false,
  });
  event.currentTarget.reset();
  event.currentTarget.hidden = true;
  document.querySelector(".callback-cta").hidden = false;
  dialog.close();
  notify("Callback requested. The team will be in touch.");
});

if (new URLSearchParams(window.location.search).has("call")) {
  dialog.showModal();
}
refreshShareLinks();
