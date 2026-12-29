import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Final OISST lags about two weeks and ERD's mirror up to two more; older than this gets a warning. */
export const OISST_WARN_LAG_DAYS = 30;

/** Published chlorophyll weeks. CoastWatch also answers 404 while it is reloading a dataset. */
export async function readChlorophyllWeeks({ base, get }) {
	const text = await get(`${base}?time%5B(2013-07-28T00:00:00Z):1:(last)%5D`, {
		retry404: true,
		tries: 8
	});
	const times = text.trim().split(/\r?\n/).slice(2);
	if (!times.length || !times.every((t) => /^\d{4}-\d{2}-\d{2}T[\d:]+Z$/.test(t)))
		throw new Error('chlorophyll: unreadable week list');
	return times;
}

/** Reuse complete historical grids so the offshore ring still uses the full time series. */
export async function* readChlorophyllGrids({ base, times, get, sleep, cacheDir }) {
	const box = '%5B(0.0)%5D%5B(-17.20):1:(-17.85)%5D%5B(-150.15):1:(-149.50)%5D';
	const recent = new Set(times.slice(-8));
	const request = (start, end, tries) =>
		get(`${base}?chlor_a%5B(${start}):1:(${end})%5D${box}`, { retry404: true, tries });
	const parse = (csv, expected) => {
		const [header, , ...lines] = csv.trim().split(/\r?\n/);
		const pixels = new Map(expected.map((time) => [time, new Set()]));
		for (const line of lines) {
			const [time, , lat, lon] = line.split(',');
			pixels.get(time)?.add(`${lat}|${lon}`);
		}
		const size = 18 * 19; // Pixel count from the fixed griddap box above.
		if (
			header !== 'time,altitude,latitude,longitude,chlor_a' ||
			lines.length !== expected.length * size ||
			[...pixels.values()].some((keys) => keys.size !== size)
		)
			throw new Error(`chlorophyll: incomplete grid for ${expected.join(', ')}`);
		return lines;
	};
	if (cacheDir) mkdirSync(cacheDir, { recursive: true });
	for (const [start, end] of groupTimes(times, 2)) {
		const expected = start === end ? [start] : [start, end];
		const file =
			cacheDir && !recent.has(end) && join(cacheDir, `${Date.parse(start)}-${Date.parse(end)}.csv`);
		if (file) {
			let cached;
			try {
				cached = parse(readFileSync(file, 'utf8'), expected);
			} catch (err) {
				if (err.code !== 'ENOENT') console.warn(`[external] ${err.message}; refetching ${start}`);
			}
			if (cached) {
				yield* cached;
				continue;
			}
		}
		let csv;
		try {
			csv = await request(start, end, start === end ? 5 : 2);
		} catch (err) {
			if (start === end) throw err;
			console.warn(`[external] ${err.message}; fetching the two weeks separately`);
			await sleep(1000);
			const first = await request(start, start, 5);
			parse(first, [start]);
			await sleep(1000);
			const second = await request(end, end, 5);
			csv = `${first.trim()}\n${parse(second, [end]).join('\n')}\n`;
		}
		const lines = parse(csv, expected);
		if (file) {
			writeFileSync(`${file}.tmp`, csv);
			renameSync(`${file}.tmp`, file);
		}
		yield* lines;
		await sleep(1000);
	}
}

const DAY_MS = 86_400_000;
const isoDay = (t) => new Date(t).toISOString().slice(0, 10);

/** Yearly [start, end] chunks between two ISO dates. */
export function chunks(start, end) {
	const out = [];
	let y = Number(start.slice(0, 4));
	const endY = Number(end.slice(0, 4));
	for (; y <= endY; y++) {
		const s = y === Number(start.slice(0, 4)) ? start : `${y}-01-01`;
		const e = y === endY ? end : `${y}-12-31`;
		out.push([s, e]);
	}
	return out;
}

/** Monthly [start, end] chunks between two ISO dates (PacIOOS CRW yearly requests time out). */
export function monthChunks(start, end) {
	const out = [];
	let t = Date.parse(start);
	const last = Date.parse(end);
	while (t <= last) {
		const s = isoDay(t);
		const y = Number(s.slice(0, 4));
		const m = Number(s.slice(5, 7));
		const monthLast = Date.UTC(y, m, 0); // last calendar day of month m
		const e = isoDay(Math.min(monthLast, last));
		out.push([s, e]);
		t = Date.UTC(y, m, 1); // first day of next month
	}
	return out;
}

/** [first, last] of each run of `size` published time steps (requests by step, not by date). */
export function groupTimes(times, size) {
	const out = [];
	for (let i = 0; i < times.length; i += size)
		out.push([times[i], times[Math.min(i + size, times.length) - 1]]);
	return out;
}

