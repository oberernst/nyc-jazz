// How far the subway and the local buses take you from a point, with no transfer and with
// one. It reads the document NycJazz.Transit.Network writes and touches no page, so
// test/js/reach.test.mjs can ask it anything.
//
// Nothing here follows a timetable. A ride costs the walk to the stop, half the usual gap
// between trains at that time of day, and the time on board; the first wait is held to ten
// minutes, since nobody sets out for an hourly bus without looking.

const DEGREE = 111320;
const SHRINK = Math.cos((40.73 * Math.PI) / 180);
// A block walked is a quarter longer than the crow flies it.
export const METRES_A_MINUTE = 80 / 1.25;
export const WALK = 15;
const NEXT_STATION = 60;
const NEXT_PLATFORM = 5;
const CHANGE = 1;
const CHANGE_WALK = 4;
const FIRST_WAIT = 10;
const HOURS = [6, 4, 6, 4, 4];
const BUCKET = 400;
const FAR = -2.5;

const project = (lat, lon) => [lon * DEGREE * SHRINK, lat * DEGREE];
const key = (x, y) => `${Math.floor(x / BUCKET)},${Math.floor(y / BUCKET)}`;

const unroll = ({ runs, columns, rows }) => {
  const cells = new Uint8Array(columns * rows);
  let at = 0;
  for (const [id, count] of runs) {
    cells.fill(id, at, at + count);
    at += count;
  }
  return cells;
};

export const open = (doc) => {
  const count = doc.names.length;
  const lat = doc.lat.map((units) => units / 1e5);
  const lon = doc.lon.map((units) => units / 1e5);
  const x = new Float64Array(count);
  const y = new Float64Array(count);
  const buckets = new Map();
  const land = { ...doc.land, cells: unroll(doc.land) };
  const net = { ...doc, count, lat, lon, x, y, buckets, land };

  net.on = new Uint8Array(count);
  for (let stop = 0; stop < count; stop++) {
    [x[stop], y[stop]] = project(lat[stop], lon[stop]);
    net.on[stop] = landAt(net, { lat: lat[stop], lon: lon[stop] });
    const bucket = key(x[stop], y[stop]);
    if (!buckets.has(bucket)) buckets.set(bucket, []);
    buckets.get(bucket).push(stop);
  }

  // A line one way: every pattern it runs in, since they share the wait where they share the stops.
  const services = new Map();
  for (const [line, direction, sign, stops, run, trips, pace] of doc.patterns) {
    const id = line * 2 + direction;
    if (!services.has(id)) services.set(id, { id, line, direction, patterns: [] });
    const places = new Map();
    stops.forEach((stop, place) => places.has(stop) || places.set(stop, place));
    services.get(id).patterns.push({ line, sign, stops, run, trips, pace, places });
  }

  net.ways = new Map(doc.ways.map(([from, to, way]) => [`${from},${to}`, way]));
  net.returning = new Set();
  for (const { line, direction, patterns } of services.values()) {
    if (direction === 0) continue;
    for (const { stops } of patterns) {
      for (let at = 1; at < stops.length; at++) net.returning.add(`${line},${stops[at - 1]},${stops[at]}`);
    }
  }

  net.serving = Array.from({ length: count }, () => []);
  for (const service of services.values()) {
    for (const stop of new Set(service.patterns.flatMap(({ stops }) => stops))) net.serving[stop].push(service);
  }

  net.passages = new Map();
  for (const [from, to, tenths] of doc.walks) {
    if (!net.passages.has(from)) net.passages.set(from, []);
    net.passages.get(from).push({ stop: to, walk: tenths / 10 });
  }

  return net;
};

export const landAt = ({ land }, { lat, lon }) => {
  const column = Math.floor((lon - land.west) / land.across);
  const row = Math.floor((lat - land.south) / land.up);
  const within = column >= 0 && row >= 0 && column < land.columns && row < land.rows;
  return within ? land.cells[row * land.columns + column] : 0;
};

