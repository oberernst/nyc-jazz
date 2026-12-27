// Asks the questions beside the map of the schedules and draws the answers. The working out
// is reach.js's, the address view.js's and the look of the map style.js's.
import * as maplibre from "./maplibre/maplibre-gl.mjs";
import { area, change, course, landAt, lineRides, near, nearest, open, reach, trip } from "./reach.js";
import { SOURCES, style } from "./style.js";
import { address, periodAt, periods, ranked, read } from "./view.js";

const GEOCODER = "https://geosearch.planninglabs.nyc/v2/search";
const LISTED = 6;
// Lines of different colours that share a street are set side by side, by colour.
const SIDES = { "0062CF": -1, "8E5C33": -1, "799534": -1, "F6BC26": 1, "009952": 1, "7C858C": 0 };
const CITY = [[-74.27, 40.48], [-73.68, 40.93]];

const byId = (id) => document.getElementById(id);
const all = (selector, root = document) => [...root.querySelectorAll(selector)];
const h = (tag, attrs, ...children) => {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) if (value !== null && value !== undefined && value !== false) node.setAttribute(name, value);
  node.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
  return node;
};
const plural = (count, noun) => (count === 1 ? `1 ${noun}` : `${count} ${noun}s`);
const minutes = (value) => `${Math.max(1, Math.round(value))} min`;
const feature = (properties, type, coordinates) => ({ type: "Feature", properties, geometry: { type, coordinates } });
const collection = (features) => ({ type: "FeatureCollection", features });

let net = null;
let result = null;
let period = 0;
let view = read(location.search, location.hash);
let picking = "from";
let shows = new Map();
const drawn = {};
const said = { from: null, to: null };

const places = new Map(all("#rooms [data-room]").map((row) => [row.dataset.room, { row, name: row.querySelector(".room-name").textContent }]));
const spot = (slug) => {
  const [lat, lon] = net.rooms[slug];
  return { lat: lat / 1e5, lon: lon / 1e5 };
};
const target = () => (view.room ? spot(view.room) : view.to);

const dark = () => {
  const { theme } = document.documentElement.dataset;
  return theme ? theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
};

const chart = () => {
  maplibre.addProtocol("pmtiles", new pmtiles.Protocol().tile);
  const made = new maplibre.Map({
    container: "chart",
    style: style(dark() ? "dark" : "light", drawn),
    center: [view.from.lon, view.from.lat],
    zoom: 11.6,
    minZoom: 9,
    maxZoom: 17,
    maxBounds: [[CITY[0][0] - 0.2, CITY[0][1] - 0.15], [CITY[1][0] + 0.2, CITY[1][1] + 0.15]],
    attributionControl: false,
    dragRotate: false,
    pitchWithRotate: false,
  });
  made.touchZoomRotate.disableRotation();
  made.addControl(new maplibre.NavigationControl({ showCompass: false }), "top-right");
  made.addControl(new maplibre.AttributionControl({ compact: false, customAttribution: "© OpenStreetMap" }), "bottom-right");
  return made;
};

// A browser without WebGL has no map, and the lists answer without one.
let map = null;
try {
  map = chart();
} catch {
  byId("chart").replaceChildren(h("p", { class: "no-chart" }, "This browser cannot draw the map. The lists say the same."));
}

const pin = (kind) => {
  const marker = new maplibre.Marker({ element: h("div", { class: `pin pin-${kind}` }), draggable: true, anchor: "bottom" });
  marker.on("dragend", () => {
    const { lat, lng } = marker.getLngLat();
    go({ ...(kind === "from" ? { from: { lat, lon: lng } } : { to: { lat, lon: lng }, room: null }) }, { [kind]: null });
  });
  return marker;
};
const pins = { from: pin("from"), to: pin("to") };

const put = (id, features) => {
  drawn[id] = collection(features);
  map?.getSource(id)?.setData(drawn[id]);
};

