import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const OISST_MAX_LAG_DAYS = 17;

/**
 * PSL's copy carries preliminary values that change when the final product replaces them. On
 * 22 Dec 2026 it differed from the final series up to 23 days back, so only older days are used.
 */
export const PSL_FINAL_AFTER_DAYS = 30;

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

/** Merge trailing chunks so the request ending at `last` covers the publication-lag window. */
function mergeLagWindow(out, end, lagDays) {
	if (!lagDays) return out;
	const earliest = Date.parse(end) - lagDays * DAY_MS;
	while (out.length > 1 && Date.parse(out.at(-1)[0]) > earliest) {
		const tail = out.pop();
		out.at(-1)[1] = tail[1];
	}
	return out;
}

/** Yearly [start, end] chunks between two ISO dates. */
export function chunks(start, end, lagDays = 0) {
	const out = [];
	let y = Number(start.slice(0, 4));
	const endY = Number(end.slice(0, 4));
	for (; y <= endY; y++) {
		const s = y === Number(start.slice(0, 4)) ? start : `${y}-01-01`;
		const e = y === endY ? end : `${y}-12-31`;
		out.push([s, e]);
	}
	// Keep the entire publication-lag window in the request ending at `last`.
	// In early January, December 31 may still be outside the published time axis.
	return mergeLagWindow(out, end, lagDays);
}

/** Monthly [start, end] chunks between two ISO dates (PacIOOS CRW yearly requests time out). */
export function monthChunks(start, end, lagDays = 0) {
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
	return mergeLagWindow(out, end, lagDays);
}

/**
 * Copy published OISST values for [start, end]. Days the snapshot already lacked stay null so
 * gap recovery can still ask the mirror. Returns null when the snapshot has nothing in range.
 * Used when a historical OISST chunk is blocked (403) or times out.
 */
