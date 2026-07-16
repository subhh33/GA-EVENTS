# Zingroll Analytics Dashboard — Full Rebuild Spec

Paste this entire document into a fresh Claude conversation with instructions like:
*"Build this exact app from the spec below — create every file with the exact content given."*

---

## ⚠️ Before you paste this anywhere

This document contains a **live bearer token** for a real BigQuery proxy (see §3). Anyone who has
this text can read your analytics data. Only paste this into a Claude session you trust (e.g. a
local Claude Code session), never into a public forum, shared doc, or an AI tool whose data
retention/training policy you haven't checked. If you want to be safe, redact the token in
`config.js` below and paste it back in yourself after the files are created.

---

## 1. What this is

A live analytics dashboard for a GA4-via-BigQuery-export dataset, with three pages:

1. **Dashboard** (`/`) — KPI tiles, a 14-day trend chart, top events, and platform/device/country
   breakdowns, with a Today / Last-7-days toggle. Auto-refreshes every 60s.
2. **Live Events** (`/live.html`) — a live feed of individual events with platform filter
   (Overall/iOS/Android), a date picker (today/live vs. any past finalized day), a user-ID filter,
   cursor-based "Load more" pagination, new-event highlighting + toast notifications, and a
   per-minute (live) or per-hour (historical) events chart. Auto-refreshes every 60s when viewing
   "today."
3. **Database** (`/database.html`) — a raw data explorer: browse every table in the dataset (with
   row count / size / last-modified), inspect any table's schema (column name + BigQuery type,
   including nested STRUCT/ARRAY types), and preview raw sample rows as collapsible pretty-printed
   JSON with a client-side search box.

All three pages poll a small local Node.js backend, which proxies to an external BigQuery query API.

## 2. Why this architecture (read before rebuilding differently)

The naive approach — a static HTML page that calls the BigQuery proxy directly from the browser —
**does not work** and should not be attempted:

- The proxy returns **no CORS headers**, and its `OPTIONS` preflight response is a bare `401`. A
  browser fetch from any origin other than the proxy itself is blocked before the request even
  goes out.
- Even if CORS worked, embedding the bearer token in client-side JS would expose it to anyone who
  views page source.

The fix used here: a small Node.js HTTP server (`server.js`, no npm dependencies — pure built-ins)
that (a) serves the static frontend files and (b) exposes same-origin `/api/*` JSON endpoints that
it fulfills by calling the BigQuery proxy **server-side**, injecting the `Authorization` header
itself. The browser never sees the token and never talks cross-origin.

## 3. External API contract — the BigQuery proxy

```
POST https://bigqueryquery-umgjp7dweq-uc.a.run.app
Authorization: Bearer dee07be4392e4b14ab53e5a4915dc9c5ac8db5ffc0d334dd
Content-Type: application/json

{
  "query": "SELECT event_name FROM `zingroll-veo3.analytics_542302943.events_*` WHERE event_name = @name LIMIT 1000",
  "params": { "name": "face_camera_captured" },
  "maxResults": 10000
}
```

Response shape:
```json
{ "ok": true, "rowCount": 5, "rows": [ { "event_name": "face_camera_captured" }, ... ] }
```
or on error: `{ "ok": false, "error": "..." }`.

**Critical gotcha found during development:** if you omit `maxResults`, the proxy silently caps
the response at **100 rows**, even if your SQL has `LIMIT 500` or higher. This was a real bug we
hit (Database page's "200 rows" selector was silently returning only 100). Always pass an explicit
`maxResults` (this project defaults to `10000` in every call — see `server.js`'s `bq()` helper).

- `params` values are plain scalars, strings, numbers, or **arrays** (arrays work with
  `IN UNNEST(@paramName)` in the SQL — confirmed working).
- Table/column identifiers can **not** be parameterized (BigQuery limitation, not proxy-specific)
  — any dynamic table name must be validated with a strict allowlist regex before string-interpolating
  it into the SQL (see `assertSafeTableName` in `server.js`), since it can't go through `params`.
- Project: `zingroll-veo3`, dataset: `analytics_542302943`.

## 4. Data model — GA4 BigQuery export, what you need to know

- **Table naming**: `events_YYYYMMDD` = a finalized day (immutable once it exists).
  `events_intraday_YYYYMMDD` = the *current* day, live-updating, replaced by `events_YYYYMMDD` once
  GA4 finalizes it (usually with a multi-hour lag after midnight in the property's reporting
  timezone — don't assume "today" per your server clock has an intraday table; discover it by
  querying `INFORMATION_SCHEMA.TABLES` instead, see §6 `getTables()`).
- Wildcard tables: `` `dataset.events_*` `` matches both `events_YYYYMMDD` and
  `events_intraday_YYYYMMDD` (same `events_` prefix) — `_TABLE_SUFFIX` for an intraday table is the
  literal string `intraday_YYYYMMDD`, **not** `YYYYMMDD`, so a plain `BETWEEN` on `YYYYMMDD` dates
  silently excludes today's intraday table. Query `` `dataset.events_intraday_*` `` separately
  (its `_TABLE_SUFFIX` there *is* plain `YYYYMMDD`) and `UNION ALL` with the finalized wildcard when
  you need historical + live combined.
- Key columns on the events tables: `event_timestamp` (**INT64 microseconds** since epoch — divide
  by 1000 for JS `Date`-compatible ms, safely within `Number` precision), `event_name`, `platform`
  (`"IOS"` / `"ANDROID"` / `"WEB"`), `device.category`, `device.operating_system`, `geo.country`,
  `geo.city`, `user_pseudo_id` (GA-generated per-device hash — always present), `user_id` (the
  **app's own** user identifier if it calls `setUserId()` — populated for ~85-90% of events in this
  dataset, format differs by platform: iOS tends to emit a UUID like
  `BEB38BE5-96E8-435F-B920-6A8EFFE304BF`, Android tends to emit a 16-char lowercase hex string like
  `50d225f9adf70568`). This app displays **`user_id`** ("Original ID") in the UI, not
  `user_pseudo_id` — the pseudo ID is still used internally as part of a synthetic per-row dedup key
  but is never shown to the user.
- `` `dataset.__TABLES__` `` — a pseudo-table giving `table_id`, `row_count`, `size_bytes`,
  `last_modified_time` (INT64 millis) for every table, without scanning data. Used for the Database
  page's table list.
- `` `dataset.INFORMATION_SCHEMA.TABLES` `` / `` `dataset.INFORMATION_SCHEMA.COLUMNS` `` — standard
  BigQuery metadata views, used for date-table discovery and the schema browser.

## 5. Project structure

```
google auth/
├── config.js              # API URL/token/project/dataset/port — server-side only, never sent to browser
├── package.json            # "start": "node server.js", "prestart" auto-frees the port
├── server.js                # Node http server: static file serving + /api/* BigQuery proxy endpoints
└── public/
    ├── style.css            # shared design system (CSS vars, light/dark via prefers-color-scheme)
    ├── shared.js             # fmtInt/fmtCompact/fmtBytes/fetchJSON/escapeHtml/timeAgo/ymdLabel/fmtClock/setStatusPill
    ├── index.html            # Dashboard page
    ├── dashboard.js          # Dashboard page logic (Chart.js)
    ├── live.html             # Live Events page
    ├── live.js               # Live Events page logic (Chart.js)
    ├── database.html         # Database explorer page
    └── database.js           # Database explorer page logic
```

Chart.js is loaded via CDN (`https://cdn.jsdelivr.net/npm/chart.js@4.4.4/dist/chart.umd.min.js`) —
no build step, no bundler, no npm dependencies at all. `server.js` uses only Node built-ins
(`http`, `https`, `fs`, `path`).

## 6. Design system notes (if you want the same look)

Palette (CSS custom properties in `style.css`, light + dark via `@media (prefers-color-scheme: dark)`):
- Single accent hue (`--series-1`): light `#2a78d6`, dark `#3987e5` — used flat for every chart
  mark (bars, lines) since every chart here is single-series; no categorical multi-hue palette
  needed because we deliberately chose **ranked horizontal bar** (one hue, length = magnitude) over
  donut/pie charts for all "part-to-whole" breakdowns (platform/device/country) — pie/donut charts
  were deliberately avoided.
- Surfaces: light `#fcfcfb` (card) / `#f9f9f7` (page bg); dark `#1a1a19` (card) / `#0d0d0d` (page bg).
- Text: primary `#0b0b0b`/`#ffffff`, secondary `#52514e`/`#c3c2b7`, muted `#898781` (same both modes).
- Gridlines hairline `#e1e0d9`/`#2c2c2a`.
- Bars: ≤24px thick (18px used), 4px rounded corner **only on the data end**, square at the
  baseline (`borderRadius: {topLeft:0, bottomLeft:0, topRight:4, bottomRight:4}` for horizontal
  bars growing rightward), 2px surface gap between bars via `categoryPercentage`.
- Lines: 2px, no smoothing on the main trend chart (`tension: 0`, since smoothing a day-granularity
  count implies false precision), slight smoothing OK on the live per-minute sparkline
  (`tension: 0.15`), 10% opacity area wash under the line.
- Typography: system font stack everywhere (`system-ui, -apple-system, "Segoe UI", sans-serif`), no
  display/serif face; large stat-tile numbers use default proportional figures, `tabular-nums`
  reserved for table columns/axis ticks only.
- No chart ever uses more than one color — legends are omitted everywhere since every chart is a
  single series (a legend box with one swatch just restates the title).

## 7. File-by-file source

### `config.js`
```js
// BigQuery proxy credentials — server-side only, never sent to the browser.
// If this project is ever put under git, add this file to .gitignore.
module.exports = {
  BQ_API_URL: 'https://bigqueryquery-umgjp7dweq-uc.a.run.app',
  BQ_TOKEN: 'dee07be4392e4b14ab53e5a4915dc9c5ac8db5ffc0d334dd',
  PROJECT: 'zingroll-veo3',
  DATASET: 'analytics_542302943',
  PORT: 8787,
};
```

### `package.json`
```json
{
  "name": "zingroll-analytics-dashboard",
  "version": "1.0.0",
  "private": true,
  "description": "Live analytics dashboard + live event feed backed by the Zingroll BigQuery proxy",
  "main": "server.js",
  "scripts": {
    "prestart": "lsof -ti:8787 | xargs kill -9 2>/dev/null; true",
    "start": "node server.js"
  }
}
```
The `prestart` script exists because Node child processes started via `npm start` sometimes survive
a `Ctrl+C` (orphaned, still bound to the port) — this kills whatever's on port 8787 before every
start so the classic `EADDRINUSE` doesn't recur. If you change `PORT` in `config.js`, update this too.

### `server.js`
```js
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const { BQ_API_URL, BQ_TOKEN, PROJECT, DATASET, PORT } = require('./config');

const DS = `${PROJECT}.${DATASET}`;
const PUBLIC_DIR = path.join(__dirname, 'public');

const DEFAULT_MAX_RESULTS = 10000;

function bq(query, params, maxResults) {
  return new Promise((resolve, reject) => {
    // The proxy silently caps responses at 100 rows unless maxResults is set explicitly.
    const body = JSON.stringify({ query, params: params || {}, maxResults: maxResults || DEFAULT_MAX_RESULTS });
    const url = new URL(BQ_API_URL);
    const req = https.request(
      {
        hostname: url.hostname,
        path: url.pathname,
        method: 'POST',
        headers: {
          Authorization: `Bearer ${BQ_TOKEN}`,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
        },
      },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => {
          try {
            const json = JSON.parse(data);
            if (!json.ok) return reject(new Error(json.error || `BigQuery error (HTTP ${res.statusCode})`));
            resolve(json.rows || []);
          } catch (e) {
            reject(new Error(`Bad response from BigQuery proxy: ${data.slice(0, 200)}`));
          }
        });
      }
    );
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

// ---- table discovery (which dated tables actually exist right now) ----
let tableCache = { at: 0, today: null, finalized: [] };
async function getTables() {
  const now = Date.now();
  if (now - tableCache.at < 20000 && tableCache.today) return tableCache;
  const [intradayRows, finalizedRows] = await Promise.all([
    bq(
      `SELECT table_name FROM \`${DS}.INFORMATION_SCHEMA.TABLES\` WHERE table_name LIKE @pat ORDER BY table_name DESC LIMIT 1`,
      { pat: 'events\\_intraday\\_%' }
    ),
    bq(
      `SELECT table_name FROM \`${DS}.INFORMATION_SCHEMA.TABLES\` WHERE table_name LIKE @pat AND table_name NOT LIKE @pat2 ORDER BY table_name DESC LIMIT 30`,
      { pat: 'events\\_%', pat2: 'events\\_intraday\\_%' }
    ),
  ]);
  const today = intradayRows[0] ? intradayRows[0].table_name.replace('events_intraday_', '') : null;
  const finalized = finalizedRows.map((r) => r.table_name.replace('events_', ''));
  tableCache = { at: now, today, finalized };
  return tableCache;
}