// The colours of the lines that white letters cannot be read on, deepened for the bullets.
const DEEP = { EB6800: "b84d00", "7C858C": "62696f", "799534": "4d7419" };
const bullet = ({ name, kind, color, text }, attrs = {}) => {
  const small = kind === "subway" && name.length < 3;
  const paint = kind === "bus" ? null : `background:#${DEEP[color] ?? color};color:#${text}`;
  const tag = attrs.type ? "button" : "span";
  return h(tag, { class: small ? "bullet" : `route route-${kind}`, style: paint, ...attrs }, name);
};
const lineOf = (line) => {
  const [name, kind, color, text] = net.lines[line];
  return { line, name, kind, color, text };
};
const chooser = (line) => {
  const { name, kind } = line;
  const word = kind === "bus" ? "bus" : "train";
  return bullet(line, { type: "button", "data-line": name, "aria-pressed": String(view.line === name), "aria-label": `${name} ${kind === "ferry" ? "" : word}: show only this line` });
};

// Where a point is, for reading: what it was found as, or the stop it is by.
const wording = (point, found) => {
  if (found) return found;
  const [closest] = near(net, point, 20).filter(({ stop }) => net.serving[stop].some(({ line }) => net.lines[line][1] !== "bus"));
  const [stop] = closest ? [closest] : near(net, point, 20);
  return stop ? `By ${net.names[stop.stop]}` : `${point.lat.toFixed(4)}, ${point.lon.toFixed(4)}`;
};

const drawReach = () => {
  const shapes = [{ transfers: 1 }, { transfers: 0 }]
    .filter(({ transfers }) => transfers <= view.transfers)
    .map(({ transfers }) => {
      const { coordinates } = area(net, result, { minutes: view.minutes, transfers });
      return feature({ transfers }, "MultiPolygon", coordinates);
    });
  put("reach", shapes);
};

const drawLines = () => {
  const ways = new Map();
  const add = (transfers, line, from, to) => {
    const id = `${transfers},${line}`;
    if (!ways.has(id)) ways.set(id, []);
    ways.get(id).push(course(net, line, from, to));
  };
  const chosen = (line) => !view.line || net.lines[line][0] === view.line;

  for (const line of result.rides.keys()) {
    if (chosen(line)) for (const [from, to] of lineRides(net, result, line, view.minutes).ways) add(0, line, from, to);
  }
  if (view.transfers > 0 && !view.line) {
    for (const { line, from, to } of change(net, result, view.minutes)) if (!ways.has(`0,${line}`)) add(1, line, from, to);
  }

  put("lines", [...ways].map(([id, courses]) => {
    const [transfers, line] = id.split(",").map(Number);
    const [, kind, color] = net.lines[line];
    return feature({ transfers, kind, color: `#${color}`, side: SIDES[color] ?? 0 }, "MultiLineString", courses);
  }));
};

const drawStops = () => {
  const times = view.line
    ? new Map([...result.rides.keys()].filter((line) => net.lines[line][0] === view.line).flatMap((line) => lineRides(net, result, line, view.minutes).stops).map(({ stop, time }) => [stop, time]))
    : null;
  const features = [];
  for (let stop = 0; stop < net.count; stop++) {
    const rail = net.serving[stop].some(({ line }) => net.lines[line][1] !== "bus");
    if (!rail && !times) continue;
    const once = result.direct.time[stop];
    const time = times ? times.get(stop) ?? Infinity : view.transfers > 0 ? Math.min(once, result.changed.time[stop]) : once;
    if (time <= view.minutes) features.push(feature({ name: net.names[stop], time, said: minutes(time) }, "Point", [net.lon[stop], net.lat[stop]]));
  }
  put("stops", features);
};

const tripTo = (point, transfers = view.transfers) => trip(net, result, point, { transfers });

