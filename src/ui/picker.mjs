// A list with a search field (without words.search, a short list that needs none). It opens under its button and pushes the page down, so it
// never covers anything. One arrow-key pattern for mouse, touch, keyboard and screen reader.

const plain = (text) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
  // Letters of their own, which people still type without the mark.
  .replace(/[ıłđ]/g, (letter) => ({ ı: "i", ł: "l", đ: "d" })[letter]);

/** Languages whose name (for the reader, or their own) or code matches. Names that start with it come first. */
export function matching(options, query) {
  const wanted = plain(query.trim());
  if (!wanted) return options;
  const names = ({ label, own, value }) => [plain(label), plain(own), value];
  const starts = (option) => names(option).some((name) => name.startsWith(wanted));
  return options
    .filter((option) => names(option).some((name) => name.includes(wanted)))
    .sort((a, b) => starts(b) - starts(a));
}

let count = 0;

export function createPicker({ doc, field, options, words, onPick }) {
  const button = field.querySelector("[data-part=button]");
  const shown = field.querySelector("[data-part=value]");
  const panel = field.querySelector("[data-part=panel]");
  const id = `picker-${(count += 1)}`;
  let value = "";
  let found = options;
  let active = 0;

  const search = doc.createElement("input");
  search.type = "text";
  // Without a search field it still takes the keys of the list.
  search.className = words.search ? "picker-search" : "picker-keys";
  search.placeholder = words.search ?? "";
  search.readOnly = !words.search;
  search.autocomplete = "off";
  search.spellcheck = false;
  for (const [name, text] of Object.entries({
    role: "combobox",
    "aria-label": words.search ?? words.label,
    "aria-expanded": "true",
    "aria-autocomplete": "list",
    "aria-controls": id,
  })) search.setAttribute(name, text);
  const list = doc.createElement("ul");
  list.id = id;
  list.className = "picker-list";
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", words.label);
  const nothing = doc.createElement("p");
  nothing.className = "note";
  nothing.setAttribute("role", "status");
  panel.append(search, list, nothing);

  function mark(index) {
    active = Math.max(0, Math.min(found.length - 1, index));
    [...list.children].forEach((item, at) => item.toggleAttribute("data-active", at === active));
    const item = list.children[active];
    if (item) {
      search.setAttribute("aria-activedescendant", item.id);
      item.scrollIntoView({ block: "nearest" });
    } else search.removeAttribute("aria-activedescendant");
  }

  function draw() {
    found = matching(options, search.value);
    list.replaceChildren(...found.map((option) => {
      const item = doc.createElement("li");
      item.id = `${id}-${option.value}`;
      item.dataset.value = option.value;
      item.setAttribute("role", "option");
      item.setAttribute("aria-selected", String(option.value === value));
      const name = doc.createElement("span");
      name.textContent = option.label;
      item.append(name);
      if (option.own !== option.label) {
        const own = doc.createElement("span");
        own.className = "own";
        own.lang = option.value;
        own.dir = "auto";
        own.textContent = option.own;
        item.append(own);
      }
      return item;
    }));
    nothing.textContent = found.length ? "" : words.none ?? "";
    list.hidden = !found.length;
    mark(search.value ? 0 : found.findIndex((option) => option.value === value));
  }

  function toggle(open, { focus = true } = {}) {
    panel.hidden = !open;
    button.setAttribute("aria-expanded", String(open));
    if (open) {
      search.value = "";
      draw();
      search.focus();
    } else if (focus) button.focus();
  }

  function pick(option) {
    if (!option) return;
    toggle(false);
    if (option.value !== value) onPick(option.value);
  }

  const STEPS = { ArrowDown: 1, ArrowUp: -1, PageDown: 5, PageUp: -5 };
  button.addEventListener("click", () => toggle(panel.hidden));
  search.addEventListener("input", draw);
  search.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "Enter") pick(found[active]);
    else if (event.key === "Escape") toggle(false);
    else if (Object.hasOwn(STEPS, event.key)) mark(active + STEPS[event.key]);
    else return;
    event.preventDefault();
  });
  list.addEventListener("click", (event) => {
    const item = event.target.closest("[data-value]");
    if (item) pick(options.find((option) => option.value === item.dataset.value));
  });
  // Leaving the field closes the list, without pulling the focus back.
  field.addEventListener("focusout", (event) => {
    if (!panel.hidden && event.relatedTarget && !field.contains(event.relatedTarget)) toggle(false, { focus: false });
  });

  return {
    /** A list that changes while the page is open, such as the microphones. */
    setOptions(next) {
      options = next;
      if (!panel.hidden) draw();
    },
    setValue(next) {
      value = next;
      const option = options.find((item) => item.value === next);
      shown.textContent = option ? option.label : "";
    },
  };
}