function unionSql(selectCols, finalizedDates, today, extraWhere) {
  const parts = [];
  if (finalizedDates.length) {
    parts.push(`SELECT ${selectCols} FROM \`${DS}.events_*\` WHERE _TABLE_SUFFIX IN UNNEST(@dates) ${extraWhere || ''}`);
  }
  if (today) {
    parts.push(`SELECT ${selectCols} FROM \`${DS}.events_intraday_*\` WHERE _TABLE_SUFFIX = @today ${extraWhere || ''}`);
  }
  return parts.join('\nUNION ALL\n');
}

const DIM_COLUMNS = {
  platform: 'platform',
  device: 'device.category',
  country: 'geo.country',
};

async function handleKpis() {
  const { today, finalized } = await getTables();
  const last7Dates = finalized.slice(0, 6);
  const [todayStatsRows, topEventRows, last7Rows] = await Promise.all([
    today
      ? bq(`SELECT COUNT(*) total, COUNT(DISTINCT user_pseudo_id) users FROM \`${DS}.events_intraday_*\` WHERE _TABLE_SUFFIX = @today`, { today })
      : Promise.resolve([{ total: 0, users: 0 }]),
    today
      ? bq(`SELECT event_name, COUNT(*) c FROM \`${DS}.events_intraday_*\` WHERE _TABLE_SUFFIX = @today GROUP BY event_name ORDER BY c DESC LIMIT 1`, { today })
      : Promise.resolve([]),
    bq(`SELECT COUNT(*) c FROM \`${DS}.events_*\` WHERE _TABLE_SUFFIX IN UNNEST(@dates)`, { dates: last7Dates }),
  ]);
  const todayTotal = Number(todayStatsRows[0]?.total) || 0;
  const last7Total = (Number(last7Rows[0]?.c) || 0) + todayTotal;
  return {
    today,
    todayTotal,
    todayActiveUsers: Number(todayStatsRows[0]?.users) || 0,
    topEventToday: topEventRows[0]?.event_name || null,
    topEventTodayCount: Number(topEventRows[0]?.c) || 0,
    last7Total,
  };
}

async function handleTrend(days) {
  const { today, finalized } = await getTables();
  const dates = finalized.slice(0, Math.max(days - 1, 0));
  const rows = [];
  if (dates.length) {
    const r = await bq(`SELECT _TABLE_SUFFIX suffix, COUNT(*) c FROM \`${DS}.events_*\` WHERE _TABLE_SUFFIX IN UNNEST(@dates) GROUP BY suffix`, { dates });
    rows.push(...r);
  }
  if (today) {
    const r = await bq(`SELECT COUNT(*) c FROM \`${DS}.events_intraday_*\` WHERE _TABLE_SUFFIX = @today`, { today });
    rows.push({ suffix: today, c: r[0]?.c || 0 });
  }
  rows.sort((a, b) => a.suffix.localeCompare(b.suffix));
  return rows.map((r) => ({ date: r.suffix, count: Number(r.c), live: r.suffix === today }));
}

async function handleTopEvents(scope, limit) {
  const { today, finalized } = await getTables();
  if (scope === 'today') {
    if (!today) return [];
    const rows = await bq(
      `SELECT event_name, COUNT(*) c FROM \`${DS}.events_intraday_*\` WHERE _TABLE_SUFFIX = @today GROUP BY event_name ORDER BY c DESC LIMIT @limit`,
      { today, limit }
    );
    return rows.map((r) => ({ name: r.event_name, count: Number(r.c) }));
  }
  const dates = finalized.slice(0, 6);
  const inner = unionSql('event_name', dates, today);
  const rows = await bq(`SELECT event_name, COUNT(*) c FROM (${inner}) GROUP BY event_name ORDER BY c DESC LIMIT @limit`, { dates, today, limit });
  return rows.map((r) => ({ name: r.event_name, count: Number(r.c) }));
}