// The stops within a walk of a point on the same piece of land, the nearest first. A point
// on the water is on whichever shore it is asked about.
export const near = (net, point, minutes) => {
  const [x, y] = project(point.lat, point.lon);
  const on = landAt(net, point);
  const span = Math.ceil((minutes * METRES_A_MINUTE) / BUCKET);
  const found = [];

  for (let across = -span; across <= span; across++) {
    for (let up = -span; up <= span; up++) {
      for (const stop of net.buckets.get(key(x + across * BUCKET, y + up * BUCKET)) ?? []) {
        const walk = Math.hypot(net.x[stop] - x, net.y[stop] - y) / METRES_A_MINUTE;
        if (walk <= minutes && (on === 0 || net.on[stop] === on)) found.push({ stop, walk });
      }
    }
  }

  return found.sort((one, other) => one.walk - other.walk || one.stop - other.stop);
};

const frequency = ({ trips }, period) => trips[period] / (HOURS[period % 5] * 60);
const runs = (service, period) => service.patterns.some(({ trips }) => trips[period] > 0);

const wait = (often, first) => {
  const half = 0.5 / often;
  return first && half <= 30 ? Math.min(half, FIRST_WAIT) : half;
};

const blank = (count) => ({ time: new Float64Array(count).fill(Infinity), back: new Array(count) });

// Every ride from these stops, each `{stop, time}` with the minute you stand at it.
const board = (net, boards, period, first, each) => {
  const often = new Float64Array(net.count);
  const spent = new Float64Array(net.count);
  const by = new Array(net.count);

  for (const { stop: from, time } of boards) {
    for (const service of net.serving[from]) {
      const touched = [];
      for (const pattern of service.patterns) {
        const start = pattern.places.get(from);
        const share = frequency(pattern, period);
        if (start === undefined || share === 0) continue;

        for (let place = start + 1; place < pattern.stops.length; place++) {
          const stop = pattern.stops[place];
          if (stop === from) continue;
          if (often[stop] === 0) touched.push(stop);
          if (often[stop] === 0 || share > by[stop].share) by[stop] = { pattern, start, place, share };
          often[stop] += share;
          spent[stop] += (share * (pattern.run[place] - pattern.run[start]) * pattern.pace[period]) / 1000;
        }
      }

      for (const stop of touched) {
        const waited = wait(often[stop], first);
        const ridden = spent[stop] / often[stop];
        const { pattern, start, place } = by[stop];
        each(service, stop, { time: time + waited + ridden, from, waited, ridden, pattern, start, place });
        often[stop] = 0;
        spent[stop] = 0;
      }
    }
  }
};

const better = (round, stop, ride) => {
  if (ride.time >= round.time[stop]) return;
  round.time[stop] = ride.time;
  round.back[stop] = ride;
};

// The minute you reach each stop: `direct` on one ride, `changed` on two. `rides` is the
// first ride line by line, a line's own best to each of its stops.
export const reach = (net, from, period) => {
  const access = near(net, from, WALK);
  const direct = blank(net.count);
  const rides = new Map();
  const walks = new Map(access.map(({ stop, walk }) => [stop, walk]));

  board(net, access.map(({ stop, walk }) => ({ stop, time: walk })), period, true, (service, stop, ride) => {
    if (walks.get(stop) <= ride.time) return;
    better(direct, stop, ride);
    if (!rides.has(service.line)) rides.set(service.line, new Map());
    const line = rides.get(service.line);
    if (!line.has(stop) || ride.time < line.get(stop).time) line.set(stop, ride);
  });

  const standing = blank(net.count);
  for (let stop = 0; stop < net.count; stop++) {
    const time = direct.time[stop] + CHANGE;
    if (time === Infinity) continue;
    const beside = near(net, { lat: net.lat[stop], lon: net.lon[stop] }, CHANGE_WALK);
    for (const { stop: next, walk } of [...beside, ...(net.passages.get(stop) ?? [])]) {
      better(standing, next, { time: time + walk, from: stop, walk: walk + CHANGE });
    }
  }

  const boards = [];
  standing.time.forEach((time, stop) => time < Infinity && boards.push({ stop, time }));
  const changed = blank(net.count);
  board(net, boards, period, false, (_service, stop, ride) => better(changed, stop, ride));

  return { from, period, walks, direct, standing, changed, rides };
};

