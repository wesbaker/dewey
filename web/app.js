import { formatMeetingTime, meetingPage, meetingPath } from "/meetings.js";

const byId = (id) => document.getElementById(id);
const monthFormat = new Intl.DateTimeFormat("en", { month: "long", year: "numeric" });
const monthLabel = ({ year, month }) => monthFormat.format(new Date(year, month - 1, 1));
async function api(path, options) {
  const response = await fetch(path, options);
  if (response.status === 204) return;
  const data = await response.json();
  if (!response.ok) {
    throw Object.assign(new Error(data.error), { status: response.status });
  }
  return data;
}

function element(tag, value, className) {
  const node = document.createElement(tag);
  if (value) node.textContent = value;
  if (className) node.className = className;
  return node;
}

function meetingRow(slot, historical) {
  const meeting = slot.meeting;
  const link = element("a", undefined, "meeting-row-link");
  const agenda = element("div", undefined, "meeting-row-agenda");
  link.href = meetingPath(slot);
  agenda.append(link);
  if (!meeting?.start) {
    link.textContent = meeting?.status ?? (historical ? "Meeting details" : "Not scheduled");
    return agenda;
  }

  const time = element("time", formatMeetingTime(meeting.start, meeting.zone));
  time.dateTime = meeting.start;
  link.append(time);
  const meta = element("div", undefined, "meeting-row-meta");
  meta.append(element("span", meeting.restaurant));
  if (meeting.yes !== undefined) {
    const count = historical ? meeting.yes + " Yes " + (meeting.yes === 1 ? "RSVP" : "RSVPs") : meeting.yes + " attending";
    meta.append(" ", element("span", count, "meeting-row-attendance"));
  }
  agenda.append(meta);
  if (meeting.status !== "Confirmed") agenda.append(element("span", meeting.status, "meeting-row-status"));
  return agenda;
}

function renderList(id, slots, emptyText) {
  const list = byId(id);
  list.replaceChildren();
  if (!slots.length) list.append(element("li", emptyText, "empty"));
  for (const [index, slot] of slots.entries()) {
    const item = element("li", undefined, "book-row");
    const when = element("div", undefined, "book-row-month");
    const month = element("a", monthLabel(slot), "month");
    month.href = meetingPath(slot);
    when.append(month);
    if (id === "upcoming" && index === 0) {
      item.classList.add("book-row-next");
      when.append(element("span", "Next up", "book-row-next-label"));
    }
    const details = element("div", undefined, "book-details");
    const title = slot.bookTitle || (slot.bookUrl ? "View on Goodreads" : slot.hasPick ? "Book picked" : "Pick pending");
    const canPick = slot.canEdit && !slot.hasPick;
    const book = element(slot.bookUrl || canPick ? "a" : "span", canPick ? "Pick a book" : title,
      slot.hasPick ? "book-title" : "pending");
    if (canPick) book.href = meetingPath(slot);
    else if (slot.bookUrl) book.href = slot.bookUrl;
    details.append(book, element("span", `${slot.hasPick ? "Picked by" : "Assigned to"} ${slot.picker}`));
    const pick = element("div", undefined, "book-pick");
    if (slot.hasPick) {
      const cover = element("span", undefined, "book-cover");
      cover.setAttribute("aria-hidden", "true");
      if (slot.bookCoverUrl) {
        const image = element("img");
        image.alt = "";
        image.width = 42;
        image.height = 63;
        image.loading = "lazy";
        image.decoding = "async";
        image.referrerPolicy = "no-referrer";
        image.addEventListener("error", () => image.remove(), { once: true });
        image.src = slot.bookCoverUrl;
        cover.append(image);
      }
      pick.append(cover);
    }
    pick.append(details);
    const content = element("div", undefined, "book-row-content");
    content.append(pick, meetingRow(slot, id === "past"));
    item.append(when, content);
    list.append(item);
  }
}

function renderAccount(data) {
  byId("navigation").hidden = false;
  byId("account").hidden = false;
  byId("member").textContent = data.name;
}

function renderClub(data) {
  byId("club").hidden = false;
  renderAccount(data);
  renderList("upcoming", data.upcoming, "No upcoming months are scheduled.");
  renderList("past", data.history, "No past picks yet.");

  byId("calendar-subscription").hidden = !data.calendarUrl;
  const calendarShortcut = byId("calendar-shortcut");
  calendarShortcut.hidden = !data.calendarUrl;
  if (data.calendarUrl) {
    calendarShortcut.href = data.calendarUrl;
    byId("calendar-url").value = data.calendarUrl;
  }

}

byId("account").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    await api("/auth/logout", { method: "POST" });
    location.assign("/");
  } catch {
    byId("status").textContent = "Couldn’t sign out. Try again.";
    byId("status").hidden = false;
  }
});

byId("copy-calendar").addEventListener("click", async () => {
  const status = byId("calendar-status");
  try {
    await navigator.clipboard.writeText(byId("calendar-url").value);
    status.textContent = "Subscription URL copied.";
  } catch {
    byId("calendar-url").select();
    status.textContent = "Select and copy the subscription URL.";
  }
  status.hidden = false;
});

const monthPage = /^\/meetings\/(20\d\d-\d\d)$/.exec(location.pathname);
if (monthPage) {
  const signIn = byId("welcome").querySelector("a");
  signIn.href = "/auth/discord?month=" + monthPage[1];
}
try {
  const data = await api("/api/club");
  if (monthPage) {
    meetingPage(byId("meeting"), await api("/api" + monthPage[0]), api);
    renderAccount(data);
  } else renderClub(data);
  byId("status").hidden = true;
} catch (error) {
  if (error.status === 401 || error.status === 403) {
    byId("status").hidden = true;
    byId("welcome").hidden = false;
    const failure = new URLSearchParams(location.search).get("login");
    const notice = byId("login-error");
    if (failure === "member" || error.status === 403) {
      notice.textContent = "This Discord account is not on Dewey’s member list.";
    } else if (failure === "failed") {
      notice.textContent = "Discord sign-in failed. Try again.";
    }
    notice.hidden = !notice.textContent;
  } else {
    byId("status").textContent = "Dewey couldn’t load the schedule. Reload to try again.";
  }
}