async function handleBreakdown(dim, scope, limit) {
  const col = DIM_COLUMNS[dim];
  if (!col) throw new Error(`invalid dim: ${dim}`);
  const { today, finalized } = await getTables();
  if (scope === 'today') {
    if (!today) return [];
    const rows = await bq(
      `SELECT ${col} dim, COUNT(*) c FROM \`${DS}.events_intraday_*\` WHERE _TABLE_SUFFIX = @today AND ${col} IS NOT NULL GROUP BY dim ORDER BY c DESC LIMIT @limit`,
      { today, limit }
    );
    return rows.map((r) => ({ name: r.dim, count: Number(r.c) }));
  }
  const dates = finalized.slice(0, 6);
  const inner = unionSql(`${col} AS dim`, dates, today, `AND ${col} IS NOT NULL`);
  const rows = await bq(`SELECT dim, COUNT(*) c FROM (${inner}) GROUP BY dim ORDER BY c DESC LIMIT @limit`, { dates, today, limit });
  return rows.map((r) => ({ name: r.dim, count: Number(r.c) }));
}

async function handleDates() {
  const { today, finalized } = await getTables();
  return { today, dates: today ? [today, ...finalized] : finalized };
}

async function handleLive(limit, platform, before, date, userFilter) {
  const { today, finalized } = await getTables();
  if (!today && !finalized.length) return { today: null, date: null, isLive: false, events: [], series: [] };

  const targetDate = date && (date === today || finalized.includes(date)) ? date : today;
  const isLive = targetDate === today;
  const fromTable = isLive ? `${DS}.events_intraday_*` : `${DS}.events_*`;

  const hasPlatform = platform && platform !== 'all';
  const hasUser = typeof userFilter === 'string' && userFilter.trim().length > 0;
  const userLike = hasUser ? `%${userFilter.trim()}%` : null;

  const feedParams = { date: targetDate, limit };
  let feedWhere = `_TABLE_SUFFIX = @date`;
  if (hasPlatform) {
    feedWhere += ` AND platform = @platform`;
    feedParams.platform = platform;
  }
  if (hasUser) {
    feedWhere += ` AND user_id LIKE @userLike`;
    feedParams.userLike = userLike;
  }
  if (before) {
    feedWhere += ` AND event_timestamp < @before`;
    feedParams.before = before;
  }

  const seriesParams = { date: targetDate };
  let seriesWhere = `_TABLE_SUFFIX = @date`;
  if (hasPlatform) {
    seriesWhere += ` AND platform = @platform`;
    seriesParams.platform = platform;
  }
  if (hasUser) {
    seriesWhere += ` AND user_id LIKE @userLike`;
    seriesParams.userLike = userLike;
  }
  const seriesSql = isLive
    ? `SELECT FORMAT_TIMESTAMP('%H:%M', TIMESTAMP_TRUNC(TIMESTAMP_MICROS(event_timestamp), MINUTE)) bucket, COUNT(*) c
       FROM \`${fromTable}\`
       WHERE ${seriesWhere} AND event_timestamp > UNIX_MICROS(TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 30 MINUTE))
       GROUP BY bucket ORDER BY bucket`
    : `SELECT FORMAT_TIMESTAMP('%H:00', TIMESTAMP_TRUNC(TIMESTAMP_MICROS(event_timestamp), HOUR)) bucket, COUNT(*) c
       FROM \`${fromTable}\`
       WHERE ${seriesWhere}
       GROUP BY bucket ORDER BY bucket`;

  const [rows, seriesRows, totalRows] = await Promise.all([
    bq(
      `SELECT event_timestamp, event_name, platform, device.category cat, geo.country country, geo.city city, user_pseudo_id, user_id
       FROM \`${fromTable}\` WHERE ${feedWhere} ORDER BY event_timestamp DESC LIMIT @limit`,
      feedParams
    ),
    bq(seriesSql, seriesParams),
    bq(`SELECT COUNT(*) c FROM \`${fromTable}\` WHERE ${seriesWhere}`, seriesParams),
  ]);
  return {
    today,
    date: targetDate,
    isLive,
    total: Number(totalRows[0]?.c) || 0,
    events: rows.map((r) => ({
      id: `${r.user_pseudo_id}_${r.event_timestamp}`,
      ts: Math.floor(Number(r.event_timestamp) / 1000),
      rawTs: Number(r.event_timestamp),
      name: r.event_name,
      platform: r.platform,
      device: r.cat,
      originalId: r.user_id || null,
      country: r.country,
      city: r.city,
      user: r.user_pseudo_id,
    })),
    series: seriesRows.map((r) => ({ bucket: r.bucket, count: Number(r.c) })),
  };
}

function assertSafeTableName(table) {
  if (typeof table !== 'string' || !/^[A-Za-z0-9_]+$/.test(table)) {
    throw new Error('invalid table name');
  }
}

async function handleDbTables() {
  const rows = await bq(
    `SELECT table_id, row_count, size_bytes, TIMESTAMP_MILLIS(last_modified_time) last_modified
     FROM \`${DS}.__TABLES__\` ORDER BY table_id DESC LIMIT 500`
  );
  return rows.map((r) => ({
    name: r.table_id,
    rowCount: Number(r.row_count) || 0,
    sizeBytes: Number(r.size_bytes) || 0,
    lastModified: r.last_modified ? r.last_modified.value : null,
  }));
}

async function handleDbSchema(table) {
  assertSafeTableName(table);
  const rows = await bq(
    `SELECT column_name, data_type, ordinal_position FROM \`${DS}.INFORMATION_SCHEMA.COLUMNS\`
     WHERE table_name = @table ORDER BY ordinal_position`,
    { table }
  );
  return rows.map((r) => ({ name: r.column_name, type: r.data_type, position: Number(r.ordinal_position) }));
}

async function handleDbRows(table, limit) {
  assertSafeTableName(table);
  const rows = await bq(`SELECT * FROM \`${DS}.${table}\` LIMIT @limit`, { limit });
  return rows;
}

function sendJson(res, obj, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.json': 'application/json',
};

function serveStatic(pathname, res) {
  const rel = pathname === '/' ? '/index.html' : pathname;
  const filePath = path.join(PUBLIC_DIR, rel);
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404);
      return res.end('Not found');
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream' });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://localhost');
  try {
    if (u.pathname === '/api/kpis') return sendJson(res, await handleKpis());
    if (u.pathname === '/api/trend') return sendJson(res, await handleTrend(Number(u.searchParams.get('days')) || 14));
    if (u.pathname === '/api/top-events')
      return sendJson(res, await handleTopEvents(u.searchParams.get('scope') || 'today', Number(u.searchParams.get('limit')) || 10));
    if (u.pathname === '/api/breakdown')
      return sendJson(
        res,
        await handleBreakdown(u.searchParams.get('dim'), u.searchParams.get('scope') || 'today', Number(u.searchParams.get('limit')) || 8)
      );
    if (u.pathname === '/api/dates') return sendJson(res, await handleDates());
    if (u.pathname === '/api/live') {
      const limit = Number(u.searchParams.get('limit')) || 100;
      const platform = u.searchParams.get('platform') || 'all';
      const beforeParam = u.searchParams.get('before');
      const before = beforeParam ? Number(beforeParam) : null;
      const date = u.searchParams.get('date') || null;
      const user = u.searchParams.get('user') || null;
      return sendJson(res, await handleLive(limit, platform, before, date, user));
    }
    if (u.pathname === '/api/db/tables') return sendJson(res, await handleDbTables());
    if (u.pathname === '/api/db/schema') return sendJson(res, await handleDbSchema(u.searchParams.get('table')));
    if (u.pathname === '/api/db/rows')
      return sendJson(res, await handleDbRows(u.searchParams.get('table'), Math.min(Number(u.searchParams.get('limit')) || 25, 200)));
    return serveStatic(u.pathname, res);
  } catch (e) {
    console.error(e);
    sendJson(res, { error: e.message }, 500);
  }
});

server.listen(PORT, () => {
  console.log(`Dashboard running at http://localhost:${PORT}`);
});
```

### `public/style.css`
```css
:root {
  --surface-1: #fcfcfb;
  --page: #f9f9f7;
  --text-primary: #0b0b0b;
  --text-secondary: #52514e;
  --text-muted: #898781;
  --grid: #e1e0d9;
  --baseline: #c3c2b7;
  --border: rgba(11, 11, 11, 0.10);
  --series-1: #2a78d6;
  --series-1-wash: rgba(42, 120, 214, 0.10);
  --good: #0ca30c;
  --warning: #fab219;
  --critical: #d03b3b;
}