const drawRooms = () => {
  const rooms = [...places].map(([slug, { row, name }]) => ({ slug, row, name, point: spot(slug), way: tripTo(spot(slug)), on: shows.get(slug) ?? [] }));
  rooms.sort((one, other) => (one.way?.minutes ?? Infinity) - (other.way?.minutes ?? Infinity) || one.name.localeCompare(other.name));

  put("rooms", rooms.map(({ slug, name, point, way, on }) => {
    const within = way !== null && way.minutes <= view.minutes;
    const label = on.length > 0 ? `${name}\n${on[0].doors}` : name;
    return feature({ slug, within, label, on: on.length > 0, chosen: view.room === slug }, "Point", [point.lon, point.lat]);
  }));

  for (const { slug, row, way, on } of rooms) {
    const within = way !== null && way.minutes <= view.minutes;
    row.toggleAttribute("data-far", !within);
    row.toggleAttribute("data-on", on.length > 0);
    row.querySelector(".room-name").setAttribute("aria-pressed", String(view.room === slug));
    row.querySelector(".room-time").textContent = way ? minutes(way.minutes) : "—";
    const rides = way?.legs.filter(({ kind }) => kind === "ride") ?? [];
    row.querySelector(".room-way").replaceChildren(...(rides.length > 0 ? rides.map(({ line }) => bullet(lineOf(line))) : [way ? "on foot" : "two transfers or more"]));
    row.querySelector(".room-on").textContent = on.length === 0 ? "Its nights" : `${on[0].doors} ${on[0].title}${on.length > 1 ? ` and ${on.length - 1} more` : ""}`;
  }
  byId("rooms").append(...rooms.map(({ row }) => row));
  return rooms;
};

const leg = (part) => {
  if (part.kind === "walk") {
    const where = typeof part.to === "number" ? net.names[part.to] : said.to ?? "there";
    return h("li", { class: "leg" }, h("span", { class: "leg-by" }, "Walk"), h("span", { class: "leg-what" }, `to ${where}`), h("span", { class: "leg-time" }, minutes(part.minutes)));
  }
  return h(
    "li", { class: "leg" },
    h("span", { class: "leg-by" }, bullet(lineOf(part.line))),
    h("span", { class: "leg-what" }, `toward ${part.toward}, ${plural(part.stops, "stop")}, to ${net.names[part.to]}`),
    h("span", { class: "leg-time" }, minutes(part.minutes), h("small", {}, `+ ${minutes(part.wait)} wait`)),
  );
};

const drawTrip = () => {
  const to = target();
  const slot = byId("trip");
  slot.hidden = !to;
  byId("clear").hidden = !to;
  if (!to) return put("trip", []);

  const way = tripTo(to);
  if (!way) {
    put("trip", []);
    const more = view.transfers === 0 && tripTo(to, 1);
    return slot.replaceChildren(h("p", {}, more ? `No single ride goes there. With one transfer it is ${minutes(more.minutes)}.` : "It takes two transfers or more from here at that hour."));
  }

  const end = (place) => (typeof place === "number" ? [net.lon[place], net.lat[place]] : [place.lon, place.lat]);
  put("trip", way.legs.map((part) => {
    if (part.kind === "walk") return feature({ kind: "walk" }, "LineString", [end(part.from), end(part.to)]);
    const hops = part.path.slice(1).map((stop, at) => course(net, part.line, part.path[at], stop));
    const [, kind, color] = net.lines[part.line];
    return feature({ kind: "ride", color: kind === "bus" ? "#1d59b3" : `#${color}` }, "MultiLineString", hops);
  }));
  const how = way.legs.length === 1 ? "on foot" : way.transfers === 0 ? "no transfer" : "one transfer";
  slot.replaceChildren(
    h("h2", {}, "THE TRIP"),
    h("p", { class: "trip-sum" }, h("strong", {}, minutes(way.minutes)), ` to ${said.to}, ${how}`),
    h("ol", { class: "legs" }, way.legs.filter((part) => part.kind === "ride" || part.minutes >= 0.5).map(leg)),
  );
};

const quiet = (running) => (running ? null : h("span", { class: "resting" }, "not at this hour"));

const lineDetail = () => {
  if (!view.line) return null;
  const stops = [...result.rides.keys()].filter((line) => net.lines[line][0] === view.line).flatMap((line) => lineRides(net, result, line, view.minutes).stops);
  const items = stops.map(({ stop, time }) => h("li", {}, h("span", {}, net.names[stop]), h("span", { class: "leg-time" }, minutes(time))));
  return h("div", { class: "line-stops" },
    h("p", {}, `The ${view.line} takes you to ${plural(stops.length, "stop")} within ${view.minutes} min, no transfer.`),
    h("ol", {}, items));
};

