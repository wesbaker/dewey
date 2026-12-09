const el = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
};

export const meetingPath = ({ year, month }) => "/meetings/" + year + "-" + String(month).padStart(2, "0");

function link(text, url) {
  const node = el("a", text);
  node.href = url;
  return node;
}

function button(text, action, type = "button") {
  const node = el("button", text);
  node.type = type;
  if (action) node.addEventListener("click", action);
  return node;
}

function input(parent, title, type, value = "") {
  const control = el(type === "textarea" ? "textarea" : "input");
  if (type !== "textarea") control.type = type;
  if (type === "checkbox") control.checked = value;
  else control.value = value;
  const label = el("label");
  label.append(control, document.createTextNode(title));
  if (type !== "checkbox") label.prepend(label.lastChild);
  label.classList.add("meeting-field");
  parent.append(label);
  return control;
}

function dropdown(parent, title, options, current = "") {
  const control = el("select");
  control.replaceChildren(...options.map(([value, text]) => new Option(text, value)));
  control.value = current;
  const label = el("label", title, "meeting-field");
  label.append(control);
  parent.append(label);
  return control;
}

export function formatMeetingTime(start, zone) {
  return new Intl.DateTimeFormat(undefined, {
    timeZone: zone, dateStyle: "medium", timeStyle: "short",
  }).format(new Date(start));
}

function inlineLinks(container, entries) {
  const links = el("div", undefined, "meeting-links");
  for (const [name, url] of entries) if (url) links.append(link(name, url));
  if (links.childElementCount) container.append(links);
}

function options(parent, heading, list, blank, render) {
  const group = el("fieldset");
  group.append(el("legend", heading));
  const entries = el("div", undefined, "meeting-options");
  const append = button("Add option", () => add(blank));
  function add(value) {
    const row = el("div", undefined, "meeting-option");
    row._meetingValue = render(row, value);
    row.append(button("Remove option", () => {
      row.remove();
      append.disabled = false;
      if (!entries.childElementCount) add(blank);
    }));
    entries.append(row);
    append.disabled = entries.childElementCount === 10;
  }
  group.append(entries, append);
  parent.append(group);
  (list.length ? list : [blank]).forEach(add);
  return () => Array.from(entries.children, row => row._meetingValue());
}

function restaurantFields(row, restaurant, view, api) {
  const name = input(row, "Restaurant name", "text", restaurant.name);
  name.maxLength = 100;
  const address = input(row, "Street address (optional)", "text", restaurant.address);
  address.maxLength = 180;
  const maps = input(row, "Apple Maps or Google Maps link (optional)", "url", restaurant.mapUrl);
  maps.maxLength = 500;
  let placeId = restaurant.placeId;
  let timer;
  let requestNumber = 0;
  let matched;
  const results = el("div", undefined, "place-results");
  if (view.restaurants.length) {
    const reuse = dropdown(row, "Use a previous restaurant", [["", "Choose a restaurant"],
      ...view.restaurants.map((item, index) => [index, [item.name, item.address].filter(Boolean).join(" · ")])]);
    reuse.addEventListener("change", () => {
      if (reuse.value === "") return;
      const item = view.restaurants[Number(reuse.value)];
      name.value = item.name;
      address.value = item.address || "";
      maps.value = item.mapUrl || "";
      placeId = item.placeId;
      matched = name.value;
      requestNumber++;
      results.replaceChildren();
    });
  }
  row.append(results);
  name.addEventListener("input", () => {
    placeId = undefined;
    clearTimeout(timer);
    results.replaceChildren();
    const query = name.value.trim();
    const request = ++requestNumber;
    if (!view.lookup || query.length < 3 || query === matched) return;
    timer = setTimeout(async () => {
      try {
        const data = await api("/api" + meetingPath(view) + "/restaurants?q=" + encodeURIComponent(query));
        if (request !== requestNumber || !row.isConnected) return;
        const show = (candidate) => {
          const detail = el("p", [candidate.name, candidate.address].filter(Boolean).join(" · "));
          results.prepend(detail);
          placeId = candidate.id;
          matched = query;
        };
        for (const candidate of data.candidates) {
          const choice = button([candidate.name, candidate.address].filter(Boolean).join(" · "), () => {
            results.querySelector("p")?.remove();
            show(candidate);
          });
          results.append(choice);
          for (const attribution of candidate.attributions) {
            results.append(attribution.url ? link(attribution.label, attribution.url) : el("span", attribution.label));
          }
        }
        if (data.strong) show(data.strong);
        if (data.candidates.length) {
          const attribution = el("span", "Google Maps", "google-maps-attribution");
          attribution.translate = false;
          results.append(attribution,
            el("small", "Search addresses are for reference. Enter an address from the restaurant to save and share it."),
            link("Terms and privacy", "/terms"));
        }
      } catch (error) {
        if (request === requestNumber) results.textContent = error.message;
      }
    }, 450);
  });
  return () => ({ name: name.value, address: address.value, mapUrl: maps.value, placeId });
}

