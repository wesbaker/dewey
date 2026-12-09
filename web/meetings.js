import { monthBook } from "./book-pick.js";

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

function normalizeRestaurant(text) {
  return text.normalize("NFKD").replace(/\p{M}/gu, "").toLocaleLowerCase()
    .replace(/['’]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

export function matchingRestaurants(places, query) {
  const normalized = normalizeRestaurant(query);
  if (!normalized) return [];
  const words = normalized.split(" ");
  return places.filter(place => {
    const name = normalizeRestaurant(place.name);
    return words.every(word => name.includes(word));
  }).sort((a, b) => Number(normalizeRestaurant(b.name).startsWith(normalized)) -
    Number(normalizeRestaurant(a.name).startsWith(normalized)));
}

function optionList(parent, {
  heading, addLabel, removeLabel, initial, render, changed, newOption = () => ({}), maxOptions = 10,
}) {
  const group = el("section", undefined, "planner-list");
  const title = el("h3", heading, "planner-list-title");
  const entries = el("div", undefined, "planner-options");
  const items = [];
  const append = button("+ " + addLabel, () => add(newOption(items.map(item => item.editor.value())), true));
  append.className = "planner-add";

  function update() {
    append.hidden = items.length >= maxOptions;
    items.forEach((item, index) => {
      if (maxOptions === 1) item.editor.control.setAttribute("aria-label", heading);
      else item.editor.label(index + 1);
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
    if (maxOptions > 1) row.append(item.remove);
    entries.append(row);
    update();
    if (focus) editor.control.focus();
  }

  group.append(title, entries);
  if (maxOptions > 1) group.append(append);
  parent.append(group);
  (initial.length ? initial.slice(0, maxOptions) : [{}]).forEach(value => add(value));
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
  function show(options, google, preserveSelection = false) {
    const previouslyActive = preserveSelection ? results[active] : undefined;
    results = options;
    active = options.indexOf(previouslyActive);
    name.removeAttribute("aria-activedescendant");
    list.replaceChildren(...options.map((option, i) => {
      const item = el("li");
      item.id = list.id + "-" + i;
      item.setAttribute("role", "option");
      item.setAttribute("aria-selected", String(i === active));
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
    if (active >= 0) name.setAttribute("aria-activedescendant", list.children[active].id);
  }
  function suggest() {
    clearTimeout(timer);
    const request = ++generation;
    const query = normalizeRestaurant(name.value);
    const past = matchingRestaurants(view.restaurants, query);
    const local = past.slice(0, 5).map(value => ({ value, subtitle: value.address || "Past meeting" }));
    show(local, []);
    if (normalizeRestaurant(selected.name ?? "") !== query) selected = {};
    if (!view.lookup || query.length < 3 || past.some(item => normalizeRestaurant(item.name) === query)) return;
    timer = setTimeout(async () => {
      try {
        const response = await api("/api" + meetingPath(view) + "/restaurants?q=" + encodeURIComponent(name.value.trim()));
        if (request !== generation || document.activeElement !== name || !row.isConnected) return;
        const places = matchingRestaurants(response.candidates, query).filter(candidate =>
          !past.some(item => item.placeId && item.placeId === candidate.id));
        const options = places.map(place => ({ value: { name: place.name, placeId: place.id }, subtitle: place.address }));
        if (response.strong && !selected.name && normalizeRestaurant(response.strong.name) === query) {
          selected = { name: name.value, placeId: response.strong.id };
        }
        show([...local, ...options], places, true);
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
      const exactPast = view.restaurants.filter(item => normalizeRestaurant(item.name) === normalizeRestaurant(text));
      const match = normalizeRestaurant(selected.name ?? "") === normalizeRestaurant(text) ? selected
        : exactPast.length === 1 ? exactPast[0] : undefined;
      return { ...match, name: text };
    },
  };
}

function dateField(row, time, clock) {
  const date = el("input");
  date.type = "date";
  const [day, hours] = time.local?.split("T") ?? [];
  date.value = day ?? "";
  row.append(date);
  return {
    control: date,
    label: index => date.setAttribute("aria-label", "Date " + index),
    value: () => ({ day: date.value,
      fold: date.value === day && clock.value === hours ? time.fold ?? "earlier" : "earlier" }),
  };
}

export function suggestedDate(options) {
  const picked = options.map(option => option.day).filter(Boolean);
  const last = picked.at(-1);
  if (!last) return "";
  const [year, month, day] = last.split("-").map(Number);
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
  for (let offset = 1; offset < days; offset++) {
    const candidate = last.slice(0, 8) + String((day - 1 + offset) % days + 1).padStart(2, "0");
    if (!picked.includes(candidate)) return candidate;
  }
  return "";
}

function editor(parent, view, api, save) {
  const plan = view.meeting.plan ?? {};
  const form = el("form", undefined, "meeting-form");
  const title = view.historicalOnly ? "Historical meeting" : "Plan the meeting";
  form.append(el("h2", title));
  form.setAttribute("aria-label", title);
  const publish = button("Confirm meeting", null, "submit");
  publish.value = view.historicalOnly ? "backfill" : "publish";
  publish.className = "primary";
  let restaurants = () => [];
  let dates = () => [];
  function selectedOptions() {
    return { restaurants: restaurants().filter(item => item.name), dates: dates().filter(item => item.day) };
  }
  function updateAction() {
    if (view.historicalOnly) {
      publish.textContent = "Save historical meeting";
      return;
    }
    const options = selectedOptions();
    publish.textContent = options.restaurants.length > 1 || options.dates.length > 1 ? "Open voting" : "Confirm meeting";
  }

  const unique = (items, key) => [...new Map(items.map(item => [key(item), item])).values()];
  const groups = el("div", undefined, "planner-groups");
  const previousTimes = plan.combinations?.length ? plan.combinations.map(item => item.time) : plan.times ?? [];
  const sharedTime = previousTimes[0]?.local.split("T")[1] ?? view.defaultTime;
  if (plan.combinations?.length && !view.historicalOnly) {
    form.append(el("p", "Review these restaurant and time options before opening a new vote."));
  }
  restaurants = optionList(groups, {
    heading: view.historicalOnly ? "Restaurant" : "Restaurants",
    maxOptions: view.historicalOnly ? 1 : undefined,
    addLabel: "Add restaurant", removeLabel: "Remove restaurant",
    initial: plan.combinations?.length
      ? unique(plan.combinations.map(item => item.restaurant), item => JSON.stringify(item))
      : plan.restaurants ?? [],
    render: (row, item) => restaurantFields(row, item, view, api), changed: updateAction,
  });
  const dateGroup = el("div");
  const timeGroup = el("div", undefined, "planner-clock");
  const clock = input(timeGroup, "Meeting time", "time", sharedTime);
  clock.required = true;
  dates = optionList(dateGroup, {
    heading: view.historicalOnly ? "Date" : "Dates",
    maxOptions: view.historicalOnly ? 1 : undefined,
    addLabel: "Add date", removeLabel: "Remove date",
    initial: unique(previousTimes, item => item.local.split("T")[0]),
    newOption: options => {
      const day = suggestedDate(options);
      return day ? { local: day + "T" + clock.value } : {};
    },
    render: (row, item) => dateField(row, item, clock), changed: updateAction,
  });
  dateGroup.append(timeGroup);
  groups.append(dateGroup);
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

  const actions = el("div", undefined, "meeting-links month-actions");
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
      ...selectedOptions(), time: clock.value, zone: plan.zone ?? view.defaultZone, duration: Math.round(Number(duration.value) * 60),
      pollDays: Number(new FormData(form).get("poll-days")),
      restaurantMulti: restaurantMulti.checked, timeMulti: timeMulti.checked,
    } });
  });
  updateAction();
  parent.append(form);
}

const pollNames = { restaurant: "Restaurant poll", time: "Date poll", combined: "Restaurant and date poll" };

function renderPollControls(parent, poll, save, label = "Override result · " + pollNames[poll.kind]) {
  const controls = el("div", undefined, "meeting-links poll-controls");
  const select = dropdown(controls, label, poll.options.map((option, index) => [poll.candidateIndexes[index], option]),
    String(poll.selected ?? poll.candidateIndexes[0]));
  controls.append(button(poll.state === "decision" ? "Confirm choice" : "Apply override", () =>
    save({ action: "resolve", pollId: poll.id, selected: Number(select.value) })));
  parent.append(controls);
}

function renderPoll(parent, poll, view, save) {
  const block = el("section", undefined, "meeting-tally");
  const header = el("header", undefined, "tally-header");
  header.append(el("h3", pollNames[poll.kind]));
  const timing = {
    posting: "Posting to Discord", closing: "Final tally pending",
    decision: "Picker decision needed", cancelled: "Cancelled or replaced",
  }[poll.state];
  if (timing) header.append(el("p", timing));
  if (poll.state === "open" && poll.closesAt) {
    header.append(el("p", "Closes " + formatMeetingTime(poll.closesAt, view.pollZone)));
  }
  const list = el("ul", undefined, "tally-rows");
  list.setAttribute("role", "list");
  poll.options.forEach((option, index) => {
    const row = el("li");
    const label = el("span", option);
    if (poll.selected === poll.candidateIndexes[index]) {
      row.className = "poll-tally-selected";
      label.append(el("small", poll.method === "vote" ? "Winner" : "Selected", "poll-selected"));
    }
    row.append(label);
    const count = poll.counts?.[index];
    if (count !== undefined) {
      row.append(el("span", count + (count === 1 ? " vote" : " votes"), "tally-count"));
    }
    list.append(row);
  });
  block.append(header, list);
  if (poll.link && poll.state === "open") {
    const voteLink = link("Vote in Discord", poll.link);
    voteLink.className = "button primary";
    voteLink.setAttribute("aria-label", "Vote in Discord: " + pollNames[poll.kind]);
    block.append(voteLink);
  }
  if (view.canManage && view.meeting.polls.includes(poll) && poll.state === "decision") {
    renderPollControls(block, poll, save, "Choose the outcome");
  }
  parent.append(block);
}

function openMeetingPlanner(container) {
  const disclosure = container.querySelector(".meeting-disclosure:not(.meeting-change-disclosure)");
  const form = disclosure?.querySelector("form");
  if (form) disclosure.replaceWith(form);
}

export function meetingPage(container, view, api, bookSection = monthBook(view, api, () => openMeetingPlanner(container))) {
  const heading = el("h1", new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" })
    .format(new Date(view.year, view.month - 1, 1)));
  heading.id = "meeting-title";
  const feedback = el("p", undefined, "meeting-feedback");
  feedback.setAttribute("role", "status");
  let saving = false;
  const save = async (data) => {
    saving = true;
    const formButtons = [...container.querySelectorAll("button:not(:disabled)")]
      .filter(control => !bookSection.contains(control));
    for (const control of formButtons) control.disabled = true;
    try {
      const next = await api("/api" + meetingPath(view), {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...data, revision: view.meeting.revision }),
      });
      meetingPage(container, next, api, next.canPickBook === view.canPickBook ? bookSection : undefined);
      const result = container.querySelector(".meeting-feedback");
      result.textContent = "Saved.";
    } catch (error) {
      feedback.textContent = error.message;
      feedback.scrollIntoView({ block: "nearest" });
      for (const control of formButtons) control.disabled = false;
    } finally {
      saving = false;
    }
  };
  const breadcrumb = el("nav", undefined, "meeting-breadcrumb");
  breadcrumb.setAttribute("aria-label", "Breadcrumb");
  const back = link(undefined, "/#schedule");
  const arrow = el("span", "←", "meeting-back-arrow");
  arrow.setAttribute("aria-hidden", "true");
  back.append(arrow, el("span", "Back to schedule", "meeting-back-label"));
  breadcrumb.append(back);
  container.replaceChildren(breadcrumb, heading, el("p", view.picker ? "Picker: " + view.picker : ""), bookSection);
  const voting = view.meeting.polls.some(poll => poll.state !== "resolved");
  if (!voting && view.status !== "Confirmed" && (!view.canManage || view.status !== "Not scheduled")) {
    container.append(el("p", view.status, "meeting-status"));
  }
  container.append(feedback);
  const confirmed = view.meeting.confirmed;
  if (confirmed) {
    const block = el("section", undefined, "meeting-details");
    block.append(el("h2", view.meeting.cancelled ? "Cancelled arrangements" : "Confirmed arrangements"),
      el("p", formatMeetingTime(confirmed.start, confirmed.zone)),
      el("p", [confirmed.restaurant.name, confirmed.restaurant.address].filter(Boolean).join(" · ")));
    inlineLinks(block, [
      ["Directions", view.location?.preferred],
      ["Discord announcement", view.meeting.cancelled ? view.announcement : undefined],
      ["Download .ics", view.meeting.cancelled ? undefined : "/api" + meetingPath(view) + ".ics"],
    ]);
    if (view.rsvp) {
      const tally = el("section", undefined, "meeting-tally");
      const header = el("header", undefined, "tally-header");
      header.append(el("h3", "RSVPs"));
      const list = el("ul", undefined, "tally-rows");
      list.setAttribute("role", "list");
      const { attending, awaiting, yes, no } = view.rsvp;
      for (const [label, count, names] of [
        ["Attending", yes, attending], ["Not attending", no], ["Awaiting response", awaiting.length, awaiting],
      ]) {
        const row = el("li");
        const status = el("span", label);
        if (names?.length) status.append(el("small", names.join(", "), "tally-names"));
        row.append(status, el("span", String(count), "tally-count"));
        list.append(row);
      }
      tally.append(header, list);
      if (view.announcement) {
        const rsvp = link("RSVP in Discord", view.announcement);
        rsvp.className = "button primary";
        tally.append(rsvp);
      }
      block.append(tally);
    }
    container.append(block);
  }
  if (voting) {
    const planning = el("section", undefined, "meeting-voting");
    planning.append(el("h2", view.status));
    for (const poll of view.meeting.polls) renderPoll(planning, poll, view, save);
    if (view.canManage) {
      const management = el("details", undefined, "poll-management");
      management.append(el("summary", "Manage voting"));
      const votingActions = el("div", undefined, "meeting-links poll-voting-actions");
      const multiplePolls = view.meeting.polls.length > 1;
      for (const poll of view.meeting.polls.filter(poll => poll.state === "open")) {
        const label = multiplePolls ? "Close " + pollNames[poll.kind].toLowerCase() + " early" : "Close early";
        votingActions.append(button(label, () => save({ action: "close", pollId: poll.id })));
      }
      const cancel = button("Cancel voting", () => {
        if (window.confirm("Cancel the active polls?")) save({ action: "cancel-polls" });
      });
      cancel.className = "destructive";
      votingActions.append(cancel);
      management.append(votingActions);
      for (const poll of view.meeting.polls) {
        if (["open", "closing", "resolved"].includes(poll.state)) {
          renderPollControls(management, poll, save);
        }
      }
      planning.append(management);
    }
    container.append(planning);
  }
  const pastPolls = voting ? view.meeting.archivedPolls : [...view.meeting.polls, ...view.meeting.archivedPolls];
  if (pastPolls.length) {
    const history = el("details");
    history.append(el("summary", "Past polls"));
    for (const poll of pastPolls) {
      renderPoll(history, poll, view, save);
      if (view.canManage && view.meeting.polls.includes(poll)) {
        renderPollControls(history, poll, save);
      }
    }
    container.append(history);
  }
  if (view.canManage) {
    if (!voting && confirmed && !view.historicalOnly) {
      const planning = el("details", undefined, "meeting-disclosure meeting-change-disclosure");
      planning.append(el("summary", "Change meeting"));
      editor(planning, view, api, save);
      container.append(planning);
    } else if (!voting && !view.book && view.status === "Not scheduled" && !view.historicalOnly && !view.meeting.plan) {
      const planning = el("details", undefined, "meeting-disclosure");
      planning.append(el("summary", "Plan the meeting"));
      editor(planning, view, api, save);
      container.append(planning);
    } else if (!voting) {
      editor(container, view, api, save);
    }
    if (confirmed && !view.meeting.cancelled) {
      const cancel = button("Cancel meeting", () => {
        if (window.confirm("Cancel this meeting?")) save({ action: "cancel" });
      });
      cancel.className = "destructive";
      container.append(cancel);
    }
  }
  if (view.delivery?.length) {
    const failures = el("section");
    failures.append(el("h2", "Discord delivery"));
    for (const failure of view.delivery) failures.append(el("p", failure.task + " · " + failure.error));
    container.append(failures);
  }
  container.hidden = false;
  const polls = view.meeting.polls;
  if (polls.some(poll => ["posting", "open", "closing"].includes(poll.state))) {
    const interval = polls.some(poll => poll.state === "closing" || poll.state === "posting") ? 3_000 : 15_000;
    const canRefresh = () => feedback.isConnected && !saving && !document.hidden &&
      !bookSection.contains(document.activeElement) && !container.querySelector(".poll-management[open]");
    const refresh = async () => {
      if (!feedback.isConnected) return;
      if (canRefresh()) {
        try {
          const next = await api("/api" + meetingPath(view), { cache: "no-store" });
          if (canRefresh() && (next.meeting.revision !== view.meeting.revision ||
              JSON.stringify(next.meeting.polls) !== JSON.stringify(polls))) {
            meetingPage(container, next, api, next.canPickBook === view.canPickBook ? bookSection : undefined);
            return;
          }
        } catch (error) {
          if (error.status === 401 || error.status === 403) return;
        }
      }
      setTimeout(refresh, interval);
    };
    setTimeout(refresh, interval);
  }
}