let everyBus = false;
const drawNear = () => {
  const { trains, buses } = nearest(net, view.from, period);
  byId("trains").replaceChildren(
    trains.length === 0 ? h("p", {}, "No train within an hour's walk.") : h("ul", { class: "stations" }, trains.map(({ name, walk, lines }) =>
      h("li", {},
        h("span", { class: "station-lines" }, lines.map((line) => chooser(line))),
        h("span", { class: "station-name" }, name, lines.every(({ running }) => running) ? null : h("span", { class: "resting" }, `${lines.filter(({ running }) => !running).map((line) => line.name).join(" ")} not at this hour`)),
        h("span", { class: "leg-time" }, minutes(walk))))),
  );

  const routes = new Map();
  for (const bus of buses) {
    if (!routes.has(bus.line.name)) routes.set(bus.line.name, []);
    routes.get(bus.line.name).push(bus);
  }
  const listed = [...routes.values()].slice(0, everyBus ? Infinity : LISTED);
  const more = routes.size - listed.length;
  byId("buses").replaceChildren(
    routes.size === 0 ? h("p", {}, "No local bus within a walk.") : h("ul", { class: "stations" }, listed.map(([first, ...rest]) =>
      h("li", {},
        h("span", { class: "station-lines" }, chooser(first.line)),
        h("span", { class: "station-name" }, [first, ...rest].map(({ toward, stop, running }) =>
          h("span", { class: "bound" }, toward.length > 0 ? `to ${toward[0]}` : net.names[stop], h("small", {}, toward.length > 0 ? ` from ${net.names[stop]}` : ""), quiet(running)))),
        h("span", { class: "leg-time" }, minutes(first.walk))))),
    more > 0 ? h("button", { type: "button", class: "chip", id: "more-buses" }, `${more} MORE`) : "",
  );
  const detail = lineDetail();
  if (detail) byId("trains").prepend(detail);
};

const tell = (rooms) => {
  const within = rooms.filter(({ way }) => way && way.minutes <= view.minutes);
  const once = within.filter(({ way, point }) => (tripTo(point, 0)?.minutes ?? Infinity) <= view.minutes || way.transfers === 0);
  if (within.length === 0) {
    byId("told").textContent = `No room within ${view.minutes} minutes ${view.transfers === 0 ? "with no transfer" : "with one transfer or none"}.`;
    return;
  }
  const on = within.filter(({ on }) => on.length > 0).length;
  const first = `${plural(once.length, "room")} within ${view.minutes} minutes with no transfer`;
  const second = view.transfers === 0 ? "" : within.length === once.length ? ", and one transfer adds none" : `, ${within.length} with one`;
  const tonight = shows.size > 0 ? ` ${on === 0 ? "None" : on} of them ${on === 1 ? "has" : "have"} a show tonight.` : "";
  byId("told").textContent = `${first}${second}.${tonight}`;
};

const controls = () => {
  for (const button of all("button[data-transfers]")) button.setAttribute("aria-pressed", String(Number(button.dataset.transfers) === view.transfers));
  byId("minutes").value = view.minutes;
  byId("minutes-said").textContent = `${view.minutes} min`;
  byId("when").value = view.when ?? "";
  byId("map").toggleAttribute("data-one", view.transfers > 0);
  if (document.activeElement !== byId("from")) byId("from").value = said.from;
  if (document.activeElement !== byId("to")) byId("to").value = target() ? said.to : "";
  for (const form of all("form[data-place]")) form.toggleAttribute("data-picking", form.dataset.place === picking);
};

const render = () => {
  if (!net) return;
  const to = target();
  said.from = wording(view.from, said.from ?? (read("", "").from.lat === view.from.lat && read("", "").from.lon === view.from.lon ? "Union Square" : null));
  said.to = view.room ? places.get(view.room).name : to && wording(to, said.to);
  if (map) pins.from.setLngLat([view.from.lon, view.from.lat]).addTo(map);
  if (map && to) pins.to.setLngLat([to.lon, to.lat]).addTo(map);
  else pins.to.remove();
  controls();
  drawReach();
  drawLines();
  drawStops();
  drawNear();
  drawTrip();
  tell(drawRooms());
};

let waiting = 0;
const later = () => {
  cancelAnimationFrame(waiting);
  waiting = requestAnimationFrame(render);
};

const settle = () => {
  if (!net) return;
  if (view.room && !net.rooms[view.room]) view = { ...view, room: null };
  period = view.when ?? periodAt(new Date());
  result = reach(net, view.from, period);
};