@media (prefers-color-scheme: dark) {
  :root {
    --surface-1: #1a1a19;
    --page: #0d0d0d;
    --text-primary: #ffffff;
    --text-secondary: #c3c2b7;
    --text-muted: #898781;
    --grid: #2c2c2a;
    --baseline: #383835;
    --border: rgba(255, 255, 255, 0.10);
    --series-1: #3987e5;
    --series-1-wash: rgba(57, 135, 229, 0.14);
    --good: #0ca30c;
    --warning: #fab219;
    --critical: #e66767;
  }
}

* { box-sizing: border-box; }

html, body {
  margin: 0;
  padding: 0;
  background: var(--page);
  color: var(--text-primary);
  font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
}

a { color: inherit; text-decoration: none; }

.topnav {
  position: sticky;
  top: 0;
  z-index: 20;
  display: flex;
  align-items: center;
  gap: 24px;
  padding: 14px 24px;
  background: var(--surface-1);
  border-bottom: 1px solid var(--border);
}

.topnav .brand {
  font-weight: 600;
  font-size: 15px;
  letter-spacing: -0.01em;
}

.topnav nav {
  display: flex;
  gap: 4px;
}

.topnav nav a {
  padding: 6px 12px;
  border-radius: 8px;
  font-size: 13px;
  color: var(--text-secondary);
}

.topnav nav a.active {
  background: var(--series-1-wash);
  color: var(--series-1);
  font-weight: 600;
}

.topnav .spacer { flex: 1; }

.status-pill {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--text-muted);
}

.dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--good);
  box-shadow: 0 0 0 0 rgba(12, 163, 12, 0.5);
  animation: pulse 2s infinite;
}

.dot.stale { background: var(--warning); animation: none; }

@keyframes pulse {
  0% { box-shadow: 0 0 0 0 rgba(12, 163, 12, 0.45); }
  70% { box-shadow: 0 0 0 6px rgba(12, 163, 12, 0); }
  100% { box-shadow: 0 0 0 0 rgba(12, 163, 12, 0); }
}

main {
  max-width: 1240px;
  margin: 0 auto;
  padding: 24px;
}

.kpi-row {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 12px;
  margin-bottom: 20px;
}

@media (max-width: 900px) {
  .kpi-row { grid-template-columns: repeat(2, 1fr); }
}

.tile {
  background: var(--surface-1);
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 16px 18px;
}

.tile .label {
  font-size: 12px;
  color: var(--text-secondary);
  margin-bottom: 8px;
}

.tile .value {
  font-size: 28px;
  font-weight: 600;
  letter-spacing: -0.01em;
  font-variant-numeric: proportional-nums;
}

.tile .sub {
  margin-top: 6px;
  font-size: 12px;
  color: var(--text-muted);
}

.grid-2 {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}

.grid-3 {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 12px;
}

@media (max-width: 900px) {
  .grid-2, .grid-3 { grid-template-columns: 1fr; }
}

.card {
  background: var(--surface-1);
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 18px;
  margin-bottom: 12px;
}

.card .card-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  margin-bottom: 12px;
}

.card h3 {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.card .card-note {
  font-size: 11px;
  color: var(--text-muted);
}

.scope-toggle {
  display: inline-flex;
  border: 1px solid var(--border);
  border-radius: 8px;
  overflow: hidden;
}

.scope-toggle button {
  border: none;
  background: transparent;
  color: var(--text-secondary);
  font-size: 12px;
  padding: 6px 12px;
  cursor: pointer;
}

.scope-toggle button.active {
  background: var(--series-1);
  color: #fff;
  font-weight: 600;
}

canvas { max-width: 100%; }

.chart-tall { height: 280px; }
.chart-med { height: 220px; }

table.data-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
}

table.data-table th {
  text-align: left;
  font-weight: 500;
  color: var(--text-muted);
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  padding: 6px 10px;
  border-bottom: 1px solid var(--grid);
}

table.data-table td {
  padding: 8px 10px;
  border-bottom: 1px solid var(--grid);
  color: var(--text-secondary);
  font-variant-numeric: tabular-nums;
}

table.data-table tr:last-child td { border-bottom: none; }

table.data-table td.strong {
  color: var(--text-primary);
  font-weight: 500;
}

.event-name-badge {
  display: inline-block;
  padding: 2px 8px;
  border-radius: 6px;
  background: var(--series-1-wash);
  color: var(--series-1);
  font-size: 12px;
  font-weight: 600;
}

tr.new-row {
  animation: rowFlash 2.4s ease-out;
}

@keyframes rowFlash {
  0% { background: var(--series-1-wash); }
  100% { background: transparent; }
}

.toast-stack {
  position: fixed;
  top: 70px;
  right: 20px;
  z-index: 50;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.toast {
  background: var(--series-1);
  color: #fff;
  padding: 10px 14px;
  border-radius: 10px;
  font-size: 13px;
  font-weight: 500;
  box-shadow: 0 4px 16px rgba(0,0,0,0.18);
  animation: toastIn 0.25s ease-out, toastOut 0.3s ease-in 3.7s forwards;
}

@keyframes toastIn { from { opacity: 0; transform: translateY(-6px); } to { opacity: 1; transform: translateY(0); } }
@keyframes toastOut { to { opacity: 0; transform: translateY(-6px); } }

.empty-note {
  color: var(--text-muted);
  font-size: 13px;
  padding: 12px 0;
}

.countdown {
  font-variant-numeric: tabular-nums;
}

.refresh-btn {
  border: 1px solid var(--border);
  background: var(--surface-1);
  color: var(--text-secondary);
  border-radius: 8px;
  padding: 6px 12px;
  font-size: 12px;
  cursor: pointer;
}

.refresh-btn:hover { color: var(--text-primary); }

.filter-input {
  border: 1px solid var(--border);
  background: var(--page);
  color: var(--text-primary);
  border-radius: 8px;
  padding: 6px 10px;
  font-size: 12px;
  min-width: 220px;
}

.filter-input:focus { outline: 1px solid var(--series-1); }

.toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
}

.scroll-y { max-height: 420px; overflow-y: auto; }

tr.table-row { cursor: pointer; }
tr.table-row:hover td { color: var(--text-primary); }
tr.table-row.selected td { background: var(--series-1-wash); }
tr.table-row.selected td.strong { color: var(--series-1); }

.type-badge {
  display: inline-block;
  padding: 2px 8px;
  border-radius: 6px;
  font-size: 11px;
  font-weight: 600;
}

