import { formatMeetingTime, meetingPage, meetingPath } from "/meetings.js";

const byId = (id) => document.getElementById(id);
const monthFormat = new Intl.DateTimeFormat("en", { month: "long", year: "numeric" });
const monthLabel = ({ year, month }) => monthFormat.format(new Date(year, month - 1, 1));
const slotKey = ({ year, month }) => `${year}-${month}`;
const controls = ["slot", "title", "link", "save"].map(byId)
  .concat([...document.querySelectorAll("#editor form button")]);

let editable = [];
let selectedBook;
let busy = false;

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

function bookLabel(book) {
  const name = book.title || "Goodreads book page";
  const details = element("span", undefined, "book-details");
  details.append(element("strong", name));
  if (book.author) details.append(element("span", book.author));

  const row = element("div", undefined, "book-preview");
  if (book.cover) {
    const image = element("img");
    image.src = book.cover;
    image.alt = "";
    image.width = 42;
    image.height = 63;
    image.addEventListener("error", () => image.remove(), { once: true });
    row.append(image);
  }
  row.append(details);
  return row;
}

function meetingRow(slot, historical) {
  const meeting = slot.meeting;
  const link = element("a", undefined, "meeting-row-link");
  link.href = meetingPath(slot);
  if (!meeting?.start) {
    link.textContent = meeting?.status ?? "Meeting details";
    return link;
  }

  const time = element("time", formatMeetingTime(meeting.start, meeting.zone));
  time.dateTime = meeting.start;
  link.append(time);
  const facts = element("div", undefined, "meeting-row-facts");
  facts.append(link, element("span", meeting.restaurant, "meeting-row-venue"));
  if (meeting.status !== "Confirmed") facts.append(element("span", meeting.status, "meeting-row-status"));
  const agenda = element("div", undefined, "meeting-row-agenda");
  agenda.append(facts);
  if (meeting.yes !== undefined) {
    const count = historical ? meeting.yes + " Yes " + (meeting.yes === 1 ? "RSVP" : "RSVPs") : meeting.yes + " attending";
    agenda.append(element("span", count, "meeting-row-attendance"));
  }
  return agenda;
}

function renderList(id, slots, emptyText) {
  const list = byId(id);
  list.replaceChildren();
  if (!slots.length) list.append(element("li", emptyText, "empty"));
  for (const slot of slots) {
    const item = element("li", undefined, "book-row");
    const when = element("span", monthLabel(slot), "month");
    const details = element("div", undefined, "book-details");
    const title = slot.bookTitle || (slot.bookUrl ? "View on Goodreads" : slot.hasPick ? "Book picked" : "Pick pending");
    const book = element(slot.bookUrl ? "a" : "span", title, slot.hasPick ? "book-title" : "pending");
    if (slot.bookUrl) book.href = slot.bookUrl;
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

  const next = byId("next-meeting");
  next.hidden = !data.nextMeeting;
  if (data.nextMeeting) {
    const upcoming = data.nextMeeting;
    const heading = element("h2", "Next meeting");
    const when = element("p", formatMeetingTime(upcoming.meeting.start, upcoming.meeting.zone) +
      " · " + upcoming.meeting.restaurant);
    const details = element("a", upcoming.bookTitle || "Meeting details");
    details.href = meetingPath(upcoming);
    const links = element("div", undefined, "meeting-links");
    links.append(details);
    if (upcoming.meeting.directions) {
      const directions = element("a", "Directions");
      directions.href = upcoming.meeting.directions;
      links.append(directions);
    }
    next.replaceChildren(heading, when, links);
  }
  byId("calendar-subscription").hidden = !data.calendarUrl;
  if (data.calendarUrl) byId("calendar-url").value = data.calendarUrl;

  const select = byId("slot");
  const previous = select.value;
  editable = data.upcoming.filter((slot) => slot.canEdit);
  select.replaceChildren(...editable.map((slot) => new Option(monthLabel(slot), slotKey(slot))));
  if (editable.some((slot) => slotKey(slot) === previous)) select.value = previous;
  byId("editor").hidden = editable.length === 0;
  byId("no-slot").hidden = editable.length > 0;
}

function pickStatus(message, error = false) {
  const status = byId("pick-status");
  status.textContent = message;
  status.hidden = !message;
  status.classList.toggle("error", error);
}

function showBook(book) {
  selectedBook = book;
  const selection = byId("selection");
  selection.hidden = !book;
  const preview = byId("preview");
  preview.replaceChildren();
  if (book) {
    const link = element("a", undefined, "preview-link");
    link.href = book.url;
    link.target = "_blank";
    link.rel = "noopener";
    link.setAttribute("aria-label", `Open ${book.title || "the book"} on Goodreads (new tab)`);
    link.append(bookLabel(book));
    preview.append(link);
  }
}

function clearResults() {
  byId("results").replaceChildren();
  byId("results").hidden = true;
}

async function runPickAction(work) {
  if (busy) return;
  busy = true;
  controls.forEach((control) => { control.disabled = true; });
  try {
    await work();
  } catch (error) {
    if (error.status === 401) {
      location.reload();
      return;
    }
    pickStatus(error.message || "Couldn’t complete that action. Try again.", true);
  } finally {
    busy = false;
    controls.forEach((control) => { control.disabled = false; });
  }
}

byId("search").addEventListener("submit", (event) => {
  event.preventDefault();
  const title = byId("title").value.trim();
  void runPickAction(async () => {
    showBook();
    clearResults();
    pickStatus("Searching Goodreads…");
    const { books } = await api("/api/books/search?" + new URLSearchParams({ q: title }));
    pickStatus(books.length ? "" : "No books found. Try another title or paste a Goodreads link.");
    if (!books.length) return;
    const results = byId("results");
    for (const book of books) {
      const item = element("li");
      const button = element("button");
      button.type = "button";
      button.append(bookLabel(book));
      button.addEventListener("click", () => {
        clearResults();
        showBook(book);
        byId("save").focus();
      });
      item.append(button);
      results.append(item);
    }
    results.hidden = false;
    results.querySelector("button").focus();
  });
});

byId("paste").addEventListener("submit", (event) => {
  event.preventDefault();
  const link = byId("link").value.trim();
  void runPickAction(async () => {
    showBook();
    clearResults();
    pickStatus("Checking Goodreads…");
    const { book } = await api("/api/books/preview?" + new URLSearchParams({ url: link }));
    pickStatus(book.title ? "" : "Goodreads didn’t return a preview. You can still save the link.");
    showBook(book);
  }).then(() => {
    if (selectedBook) byId("save").focus();
  });
});

byId("slot").addEventListener("change", () => pickStatus(""));

byId("save").addEventListener("click", () => {
  const slot = editable.find((entry) => slotKey(entry) === byId("slot").value);
  if (!slot || !selectedBook) return;
  void runPickAction(async () => {
    pickStatus("Saving your pick…");
    const data = await api("/api/pick", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ year: slot.year, month: slot.month, url: selectedBook.url }),
    });
    renderClub(data);
    showBook();
    byId("title").value = "";
    byId("link").value = "";
    pickStatus(`Pick saved for ${monthLabel(slot)}.`);
  });
});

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