function timeFields(row, time, view) {
  const value = input(row, "Date and local time", "datetime-local", time.local);
  const suggested = view.id + "-01T" + view.defaultTime;
  value.addEventListener("focus", () => { if (!value.value) value.value = suggested; });
  const fold = dropdown(row, "When clocks repeat an hour", [
    ["", "Choose only if required"], ["earlier", "Earlier occurrence"], ["later", "Later occurrence"],
  ], time.fold || "");
  return () => ({ local: value.value, fold: fold.value });
}

function editor(parent, view, api, save) {
  const plan = view.meeting.plan ?? {};
  const form = el("form", undefined, "meeting-form");
  form.append(el("h2", "Plan the meeting"));
  const mode = dropdown(form, "Poll options", [
    ["separate", "Restaurant and time separately"], ["combined", "Restaurant and time combinations"],
  ], plan.combinations?.length ? "combined" : "separate");
  const separate = el("div");
  const combined = el("div");
  const restaurants = options(separate, "Restaurants", plan.restaurants ?? [], {},
    (row, item) => restaurantFields(row, item, view, api));
  const times = options(separate, "Date and time options", plan.times ?? [], {},
    (row, item) => timeFields(row, item, view));
  const pairs = options(combined, "Restaurant and time combinations", plan.combinations ?? [], {}, (row, item) => {
    const getRestaurant = restaurantFields(row, item.restaurant ?? {}, view, api);
    const getTime = timeFields(row, item.time ?? {}, view);
    return () => ({ restaurant: getRestaurant(), time: getTime() });
  });
  const restaurantMulti = input(separate, "Allow multiple restaurant votes", "checkbox", plan.restaurantMulti ?? false);
  const timeMulti = input(separate, "Allow multiple date and time votes", "checkbox", plan.timeMulti ?? true);
  const combinedMulti = input(combined, "Allow multiple combination votes", "checkbox", plan.combinedMulti ?? false);
  function switchMode() {
    separate.hidden = mode.value !== "separate";
    combined.hidden = mode.value !== "combined";
    for (const control of separate.querySelectorAll("input, select")) control.disabled = separate.hidden;
    for (const control of combined.querySelectorAll("input, select")) control.disabled = combined.hidden;
  }
  mode.addEventListener("change", switchMode);
  switchMode();
  form.append(separate, combined);
  const timezone = input(form, "Timezone", "text", plan.zone || view.defaultZone);
  const duration = input(form, "Duration in minutes", "number", plan.duration ?? 120);
  duration.min = 15;
  duration.max = 1440;
  const pollHours = input(form, "Voting duration in hours", "number", plan.pollHours ?? 72);
  pollHours.min = 1;
  pollHours.max = 768;
  const notes = input(form, "Meeting notes (optional)", "textarea", plan.notes);
  notes.maxLength = 700;
  const actions = el("div", undefined, "meeting-links");
  const draft = button("Save draft", null, "submit");
  draft.value = "draft";
  const publish = button("Confirm or open voting", null, "submit");
  publish.value = "publish";
  publish.className = "primary";
  actions.append(draft, publish);
  if (view.admin) {
    const backfill = button("Save historical meeting", null, "submit");
    backfill.value = "backfill";
    actions.append(backfill);
  }
  form.append(actions);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const value = { zone: timezone.value, duration: Number(duration.value), pollHours: Number(pollHours.value),
      notes: notes.value, restaurantMulti: restaurantMulti.checked, timeMulti: timeMulti.checked,
      combinedMulti: combinedMulti.checked };
    if (mode.value === "combined") {
      value.combinations = pairs().filter(item => item.restaurant.name || item.time.local);
    } else {
      value.restaurants = restaurants().filter(item => item.name || item.address || item.mapUrl);
      value.times = times().filter(item => item.local);
    }
    save({ action: event.submitter?.value ?? "draft", plan: value });
  });
  parent.append(form);
}