.type-badge.t-events_intraday { background: rgba(42, 120, 214, 0.14); color: var(--series-1); }
.type-badge.t-events { background: rgba(27, 175, 122, 0.16); color: #1baf7a; }
.type-badge.t-users { background: rgba(237, 161, 0, 0.16); color: #c98500; }
.type-badge.t-pseudonymous_users { background: rgba(0, 131, 0, 0.14); color: #008300; }
.type-badge.t-other { background: rgba(137, 135, 129, 0.16); color: var(--text-muted); }

select.limit-select {
  border: 1px solid var(--border);
  background: var(--page);
  color: var(--text-primary);
  border-radius: 8px;
  padding: 6px 10px;
  font-size: 12px;
}

.raw-rows details {
  border-bottom: 1px solid var(--grid);
}
.raw-rows details:last-child { border-bottom: none; }

.raw-rows summary {
  cursor: pointer;
  padding: 10px 4px;
  font-size: 12px;
  color: var(--text-secondary);
  list-style: none;
}

.raw-rows summary::-webkit-details-marker { display: none; }

.raw-rows summary::before {
  content: '▸';
  display: inline-block;
  width: 14px;
  color: var(--text-muted);
}

.raw-rows details[open] summary::before { content: '▾'; }
.raw-rows details[open] summary { color: var(--text-primary); }

pre.json-block {
  margin: 0 0 10px 22px;
  padding: 12px;
  background: var(--page);
  border: 1px solid var(--border);
  border-radius: 8px;
  font-size: 12px;
  line-height: 1.5;
  overflow-x: auto;
  color: var(--text-secondary);
  white-space: pre;
}
```

### `public/shared.js`
```js
function fmtCompact(n) {
  n = Number(n) || 0;
  if (n >= 1e6) return (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(1).replace(/\.0$/, '') + 'K';
  return String(n);
}

function fmtInt(n) {
  return (Number(n) || 0).toLocaleString('en-US');
}

async function fetchJSON(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Request failed: ${res.status}`);
  return res.json();
}

function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function timeAgo(msTs) {
  const diff = Math.max(0, Date.now() - msTs);
  const s = Math.floor(diff / 1000);
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  return `${h}h ago`;
}

function fmtBytes(n) {
  n = Number(n) || 0;
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

function ymdLabel(ymd) {
  const y = ymd.slice(0, 4), m = ymd.slice(4, 6), d = ymd.slice(6, 8);
  return new Date(`${y}-${m}-${d}T00:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function fmtClock(msTs) {
  return new Date(msTs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function setStatusPill(elDot, elText, ok, label) {
  if (!elDot) return;
  elDot.classList.toggle('stale', !ok);
  if (elText) elText.textContent = label;
}
```

### `public/index.html`
```html
<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Zingroll Analytics — Dashboard</title>
<link rel="stylesheet" href="/style.css" />
<script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.4/dist/chart.umd.min.js"></script>
</head>
<body>
<div class="topnav">
  <div class="brand">Zingroll Analytics</div>
  <nav>
    <a href="/" class="active">Dashboard</a>
    <a href="/live.html">Live Events</a>
    <a href="/database.html">Database</a>
  </nav>
  <div class="spacer"></div>
  <div class="status-pill"><span class="dot" id="statusDot"></span><span id="statusText">connecting…</span></div>
</div>

<main>
  <div class="kpi-row">
    <div class="tile">
      <div class="label">Events today</div>
      <div class="value" id="kpiToday">—</div>
      <div class="sub" id="kpiTodaySub">&nbsp;</div>
    </div>
    <div class="tile">
      <div class="label">Active users today</div>
      <div class="value" id="kpiUsers">—</div>
      <div class="sub">distinct user_pseudo_id</div>
    </div>
    <div class="tile">
      <div class="label">Top event today</div>
      <div class="value" id="kpiTopEvent" style="font-size:20px">—</div>
      <div class="sub" id="kpiTopEventSub">&nbsp;</div>
    </div>
    <div class="tile">
      <div class="label">Last 7 days</div>
      <div class="value" id="kpi7d">—</div>
      <div class="sub">total events, finalized + today</div>
    </div>
  </div>

  <div class="card">
    <div class="card-head">
      <h3>Daily events — last 14 days</h3>
      <span class="card-note" id="trendNote">&nbsp;</span>
    </div>
    <div class="chart-tall"><canvas id="trendChart"></canvas></div>
  </div>

  <div class="card">
    <div class="card-head">
      <h3>Top events</h3>
      <div class="scope-toggle" id="scopeToggle">
        <button data-scope="today" class="active">Today</button>
        <button data-scope="7d">Last 7 days</button>
      </div>
    </div>
    <div class="chart-tall"><canvas id="topEventsChart"></canvas></div>
  </div>

  <div class="grid-3">
    <div class="card">
      <div class="card-head"><h3>Platform</h3></div>
      <div class="chart-med"><canvas id="platformChart"></canvas></div>
    </div>
    <div class="card">
      <div class="card-head"><h3>Device</h3></div>
      <div class="chart-med"><canvas id="deviceChart"></canvas></div>
    </div>
    <div class="card">
      <div class="card-head"><h3>Top countries</h3></div>
      <div class="chart-med"><canvas id="countryChart"></canvas></div>
    </div>
  </div>
</main>

<script src="/shared.js"></script>
<script src="/dashboard.js"></script>
</body>
</html>
```

### `public/dashboard.js`
```js
const css = getComputedStyle(document.documentElement);
const COLOR = {
  series1: css.getPropertyValue('--series-1').trim(),
  wash: css.getPropertyValue('--series-1-wash').trim(),
  grid: css.getPropertyValue('--grid').trim(),
  muted: css.getPropertyValue('--text-muted').trim(),
  secondary: css.getPropertyValue('--text-secondary').trim(),
  surface: css.getPropertyValue('--surface-1').trim(),
};

Chart.defaults.font.family = 'system-ui, -apple-system, "Segoe UI", sans-serif';
Chart.defaults.font.size = 12;
Chart.defaults.color = COLOR.secondary;

function hBarConfig(labels, data) {
  return {
    type: 'bar',
    data: {
      labels,
      datasets: [
        {
          data,
          backgroundColor: COLOR.series1,
          borderRadius: { topLeft: 0, bottomLeft: 0, topRight: 4, bottomRight: 4 },
          borderSkipped: false,
          barThickness: 18,
          categoryPercentage: 0.7,
        },
      ],
    },
    options: {
      indexAxis: 'y',
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: { callbacks: { label: (ctx) => ` ${fmtInt(ctx.parsed.x)} events` } },
      },
      scales: {
        x: { beginAtZero: true, grid: { color: COLOR.grid }, ticks: { color: COLOR.muted, callback: fmtCompact } },
        y: { grid: { display: false }, ticks: { color: COLOR.secondary } },
      },
    },
  };
}

let trendChart, topEventsChart, platformChart, deviceChart, countryChart;

async function loadKpis() {
  const k = await fetchJSON('/api/kpis');
  document.getElementById('kpiToday').textContent = fmtInt(k.todayTotal);
  document.getElementById('kpiTodaySub').textContent = k.today ? `table events_intraday_${k.today}` : 'no live table yet';
  document.getElementById('kpiUsers').textContent = fmtInt(k.todayActiveUsers);
  document.getElementById('kpiTopEvent').textContent = k.topEventToday || '—';
  document.getElementById('kpiTopEventSub').textContent = k.topEventToday ? `${fmtInt(k.topEventTodayCount)} events today` : ' ';
  document.getElementById('kpi7d').textContent = fmtInt(k.last7Total);
}

async function loadTrend() {
  const rows = await fetchJSON('/api/trend?days=14');
  const labels = rows.map((r) => ymdLabel(r.date));
  const data = rows.map((r) => r.count);
  const liveIdx = rows.findIndex((r) => r.live);
  const pointRadius = rows.map((_, i) => (i === liveIdx ? 6 : 2));
  const pointBg = rows.map((_, i) => (i === liveIdx ? COLOR.series1 : COLOR.series1));
  const pointBorder = rows.map((_, i) => (i === liveIdx ? COLOR.surface : COLOR.series1));

  const cfg = {
    type: 'line',
    data: {
      labels,
      datasets: [
        {
          data,
          borderColor: COLOR.series1,
          backgroundColor: COLOR.wash,
          fill: true,
          tension: 0,
          borderWidth: 2,
          pointRadius,
          pointBackgroundColor: pointBg,
          pointBorderColor: pointBorder,
          pointBorderWidth: 2,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: (ctx) => ` ${fmtInt(ctx.parsed.y)} events${ctx.dataIndex === liveIdx ? ' (live, partial day)' : ''}`,
          },
        },
      },
      scales: {
        x: { grid: { display: false }, ticks: { color: COLOR.muted } },
        y: { beginAtZero: true, grid: { color: COLOR.grid }, ticks: { color: COLOR.muted, callback: fmtCompact } },
      },
    },
  };

  if (trendChart) {
    trendChart.data = cfg.data;
    trendChart.update();
  } else {
    trendChart = new Chart(document.getElementById('trendChart'), cfg);
  }
  document.getElementById('trendNote').textContent = liveIdx >= 0 ? 'Last point is today, still filling in' : '';
}

async function loadTopEvents(scope) {
  const rows = await fetchJSON(`/api/top-events?scope=${scope}&limit=10`);
  const labels = rows.map((r) => r.name);
  const data = rows.map((r) => r.count);
  if (topEventsChart) {
    topEventsChart.data.labels = labels;
    topEventsChart.data.datasets[0].data = data;
    topEventsChart.update();
  } else {
    topEventsChart = new Chart(document.getElementById('topEventsChart'), hBarConfig(labels, data));
  }
}

async function loadBreakdown(dim, chartRefSetter, chartRefGetter, canvasId, scope) {
  const rows = await fetchJSON(`/api/breakdown?dim=${dim}&scope=${scope}&limit=8`);
  const labels = rows.map((r) => r.name || 'Unknown');
  const data = rows.map((r) => r.count);
  const existing = chartRefGetter();
  if (existing) {
    existing.data.labels = labels;
    existing.data.datasets[0].data = data;
    existing.update();
  } else {
    chartRefSetter(new Chart(document.getElementById(canvasId), hBarConfig(labels, data)));
  }
}

let currentScope = 'today';

async function refreshAll() {
  try {
    await Promise.all([
      loadKpis(),
      loadTrend(),
      loadTopEvents(currentScope),
      loadBreakdown('platform', (c) => (platformChart = c), () => platformChart, 'platformChart', currentScope),
      loadBreakdown('device', (c) => (deviceChart = c), () => deviceChart, 'deviceChart', currentScope),
      loadBreakdown('country', (c) => (countryChart = c), () => countryChart, 'countryChart', currentScope),
    ]);
    setStatusPill(document.getElementById('statusDot'), document.getElementById('statusText'), true, `live · updated ${fmtClock(Date.now())}`);
  } catch (e) {
    console.error(e);
    setStatusPill(document.getElementById('statusDot'), document.getElementById('statusText'), false, 'connection issue — retrying');
  }
}

document.getElementById('scopeToggle').addEventListener('click', (e) => {
  const btn = e.target.closest('button');
  if (!btn) return;
  currentScope = btn.dataset.scope;
  [...document.querySelectorAll('#scopeToggle button')].forEach((b) => b.classList.toggle('active', b === btn));
  loadTopEvents(currentScope);
  loadBreakdown('platform', (c) => (platformChart = c), () => platformChart, 'platformChart', currentScope);
  loadBreakdown('device', (c) => (deviceChart = c), () => deviceChart, 'deviceChart', currentScope);
  loadBreakdown('country', (c) => (countryChart = c), () => countryChart, 'countryChart', currentScope);
});

refreshAll();
setInterval(refreshAll, 60000);
```

### `public/live.html`
```html
<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Zingroll Analytics — Live Events</title>
<link rel="stylesheet" href="/style.css" />
<script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.4/dist/chart.umd.min.js"></script>
</head>
<body>
<div class="topnav">
  <div class="brand">Zingroll Analytics</div>
  <nav>
    <a href="/">Dashboard</a>
    <a href="/live.html" class="active">Live Events</a>
    <a href="/database.html">Database</a>
  </nav>
  <div class="spacer"></div>
  <select class="limit-select" id="dateSelect"></select>
  <button class="refresh-btn" id="refreshNow">Refresh now</button>
  <div class="status-pill">
    <span class="dot" id="statusDot"></span>
    <span id="statusText">connecting…</span>
    <span id="countdownWrap">· next in <span class="countdown" id="countdown">60</span>s</span>
  </div>
</div>

<div class="toast-stack" id="toastStack"></div>

<main>
  <div class="kpi-row">
    <div class="tile">
      <div class="label">Last 1 minute</div>
      <div class="value" id="kpi1m">—</div>
      <div class="sub">events</div>
    </div>
    <div class="tile">
      <div class="label">Last 5 minutes</div>
      <div class="value" id="kpi5m">—</div>
      <div class="sub">events</div>
    </div>
    <div class="tile">
      <div class="label">Events today</div>
      <div class="value" id="kpiToday">—</div>
      <div class="sub" id="kpiTodayTable">&nbsp;</div>
    </div>
    <div class="tile">
      <div class="label">Latest event</div>
      <div class="value" id="kpiLatest" style="font-size:18px">—</div>
      <div class="sub" id="kpiLatestSub">&nbsp;</div>
    </div>
  </div>

  <div class="card">
    <div class="card-head">
      <h3 id="sparkTitle">Events per minute — last 30 min</h3>
      <span class="card-note" id="sparkNote">auto-refreshes every 60s</span>
    </div>
    <div class="chart-med"><canvas id="sparkChart"></canvas></div>
  </div>

  <div class="card">
    <div class="card-head">
      <h3>Live event feed</h3>
      <div class="toolbar">
        <div class="scope-toggle" id="platformToggle">
          <button data-platform="all" class="active">Overall</button>
          <button data-platform="IOS">iOS</button>
          <button data-platform="ANDROID">Android</button>
        </div>
        <input class="filter-input" id="userFilter" placeholder="Filter by User ID…" />
        <span class="card-note" id="feedNote">newest first · last 100</span>
      </div>
    </div>
    <table class="data-table">
      <thead>
        <tr><th>Time</th><th>Event</th><th>Platform</th><th>Device</th><th>Location</th><th>User ID</th></tr>
      </thead>
      <tbody id="feedBody"></tbody>
    </table>
    <div class="empty-note" id="emptyNote" style="display:none">No events yet today.</div>
    <div style="text-align:center; margin-top:12px">
      <button class="refresh-btn" id="loadMoreBtn">Load more</button>
    </div>
  </div>
</main>

<script src="/shared.js"></script>
<script src="/live.js"></script>
</body>
</html>
```

### `public/live.js`
```js
const css = getComputedStyle(document.documentElement);
const COLOR = {
  series1: css.getPropertyValue('--series-1').trim(),
  wash: css.getPropertyValue('--series-1-wash').trim(),
  grid: css.getPropertyValue('--grid').trim(),
  muted: css.getPropertyValue('--text-muted').trim(),
  secondary: css.getPropertyValue('--text-secondary').trim(),
};
Chart.defaults.font.family = 'system-ui, -apple-system, "Segoe UI", sans-serif';
Chart.defaults.font.size = 12;
Chart.defaults.color = COLOR.secondary;

const REFRESH_MS = 60000;
const PAGE_SIZE = 100;

let previousTopIds = null; // null = first load for this platform/date, no highlight yet
let events = []; // full loaded list, newest first, deduped by id
let noMoreOlder = false;
let currentPlatform = 'all';
let currentUser = '';
let currentDate = null; // null = server default (today/live) until /api/dates resolves it
let isLiveMode = true;
let sparkChart;
let secondsLeft = REFRESH_MS / 1000;

function renderSpark(series) {
  const labels = series.map((r) => r.bucket);
  const data = series.map((r) => r.count);
  if (sparkChart) {
    sparkChart.data.labels = labels;
    sparkChart.data.datasets[0].data = data;
    sparkChart.update();
    return;
  }
  sparkChart = new Chart(document.getElementById('sparkChart'), {
    type: 'line',
    data: {
      labels,
      datasets: [
        {
          data,
          borderColor: COLOR.series1,
          backgroundColor: COLOR.wash,
          fill: true,
          tension: 0.15,
          borderWidth: 2,
          pointRadius: 0,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: { callbacks: { label: (ctx) => ` ${fmtInt(ctx.parsed.y)} events` } },
      },
      scales: {
        x: { grid: { display: false }, ticks: { color: COLOR.muted, maxTicksLimit: 8 } },
        y: { beginAtZero: true, grid: { color: COLOR.grid }, ticks: { color: COLOR.muted } },
      },
    },
  });
}

function showToast(msg) {
  const stack = document.getElementById('toastStack');
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  stack.appendChild(el);
  setTimeout(() => el.remove(), 4200);
}

function rowHtml(ev) {
  const loc = [ev.city, ev.country].filter(Boolean).join(', ') || '—';
  return `<tr data-id="${escapeHtml(ev.id)}">
    <td>${fmtClock(ev.ts)}</td>
    <td><span class="event-name-badge">${escapeHtml(ev.name)}</span></td>
    <td>${escapeHtml(ev.platform || '—')}</td>
    <td>${escapeHtml(ev.device || '—')}</td>
    <td>${escapeHtml(loc)}</td>
    <td>${escapeHtml(ev.originalId || '—')}</td>
  </tr>`;
}

function renderFeed(newIds) {
  const body = document.getElementById('feedBody');
  const empty = document.getElementById('emptyNote');
  if (!events.length) {
    body.innerHTML = '';
    empty.textContent = 'No events found for this date / platform.';
    empty.style.display = 'block';
    return;
  }
  empty.style.display = 'none';
  body.innerHTML = events.map(rowHtml).join('');
  if (newIds && newIds.length) {
    newIds.forEach((id) => {
      const row = body.querySelector(`tr[data-id="${CSS.escape(id)}"]`);
      if (row) row.classList.add('new-row');
    });
    showToast(`${newIds.length} new event${newIds.length > 1 ? 's' : ''}`);
  }
}

function updateKpisFromEvents() {
  const now = Date.now();
  const last1m = isLiveMode ? events.filter((e) => now - e.ts <= 60000).length : null;
  const last5m = isLiveMode ? events.filter((e) => now - e.ts <= 300000).length : null;
  document.getElementById('kpi1m').textContent = last1m === null ? '—' : fmtInt(last1m);
  document.getElementById('kpi5m').textContent = last5m === null ? '—' : fmtInt(last5m);
  if (events[0]) {
    document.getElementById('kpiLatest').textContent = events[0].name;
    document.getElementById('kpiLatestSub').textContent = timeAgo(events[0].ts);
  } else {
    document.getElementById('kpiLatest').textContent = '—';
    document.getElementById('kpiLatestSub').textContent = ' ';
  }
}

function liveUrl(params) {
  const qs = new URLSearchParams({ limit: PAGE_SIZE, platform: currentPlatform, ...params });
  if (currentDate) qs.set('date', currentDate);
  if (currentUser) qs.set('user', currentUser);
  return `/api/live?${qs.toString()}`;
}

function updateModeUI() {
  const label1m = document.querySelector('#kpi1m').closest('.tile').querySelector('.label');
  const label5m = document.querySelector('#kpi5m').closest('.tile').querySelector('.label');
  const labelToday = document.querySelector('#kpiToday').closest('.tile').querySelector('.label');
  if (isLiveMode) {
    label1m.textContent = 'Last 1 minute';
    label5m.textContent = 'Last 5 minutes';
    labelToday.textContent = 'Events today';
    document.getElementById('sparkTitle').textContent = 'Events per minute — last 30 min';
    document.getElementById('sparkNote').textContent = 'auto-refreshes every 60s';
    document.getElementById('countdownWrap').style.display = '';
  } else {
    label1m.textContent = 'Last 1 min (n/a)';
    label5m.textContent = 'Last 5 min (n/a)';
    labelToday.textContent = 'Events that day';
    document.getElementById('sparkTitle').textContent = `Events per hour — ${ymdLabel(currentDate)}`;
    document.getElementById('sparkNote').textContent = 'historical day · not auto-refreshing';
    document.getElementById('countdownWrap').style.display = 'none';
  }
}

// Refetch the newest page and splice it onto whatever older "load more" tail we already have.
async function refreshTop() {
  const live = await fetchJSON(liveUrl({}));
  currentDate = live.date || currentDate;
  isLiveMode = live.isLive;
  updateModeUI();

  const newBatch = live.events;
  const newIds = new Set(newBatch.map((e) => e.id));
  const oldestNewTs = newBatch.length ? newBatch[newBatch.length - 1].ts : Infinity;
  const olderTail = events.filter((e) => !newIds.has(e.id) && e.ts < oldestNewTs);

  const freshlyArrived = previousTopIds && isLiveMode ? newBatch.filter((e) => !previousTopIds.has(e.id)).map((e) => e.id) : [];
  events = [...newBatch, ...olderTail];
  previousTopIds = newIds;

  renderFeed(freshlyArrived);
  renderSpark(live.series);
  updateKpisFromEvents();

  document.getElementById('kpiToday').textContent = fmtInt(live.total);
  const tableName = isLiveMode ? `events_intraday_${currentDate}` : `events_${currentDate}`;
  const platformNote = currentPlatform === 'all' ? '' : ` · ${currentPlatform}`;
  const userNote = currentUser ? ` · user contains "${currentUser}"` : '';
  document.getElementById('kpiTodayTable').textContent = `table ${tableName}${platformNote}${userNote}`;
}

async function loadMore() {
  const oldest = events[events.length - 1];
  if (!oldest) return refreshTop();
  const btn = document.getElementById('loadMoreBtn');
  btn.disabled = true;
  btn.textContent = 'Loading…';
  try {
    const live = await fetchJSON(liveUrl({ before: oldest.rawTs }));
    if (!live.events.length) {
      noMoreOlder = true;
      btn.textContent = 'No more events';
      return;
    }
    const seen = new Set(events.map((e) => e.id));
    const fresh = live.events.filter((e) => !seen.has(e.id));
    events = [...events, ...fresh];
    renderFeed(null);
    btn.textContent = 'Load more';
  } catch (e) {
    console.error(e);
    btn.textContent = 'Load more';
  } finally {
    btn.disabled = false;
  }
}

async function refresh() {
  try {
    await refreshTop();
    setStatusPill(document.getElementById('statusDot'), document.getElementById('statusText'), true, `${isLiveMode ? 'live' : 'loaded'} · updated ${fmtClock(Date.now())}`);
  } catch (e) {
    console.error(e);
    setStatusPill(document.getElementById('statusDot'), document.getElementById('statusText'), false, 'connection issue — retrying');
  } finally {
    secondsLeft = REFRESH_MS / 1000;
  }
}

function resetFeedState() {
  events = [];
  previousTopIds = null;
  noMoreOlder = false;
  document.getElementById('loadMoreBtn').textContent = 'Load more';
}

function switchPlatform(platform) {
  currentPlatform = platform;
  resetFeedState();
  [...document.querySelectorAll('#platformToggle button')].forEach((b) => b.classList.toggle('active', b.dataset.platform === platform));
  refresh();
}

function switchDate(date) {
  currentDate = date;
  resetFeedState();
  refresh();
}

let userFilterDebounce;
function switchUserFilter(value) {
  clearTimeout(userFilterDebounce);
  userFilterDebounce = setTimeout(() => {
    currentUser = value.trim();
    resetFeedState();
    refresh();
  }, 400);
}

async function loadDates() {
  const { today, dates } = await fetchJSON('/api/dates');
  currentDate = currentDate || today;
  const sel = document.getElementById('dateSelect');
  sel.innerHTML = dates
    .map((d) => `<option value="${d}" ${d === currentDate ? 'selected' : ''}>${d === today ? 'Today (live)' : ymdLabel(d)}</option>`)
    .join('');
}

document.getElementById('platformToggle').addEventListener('click', (e) => {
  const btn = e.target.closest('button');
  if (!btn) return;
  switchPlatform(btn.dataset.platform);
});

document.getElementById('dateSelect').addEventListener('change', (e) => switchDate(e.target.value));
document.getElementById('userFilter').addEventListener('input', (e) => switchUserFilter(e.target.value));
document.getElementById('loadMoreBtn').addEventListener('click', loadMore);
document.getElementById('refreshNow').addEventListener('click', () => refresh());

setInterval(() => {
  if (!isLiveMode) return;
  secondsLeft = Math.max(0, secondsLeft - 1);
  document.getElementById('countdown').textContent = secondsLeft;
}, 1000);

loadDates().finally(refresh);
setInterval(() => {
  if (isLiveMode) refresh();
}, REFRESH_MS);
```

### `public/database.html`
```html
<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Zingroll Analytics — Database</title>
<link rel="stylesheet" href="/style.css" />
</head>
<body>
<div class="topnav">
  <div class="brand">Zingroll Analytics</div>
  <nav>
    <a href="/">Dashboard</a>
    <a href="/live.html">Live Events</a>
    <a href="/database.html" class="active">Database</a>
  </nav>
  <div class="spacer"></div>
  <div class="status-pill"><span class="dot" id="statusDot"></span><span id="statusText">connecting…</span></div>
</div>

<main>
  <div class="card">
    <div class="card-head">
      <h3>Tables</h3>
      <div class="toolbar">
        <input class="filter-input" id="tableFilter" placeholder="Filter tables… e.g. events_intraday" />
        <button class="refresh-btn" id="reloadTables">Refresh</button>
      </div>
    </div>
    <div class="scroll-y">
      <table class="data-table">
        <thead>
          <tr><th>Table</th><th>Type</th><th>Rows</th><th>Size</th><th>Last modified</th></tr>
        </thead>
        <tbody id="tablesBody"></tbody>
      </table>
    </div>
    <div class="empty-note" id="tablesEmpty" style="display:none">No tables found.</div>
  </div>

  <div class="card">
    <div class="card-head">
      <h3>Schema <span id="schemaTableName" class="card-note"></span></h3>
    </div>
    <table class="data-table" id="schemaTable">
      <thead>
        <tr><th style="width:40px">#</th><th>Column</th><th>Type</th></tr>
      </thead>
      <tbody id="schemaBody"></tbody>
    </table>
    <div class="empty-note" id="schemaEmpty">Select a table above to see its schema.</div>
  </div>

  <div class="card">
    <div class="card-head">
      <h3>Raw rows <span id="rowsTableName" class="card-note"></span></h3>
      <div class="toolbar">
        <input class="filter-input" id="rowFilter" placeholder="Search within loaded rows…" />
        <select class="limit-select" id="rowLimit">
          <option value="10">10 rows</option>
          <option value="25" selected>25 rows</option>
          <option value="50">50 rows</option>
          <option value="100">100 rows</option>
        </select>
        <button class="refresh-btn" id="reloadRows">Load rows</button>
      </div>
    </div>
    <div class="raw-rows scroll-y" id="rawRows" style="max-height:640px"></div>
    <div class="empty-note" id="rowsEmpty">Select a table above to preview its raw data.</div>
  </div>
</main>

<script src="/shared.js"></script>
<script src="/database.js"></script>
</body>
</html>
```

### `public/database.js`
```js
let allTables = [];
let selectedTable = null;
let currentRows = [];

function classify(name) {
  if (name.startsWith('events_intraday_')) return 'events_intraday';
  if (name.startsWith('events_')) return 'events';
  if (name.startsWith('pseudonymous_users_')) return 'pseudonymous_users';
  if (name.startsWith('users_')) return 'users';
  return 'other';
}

function tableRowHtml(t) {
  const kind = classify(t.name);
  const selected = t.name === selectedTable ? 'selected' : '';
  return `<tr class="table-row ${selected}" data-name="${escapeHtml(t.name)}">
    <td class="strong">${escapeHtml(t.name)}</td>
    <td><span class="type-badge t-${kind}">${kind}</span></td>
    <td>${fmtInt(t.rowCount)}</td>
    <td>${fmtBytes(t.sizeBytes)}</td>
    <td>${t.lastModified ? new Date(t.lastModified).toLocaleString() : '—'}</td>
  </tr>`;
}

function renderTables() {
  const filter = document.getElementById('tableFilter').value.trim().toLowerCase();
  const filtered = filter ? allTables.filter((t) => t.name.toLowerCase().includes(filter)) : allTables;
  document.getElementById('tablesBody').innerHTML = filtered.map(tableRowHtml).join('');
  document.getElementById('tablesEmpty').style.display = filtered.length ? 'none' : 'block';
}

async function loadTables() {
  const rows = await fetchJSON('/api/db/tables');
  allTables = rows;
  renderTables();
}

function renderSchema(cols) {
  document.getElementById('schemaBody').innerHTML = cols
    .map((c) => `<tr><td>${c.position}</td><td class="strong">${escapeHtml(c.name)}</td><td>${escapeHtml(c.type)}</td></tr>`)
    .join('');
  document.getElementById('schemaEmpty').style.display = cols.length ? 'none' : 'block';
}

function summarize(row, idx) {
  const bits = [];
  for (const [k, v] of Object.entries(row)) {
    if (v === null || v === undefined) continue;
    if (typeof v === 'object') continue; // skip structs/arrays in the summary line
    bits.push(`${k}: ${v}`);
    if (bits.length >= 4) break;
  }
  return `Row ${idx + 1}${bits.length ? ' — ' + escapeHtml(bits.join('  ·  ')) : ''}`;
}

function renderRows(filterText) {
  const filter = (filterText || '').trim().toLowerCase();
  const container = document.getElementById('rawRows');
  const filtered = currentRows
    .map((r, i) => ({ r, i }))
    .filter(({ r }) => !filter || JSON.stringify(r).toLowerCase().includes(filter));
  document.getElementById('rowsEmpty').style.display = filtered.length ? 'none' : 'block';
  if (!filtered.length && !currentRows.length) return;
  container.innerHTML = filtered
    .map(({ r, i }) => `<details ${i === 0 ? 'open' : ''}><summary>${summarize(r, i)}</summary><pre class="json-block">${escapeHtml(JSON.stringify(r, null, 2))}</pre></details>`)
    .join('');
}

async function loadSchemaAndRows(name) {
  selectedTable = name;
  renderTables();
  document.getElementById('schemaTableName').textContent = `— ${name}`;
  document.getElementById('rowsTableName').textContent = `— ${name}`;
  document.getElementById('schemaBody').innerHTML = '';
  document.getElementById('schemaEmpty').textContent = 'Loading schema…';
  document.getElementById('schemaEmpty').style.display = 'block';
  document.getElementById('rawRows').innerHTML = '';
  document.getElementById('rowsEmpty').textContent = 'Loading rows…';
  document.getElementById('rowsEmpty').style.display = 'block';

  const limit = document.getElementById('rowLimit').value;
  try {
    const [schema, rows] = await Promise.all([
      fetchJSON(`/api/db/schema?table=${encodeURIComponent(name)}`),
      fetchJSON(`/api/db/rows?table=${encodeURIComponent(name)}&limit=${limit}`),
    ]);
    renderSchema(schema);
    currentRows = rows;
    renderRows(document.getElementById('rowFilter').value);
    setStatusPill(document.getElementById('statusDot'), document.getElementById('statusText'), true, `loaded ${name}`);
  } catch (e) {
    console.error(e);
    document.getElementById('schemaEmpty').textContent = 'Failed to load schema.';
    document.getElementById('rowsEmpty').textContent = 'Failed to load rows.';
    setStatusPill(document.getElementById('statusDot'), document.getElementById('statusText'), false, 'error loading table');
  }
}

document.getElementById('tablesBody').addEventListener('click', (e) => {
  const row = e.target.closest('tr.table-row');
  if (!row) return;
  loadSchemaAndRows(row.dataset.name);
});

document.getElementById('tableFilter').addEventListener('input', renderTables);
document.getElementById('reloadTables').addEventListener('click', loadTables);
document.getElementById('reloadRows').addEventListener('click', () => selectedTable && loadSchemaAndRows(selectedTable));
document.getElementById('rowLimit').addEventListener('change', () => selectedTable && loadSchemaAndRows(selectedTable));
document.getElementById('rowFilter').addEventListener('input', (e) => renderRows(e.target.value));

loadTables()
  .then(() => setStatusPill(document.getElementById('statusDot'), document.getElementById('statusText'), true, 'ready'))
  .catch((e) => {
    console.error(e);
    setStatusPill(document.getElementById('statusDot'), document.getElementById('statusText'), false, 'failed to load tables');
  });
```

## 8. Setup & run instructions

```bash
mkdir -p "project-name/public" && cd "project-name"
# create every file above with its exact content, in this layout
npm start
# → "Dashboard running at http://localhost:8787"
```

Open `http://localhost:8787/` (Dashboard), `http://localhost:8787/live.html` (Live Events),
`http://localhost:8787/database.html` (Database). No `npm install` needed — zero dependencies.

## 9. Known quirks / gotchas discovered building this (don't relitigate these)

1. **The proxy has no CORS headers and 401s its own preflight** — a static page cannot call it
   directly from a browser. The Node proxy server is not optional.
2. **`maxResults` must be passed explicitly on every call** or responses silently truncate at 100
   rows (see §3). This bit us on the Database page's row-limit selector.
3. **`events_intraday_*`'s `_TABLE_SUFFIX` is bare `YYYYMMDD`**, but inside the combined
   `events_*` wildcard the same intraday table's suffix is `intraday_YYYYMMDD` — a plain
   date-range `BETWEEN` on `events_*` silently excludes today. Query the two wildcards separately
   and `UNION ALL`.
3. **"Today" per wall-clock time is not reliable** — GA4's intraday table for a new calendar day
   can take hours to appear. Always discover "today" by querying
   `INFORMATION_SCHEMA.TABLES ... ORDER BY table_name DESC LIMIT 1`, never by computing today's
   date string in application code.
4. **Table/column names can't be bound as query params** — BigQuery only parameterizes values, not
   identifiers. Any user-influenced table name (Database page) must be checked against a strict
   `^[A-Za-z0-9_]+$` regex before string-interpolating it into SQL.
5. **Android event volume is a tiny fraction of iOS's** in this dataset (observed ~0.2%) and
   arrives with much higher latency (observed low-tens-of-minutes vs. sub-30-seconds for iOS) —
   this is upstream SDK/data-pipeline behavior, not something the dashboard can fix. Don't mistake
   a quiet Android feed for a broken one; the "Latest event … Xm ago" tile is the tell.
6. **`npm start`'s child process can outlive `Ctrl+C`** and squat on the port, causing
   `EADDRINUSE` on the next start — the `prestart` script in `package.json` (§7) exists specifically
   to kill whatever's on the configured port before every start.
7. No pie/donut charts anywhere — all part-to-whole breakdowns use ranked horizontal bars instead
   (single hue, length = magnitude), per the design system in §6.
