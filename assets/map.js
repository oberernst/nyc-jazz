// Lights the rooms that have a band on, picks out the rooms on a line or a bus, and keeps
// the drawing and the list on the same room. The drawing, the links in it and the list are
// in the page already and work without this.
(() => {
  const ZONE = "America/New_York";
  const SCOPE = "jazz";
  const NIGHTS = ["tonight", "tomorrow", "weekend", "week"];
  const SAID = { tonight: "tonight", tomorrow: "tomorrow", weekend: "this weekend", week: "in the next 7 nights" };
  const LISTED = 8;

  const all = (selector, root = document) => [...root.querySelectorAll(selector)];
  const byId = (id) => document.getElementById(id);

  const h = (tag, attrs, ...children) => {
    const node = document.createElement(tag);
    for (const [name, value] of Object.entries(attrs)) if (value) node.setAttribute(name, value);
    node.append(...children.filter(Boolean));
    return node;
  };

  const today = () => {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
    const { year, month, day } = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    return `${year}-${month}-${day}`;
  };

  const shift = (iso, days) => {
    const date = new Date(`${iso}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
  };

  // Monday is 1 and Sunday 7; a weekend under way runs from today.
  const span = (nights, now) => {
    const weekday = new Date(`${now}T00:00:00Z`).getUTCDay() || 7;
    if (nights === "tomorrow") return { date: shift(now, 1), days: 1 };
    if (nights === "weekend") return { date: shift(now, Math.max(5 - weekday, 0)), days: 7 - Math.max(weekday, 5) + 1 };
    if (nights === "week") return { date: now, days: 7 };
    return { date: now, days: 1 };
  };

  const plural = (count, noun) => (count === 1 ? `1 ${noun}` : `${count} ${noun}s`);

  const drawn = all("#sheet a.room[data-room]");
  const entries = all("#rooms details.entry");
  const picker = byId("bus");
  const lineButtons = all("button.bullet[data-line]");
  const nightButtons = all("button[data-nights]");
  const lines = lineButtons.map((button) => button.dataset.line);
  const buses = [...picker.options].map((option) => option.value).filter(Boolean);
  const reached = (node, kind) => (node.dataset[kind] || "").split(" ");
  // A Select bus is drawn as the local it runs beside.
  const local = (route) => route.replace(/-SBS$/, "");

  let data = null;
  let missing = false;

  // The address carries the view; anything unreadable in it falls back to tonight and every line.
  const read = () => {
    const params = new URLSearchParams(location.search);
    const line = params.get("line");
    const bus = params.get("bus");
    const room = location.hash.replace(/^#room-/, "");
    return {
      nights: NIGHTS.includes(params.get("nights")) ? params.get("nights") : "tonight",
      line: lines.includes(line) ? line : null,
      bus: !lines.includes(line) && buses.includes(bus) ? bus : null,
      room: entries.some((entry) => entry.dataset.room === room) ? room : null,
    };
  };

  const address = (view) => {
    const params = new URLSearchParams();
    if (view.nights !== "tonight") params.set("nights", view.nights);
    if (view.line) params.set("line", view.line);
    if (view.bus) params.set("bus", view.bus);
    const query = params.toString();
    return `${location.pathname}${query ? `?${query}` : ""}${view.room ? `#room-${view.room}` : ""}`;
  };

  // What the calendar would list for the same nights: its opening scope, less what is over.
  const playing = ({ date, days }) => {
    const moment = Date.now();
    const last = shift(date, days - 1);
    const shows = data.shows.filter(
      (show) =>
        data.scopes[SCOPE].includes(show.verdict) &&
        !(Date.parse(show.ends) < moment) &&
        show.date >= date &&
        show.date <= last,
    );
    return Map.groupBy(shows, (show) => show.venue);
  };

  const flag = (node, name, on) => node.toggleAttribute(`data-${name}`, on);

  const night = (show, days) =>
    h(
      "li",
      {},
      h("span", { class: "entry-when" }, [days > 1 && show.night, show.doors].filter(Boolean).join(" · ")),
      show.tickets ? h("a", { class: "entry-title", href: show.tickets }, show.title) : h("span", { class: "entry-title" }, show.title),
      show.pick && h("span", { class: `liking liking-${show.liking}` }, show.pick),
    );

  const listing = (entry, shows, { date, days }) => {
    const slot = entry.querySelector(".entry-shows");
    const link = entry.querySelector(".entry-calendar");
    const params = new URLSearchParams({ venue: entry.dataset.room });
    if (date !== today()) params.set("date", date);
    if (days !== 7) params.set("days", days);
    link.href = `./?${params}`;

    if (!data) return slot.replaceChildren();
    const more = shows.length - LISTED;
    slot.replaceChildren(
      h("h3", {}, "ON"),
      shows.length === 0
        ? h("p", { class: "entry-place" }, "No show listed.")
        : h("ul", { class: "entry-nights" }, ...shows.slice(0, LISTED).map((show) => night(show, days))),
      ...(more > 0 ? [h("p", { class: "entry-place" }, `and ${plural(more, "more show")}`)] : []),
    );
  };

  // A sign over a lit house: the first set of a single night, or how many shows there are.
  const sign = (shows, days) => (days === 1 ? shows[0].doors.replace(/ [AP]M$/, "") : String(shows.length));
  const summary = (shows, days) => {
    if (shows.length === 0) return "no show";
    if (days > 1) return plural(shows.length, "show");
    return shows.length === 1 ? shows[0].doors : `${shows[0].doors} · ${plural(shows.length, "show")}`;
  };

  const told = (view, on) => {
    const near = entries.filter((entry) => !entry.hasAttribute("data-off"));
    const lit = near.filter((entry) => (on.get(entry.dataset.room) || []).length > 0).length;
    const by = view.line ? ` a walk from the ${view.line}` : view.bus ? ` near a stop of the ${view.bus}` : "";
    if (missing) return `${plural(near.length, "room")}${by}. The calendar could not be read, so none is lit.`;
    if (!data) return "Reading the venues' calendars.";
    return `${lit} of ${plural(near.length, "room")}${by} ${lit === 1 ? "has" : "have"} a show ${SAID[view.nights]}.`;
  };

  const render = () => {
    const view = read();
    const nights = span(view.nights, today());
    const on = data ? playing(nights) : new Map();
    const narrowed = Boolean(view.line || view.bus);
    const near = (node) =>
      (!view.line || reached(node, "lines").includes(view.line)) && (!view.bus || reached(node, "buses").includes(view.bus));

    for (const button of nightButtons) button.setAttribute("aria-pressed", String(button.dataset.nights === view.nights));
    for (const button of lineButtons) button.setAttribute("aria-pressed", String(button.dataset.line === view.line));
    picker.value = view.bus || "";

    const off = new Set(drawn.filter((room) => !near(room)).map((room) => room.dataset.room));

    for (const room of drawn) {
      const shows = on.get(room.dataset.room) || [];
      flag(room, "on", shows.length > 0);
      flag(room, "off", off.has(room.dataset.room));
      flag(room, "chosen", view.room === room.dataset.room);
      room.querySelector(".sign-text").textContent = shows.length > 0 ? sign(shows, nights.days) : "";
    }

    for (const part of all("#sheet .tie, #sheet .walk")) {
      flag(part, "off", off.has(part.dataset.room));
      flag(part, "chosen", view.room === part.dataset.room);
    }

    for (const part of all("#sheet .way, #sheet .line-bullet")) flag(part, "off", narrowed && part.dataset.line !== view.line);
    for (const part of all("#sheet .hop, #sheet .flag")) {
      flag(part, "off", narrowed && (!view.bus || part.dataset.bus !== local(view.bus)));
    }

    for (const entry of entries) {
      const shows = on.get(entry.dataset.room) || [];
      flag(entry, "on", shows.length > 0);
      flag(entry, "off", !near(entry));
      entry.querySelector(".entry-on").textContent = data ? summary(shows, nights.days) : "";
      entry.open = view.room === entry.dataset.room;
      listing(entry, shows, nights);
    }

    byId("told").textContent = told(view, on);
  };

  const go = (changes) => {
    history.pushState(null, "", address({ ...read(), ...changes }));
    render();
  };

  const wide = () => matchMedia("(min-width: 1101px)").matches;

  // Beside the drawing the list scrolls by itself; under it, the page does.
  const showEntry = (slug) => {
    const entry = byId(`room-${slug}`);
    if (!wide()) return entry.scrollIntoView({ block: "start" });
    const list = byId("rooms");
    list.scrollTop += entry.getBoundingClientRect().top - list.getBoundingClientRect().top - 12;
  };

  const showDrawn = (slug) => {
    const room = drawn.find((other) => other.dataset.room === slug);
    const paper = byId("paper");
    const at = room.getBoundingClientRect();
    const frame = paper.getBoundingClientRect();
    paper.scrollLeft += at.left + at.width / 2 - frame.left - frame.width / 2;
    paper.scrollTop += at.top + at.height / 2 - frame.top - frame.height / 2;
    if (wide() && (at.top < 60 || at.bottom > innerHeight - 20)) scrollBy(0, at.top + at.height / 2 - innerHeight / 2);
  };

  document.addEventListener("click", (event) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
    const { nights } = event.target.closest("button[data-nights]")?.dataset || {};
    if (nights) return go({ nights });

    const { line } = event.target.closest("button.bullet[data-line]")?.dataset || {};
    if (line) return go({ line: read().line === line ? null : line, bus: null });

    const { zoom } = event.target.closest("button[data-zoom]")?.dataset || {};
    if (zoom) return resize(zoom === "in" ? 1 : -1);

    const room = event.target.closest("#sheet a.room[data-room]");
    if (room) {
      event.preventDefault();
      const slug = read().room === room.dataset.room ? null : room.dataset.room;
      go({ room: slug });
      return slug && showEntry(slug);
    }

    const heading = event.target.closest("#rooms summary");
    if (heading) {
      event.preventDefault();
      const { room: slug } = heading.parentElement.dataset;
      const chosen = read().room === slug ? null : slug;
      go({ room: chosen });
      if (chosen) showDrawn(chosen);
    }
  });

  picker.addEventListener("change", () => go({ bus: picker.value || null, line: null }));

  // Larger or smaller about the middle of what is in sight.
  const resize = (by) => {
    const sheet = byId("sheet");
    const paper = byId("paper");
    const size = Math.min(Math.max(Number(sheet.dataset.zoom || 0) + by, 0), 2);
    const across = (paper.scrollLeft + paper.clientWidth / 2) / paper.scrollWidth;
    const down = (paper.scrollTop + paper.clientHeight / 2) / paper.scrollHeight;
    sheet.dataset.zoom = size;
    paper.scrollLeft = across * paper.scrollWidth - paper.clientWidth / 2;
    paper.scrollTop = down * paper.scrollHeight - paper.clientHeight / 2;
  };

  const arrive = () => {
    render();
    const { room } = read();
    if (room) {
      showDrawn(room);
      showEntry(room);
    }
  };

  addEventListener("popstate", render);
  addEventListener("hashchange", arrive);
  arrive();
  // A phone sees a corner of the sheet: open on the Village, where most of the rooms are.
  if (!read().room && byId("paper").scrollWidth > byId("paper").clientWidth + 8) showDrawn("smalls");

  fetch("shows.json")
    .then((response) => (response.ok ? response.json() : Promise.reject(response.status)))
    .then(
      (document) => {
        data = document;
        render();
      },
      () => {
        missing = true;
        render();
      },
    );
})();