function renderPoll(parent, poll, view, save) {
  const name = { restaurant: "Restaurant poll", time: "Date and time poll", combined: "Restaurant and time poll" }[poll.kind];
  const block = el("section", undefined, "meeting-poll");
  block.append(el("h3", name));
  if (poll.closesAt) block.append(el("p", "Closes " + formatMeetingTime(poll.closesAt, view.meeting.plan?.zone ?? view.defaultZone)));
  if (poll.state === "cancelled") block.append(el("p", "Cancelled or replaced"));
  if (poll.state === "decision") block.append(el("p", "Awaiting picker decision"));
  if (poll.state === "closing") block.append(el("p", "Final tally pending"));
  const list = el("ul");
  poll.options.forEach((option, index) => list.append(el("li", option +
    (poll.counts ? " · " + poll.counts[index] + " votes" : "") +
    (poll.selected === index ? " · Selected" : ""))));
  block.append(list);
  if (poll.link && poll.state === "open") block.append(link("Vote in Discord", poll.link));
  if (view.canManage && view.meeting.polls.includes(poll)) {
    const controls = el("div", undefined, "meeting-links");
    if (poll.state === "open") controls.append(button("Close early", () => save({ action: "close", pollId: poll.id })));
    if (["open", "closing", "decision", "resolved"].includes(poll.state)) {
      const select = dropdown(controls, "Choose the outcome", poll.options.map((option, index) => [index, option]),
        String(poll.selected ?? 0));
      controls.append(button("Use this option", () => save({ action: "resolve", pollId: poll.id, selected: Number(select.value) })));
    }
    block.append(controls);
  }
  parent.append(block);
}

function backfillPage(container, view, api) {
  const form = el("form", undefined, "meeting-form");
  const title = el("h1", "Add historical meeting");
  title.id = "meeting-title";
  const feedback = el("p");
  feedback.setAttribute("role", "status");
  const picker = dropdown(form, "Picker", [["", "Choose a picker"],
    ...view.members.map(member => [member.discordId, member.name])]);
  const readRestaurant = restaurantFields(form, {}, { restaurants: [], lookup: false }, api);
  const readTime = timeFields(form, {}, { ...view, defaultTime: "19:00" });
  const zone = input(form, "Timezone", "text", "America/New_York");
  const notes = input(form, "Meeting notes (optional)", "textarea");
  const save = button("Save historical meeting", null, "submit");
  form.append(save, feedback);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    save.disabled = true;
    try {
      const saved = await api("/api" + meetingPath(view), {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "backfill", revision: 0, pickerId: picker.value,
          plan: { restaurants: [readRestaurant()], times: [readTime()], zone: zone.value, notes: notes.value } }),
      });
      meetingPage(container, saved, api);
    } catch (error) {
      feedback.textContent = error.message;
      save.disabled = false;
    }
  });
  container.replaceChildren(link("Back to schedule", "/#history"), title, el("p", view.id), form);
  container.hidden = false;
}

