import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
	readSeries,
	monthChunks,
	groupTimes,
	readChlorophyllGrids,
	readChlorophyllWeeks,
	readNewOisst,
	dayRuns
} from './erddap.mjs';
import { createGet } from './external-refresh.mjs';
const csv = (value) =>
	`time,zlev,latitude,longitude,sst\nUTC,m,degrees_north,degrees_east,degree_C\n2013-08-01T12:00:00Z,0,-17.625,210.125,${value}\n`;
const options = {
	base: 'https://example.test',
	dataset: 'oisst',
	vars: ['sst'],
	lat: -17.625,
	lon: 210.125,
	zlev: true,
	chunks: [
		['2013-08-01', '2013-12-31'],
		['2014-01-01', '2014-02-01']
	],
	sleep: async () => {}
};
test('uses zlev and 0–360 longitude, and parses finite values', async () => {
	let url;
	const rows = await readSeries({
		...options,
		get: async (u) => {
			url = u;
			return csv('25.8');
		}
	});
	assert.equal(rows.get('2013-08-01').sst, 25.8);
	assert.ok(url.includes('%5B(0.0)%5D'));
	assert.ok(url.includes('(210.125)'));
});
test('historical errors fail even for 404', async () => {
	await assert.rejects(
		readSeries({
			...options,
			get: async () => {
				throw new Error('404');
			}
		})
	);
});
test('final outages fail instead of publishing gaps', async () => {
	let n = 0;
	await assert.rejects(
		readSeries({
			...options,
			get: async () => {
				if (n++) throw new Error('503');
				return csv('25');
			}
		})
	);
});
test('final publication lag may be skipped after valid historical data', async () => {
	let n = 0;
	const rows = await readSeries({
		...options,
		get: async () => {
			if (n++) throw new Error('404');
			return csv('25');
		}
	});
	assert.equal(rows.size, 1);
});
for (const value of ['NaN', ''])
	test(`rejects all-missing chunk (${value})`, async () => {
		await assert.rejects(readSeries({ ...options, get: async () => csv(value) }), /no finite/);
	});
test('rejects completely absent series', async () => {
	await assert.rejects(
		readSeries({
			...options,
			chunks: [options.chunks[1]],
			get: async () => {
				throw new Error('404');
			}
		}),
		/no finite/
	);
});

test('time groups cover every published step once, with a short last group', () => {
	const times = ['2023-06-04', '2023-06-11', '2023-06-18', '2023-06-25', '2023-07-09'];
	assert.deepEqual(groupTimes(times, 2), [
		['2023-06-04', '2023-06-11'],
		['2023-06-18', '2023-06-25'],
		['2023-07-09', '2023-07-09']
	]);
	assert.deepEqual(groupTimes([], 2), []);
});

test('monthChunks splits years into calendar months', () => {
	assert.deepEqual(monthChunks('2013-08-01', '2013-10-15'), [
		['2013-08-01', '2013-08-31'],
		['2013-09-01', '2013-09-30'],
		['2013-10-01', '2013-10-15']
	]);
});

const chlorophyllOptions = {
	base: 'https://example.test/chlorophyll.csv',
	sleep: async () => {},
	times: Array.from({ length: 10 }, (_, i) =>
		new Date(Date.UTC(2020, 0, 15 + 7 * i, 12)).toISOString().replace('.000', '')
	)
};

function chlorophyllCsv(times, pixelCount = 342) {
	return [
		'time,altitude,latitude,longitude,chlor_a',
		'UTC,m,degrees_north,degrees_east,mg m^-3',
		...times.flatMap((time) =>
			Array.from(
				{ length: pixelCount },
				(_, i) =>
					`${time},0,${-17.2 - Math.floor(i / 19) * 0.0375},${-150.15 + (i % 19) * 0.0375},0.12`
			)
		)
	].join('\n');
}

async function collectChlorophyll(options) {
	const lines = [];
	for await (const line of readChlorophyllGrids({ ...chlorophyllOptions, ...options }))
		lines.push(line);
	return lines;
}

test('chlorophyll splits a failed pair and resumes from completed historical grids after a later outage', async (t) => {
	const cacheDir = mkdtempSync(join(tmpdir(), 'chlorophyll-'));
	t.after(() => rmSync(cacheDir, { recursive: true, force: true }));
	const [first, second, third] = chlorophyllOptions.times;
	const unavailable = Object.assign(new Error('503 from CoastWatch'), { status: 503 });
	const requests = [];
	let outage = true;
	const get = async (url, { tries }) => {
		const [, start, end] = decodeURIComponent(url).match(/\[\(([^)]+)\):1:\(([^)]+)\)\]/);
		requests.push([start, end, tries]);
		if (outage && ((start === first && end === second) || start === third)) throw unavailable;
		return chlorophyllCsv(start === end ? [start] : [start, end]);
	};
	await assert.rejects(collectChlorophyll({ cacheDir, get }), unavailable);
	assert.deepEqual(requests.slice(0, 3), [
		[first, second, 2],
		[first, first, 5],
		[second, second, 5]
	]);

	outage = false;
	requests.length = 0;
	const lines = await collectChlorophyll({ cacheDir, get });
	assert.equal(lines.length, chlorophyllOptions.times.length * 342);
	assert.equal(lines[0].split(',')[0], first);
	assert.equal(requests.length, 4);
	assert.equal(requests[0][0], third);
});