const describe = (net, line) => {
  const [name, kind, color, text] = net.lines[line];
  return { line, name, kind, color, text };
};

// The lines near a point. A line is listed once, at the stop of its own that is nearest;
// where no station is within a walk, the nearest one is still given.
export const nearest = (net, from, period) => {
  const seen = new Set();
  const stations = new Map();
  const buses = [];

  const visit = ({ stop, walk }) => {
    for (const service of net.serving[stop]) {
      const { line } = service;
      const [, kind] = net.lines[line];
      const running = runs(service, period);
      const toward = service.patterns
        .filter(({ trips, places, stops }) => trips[period] > 0 && places.get(stop) < stops.length - 1)
        .sort((one, other) => other.trips[period] - one.trips[period])
        .map(({ sign }) => sign);

      if (kind === "bus") {
        const id = `${line},${service.direction}`;
        if (walk > WALK || seen.has(id) || (running && toward.length === 0)) continue;
        seen.add(id);
        buses.push({ line: describe(net, line), stop, walk, running, toward: [...new Set(toward)] });
        continue;
      }

      const place = stations.get(stop);
      if (!place && seen.has(line)) continue;
      if (!place) stations.set(stop, { stop, name: net.names[stop], walk, lines: [] });
      const { lines } = stations.get(stop);
      const listed = lines.find((other) => other.line === line);
      if (listed) {
        listed.running ||= running;
        listed.toward = [...new Set([...listed.toward, ...toward])];
      } else if (!seen.has(line)) {
        lines.push({ ...describe(net, line), running, toward: [...new Set(toward)] });
      }
      seen.add(line);
    }
  };

  near(net, from, WALK).forEach(visit);
  const listed = () => [...stations.values()].filter(({ lines }) => lines.length > 0);

  if (listed().length === 0) {
    const [closest] = near(net, from, NEXT_STATION).filter(({ stop }) =>
      net.serving[stop].some(({ line }) => net.lines[line][1] !== "bus"),
    );
    if (closest) visit(closest);
  }

  return { trains: joined(net, listed()), buses: awake(buses) };
};

// The buses that run at the hour, then each of the others once.
const awake = (buses) => {
  const going = buses.filter(({ running }) => running);
  const told = new Set(going.map(({ line }) => line.line));
  const resting = buses.filter(({ line, running }) => !running && !told.has(line.line) && told.add(line.line));
  return [...going, ...resting];
};

// Platforms of one name a passage apart are one station to whoever is walking to it.
const joined = (net, stations) => {
  const kept = [];
  for (const station of stations) {
    const beside = (net.passages.get(station.stop) ?? []).filter(({ walk }) => walk <= NEXT_PLATFORM).map(({ stop }) => stop);
    const same = kept.find(({ name, stop }) => name === station.name && beside.includes(stop));
    if (same) same.lines.push(...station.lines);
    else kept.push(station);
  }
  return kept;
};

const hops = ({ pattern, start, place }) => {
  const pairs = [];
  for (let at = start; at < place; at++) pairs.push([pattern.stops[at], pattern.stops[at + 1]]);
  return pairs;
};

// One line's stops within the minutes, soonest first, and the hops it makes to them.
export const lineRides = (net, { rides }, line, minutes) => {
  const reached = [...(rides.get(line) ?? [])].filter(([, { time }]) => time <= minutes);
  const ways = new Map();
  for (const [, ride] of reached) for (const pair of hops(ride)) ways.set(pair.join(), pair);

  return {
    stops: reached.map(([stop, { time }]) => ({ stop, time })).sort((one, other) => one.time - other.time),
    ways: [...ways.values()],
  };
};

// The way a line takes between two stops, always in the direction of its outward trains, so
// that lines set side by side stay on their own sides both ways.
export const course = (net, line, from, to) => {
  const way = net.ways.get(`${from},${to}`);
  const points = way ? decode(way) : [from, to].map((stop) => [net.lon[stop], net.lat[stop]]);
  return net.returning.has(`${line},${from},${to}`) ? points.reverse() : points;
};

