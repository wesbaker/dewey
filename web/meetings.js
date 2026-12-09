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

let nextSuggestionId = 0;

function optionList(parent, { heading, addLabel, removeLabel, initial, render, changed }) {
  const group = el("section", undefined, "planner-list");
  const title = el("h3", heading, "planner-list-title");
  const entries = el("div", undefined, "planner-options");
  const items = [];
  const append = button("+ " + addLabel, () => add({}, true));
  append.className = "planner-add";

  function update() {
    append.hidden = items.length >= 10;
    items.forEach((item, index) => {
      item.editor.label(index + 1);
      item.remove.hidden = items.length === 1;
      item.remove.setAttribute("aria-label", removeLabel + " " + (index + 1));
    });
    changed();
  }

  function add(value, focus = false) {
    const row = el("div", undefined, "planner-option");
    const editor = render(row, value);
    const item = { row, editor, remove: button("×", () => {
      const index = items.indexOf(item);
      items.splice(index, 1);
      row.remove();
      update();
      (items[index] ?? items[index - 1]).editor.control.focus();
    }) };
    item.remove.className = "planner-remove";
    items.push(item);
    row.append(item.remove);
    entries.append(row);
    update();
    if (focus) editor.control.focus();
  }

  group.append(title, entries, append);
  parent.append(group);
  (initial.length ? initial : [{}]).forEach(value => add(value));
  return () => items.map(item => item.editor.value());
}

function restaurantFields(row, restaurant, view, api) {
  const field = el("div", undefined, "planner-restaurant");
  const name = el("input");
  name.type = "text";
  name.value = restaurant.name ?? "";
  name.placeholder = "Search or add a restaurant";
  name.autocomplete = "off";
  name.maxLength = 100;
  name.setAttribute("role", "combobox");
  name.setAttribute("aria-autocomplete", "list");
  name.setAttribute("aria-expanded", "false");

  const popup = el("div", undefined, "restaurant-suggestions");
  const list = el("ul");
  list.id = "restaurant-suggestions-" + ++nextSuggestionId;
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", "Restaurant suggestions");
  name.setAttribute("aria-controls", list.id);
  const credits = el("div", undefined, "restaurant-attribution");
  popup.append(list, credits);
  popup.hidden = true;
  popup.addEventListener("pointerdown", event => event.preventDefault());
  field.append(name, popup);
  row.append(field);

  let selected = restaurant;
  let results = [];
  let active = -1;
  let timer;
  let generation = 0;
  const normalized = text => text.trim().toLocaleLowerCase();

  function close() {
    clearTimeout(timer);
    generation++;
    popup.hidden = true;
    name.setAttribute("aria-expanded", "false");
    name.removeAttribute("aria-activedescendant");
    active = -1;
  }
  function choose(option) {
    selected = option.value;
    name.value = selected.name;
    close();
    name.dispatchEvent(new Event("change", { bubbles: true }));
  }
  function show(options, google) {
    results = options;
    active = -1;
    name.removeAttribute("aria-activedescendant");
    list.replaceChildren(...options.map((option, i) => {
      const item = el("li");
      item.id = list.id + "-" + i;
      item.setAttribute("role", "option");
      item.setAttribute("aria-selected", "false");
      item.append(el("span", option.value.name), el("small", option.subtitle));
      item.addEventListener("click", () => choose(option));
      return item;
    }));
    credits.replaceChildren();
    if (google.length) {
      const attribution = el("span", "Google Maps", "google-maps-attribution");
      attribution.translate = false;
      credits.append(attribution);
      const attributions = new Map(google.flatMap(place => place.attributions).map(item => [item.label, item.url]));
      for (const [label, url] of attributions) credits.append(url ? link(label, url) : el("span", label));
    }
    popup.hidden = !options.length;
    name.setAttribute("aria-expanded", String(!popup.hidden));
  }
  function suggest() {
    clearTimeout(timer);
    const request = ++generation;
    const query = normalized(name.value);
    const past = view.restaurants.filter(item => normalized(item.name).includes(query))
      .sort((a, b) => Number(normalized(b.name).startsWith(query)) - Number(normalized(a.name).startsWith(query)));
    const local = past.slice(0, 5).map(value => ({ value, subtitle: value.address || "Past meeting" }));
    show(local, []);
    if (selected.name !== name.value) selected = {};
    if (!view.lookup || query.length < 3 || past.some(item => normalized(item.name) === query)) return;
    timer = setTimeout(async () => {
      try {
        const response = await api("/api" + meetingPath(view) + "/restaurants?q=" + encodeURIComponent(name.value.trim()));
        if (request !== generation || document.activeElement !== name || !row.isConnected) return;
        const places = response.candidates.filter(candidate =>
          !past.some(item => item.placeId && item.placeId === candidate.id));
        const options = places.map(place => ({ value: { name: place.name, placeId: place.id }, subtitle: place.address }));
        if (response.strong && !selected.name && normalized(response.strong.name) === query) {
          selected = { name: name.value, placeId: response.strong.id };
        }
        show([...local, ...options], places);
      } catch {
        // A saved venue or a typed name can be used independently of lookup.
      }
    }, 400);
  }

  name.addEventListener("focus", suggest);
  name.addEventListener("input", suggest);
  name.addEventListener("blur", close);
  name.addEventListener("keydown", event => {
    if (event.key === "Escape" && !popup.hidden) {
      event.preventDefault();
      close();
      return;
    }
    if (!results.length || popup.hidden) return;
    if (event.key === "Enter" && active >= 0) {
      event.preventDefault();
      choose(results[active]);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      active = active < 0 ? (event.key === "ArrowDown" ? 0 : results.length - 1)
        : (active + (event.key === "ArrowDown" ? 1 : -1) + results.length) % results.length;
      [...list.children].forEach((item, index) => item.setAttribute("aria-selected", String(index === active)));
      name.setAttribute("aria-activedescendant", list.children[active].id);
      list.children[active].scrollIntoView({ block: "nearest" });
    }
  });
  return {
    control: name,
    label: index => name.setAttribute("aria-label", "Restaurant " + index),
    value: () => {
      const text = name.value.trim();
      const exactPast = view.restaurants.filter(item => normalized(item.name) === normalized(text));
      const match = normalized(selected.name ?? "") === normalized(text) ? selected
        : exactPast.length === 1 ? exactPast[0] : undefined;
      return { ...match, name: text };
    },
  };
}

