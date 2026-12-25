// The agent's 4 custom tools. Each has a name, a description, an input schema
// and a run() function. Errors say what went wrong AND what to do next, because
// the LLM reads them and uses them to correct itself.

const CONDITIONS = {
  0: "Clear", 1: "Mostly clear", 2: "Partly cloudy", 3: "Cloudy", 45: "Fog", 48: "Freezing fog",
  51: "Light drizzle", 53: "Drizzle", 55: "Heavy drizzle", 56: "Freezing drizzle", 57: "Freezing drizzle",
  61: "Light rain", 63: "Rain", 65: "Heavy rain", 66: "Freezing rain", 67: "Freezing rain",
  71: "Light snow", 73: "Snow", 75: "Heavy snow", 77: "Snow grains",
  80: "Light showers", 81: "Showers", 82: "Violent showers", 85: "Snow showers", 86: "Heavy snow showers",
  95: "Thunderstorm", 96: "Thunderstorm with hail", 99: "Thunderstorm with hail",
};
const condition = (code) => CONDITIONS[code] ?? "Unknown";

async function getJSON(url, params) {
  let res;
  try {
    res = await fetch(`${url}?${new URLSearchParams(params)}`, { signal: AbortSignal.timeout(15000) });
  } catch {
    throw new Error("Could not reach the weather service. Check the internet connection and try again.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Weather service error (${res.status}): ${data.reason ?? "try again in a minute"}.`);
  return data;
}

function checkCoordinates({ latitude, longitude }) {
  const ok = Number.isFinite(latitude) && Number.isFinite(longitude) &&
    Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180;
  if (!ok) throw new Error("Invalid coordinates. Call find_place first and pass its latitude and longitude as numbers.");
}

// ---------- Tool 1 ----------
// Older names the place service does not know.
const RENAMED = {
  bangalore: "Bengaluru", bombay: "Mumbai", calcutta: "Kolkata", madras: "Chennai", mysore: "Mysuru",
  mangalore: "Mangaluru", poona: "Pune", trivandrum: "Thiruvananthapuram", cochin: "Kochi", baroda: "Vadodara",
};
const US_STATES = Object.fromEntries((
  "al:alabama,ak:alaska,az:arizona,ar:arkansas,ca:california,co:colorado,ct:connecticut,de:delaware,fl:florida," +
  "ga:georgia,hi:hawaii,id:idaho,il:illinois,in:indiana,ia:iowa,ks:kansas,ky:kentucky,la:louisiana,me:maine," +
  "md:maryland,ma:massachusetts,mi:michigan,mn:minnesota,ms:mississippi,mo:missouri,mt:montana,ne:nebraska," +
  "nv:nevada,nh:new hampshire,nj:new jersey,nm:new mexico,ny:new york,nc:north carolina,nd:north dakota,oh:ohio," +
  "ok:oklahoma,or:oregon,pa:pennsylvania,ri:rhode island,sc:south carolina,sd:south dakota,tn:tennessee,tx:texas," +
  "ut:utah,vt:vermont,va:virginia,wa:washington,wv:west virginia,wi:wisconsin,wy:wyoming"
).split(",").map((s) => s.split(":")));

async function searchByName(name) {
  const data = await getJSON("https://geocoding-api.open-meteo.com/v1/search", {
    name: RENAMED[name.toLowerCase()] ?? name, count: 50,
  });
  return (data.results ?? []).map((p) => ({
    name: p.name, region: p.admin1 ?? "", country: p.country ?? "", country_code: p.country_code ?? "",
    latitude: p.latitude, longitude: p.longitude, population: p.population ?? null,
  }));
}

// True if every hint word fits the place's region or country, e.g. "tx", "texas", "usa", "uk".
function matchesHints(p, hints) {
  const where = `${p.region} ${p.country}`.toLowerCase().split(/\s+/);
  const code = p.country_code.toLowerCase();
  return hints.every((h) =>
    where.includes(h) || code === ({ usa: "us", uk: "gb" }[h] ?? h) ||
    (code === "us" && US_STATES[h] === p.region.toLowerCase()));
}

async function findPlace({ name }) {
  if (typeof name !== "string" || name.trim().length < 2) {
    throw new Error("'name' must be a place name with at least 2 letters, for example 'Hyderabad'.");
  }
  // The service searches by name only, so split "Paris, Texas" or "Paris Texas"
  // into the name "Paris" and the hint words ["texas"].
  const [first, ...rest] = name.split(",").map((s) => s.trim());
  const words = first.split(/\s+/);
  const hints = rest.join(" ").toLowerCase().split(/\s+/).filter(Boolean);
  let places = await searchByName(words.join(" "));
  while (!places.length && words.length > 1) {
    hints.unshift(words.pop().toLowerCase());
    places = (await searchByName(words.join(" "))).filter((p) => matchesHints(p, hints));
  }
  if (!places.length) {
    throw new Error(`No place called "${name.trim()}" was found. Check the spelling, or try a larger city nearby.`);
  }
  const hits = places.filter((p) => matchesHints(p, hints));
  if (hits.length) places = hits;
  return { matches: places.slice(0, 5) };
}

// ---------- Tool 2 ----------
async function getLiveForecast({ place, latitude, longitude }) {
  checkCoordinates({ latitude, longitude });
  const d = await getJSON("https://api.open-meteo.com/v1/forecast", {
    latitude, longitude, timezone: "auto", forecast_days: 10, forecast_hours: 24,
    current: "temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,is_day",
    hourly: "temperature_2m,weather_code,precipitation_probability,is_day",
    daily: "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,uv_index_max,sunrise,sunset",
  });
  const { current: c, hourly: h, daily: y } = d;
  return {
    place: place || "Selected place", latitude, longitude, timezone: d.timezone,
    units: "°C, km/h, local time",
    current: {
      local_time: c.time, temp: c.temperature_2m, feels_like: c.apparent_temperature,
      condition: condition(c.weather_code), humidity_pct: c.relative_humidity_2m,
      wind_kmh: c.wind_speed_10m, is_day: !!c.is_day,
    },
    next_24_hours: h.time.map((time, i) => ({
      time, temp: h.temperature_2m[i], condition: condition(h.weather_code[i]),
      rain_chance_pct: h.precipitation_probability[i], is_day: !!h.is_day[i],
    })),
    daily: y.time.map((date, i) => ({
      date, condition: condition(y.weather_code[i]), low: y.temperature_2m_min[i], high: y.temperature_2m_max[i],
      rain_chance_pct: y.precipitation_probability_max[i], uv_max: y.uv_index_max[i],
      sunrise: y.sunrise[i], sunset: y.sunset[i],
    })),
  };
}

// ---------- Tool 3 ----------
async function getAirQuality({ latitude, longitude }) {
  checkCoordinates({ latitude, longitude });
  const { current: c } = await getJSON("https://air-quality-api.open-meteo.com/v1/air-quality", {
    latitude, longitude, timezone: "auto", current: "us_aqi,pm2_5,pm10,ozone",
  });
  if (c?.us_aqi == null) throw new Error("No air quality data for this place. Try the nearest large city.");
  const levels = [[50, "Good"], [100, "Moderate"], [150, "Unhealthy for sensitive groups"],
    [200, "Unhealthy"], [300, "Very unhealthy"], [Infinity, "Hazardous"]];
  return {
    local_time: c.time, us_aqi: c.us_aqi, level: levels.find(([max]) => c.us_aqi <= max)[1],
    pm2_5: c.pm2_5, pm10: c.pm10, ozone: c.ozone, units: "μg/m³",
  };
}

// ---------- Tool 4 ----------
// Scores every possible time window with plain arithmetic, which an LLM would only guess at.
async function findBestTime({ latitude, longitude, date, duration_hours, ideal_min_temp, ideal_max_temp, daylight_only = true }) {
  checkCoordinates({ latitude, longitude });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? "")) throw new Error("'date' must look like 2026-01-31.");
  if (!Number.isInteger(duration_hours) || duration_hours < 1 || duration_hours > 12) {
    throw new Error("'duration_hours' must be a whole number from 1 to 12.");
  }
  if (!(Number.isFinite(ideal_min_temp) && Number.isFinite(ideal_max_temp) && ideal_min_temp <= ideal_max_temp)) {
    throw new Error("'ideal_min_temp' and 'ideal_max_temp' must be numbers in °C, with min not above max.");
  }
  const d = await getJSON("https://api.open-meteo.com/v1/forecast", {
    latitude, longitude, timezone: "auto", forecast_days: 10, current: "temperature_2m",
    hourly: "temperature_2m,precipitation_probability,wind_speed_10m,uv_index,is_day",
  });
  const h = d.hourly;
  const now = d.current.time;
  const firstDay = h.time[0].slice(0, 10), lastDay = h.time.at(-1).slice(0, 10);
  if (date < firstDay || date > lastDay) {
    throw new Error(`No forecast for ${date}. Choose a date from ${firstDay} to ${lastDay}.`);
  }
  const hours = h.time.map((time, i) => ({
    time, temp: h.temperature_2m[i], rain: h.precipitation_probability[i] ?? 0,
    wind: h.wind_speed_10m[i], uv: h.uv_index[i] ?? 0, day: !!h.is_day[i],
  })).filter((x) => x.time.startsWith(date) && x.time >= now);

  const avg = (list, key) => list.reduce((sum, x) => sum + x[key], 0) / list.length;
  const penalty = (x) =>
    x.rain * 0.6 +                                                          // rain chance
    Math.max(0, ideal_min_temp - x.temp, x.temp - ideal_max_temp) * 5 +     // too cold or too hot
    Math.max(0, x.wind - 20) * 2 +                                          // strong wind
    Math.max(0, x.uv - 6) * 5;                                              // strong sun
  const windows = [];
  for (let i = 0; i + duration_hours <= hours.length; i++) {
    const w = hours.slice(i, i + duration_hours);
    if (daylight_only && !w.every((x) => x.day)) continue;
    const startHour = Number(w[0].time.slice(11, 13));
    windows.push({
      start: w[0].time.slice(11), end: `${String(startHour + duration_hours).padStart(2, "0")}:00`,
      score: Math.max(0, Math.round(100 - w.reduce((sum, x) => sum + penalty(x), 0) / w.length)),
      avg_temp: +avg(w, "temp").toFixed(1), max_rain_chance_pct: Math.max(...w.map((x) => x.rain)),
      avg_wind_kmh: +avg(w, "wind").toFixed(1), max_uv: Math.max(...w.map((x) => x.uv)),
    });
  }
  if (!windows.length) {
    throw new Error(`No ${duration_hours}-hour window is left on ${date} (local time is ${now}). ` +
      "Try the next day, a shorter duration, or daylight_only: false.");
  }
  windows.sort((a, b) => b.score - a.score);
  return { date, windows_checked: windows.length, score_scale: "0 (bad) to 100 (ideal)", best: windows.slice(0, 3) };
}