/** Fetch yearly ERDDAP chunks; never publish a silently truncated historical series. */
export async function readSeries({
	base,
	dataset,
	vars,
	lat,
	lon,
	chunks,
	zlev,
	get,
	sleep,
	latest = true
}) {
	const rows = new Map();
	for (const [i, [start, end]] of chunks.entries()) {
		const final = i === chunks.length - 1;
		const select = (v) =>
			`${v}%5B(${start}T12:00:00Z):1:(${final && latest ? 'last' : end + 'T12:00:00Z'})%5D${zlev ? '%5B(0.0)%5D' : ''}%5B(${lat})%5D%5B(${lon})%5D`;
		let text;
		try {
			text = await get(`${base}/griddap/${dataset}.csv?${vars.map(select).join(',')}`, {
				retry404: !final || !latest
			});
		} catch (err) {
			// Only a final chunk with no published observations may be absent. Outages are fatal.
			if (!final || !String(err).includes('404')) throw err;
			console.warn(`[external] ${dataset}: final chunk not published (${start})`);
			continue;
		}
		const [header, , ...lines] = text.trim().split(/\r?\n/);
		const columns = header.split(',');
		for (const v of vars)
			if (!columns.includes(v)) throw new Error(`${dataset}: missing ${v} column`);
		const counts = new Map(vars.map((v) => [v, 0]));
		for (const line of lines) {
			const cells = line.split(',');
			const date = cells[0].slice(0, 10);
			if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`${dataset}: invalid date`);
			const record = {};
			for (const v of vars) {
				const raw = cells[columns.indexOf(v)];
				const n = raw?.trim() ? Number(raw) : NaN;
				record[v] = Number.isFinite(n) ? n : null;
				if (record[v] != null) counts.set(v, counts.get(v) + 1);
			}
			rows.set(date, record);
		}
		for (const [v, n] of counts)
			if (!n) throw new Error(`${dataset}: no finite ${v} values in ${start}–${end}`);
		await sleep(1000);
	}
	for (const v of vars)
		if (![...rows.values()].some((r) => r[v] != null))
			throw new Error(`${dataset}: no finite ${v} values`);
	return rows;
}

/** Contiguous [start, end] runs of sorted ISO dates, split at month ends. */
export function dayRuns(dates) {
	const out = [];
	for (const date of dates) {
		const run = out.at(-1);
		if (run && Date.parse(date) - Date.parse(run[1]) === DAY_MS && date.slice(8) !== '01')
			run[1] = date;
		else out.push([date, date]);
	}
	return out;
}

/**
 * Final daily OISST not yet in the snapshot, from ERD's mirror of NOAA's files. The mirror's own
 * time axis decides what to ask for: NOAA sometimes never finalises a day (15 Nov 2026 exists
 * only as a preliminary file), and ERDDAP answers a request for a missing day with its neighbour.
 * Such days stay blank until they are published; never interpolate or use preliminary values.
 */
export async function readNewOisst({ previous, start, end, get, sleep }) {
	const base = 'https://upwell.pfeg.noaa.gov/erddap';
	const dataset = 'oisst_rclone';
	const text = await get(`${base}/griddap/${dataset}.csv?time%5B(${start}T12:00:00Z):1:(last)%5D`, {
		retry404: true
	});
	const [header, , ...times] = text.trim().split(/\r?\n/);
	if (
		header !== 'time' ||
		!times.length ||
		!times.every((t) => /^\d{4}-\d{2}-\d{2}T12:00:00Z$/.test(t))
	)
		throw new Error('OISST: unreadable time axis');
	const published = new Set(times.map((t) => t.slice(0, 10)));
	const newest = [...published].sort().at(-1);

	const holes = [];
	for (let t = Date.parse(start); t <= Date.parse(newest); t += DAY_MS)
		if (!published.has(isoDay(t)) && !previous.has(isoDay(t))) holes.push(isoDay(t));
	if (holes.length)
		console.warn(`[external] OISST: no final value published for ${holes.join(', ')}; left blank`);
	if (Date.parse(end) - Date.parse(newest) > OISST_WARN_LAG_DAYS * DAY_MS)
		console.warn(`::warning::OISST has published nothing newer than ${newest}`);

	const wanted = [...published].filter((date) => !previous.has(date)).sort();
	const rows = new Map();
	if (wanted.length) {
		// OISST uses 0–360° longitude and a surface dimension.
		const series = await readSeries({
			base,
			dataset,
			vars: ['sst'],
			lat: -17.625,
			lon: 210.125,
			zlev: true,
			chunks: dayRuns(wanted),
			latest: false,
			get,
			sleep
		});
		for (const date of wanted) {
			const record = series.get(date);
			if (!Number.isFinite(record?.sst)) throw new Error(`OISST: missing daily value ${date}`);
			rows.set(date, record);
		}
	}
	console.log(`[external] OISST: ${rows.size} new days (newest published ${newest})`);
	return rows;
}
