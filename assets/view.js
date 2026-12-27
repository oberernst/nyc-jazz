// What the map's address says, and which part of the week it is in New York.

const ZONE = "America/New_York";
const UNION_SQUARE = { lat: 40.7359, lon: -73.9906 };
const DAYS = ["Weekday", "Saturday", "Sunday"];
const PARTS = ["midnight to 6 AM", "6 to 10 AM", "10 AM to 4 PM", "4 to 8 PM", "8 PM to midnight"];
const STARTS = [0, 6, 10, 16, 20];

export const MINUTES = { least: 10, most: 90, step: 5, usual: 45 };
export const periods = DAYS.flatMap((day) => PARTS.map((part) => `${day}, ${part}`));

export const periodAt = (date) => {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: ZONE, weekday: "short", hour: "numeric", hourCycle: "h23" }).formatToParts(date);
  const { weekday, hour } = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  const day = Math.max(0, ["Sat", "Sun"].indexOf(weekday) + 1);
  return day * 5 + STARTS.findLastIndex((start) => Number(hour) >= start);
};

const point = (text) => {
  const [, lat, lon] = /^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/.exec(text ?? "") ?? [];
  const place = { lat: Number(lat), lon: Number(lon) };
  return place.lat > 40.4 && place.lat < 41 && place.lon > -74.3 && place.lon < -73.6 ? place : null;
};

const whole = (text, least, most) => {
  const value = /^\d+$/.test(text ?? "") ? Number(text) : NaN;
  return value >= least && value <= most ? value : null;
};

export const read = (search, hash) => {
  const params = new URLSearchParams(search);
  const [, room = null] = /^#room-([a-z0-9-]+)$/.exec(hash) ?? [];
  return {
    from: point(params.get("from")) ?? UNION_SQUARE,
    to: room ? null : point(params.get("to")),
    room,
    transfers: whole(params.get("transfers"), 0, 1) ?? 1,
    minutes: whole(params.get("minutes"), MINUTES.least, MINUTES.most) ?? MINUTES.usual,
    when: whole(params.get("when"), 0, periods.length - 1),
    line: params.get("line"),
  };
};

const written = ({ lat, lon }) => `${Number(lat.toFixed(5))},${Number(lon.toFixed(5))}`;

export const address = (view) => {
  const said = [
    ["from", written(view.from), written(UNION_SQUARE)],
    ["to", view.to && written(view.to), null],
    ["transfers", view.transfers, 1],
    ["minutes", view.minutes, MINUTES.usual],
    ["when", view.when, null],
    ["line", view.line && encodeURIComponent(view.line), null],
  ];
  const search = said.filter(([, value, usual]) => value !== null && value !== usual).map(([name, value]) => `${name}=${value}`);
  return `${search.length ? `?${search.join("&")}` : ""}${view.room ? `#room-${view.room}` : ""}`;
};

const words = (text) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean);

// The places every word asked for begins a word of, the closest name first.
export const ranked = (places, text) => {
  const asked = words(text);
  if (asked.length === 0) return [];
  return places
    .map((place) => ({ place, has: words(place.name) }))
    .filter(({ has }) => asked.every((word) => has.some((other) => other.startsWith(word))))
    .map(({ place, has }) => ({ place, whole: asked.filter((word) => has.includes(word)).length, over: has.length }))
    .sort((one, other) => other.whole - one.whole || one.over - other.over)
    .map(({ place }) => place);
};