// The hops a second ride adds: those that get somewhere sooner than no transfer does.
export const change = (net, { direct, changed }, minutes) => {
  const ways = new Map();
  changed.time.forEach((time, stop) => {
    if (time > minutes || time >= direct.time[stop]) return;
    const ride = changed.back[stop];
    const { line } = ride.pattern;
    for (const [from, to] of hops(ride)) ways.set(`${line},${from},${to}`, { line, from, to });
  });
  return [...ways.values()];
};

const ridden = (net, stop, { from, waited, ridden: minutes, pattern, start, place }) => ({
  kind: "ride",
  line: pattern.line,
  toward: pattern.sign,
  from,
  to: stop,
  wait: waited,
  minutes,
  stops: place - start,
  path: pattern.stops.slice(start, place + 1),
});

// The quickest way to a point, or null when there is none inside two rides (or one).
export const trip = (net, result, to, { transfers }) => {
  const [x, y] = project(result.from.lat, result.from.lon);
  const [u, v] = project(to.lat, to.lon);
  const [here, there] = [landAt(net, result.from), landAt(net, to)];
  const straight = Math.hypot(x - u, y - v) / METRES_A_MINUTE;
  let best = null;
  if (straight <= NEXT_STATION && (here === there || here === 0 || there === 0)) best = { minutes: straight, transfers: 0 };

  const rounds = transfers > 0 ? [result.direct, result.changed] : [result.direct];
  rounds.forEach((round, changes) => {
    for (const { stop, walk } of near(net, to, WALK)) {
      const minutes = round.time[stop] + walk;
      if (minutes < (best?.minutes ?? Infinity)) best = { minutes, transfers: changes, stop, walk };
    }
  });

  if (!best) return null;
  if (best.stop === undefined) return { ...best, legs: [{ kind: "walk", minutes: straight, from: result.from, to }] };

  const legs = [{ kind: "walk", minutes: best.walk, from: best.stop, to }];
  let stop = best.stop;
  if (best.transfers === 1) {
    const second = result.changed.back[stop];
    const between = result.standing.back[second.from];
    legs.unshift({ kind: "walk", minutes: between.walk, from: between.from, to: second.from }, ridden(net, stop, second));
    stop = between.from;
  }
  const first = result.direct.back[stop];
  legs.unshift({ kind: "walk", minutes: result.walks.get(first.from), from: result.from, to: first.from }, ridden(net, stop, first));
  return { minutes: best.minutes, transfers: best.transfers, legs };
};

// For each cell of the land, the minutes you would have in hand on getting there. Below
// nothing is out of reach, and the shore between is where the area ends.
const inHand = (net, result, { minutes, transfers }) => {
  const { west, south, across, up, columns, rows, cells } = net.land;
  const left = new Float32Array(columns * rows).fill(FAR);
  const wide = across * DEGREE * SHRINK;
  const high = up * DEGREE;

  const spread = (lat, lon, on, spare) => {
    const hand = Math.min(spare, WALK);
    if (hand <= 0) return;
    const [column, row] = [(lon - west) / across - 0.5, (lat - south) / up - 0.5];
    const far = (hand - FAR) * METRES_A_MINUTE;
    const [side, tall] = [far / wide, far / high];

    for (let r = Math.max(0, Math.ceil(row - tall)); r <= Math.min(rows - 1, row + tall); r++) {
      for (let c = Math.max(0, Math.ceil(column - side)); c <= Math.min(columns - 1, column + side); c++) {
        const cell = r * columns + c;
        if (on !== 0 && cells[cell] !== on) continue;
        const spare = hand - Math.hypot((c - column) * wide, (r - row) * high) / METRES_A_MINUTE;
        if (spare > left[cell]) left[cell] = spare;
      }
    }
  };

  spread(result.from.lat, result.from.lon, landAt(net, result.from), minutes);
  for (let stop = 0; stop < net.count; stop++) {
    const time = transfers > 0 ? Math.min(result.direct.time[stop], result.changed.time[stop]) : result.direct.time[stop];
    if (time < minutes) spread(net.lat[stop], net.lon[stop], net.on[stop], minutes - time);
  }
  return left;
};

