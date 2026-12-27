// How the map is drawn: the city underneath (OpenStreetMap, from assets/nyc.pmtiles), quiet
// enough that what is on top of it is read first, and the places for what map.js puts there.

const CITY = `pmtiles://${new URL("nyc.pmtiles", import.meta.url)}`;
const FONT = ["system-ui", "sans-serif"];

const PAINTS = {
  light: {
    water: "#c9d9e0", land: "#f3f2ee", park: "#dde7d1", building: "#e6e3dc", road: "#ffffff", major: "#ffffff", edge: "#dcd8cf",
    label: "#4a4a52", halo: "#f7f6f3", reach: "#0a7f75", casing: "#ffffff", ink: "#17171a", paper: "#ffffff", lit: "#f7b500", bus: "#1250ad",
  },
  dark: {
    water: "#0b1217", land: "#1d1e22", park: "#1d2820", building: "#26282d", road: "#2c2e34", major: "#373a42", edge: "#17181b",
    label: "#b9bbc4", halo: "#17181b", reach: "#3ecabb", casing: "#121214", ink: "#f1f1f4", paper: "#17171a", lit: "#ffc93d", bus: "#7fb2ff",
  },
};

const by = (...stops) => ["interpolate", ["exponential", 1.5], ["zoom"], ...stops];
const none = { type: "FeatureCollection", features: [] };
export const SOURCES = ["reach", "lines", "trip", "stops", "rooms"];