export function previousChunk(previous, start, end) {
	const out = new Map();
	let n = 0;
	for (let t = Date.parse(start); t <= Date.parse(end); t += DAY_MS) {
		const date = isoDay(t);
		const v = previous.get(date);
		if (Number.isFinite(v)) {
			out.set(date, { sst: v });
			n++;
		} else out.set(date, { sst: null });
	}
	return n ? out : null;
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

/** OISST must be continuous; allow two weeks for the final product plus three days for its ERDDAP mirror. */
export function validateDaily(rows, variable, start, end, { pendingAfter } = {}) {
	const dates = [...rows.keys()].sort();
	const last = dates.at(-1);
	const day = 86400000;
	if (!last || Date.parse(end) - Date.parse(last) > OISST_MAX_LAG_DAYS * day)
		throw new Error('OISST: stale or absent series');
	for (let t = Date.parse(start); t <= Date.parse(last); t += day) {
		const date = new Date(t).toISOString().slice(0, 10);
		// A hole after the mirror's newest day can't be recovered yet: it stays blank until a
		// later run. Older holes are outages.
		if (pendingAfter && date > pendingAfter) continue;
		if (!Number.isFinite(rows.get(date)?.[variable]))
			throw new Error(`OISST: missing daily value ${date}`);
	}
}

/**
 * Daily OISST since `start`. ERD's ERDDAP hosts (*.pfeg.noaa.gov) can be unreachable for a whole
 * run, so when they fail the missing days come from NOAA PSL's copy instead.
 */
export async function readOisst({ previous, start, end, get, sleep }) {
	try {
		return await readErdOisst({ previous, start, end, get, sleep });
	} catch (err) {
		console.warn(`[external] OISST: ERD unavailable (${err.message}); trying NOAA PSL`);
		return await readPslOisst({ previous, start, end, get, sleep });
	}
}

/** ERD's aggregation, with its gaps recovered from ERD's own mirror. */
async function readErdOisst({ previous, start: first, end, get, sleep }) {
	const chunkList = chunks(first, end, OISST_MAX_LAG_DAYS);
	const rows = new Map();
	// The newest chunk goes first: it is the only one that must succeed, so an outage
	// shows in a minute or so instead of retrying every historical year. Historical chunks that
	// fail keep the previous snapshot when it has any values in that range.
	for (const [i, [start, stop]] of [...chunkList.entries()].reverse()) {
		const final = i === chunkList.length - 1;
		try {
			// OISST uses 0–360° longitude and a surface zlev dimension.
			const part = await readSeries({
				base: 'https://coastwatch.pfeg.noaa.gov/erddap',
				dataset: 'ncdcOisst21Agg',
				vars: ['sst'],
				lat: -17.625,
				lon: 210.125,
				zlev: true,
				chunks: [[start, stop]],
				latest: final,
				get,
				sleep
			});
			for (const [date, record] of part) rows.set(date, record);
		} catch (err) {
			if (final) throw err;
			const kept = previousChunk(previous, start, stop);
			if (!kept) throw err;
			console.warn(
				`[external] OISST ${start}–${stop}: kept previous snapshot (${err.message ?? err})`
			);
			for (const [date, record] of kept) rows.set(date, record);
		}
	}
	// The legacy aggregation omits some archived dates. Recover those from NOAA's
	// complete OISST v2.1 final-product mirror, never interpolate or invent values.
	// If upwell refuses, a gap day keeps the value an earlier run recovered from that mirror.
	const mirror = 'https://upwell.pfeg.noaa.gov/erddap/griddap/oisst_rclone.csv';
	// The mirror lags too: a hole after its newest day stays blank until a later run fills it.
	let mirrorLast;
	try {
		const newest = (await get(`${mirror}?time%5B(last)%5D`)).trim().split(/\r?\n/)[2] ?? '';
		if (/^\d{4}-\d{2}-\d{2}T/.test(newest)) mirrorLast = newest.slice(0, 10);
	} catch (err) {
		console.warn(`[external] oisst_rclone: newest day unknown (${err.message})`);
	}
	const last = [...rows.keys()].sort().at(-1);
	for (let t = Date.parse(first); t <= Date.parse(last); t += DAY_MS) {
		const date = isoDay(t);
		if (rows.get(date)?.sst != null) continue;
		if (mirrorLast && date > mirrorLast) {
			const kept = previous.get(date);
			console.warn(
				`[external] OISST ${date}: not in the mirror yet (newest ${mirrorLast}); ${kept == null ? 'left blank' : 'kept previous snapshot value'}`
			);
			rows.set(date, { sst: kept ?? null });
			continue;
		}
		let recovered;
		try {
			const series = await readSeries({
				base: 'https://upwell.pfeg.noaa.gov/erddap',
				dataset: 'oisst_rclone',
				vars: ['sst'],
				lat: -17.625,
				lon: 210.125,
				zlev: true,
				chunks: [[date, date]],
				latest: false,
				get,
				sleep
			});
			recovered = series.get(date);
		} catch (err) {
			if (!previous.has(date)) throw err;
			console.warn(`[external] OISST ${date}: kept previous snapshot value (${err.message})`);
			recovered = { sst: previous.get(date) };
		}
		rows.set(date, recovered);
	}
	validateDaily(rows, 'sst', first, end, { pendingAfter: mirrorLast });
	return rows;
}

/**
 * NOAA PSL's yearly files of the same product and grid cell. Published values are kept as they
 * are and only missing days old enough to be final are added. Every such day must be present.
 */
async function readPslOisst({ previous, start, end, get, sleep }) {
	const rows = new Map([...previous].map(([date, sst]) => [date, { sst }]));
	const cutoff = isoDay(Date.parse(end) - PSL_FINAL_AFTER_DAYS * DAY_MS);
	const missing = [];
	for (let t = Date.parse(start); t <= Date.parse(cutoff); t += DAY_MS)
		if (!previous.has(isoDay(t))) missing.push(isoDay(t));
	for (const year of new Set(missing.map((date) => date.slice(0, 4)))) {
		const wanted = missing.filter((date) => date.startsWith(year));
		const text = await get(
			`https://psl.noaa.gov/thredds/ncss/grid/Datasets/noaa.oisst.v2.highres/sst.day.mean.${year}.nc` +
				`?var=sst&latitude=-17.625&longitude=210.125&time_start=${wanted[0]}T00:00:00Z` +
				`&time_end=${wanted.at(-1)}T23:59:59Z&accept=csv`
		);
		const [header, ...lines] = text.trim().split(/\r?\n/);
		if (!/^time,.*,sst\[unit="degC"\]$/.test(header))
			throw new Error('PSL OISST: unexpected header');
		const values = new Map(
			lines.map((line) => {
				const cells = line.split(',');
				return [cells[0].slice(0, 10), cells.at(-1).trim() ? Number(cells.at(-1)) : NaN];
			})
		);
		for (const date of wanted) {
			const sst = values.get(date);
			// The file's missing value is −9.97e36.
			if (!(sst > -3 && sst < 45)) throw new Error(`PSL OISST: missing daily value ${date}`);
			rows.set(date, { sst });
		}
		await sleep(1000);
	}
	console.log(`[external] OISST: added ${missing.length} days from NOAA PSL (final to ${cutoff})`);
	return rows;
}
