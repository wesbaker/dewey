function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function bookLabel(book, linked = false) {
  const title = book.title || "Goodreads book page";
  const details = element("div", undefined, "book-details");
  const name = element(linked && book.url ? "a" : "strong", title, "book-title");
  if (linked && book.url) name.href = book.url;
  details.append(name);
  if (book.author && !title.endsWith(" by " + book.author)) details.append(element("span", book.author));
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

export function monthBook(view, api, onSaved) {
  const section = element("section", undefined, "month-book");
  const heading = element("h2");
  const hint = element("p", "You can save your book now and plan the meeting later.", "month-book-hint");
  const current = element("div", undefined, "month-book-current");
  const status = element("p", undefined, "pick-status");
  status.setAttribute("role", "status");
  status.hidden = true;
  section.append(heading, hint, current, status);
  let book = view.book;
  let canEdit = view.canPickBook;
  let selectedBook;
  let busy = false;

  function say(message, error = false) {
    status.textContent = message;
    status.hidden = !message;
    status.classList.toggle("error", error);
  }

  const change = element("a", "Change book");
  change.href = "#book-editor";
  function showCurrent() {
    heading.textContent = book || !canEdit ? "Book" : "Pick a book";
    hint.hidden = !!book || !canEdit || !view.canManage || view.status !== "Not scheduled" || !!view.meeting.plan;
    current.replaceChildren();
    if (book) {
      current.append(bookLabel(book, true));
      if (canEdit) current.append(change);
    } else if (!canEdit) current.append(element("p", "Book pick pending."));
  }

  showCurrent();
  if (!canEdit) return section;

  section.append(document.getElementById("book-picker-template").content.cloneNode(true));
  const find = id => section.querySelector("#" + id);
  const editor = find("book-editor");
  const title = find("title");
  const pasted = find("link");
  const save = find("save");
  const cancel = find("cancel-book-change");
  const results = find("results");
  const selection = find("selection");

  function showSelection(selected) {
    selectedBook = selected;
    save.disabled = busy || !selected;
    const preview = find("preview");
    preview.replaceChildren();
    selection.hidden = !selected;
    if (!selected) return;
    const link = element("a", undefined, "preview-link");
    link.href = selected.url;
    link.target = "_blank";
    link.rel = "noopener";
    link.setAttribute("aria-label", "Open " + (selected.title || "the book") + " on Goodreads (new tab)");
    link.append(bookLabel(selected));
    preview.append(link);
  }

  function clearResults() {
    results.replaceChildren();
    results.hidden = true;
  }

  function setEditing(editing) {
    editor.hidden = !editing;
    change.hidden = editing;
    cancel.hidden = !book;
    clearResults();
    showSelection();
    say("");
    title.value = "";
    pasted.value = "";
  }

  async function run(work) {
    if (busy) return;
    busy = true;
    const controls = editor.querySelectorAll("input, button");
    controls.forEach(control => { control.disabled = true; });
    try {
      await work();
    } catch (error) {
      if (error.status === 401) location.reload();
      else say(error.message || "Couldn’t complete that action. Try again.", true);
    } finally {
      busy = false;
      controls.forEach(control => { control.disabled = false; });
      save.disabled = !selectedBook;
    }
  }

  change.addEventListener("click", event => {
    event.preventDefault();
    setEditing(true);
    title.focus();
  });
  cancel.addEventListener("click", () => {
    setEditing(false);
    change.focus();
  });

  find("search").addEventListener("submit", event => {
    event.preventDefault();
    void run(async () => {
      showSelection();
      clearResults();
      say("Searching Goodreads…");
      const { books } = await api("/api/books/search?" + new URLSearchParams({ q: title.value.trim() }));
      say(books.length ? "" : "No books found. Try another title or paste a Goodreads link.");
      for (const match of books) {
        const item = element("li");
        const choose = element("button");
        choose.type = "button";
        choose.append(bookLabel(match));
        choose.addEventListener("click", () => {
          clearResults();
          showSelection(match);
          save.focus();
        });
        item.append(choose);
        results.append(item);
      }
      results.hidden = !books.length;
    }).then(() => results.querySelector("button")?.focus());
  });

  find("paste").addEventListener("submit", event => {
    event.preventDefault();
    void run(async () => {
      showSelection();
      clearResults();
      say("Checking Goodreads…");
      const { book: preview } = await api("/api/books/preview?" + new URLSearchParams({ url: pasted.value.trim() }));
      say(preview.title ? "" : "Goodreads didn’t return a preview. You can still save the link.");
      showSelection(preview);
    }).then(() => { if (selectedBook) save.focus(); });
  });

  save.addEventListener("click", () => {
    if (!selectedBook) return;
    void run(async () => {
      say("Saving your pick…");
      const data = await api("/api/pick", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ year: view.year, month: view.month, url: selectedBook.url }),
      });
      const saved = data.upcoming.find(slot => slot.year === view.year && slot.month === view.month);
      if (!saved) throw new Error("The reading month changed. Reload to see the schedule.");
      book = { title: saved.bookTitle, url: saved.bookUrl, cover: saved.bookCoverUrl, author: saved.bookAuthor };
      canEdit = saved.canEdit;
      showCurrent();
      setEditing(false);
      onSaved();
      say("Book pick saved.");
      if (canEdit) change.focus();
    });
  });

  setEditing(!book);
  return section;
}