export const style = (theme, data) => {
  const paint = PAINTS[theme];
  const city = (id, type, layer, rest) => ({ id, type, source: "city", "source-layer": layer, ...rest });
  const words = (size) => ({ "text-font": FONT, "text-size": size, "text-max-width": 8 });
  const written = { "text-color": paint.label, "text-halo-color": paint.halo, "text-halo-width": 1.4 };
  const color = ["case", ["==", ["get", "kind"], "bus"], paint.bus, ["get", "color"]];
  const beside = by(10, ["*", ["get", "side"], 2], 15, ["*", ["get", "side"], 6]);
  const round = { "line-cap": "round", "line-join": "round" };

  return {
    version: 8,
    sources: {
      city: { type: "vector", url: CITY },
      ...Object.fromEntries(SOURCES.map((id) => [id, { type: "geojson", data: data[id] ?? none }])),
    },
    layers: [
      { id: "ground", type: "background", paint: { "background-color": paint.water } },
      city("land", "fill", "earth", { paint: { "fill-color": paint.land } }),
      city("parks", "fill", "landuse", {
        filter: ["in", ["get", "kind"], ["literal", ["park", "cemetery", "golf_course", "nature_reserve", "wood", "grass", "garden", "playground", "pitch", "forest"]]],
        paint: { "fill-color": paint.park },
      }),
      { id: "reach-one", type: "fill", source: "reach", filter: ["==", ["get", "transfers"], 1], paint: { "fill-color": paint.reach, "fill-opacity": 0.17 } },
      { id: "reach-none", type: "fill", source: "reach", filter: ["==", ["get", "transfers"], 0], paint: { "fill-color": paint.reach, "fill-opacity": 0.34 } },
      { id: "reach-edge", type: "line", source: "reach", paint: { "line-color": paint.reach, "line-width": ["case", ["==", ["get", "transfers"], 0], 2, 1] } },
      city("water", "fill", "water", { filter: ["==", ["geometry-type"], "Polygon"], paint: { "fill-color": paint.water } }),
      city("buildings", "fill", "buildings", { minzoom: 14, paint: { "fill-color": paint.building, "fill-opacity": 0.6 } }),
      city("streets", "line", "roads", {
        minzoom: 12, filter: ["==", ["get", "kind"], "minor_road"], layout: round,
        paint: { "line-color": paint.road, "line-width": by(12, 0.4, 16, 6), "line-opacity": 0.8 },
      }),
      city("avenues", "line", "roads", {
        filter: ["==", ["get", "kind"], "major_road"], layout: round,
        paint: { "line-color": paint.major, "line-width": by(9, 0.4, 12, 1.2, 16, 9) },
      }),
      city("highways", "line", "roads", {
        filter: ["==", ["get", "kind"], "highway"], layout: round,
        paint: { "line-color": paint.edge, "line-width": by(9, 0.8, 12, 2, 16, 11) },
      }),
      {
        id: "changes", type: "line", source: "lines", filter: ["==", ["get", "transfers"], 1], layout: round,
        paint: { "line-color": color, "line-width": ["case", ["==", ["get", "kind"], "bus"], 0.6, 1.6], "line-opacity": ["case", ["==", ["get", "kind"], "bus"], 0.35, 0.75], "line-offset": beside },
      },
      {
        id: "buses", type: "line", source: "lines", filter: ["all", ["==", ["get", "transfers"], 0], ["==", ["get", "kind"], "bus"]], layout: round,
        paint: { "line-color": color, "line-width": by(10, 1.2, 15, 3.5), "line-opacity": 0.8 },
      },
      {
        id: "trains-casing", type: "line", source: "lines", filter: ["all", ["==", ["get", "transfers"], 0], ["!=", ["get", "kind"], "bus"]], layout: round,
        paint: { "line-color": paint.casing, "line-width": by(10, 4, 15, 9), "line-offset": beside },
      },
      {
        id: "trains", type: "line", source: "lines", filter: ["all", ["==", ["get", "transfers"], 0], ["!=", ["get", "kind"], "bus"]], layout: round,
        paint: { "line-color": color, "line-width": by(10, 2.6, 15, 6), "line-offset": beside },
      },
      { id: "trip-casing", type: "line", source: "trip", filter: ["==", ["get", "kind"], "ride"], layout: round, paint: { "line-color": paint.ink, "line-width": by(10, 8, 15, 14) } },
      { id: "trip-ride", type: "line", source: "trip", filter: ["==", ["get", "kind"], "ride"], layout: round, paint: { "line-color": ["get", "color"], "line-width": by(10, 5, 15, 9) } },
      { id: "trip-walk", type: "line", source: "trip", filter: ["==", ["get", "kind"], "walk"], paint: { "line-color": paint.ink, "line-width": 3, "line-dasharray": [1, 1] } },
      city("street-names", "symbol", "roads", {
        minzoom: 14, filter: ["in", ["get", "kind"], ["literal", ["minor_road", "major_road"]]],
        layout: { ...words(12), "symbol-placement": "line", "text-field": ["get", "name"] }, paint: written,
      }),
      {
        id: "stops", type: "circle", source: "stops", minzoom: 10.5,
        paint: { "circle-color": paint.paper, "circle-stroke-color": paint.ink, "circle-radius": by(10.5, 1.4, 15, 6), "circle-stroke-width": by(10.5, 0.8, 15, 2) },
      },
      city("places", "symbol", "places", {
        filter: ["in", ["get", "kind"], ["literal", ["neighbourhood", "macrohood", "borough", "locality"]]], maxzoom: 14.5,
        layout: { ...words(by(10, 12, 14, 15)), "text-field": ["get", "name"], "text-padding": 12 }, paint: written,
      }),
      {
        id: "stop-names", type: "symbol", source: "stops", minzoom: 12.5,
        layout: { ...words(12), "text-field": ["concat", ["get", "name"], "\n", ["get", "said"]], "text-variable-anchor": ["left", "right", "top", "bottom"], "text-radial-offset": 0.8, "text-justify": "auto", "symbol-sort-key": ["get", "time"] },
        paint: { ...written, "text-color": paint.ink },
      },
      {
        id: "rooms", type: "circle", source: "rooms",
        paint: {
          "circle-color": ["case", ["get", "on"], paint.lit, paint.paper], "circle-stroke-color": paint.ink,
          "circle-radius": ["case", ["get", "chosen"], 10, ["get", "within"], 7, 4.5], "circle-stroke-width": ["case", ["get", "chosen"], 4, 2],
        },
      },
      {
        id: "room-names", type: "symbol", source: "rooms", minzoom: 11.5,
        layout: { ...words(13), "text-field": ["get", "label"], "text-variable-anchor": ["left", "right", "top", "bottom"], "text-radial-offset": 0.9, "text-justify": "auto", "text-optional": true, "symbol-sort-key": ["case", ["get", "chosen"], 0, ["get", "on"], 1, 2] },
        paint: { ...written, "text-color": paint.ink, "text-halo-width": 2 },
      },
    ],
  };
};