// `found` names a place that was looked up; a place that moved loses its name.
const go = (changes, found = {}, { replace = false } = {}) => {
  view = { ...view, ...changes };
  Object.assign(said, found);
  history[replace ? "replaceState" : "pushState"](null, "", `${location.pathname}${address(view)}`);
  if ("from" in changes || "when" in changes) settle();
  later();
};

const visit = (slug) => {
  go({ room: slug, to: null }, { to: null });
  look();
};

const within = ({ lat, lon }) => lon > CITY[0][0] && lon < CITY[1][0] && lat > CITY[0][1] && lat < CITY[1][1];
// Puts the start in the middle of the map, or the whole of the trip in it.
const look = () => {
  const to = target();
  if (!to) return map?.jumpTo({ center: [view.from.lon, view.from.lat] });
  const [west, east] = [view.from.lon, to.lon].sort((one, other) => one - other);
  const [south, north] = [view.from.lat, to.lat].sort((one, other) => one - other);
  map?.fitBounds([[west, south], [east, north]], { padding: 70, maxZoom: 14, animate: false });
};
const choose = (field, point, name) => {
  go(field === "from" ? { from: point } : { to: point, room: null }, { [field]: name });
  if (name) look();
};

if (map) {
  map.on("click", (event) => {
    const [room] = map.getLayer("rooms") ? map.queryRenderedFeatures(event.point, { layers: ["rooms"] }) : [];
    if (room) return go({ room: room.properties.slug, to: null }, { to: null });
    const { lat, lng } = event.lngLat;
    const field = picking;
    picking = "from";
    choose(field, { lat, lon: lng }, null);
  });

  // Under the pointer: how long it takes to get there.
  const hint = h("div", { class: "hint", hidden: "" });
  byId("chart").append(hint);
  map.on("mousemove", (event) => {
    if (!result) return;
    const point = { lat: event.lngLat.lat, lon: event.lngLat.lng };
    const way = landAt(net, point) === 0 ? null : tripTo(point);
    hint.hidden = !way;
    map.getCanvas().style.cursor = "crosshair";
    if (!way) return;
    const rides = way.legs.filter(({ kind }) => kind === "ride");
    hint.replaceChildren(h("strong", {}, minutes(way.minutes)), ...(rides.length > 0 ? rides.map(({ line }) => bullet(lineOf(line))) : ["on foot"]));
    hint.style.transform = `translate(${event.point.x + 14}px, ${event.point.y + 14}px)`;
  });
  map.on("mouseout", () => (hint.hidden = true));
}

let known = null;
const everywhere = () => {
  const rooms = [...places].map(([slug, { name }]) => ({ name, point: spot(slug), note: "room", slug }));
  const stations = [];
  for (let stop = 0; stop < net.count; stop++) {
    const lines = [...new Set(net.serving[stop].map(({ line }) => line))].filter((line) => net.lines[line][1] !== "bus");
    if (lines.length > 0) stations.push({ name: net.names[stop], point: { lat: net.lat[stop], lon: net.lon[stop] }, lines });
  }
  return [...rooms, ...stations];
};
const matches = (text) => ranked((known ??= everywhere()), text).slice(0, 7);

const proper = (text) => text.toLowerCase().replace(/(^|[\s-])(\p{L})/gu, (_all, before, letter) => before + letter.toUpperCase());
const lookUp = async (text) => {
  const response = await fetch(`${GEOCODER}?${new URLSearchParams({ text, size: 5 })}`);
  const { features } = await response.json();
  return features
    .map(({ geometry: { coordinates: [lon, lat] }, properties: { name, borough } }) => ({ name: proper(name), note: borough, point: { lat, lon } }))
    .filter(({ point }) => within(point));
};