function timeFields(row, time, view) {
  const controls = el("div", undefined, "planner-date-time");
  const date = el("input");
  date.type = "date";
  const clock = el("input");
  clock.type = "time";
  const [day, hours] = time.local?.split("T") ?? [];
  date.value = day ?? "";
  clock.value = hours ?? view.defaultTime;
  controls.append(date, clock);
  row.append(controls);
  return {
    control: date,
    label: index => {
      date.setAttribute("aria-label", "Date " + index);
      clock.setAttribute("aria-label", "Time " + index);
    },
    value: () => ({ local: date.value && clock.value ? date.value + "T" + clock.value : "",
      fold: date.value === day && clock.value === hours ? time.fold ?? "earlier" : "earlier" }),
  };
}

function editor(parent, view, api, save) {
  const plan = view.meeting.plan ?? {};
  const form = el("form", undefined, "meeting-form");
  form.append(el("h2", view.historicalOnly ? "Historical meeting" : "Plan the meeting"));
  const publish = button("Confirm meeting", null, "submit");
  publish.value = view.historicalOnly ? "backfill" : "publish";
  publish.className = "primary";
  let restaurants = () => [];
  let times = () => [];
  function selectedOptions() {
    return { restaurants: restaurants().filter(item => item.name), times: times().filter(item => item.local) };
  }
  function updateAction() {
    if (view.historicalOnly) {
      publish.textContent = "Save historical meeting";
      return;
    }
    const options = selectedOptions();
    publish.textContent = options.restaurants.length > 1 || options.times.length > 1 ? "Open voting" : "Confirm meeting";
  }

  const unique = (items, key) => [...new Map(items.map(item => [key(item), item])).values()];
  const groups = el("div", undefined, "planner-groups");
  if (plan.combinations?.length) {
    form.append(el("p", "Review these restaurant and time options before opening a new vote."));
  }
  restaurants = optionList(groups, {
    heading: "Restaurants", addLabel: "Add restaurant", removeLabel: "Remove restaurant",
    initial: plan.combinations?.length
      ? unique(plan.combinations.map(item => item.restaurant), item => JSON.stringify(item))
      : plan.restaurants ?? [],
    render: (row, item) => restaurantFields(row, item, view, api), changed: updateAction,
  });
  times = optionList(groups, {
    heading: "Dates and times", addLabel: "Add date", removeLabel: "Remove date",
    initial: plan.combinations?.length ? unique(plan.combinations.map(item => item.time), item => item.start) : plan.times ?? [],
    render: (row, item) => timeFields(row, item, view), changed: updateAction,
  });
  form.append(groups);

  const advanced = el("details", undefined, "planner-advanced");
  advanced.append(el("summary", "Advanced options"));
  const settings = el("div", undefined, "planner-settings");
  const duration = input(settings, "Meeting length (hours)", "number", (plan.duration ?? 120) / 60);
  duration.min = "0.25";
  duration.max = "24";
  duration.step = "0.25";
  duration.required = true;

  const voting = el("fieldset", undefined, "planner-segments");
  voting.append(el("legend", "Voting duration"));
  for (const days of [3, 7]) {
    const label = el("label");
    const radio = el("input");
    radio.type = "radio";
    radio.name = "poll-days";
    radio.value = days;
    radio.checked = days === (plan.pollHours === 168 ? 7 : 3);
    label.append(radio, el("span", days + " days"));
    voting.append(label);
  }
  const restaurantMulti = input(settings, "Allow multiple restaurant votes", "checkbox", plan.restaurantMulti ?? true);
  const timeMulti = input(settings, "Allow multiple date votes", "checkbox", plan.timeMulti ?? true);
  settings.insertBefore(voting, restaurantMulti.parentElement);
  advanced.append(settings);
  form.append(advanced);
  if (view.historicalOnly) {
    voting.hidden = true;
    restaurantMulti.parentElement.hidden = true;
    timeMulti.parentElement.hidden = true;
  }

  const actions = el("div", undefined, "meeting-links planner-actions");
  if (!view.historicalOnly) {
    const draft = button("Save draft", null, "submit");
    draft.value = "draft";
    actions.append(draft);
  }
  actions.append(publish);
  form.append(actions);
  form.addEventListener("input", updateAction);
  form.addEventListener("change", updateAction);
  form.addEventListener("submit", event => {
    event.preventDefault();
    save({ action: event.submitter?.value ?? publish.value, plan: {
      ...selectedOptions(), zone: plan.zone ?? view.defaultZone, duration: Math.round(Number(duration.value) * 60),
      pollDays: Number(new FormData(form).get("poll-days")),
      restaurantMulti: restaurantMulti.checked, timeMulti: timeMulti.checked,
    } });
  });
  updateAction();
  parent.append(form);
}

function renderPoll(parent, poll, view, save) {
  const name = { restaurant: "Restaurant poll", time: "Date and time poll", combined: "Restaurant and time poll" }[poll.kind];
  const block = el("section", undefined, "meeting-poll");
  block.append(el("h3", name));
  if (poll.closesAt) block.append(el("p", "Closes " + formatMeetingTime(poll.closesAt, view.pollZone)));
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

export function meetingPage(container, view, api) {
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
      feedback.scrollIntoView({ block: "nearest" });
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
      el("p", formatMeetingTime(confirmed.start, confirmed.zone)),
      el("p", [confirmed.restaurant.name, confirmed.restaurant.address].filter(Boolean).join(" · ")));
    inlineLinks(block, [
      ["Directions", view.location?.preferred],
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