// The sides a line through a square of four cells crosses, inside on its left, by which
// corners are inside: 1 south-west, 2 south-east, 4 north-east, 8 north-west.
const CROSSED = [
  [], [["S", "W"]], [["E", "S"]], [["E", "W"]], [["N", "E"]], [["N", "E"], ["S", "W"]], [["N", "S"]], [["N", "W"]],
  [["W", "N"]], [["S", "N"]], [["W", "N"], ["E", "S"]], [["E", "N"]], [["W", "E"]], [["S", "E"]], [["W", "S"]], [],
];

const rings = (left, columns, rows) => {
  const value = (column, row) => (column < 0 || row < 0 || column >= columns || row >= rows ? FAR : left[row * columns + column]);
  const next = new Map();
  const spots = new Map();
  const part = (one, other) => one / (one - other);

  for (let row = -1; row < rows; row++) {
    for (let column = -1; column < columns; column++) {
      const [sw, se, ne, nw] = [value(column, row), value(column + 1, row), value(column + 1, row + 1), value(column, row + 1)];
      const inside = (sw > 0) | ((se > 0) << 1) | ((ne > 0) << 2) | ((nw > 0) << 3);
      if (inside === 0 || inside === 15) continue;

      const side = (which) => {
        const [id, spot] = {
          S: () => [`h${column},${row}`, [column + part(sw, se), row]],
          N: () => [`h${column},${row + 1}`, [column + part(nw, ne), row + 1]],
          W: () => [`v${column},${row}`, [column, row + part(sw, nw)]],
          E: () => [`v${column + 1},${row}`, [column + 1, row + part(se, ne)]],
        }[which]();
        spots.set(id, spot);
        return id;
      };
      for (const [from, to] of CROSSED[inside]) next.set(side(from), side(to));
    }
  }

  const closed = [];
  while (next.size > 0) {
    const [start] = next.keys();
    const ring = [];
    for (let at = start; next.has(at); ) {
      ring.push(spots.get(at));
      const following = next.get(at);
      next.delete(at);
      at = following;
    }
    closed.push([...ring, ring[0]]);
  }
  return closed;
};

const turned = (ring) => {
  let sum = 0;
  for (let at = 1; at < ring.length; at++) sum += ring[at - 1][0] * ring[at][1] - ring[at][0] * ring[at - 1][1];
  return sum / 2;
};

const holds = (ring, [x, y]) => {
  let odd = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [[a, b], [c, d]] = [ring[i], ring[j]];
    if (b > y !== d > y && x < ((c - a) * (y - b)) / (d - b) + a) odd = !odd;
  }
  return odd;
};

// Everywhere you can be within the minutes, walking on from each stop with what is left of
// them, as a GeoJSON MultiPolygon.
export const area = (net, result, { minutes, transfers }) => {
  const { west, south, across, up, columns, rows } = net.land;
  const all = rings(inHand(net, result, { minutes, transfers }), columns, rows).map((ring) => ({ ring, size: turned(ring) }));
  const shores = all.filter(({ size }) => size > 0).sort((one, other) => one.size - other.size).map(({ ring }) => [ring]);
  for (const { ring } of all.filter(({ size }) => size < 0)) shores.find(([shore]) => holds(shore, ring[0]))?.push(ring);

  const place = ([column, row]) => [west + (column + 0.5) * across, south + (row + 0.5) * up];
  return { type: "MultiPolygon", coordinates: shores.map((polygon) => polygon.map((ring) => ring.map(place))) };
};

// The points of an encoded polyline, longitude first as GeoJSON has them.
export const decode = (text) => {
  const points = [];
  let [at, lat, lon] = [0, 0, 0];
  const read = () => {
    let [value, shift, byte] = [0, 0, 0];
    do {
      byte = text.charCodeAt(at++) - 63;
      value |= (byte & 31) << shift;
      shift += 5;
    } while (byte >= 32);
    return value & 1 ? ~(value >> 1) : value >> 1;
  };
  while (at < text.length) {
    lat += read();
    lon += read();
    points.push([lon / 1e5, lat / 1e5]);
  }
  return points;
};