for (const form of all("form[data-place]")) {
  const field = form.dataset.place;
  const [input, list] = [byId(field), byId(`${field}-found`)];
  let offered = [];
  const close = () => {
    list.hidden = true;
    list.replaceChildren();
  };
  const take = ({ name, point, slug }) => {
    close();
    input.blur();
    picking = "from";
    if (slug && field === "to") return visit(slug);
    choose(field, point, name);
  };
  const offer = (found, last) => {
    offered = found;
    list.hidden = false;
    list.replaceChildren(
      ...found.map((place) => {
        const button = h("button", { type: "button" }, h("span", {}, place.name), place.lines ? h("span", { class: "station-lines" }, place.lines.map((line) => bullet(lineOf(line)))) : h("small", {}, place.note ?? ""));
        button.addEventListener("click", () => take(place));
        return h("li", {}, button);
      }),
      last,
    );
  };
  const ask = async () => {
    const text = input.value.trim();
    if (!text) return;
    offer([], h("li", { class: "found-note" }, "Asking the city's geocoder."));
    try {
      const found = await lookUp(text);
      offer(found, found.length === 0 ? h("li", { class: "found-note" }, "No such address in the city.") : "");
    } catch {
      offer([], h("li", { class: "found-note" }, "The geocoder could not be reached."));
    }
  };

  input.addEventListener("focus", () => {
    picking = field;
    input.select();
    if (net) controls();
  });
  input.addEventListener("input", () => {
    if (!net || !input.value.trim()) return close();
    const button = h("button", { type: "button" }, h("span", {}, `Look up “${input.value.trim()}” as an address`));
    button.addEventListener("click", ask);
    offer(matches(input.value), h("li", {}, button));
  });
  form.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    close();
    input.blur();
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (offered.length > 0 && !list.hidden) take(offered[0]);
    else ask();
  });
  form.addEventListener("focusout", (event) => {
    if (form.contains(event.relatedTarget)) return;
    close();
    if (net) controls();
  });
}

document.addEventListener("click", (event) => {
  if (!net) return;
  const button = event.target.closest("button");
  if (!button) return;
  if (button.dataset.transfers) return go({ transfers: Number(button.dataset.transfers) });
  if (button.dataset.line) return go({ line: view.line === button.dataset.line ? null : button.dataset.line });
  if (button.id === "clear") return go({ to: null, room: null }, { to: null });
  if (button.id === "more-buses") {
    everyBus = true;
    return later();
  }
  if (button.id === "locate") {
    return navigator.geolocation.getCurrentPosition(
      ({ coords: { latitude: lat, longitude: lon } }) => {
        if (within({ lat, lon })) return choose("from", { lat, lon }, "My location");
        byId("told").textContent = "You are outside the five boroughs.";
      },
      () => (byId("told").textContent = "The browser did not say where you are."),
      { maximumAge: 60000, timeout: 10000 },
    );
  }
  if (button.classList.contains("room-name")) {
    const slug = button.closest("[data-room]").dataset.room;
    if (view.room === slug) go({ room: null }, { to: null });
    else visit(slug);
  }
});

byId("minutes").addEventListener("input", ({ target: { value } }) => go({ minutes: Number(value) }, {}, { replace: true }));
byId("when").append(...periods.map((name, at) => h("option", { value: at }, name)));
byId("when").addEventListener("change", ({ target: { value } }) => go({ when: value === "" ? null : Number(value) }));

addEventListener("popstate", () => {
  view = read(location.search, location.hash);
  Object.assign(said, { from: null, to: null });
  settle();
  later();
});

const repaint = () => map?.setStyle(style(dark() ? "dark" : "light", drawn));
new MutationObserver(repaint).observe(document.documentElement, { attributeFilter: ["data-theme"] });
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", repaint);
map?.on("load", () => SOURCES.forEach((id) => drawn[id] && map.getSource(id).setData(drawn[id])));

const today = () => {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  const { year, month, day } = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${year}-${month}-${day}`;
};

const bring = async (address) => {
  const response = await fetch(address);
  if (!response.ok) throw new Error(`${address}: ${response.status}`);
  return response.json();
};

bring(new URL("transit.json", import.meta.url)).then(
  (doc) => {
    net = open(doc);
    const [first, last] = doc.dates.map((date) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" }));
    byId("dates").textContent = `, for ${first} to ${last}`;
    settle();
    render();
    if (target()) look();
  },
  () => (byId("told").textContent = "The schedules could not be read. The calendar still works."),
);

// The nights the calendar would list for today: its opening scope, less what is over.
bring("shows.json").then(
  (data) => {
    const now = Date.now();
    const on = data.shows.filter((show) => show.date === today() && data.scopes.jazz.includes(show.verdict) && !(Date.parse(show.ends) < now));
    shows = Map.groupBy(on, (show) => show.venue);
    render();
  },
  () => {},
);