export function meetingPage(container, view, api) {
  if (view.unassigned) return backfillPage(container, view, api);
  const heading = el("h1", new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" })
    .format(new Date(view.year, view.month - 1, 1)));
  heading.id = "meeting-title";
  const feedback = el("p");
  feedback.setAttribute("role", "status");
  const save = async (data) => {
    const formButtons = [...container.querySelectorAll("button:not(:disabled)")];
    for (const control of formButtons) control.disabled = true;
    try {
      const next = await api("/api" + meetingPath(view), {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...data, revision: view.meeting.revision }),
      });
      meetingPage(container, next, api);
      const result = container.querySelector("[role=status]");
      result.textContent = "Saved.";
    } catch (error) {
      feedback.textContent = error.message;
      for (const control of formButtons) control.disabled = false;
    }
  };
  container.replaceChildren(link("Back to schedule", "/#schedule"), heading,
    el("p", view.picker ? "Picker: " + view.picker : ""), el("p", view.status, "meeting-status"), feedback);
  if (view.book) {
    const row = el("div", undefined, "meeting-book");
    if (view.book.cover) {
      const cover = el("img");
      cover.src = view.book.cover;
      cover.alt = "";
      cover.width = 42;
      cover.height = 63;
      cover.addEventListener("error", () => cover.remove(), { once: true });
      row.append(cover);
    }
    if (view.book.url) row.append(link(view.book.title || "Goodreads", view.book.url));
    else row.append(el("span", view.book.title));
    if (view.book.author) row.append(el("span", view.book.author));
    container.append(row);
  }
  const confirmed = view.meeting.confirmed;
  if (confirmed) {
    const block = el("section", undefined, "meeting-details");
    block.append(el("h2", view.meeting.cancelled ? "Cancelled arrangements" : "Confirmed arrangements"),
      el("p", formatMeetingTime(confirmed.start, confirmed.zone) + " · " + confirmed.zone),
      el("p", [confirmed.restaurant.name, confirmed.restaurant.address].filter(Boolean).join(" · ")));
    if (confirmed.notes) block.append(el("p", confirmed.notes));
    inlineLinks(block, [
      ["Directions", view.location?.preferred], ["Apple Maps", view.location?.apple], ["Google Maps", view.location?.google],
      ["Discord event", view.meeting.cancelled ? undefined : view.event],
      [view.meeting.cancelled ? "Discord announcement" : "RSVP in Discord", view.announcement],
      ["Download .ics", view.meeting.cancelled ? undefined : "/api" + meetingPath(view) + ".ics"],
    ]);
    if (view.rsvp) {
      block.append(el("h3", "RSVPs"), el("p", view.rsvp.yes + " attending · " + view.rsvp.no +
        " not attending · " + view.rsvp.awaiting.length + " awaiting response"));
      if (view.rsvp.attending.length) block.append(el("p", "Attending: " + view.rsvp.attending.join(", ")));
      if (view.rsvp.awaiting.length) block.append(el("p", "No response: " + view.rsvp.awaiting.join(", ")));
    }
    container.append(block);
  }
  for (const poll of view.meeting.polls) renderPoll(container, poll, view, save);
  if (view.meeting.archivedPolls.length) {
    const history = el("details");
    history.append(el("summary", "Past polls"));
    for (const poll of view.meeting.archivedPolls) renderPoll(history, poll, view, save);
    container.append(history);
  }
  if (view.canManage) {
    editor(container, view, api, save);
    const reservation = el("section", undefined, "meeting-form");
    reservation.append(el("h2", "Reservation"));
    const status = dropdown(reservation, "Reservation status", [
      ["not-needed", "Not needed"], ["needed", "Needed"], ["reserved", "Reserved"],
    ], view.meeting.reservation);
    const notes = input(reservation, "Private reservation notes (optional)", "textarea", view.meeting.reservationNotes);
    notes.maxLength = 600;
    if (view.rsvp) reservation.append(el("p", "Reservation headcount: " + view.rsvp.yes));
    reservation.append(button("Save reservation", () => save({ action: "reservation", status: status.value, notes: notes.value })));
    container.append(reservation);
    if (view.meeting.polls.some(poll => poll.state !== "resolved")) {
      container.append(button("Cancel voting", () => {
        if (window.confirm("Cancel the active polls?")) save({ action: "cancel-polls" });
      }));
    }
    if (confirmed && !view.meeting.cancelled) {
      container.append(button("Cancel meeting", () => {
        if (window.confirm("Cancel this meeting?")) save({ action: "cancel" });
      }));
    }
  }
  if (view.delivery?.length) {
    const failures = el("section");
    failures.append(el("h2", "Discord delivery"));
    for (const failure of view.delivery) failures.append(el("p", failure.task + " · " + failure.error));
    container.append(failures);
  }
  container.hidden = false;
}