// ---------- What the LLM sees ----------
const coordinates = {
  latitude: { type: "number", description: "Latitude from find_place, -90 to 90" },
  longitude: { type: "number", description: "Longitude from find_place, -180 to 180" },
};
const schema = (properties, required) => ({ type: "object", properties, required, additionalProperties: false });

export const TOOLS = [
  {
    name: "find_place",
    description: "Turn a place name into coordinates. Call this first for every place. Returns up to 5 matches; pick the one the user means.",
    input_schema: schema({
      name: { type: "string", description: "Place name, optionally with region or country, e.g. 'Hyderabad' or 'Paris, Texas'" },
    }, ["name"]),
    run: findPlace,
  },
  {
    name: "get_live_forecast",
    description: "Get live conditions, the next 24 hours and a 10-day forecast. Also the only way to learn today's local date and time at the place.",
    input_schema: schema({
      place: { type: "string", description: "Display name of the place, e.g. 'Hyderabad, India'" }, ...coordinates,
    }, ["place", "latitude", "longitude"]),
    run: getLiveForecast,
  },
  {
    name: "get_air_quality",
    description: "Get the live US air quality index (AQI) and pollutants. Use for health, exercise or outdoor questions.",
    input_schema: schema({ ...coordinates }, ["latitude", "longitude"]),
    run: getAirQuality,
  },
  {
    name: "find_best_time",
    description: "Score every time window on one day and return the best 3 for an outdoor activity, using rain, temperature, wind and UV. Get the local date from get_live_forecast first.",
    input_schema: schema({
      ...coordinates,
      date: { type: "string", description: "Local date, YYYY-MM-DD, within the next 10 days" },
      duration_hours: { type: "integer", description: "Length of the activity in hours, 1 to 12" },
      ideal_min_temp: { type: "number", description: "Lowest comfortable temperature for the activity, °C" },
      ideal_max_temp: { type: "number", description: "Highest comfortable temperature for the activity, °C" },
      daylight_only: { type: "boolean", description: "Only consider daylight hours. Default true" },
    }, ["latitude", "longitude", "date", "duration_hours", "ideal_min_temp", "ideal_max_temp"]),
    run: findBestTime,
  },
];

export async function runTool(name, input) {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) throw new Error(`Unknown tool "${name}". Available tools: ${TOOLS.map((t) => t.name).join(", ")}.`);
  return tool.run(input ?? {});
}