test('chlorophyll fails when a response is missing part of a grid', async () => {
	const times = chlorophyllOptions.times.slice(0, 2);
	await assert.rejects(
		collectChlorophyll({ times, get: async () => chlorophyllCsv(times, 341) }),
		/incomplete grid/
	);
});

test('the chlorophyll week list survives a passing 404', async () => {
	const replies = [
		new Response('', { status: 404 }),
		new Response('time\nUTC\n2013-07-30T12:00:00Z\n2013-08-06T12:00:00Z\n')
	];
	const get = createGet({ fetch: async () => replies.shift(), wait: async () => {} });
	assert.deepEqual(await readChlorophyllWeeks({ base: 'https://example.test/chl.csv', get }), [
		'2013-07-30T12:00:00Z',
		'2013-08-06T12:00:00Z'
	]);
});

/** Every day from start to end, all at one value. */
function daily(start, end, value) {
	const out = new Map();
	for (let t = Date.parse(start); t <= Date.parse(end); t += 86_400_000)
		out.set(new Date(t).toISOString().slice(0, 10), value);
	return out;
}

test('a chlorophyll pair that loses its connection is fetched week by week', async () => {
	const times = chlorophyllOptions.times.slice(0, 2);
	const get = async (url) => {
		const [, start, end] = decodeURIComponent(url).match(/\[\(([^)]+)\):1:\(([^)]+)\)\]/);
		if (start !== end) throw new Error('fetch failed');
		return chlorophyllCsv([start]);
	};
	assert.equal((await collectChlorophyll({ times, get })).length, 2 * 342);
});

/** ERD's mirror: `published` maps each day on its time axis to a value. */
function oisstMirror(published) {
	const requests = [];
	const axis = [...published.keys()];
	const get = async (url) => {
		if (url.includes('.csv?time'))
			return ['time', 'UTC', ...axis.map((d) => `${d}T12:00:00Z`)].join('\n');
		const [, from, to] = decodeURIComponent(url).match(/\[\(([\d-]{10})[^)]*\):1:\(([\d-]{10})/);
		requests.push([from, to]);
		// Like ERDDAP, a request for a day off the axis would answer with its neighbour.
		const nearest = (day) =>
			axis.reduce((a, b) =>
				Math.abs(Date.parse(b) - Date.parse(day)) < Math.abs(Date.parse(a) - Date.parse(day))
					? b
					: a
			);
		return [
			'time,depth,latitude,longitude,sst',
			'UTC,m,degrees_north,degrees_east,degree_C',
			...axis
				.filter((d) => d >= nearest(from) && d <= nearest(to))
				.map((d) => `${d}T12:00:00Z,0,-17.625,210.125,${published.get(d)}`)
		].join('\n');
	};
	return { get, requests };
}
const readMirror = (get, previous, start = '2026-11-01') =>
	readNewOisst({ previous, start, end: '2026-12-27', get, sleep: async () => {} });

test('OISST adds later days around one that NOAA never finalised', async () => {
	const published = daily('2026-11-01', '2026-12-07', 26);
	published.delete('2026-11-15');
	const { get, requests } = oisstMirror(published);
	const rows = await readMirror(get, daily('2026-11-01', '2026-11-14', 25));
	assert.deepEqual(requests, [
		['2026-11-16', '2026-11-30'],
		['2026-12-01', '2026-12-07']
	]);
	assert.equal(rows.size, 22);
	assert.ok(!rows.has('2026-11-15'));
	assert.ok(!rows.has('2026-11-14'));
});

test('OISST fills an old hole once NOAA publishes it', async () => {
	const { get, requests } = oisstMirror(daily('2026-11-01', '2026-12-07', 26));
	const previous = daily('2026-11-01', '2026-12-07', 25);
	previous.delete('2026-11-15');
	assert.deepEqual([...(await readMirror(get, previous))], [['2026-11-15', { sst: 26 }]]);
	assert.deepEqual(requests, [['2026-11-15', '2026-11-15']]);
});

test('OISST never touches published values, even when the time axis is cut short', async () => {
	const { get, requests } = oisstMirror(daily('2026-11-01', '2026-11-03', 26));
	const rows = await readMirror(get, daily('2026-11-01', '2026-11-20', 25));
	assert.equal(rows.size, 0);
	assert.equal(requests.length, 0);
});

test('OISST builds an empty snapshot from the start', async () => {
	const { get } = oisstMirror(daily('2026-11-01', '2026-12-07', 26));
	assert.equal((await readMirror(get, new Map())).size, 37);
});

test('OISST fails on a published day without a value and on an unreadable time axis', async () => {
	const published = daily('2026-11-01', '2026-12-07', 26);
	published.set('2026-11-20', 'NaN');
	await assert.rejects(
		readMirror(oisstMirror(published).get, new Map()),
		/missing daily value 2026-11-20/
	);
	await assert.rejects(
		readMirror(async () => '<html></html>', new Map()),
		/unreadable time axis/
	);
});

test('dayRuns splits at gaps and month ends', () => {
	assert.deepEqual(dayRuns(['2026-11-28', '2026-11-30', '2026-12-01', '2026-12-02']), [
		['2026-11-28', '2026-11-28'],
		['2026-11-30', '2026-11-30'],
		['2026-12-01', '2026-12-02']
	]);
});
