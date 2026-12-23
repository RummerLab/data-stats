import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
	readSeries,
	validateDaily,
	chunks,
	monthChunks,
	previousChunk,
	groupTimes,
	readChlorophyllGrids,
	readChlorophyllWeeks,
	readOisst,
	OISST_MAX_LAG_DAYS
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

test('daily validation rejects holes and stale tails', () => {
	const rows = new Map([
		['2013-08-01', { sst: 25 }],
		['2013-08-03', { sst: 26 }]
	]);
	assert.throws(() => validateDaily(rows, 'sst', '2013-08-01', '2013-08-04'), /missing daily/);
	assert.throws(() => validateDaily(rows, 'sst', '2013-08-01', '2014-01-01'), /stale/);
	rows.set('2013-08-02', { sst: 25.5 });
	assert.doesNotThrow(() => validateDaily(rows, 'sst', '2013-08-01', '2013-08-04'));
});

test('daily validation allows only holes the mirror has not published yet', () => {
	const rows = new Map([
		['2013-08-01', { sst: 25 }],
		['2013-08-02', { sst: null }],
		['2013-08-03', { sst: 26 }]
	]);
	const check = (pendingAfter) =>
		validateDaily(rows, 'sst', '2013-08-01', '2013-08-04', { pendingAfter });
	assert.doesNotThrow(() => check('2013-08-01'));
	assert.throws(() => check('2013-08-02'), /missing daily value 2013-08-02/);
	assert.throws(() => check(undefined), /missing daily/);
});

test('bounded mirror recovery requests only the missing date', async () => {
	let url;
	await readSeries({
		...options,
		chunks: [['2013-08-01', '2013-08-01']],
		latest: false,
		get: async (u) => {
			url = u;
			return csv('25');
		}
	});
	assert.ok(!url.includes('(last)'));
	assert.ok(url.includes('(2013-08-01T12:00:00Z):1:(2013-08-01T12:00:00Z)'));
});

for (const end of ['2027-01-01', '2027-01-17', '2027-01-18']) {
	test(`publication lag across New Year (${end}) retains the published December tail`, async () => {
		const last = new Date(Date.parse(end) - OISST_MAX_LAG_DAYS * 86400000)
			.toISOString()
			.slice(0, 10);
		const start = '2026-12-01';
		const rows = await readSeries({
			...options,
			chunks: chunks(start, end, OISST_MAX_LAG_DAYS),
			get: async (url) => {
				const [, from, stop] = decodeURIComponent(url).match(/\[\(([^)]+)\):1:\(([^)]+)\)\]/);
				const until = stop === 'last' ? last : stop.slice(0, 10);
				if (from.slice(0, 10) > last || until > last) throw new Error('404 outside time axis');
				const lines = [];
				for (let t = Date.parse(from); t <= Date.parse(until + 'T12:00:00Z'); t += 86400000)
					lines.push(`${new Date(t).toISOString()},0,-17.625,210.125,25`);
				return csv('25').split('\n').slice(0, 2).join('\n') + '\n' + lines.join('\n');
			}
		});
		assert.doesNotThrow(() => validateDaily(rows, 'sst', start, end));
		assert.equal([...rows.keys()].sort().at(-1), last);
	});
}

test('time groups cover every published step once, with a short last group', () => {
	const times = ['2023-06-04', '2023-06-11', '2023-06-18', '2023-06-25', '2023-07-09'];
	assert.deepEqual(groupTimes(times, 2), [
		['2023-06-04', '2023-06-11'],
		['2023-06-18', '2023-06-25'],
		['2023-07-09', '2023-07-09']
	]);
	assert.deepEqual(groupTimes([], 2), []);
});

test('monthChunks splits years into calendar months and merges a lag window', () => {
	assert.deepEqual(monthChunks('2013-08-01', '2013-10-15'), [
		['2013-08-01', '2013-08-31'],
		['2013-09-01', '2013-09-30'],
		['2013-10-01', '2013-10-15']
	]);
	assert.deepEqual(monthChunks('2026-12-20', '2027-01-10', OISST_MAX_LAG_DAYS), [
		['2026-12-20', '2027-01-10']
	]);
});

test('previousChunk keeps published OISST days and leaves known gaps null', () => {
	const previous = new Map([
		['2013-08-01', 25.1],
		['2013-08-03', 25.3]
	]);
	const kept = previousChunk(previous, '2013-08-01', '2013-08-03');
	assert.equal(kept.get('2013-08-01').sst, 25.1);
	assert.equal(kept.get('2013-08-02').sst, null);
	assert.equal(kept.get('2013-08-03').sst, 25.3);
	assert.equal(previousChunk(new Map(), '2013-08-01', '2013-08-03'), null);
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

/** ERD refuses every connection; PSL answers with `value` except on `without`. */
function blockedErd({ value = 26, without } = {}) {
	const urls = [];
	const get = async (url) => {
		urls.push(url);
		if (url.includes('.pfeg.noaa.gov')) throw new Error('fetch failed');
		const [, start, end] = url.match(/time_start=([\d-]{10}).*time_end=([\d-]{10})/);
		return [
			'time,station,latitude[unit="degrees_north"],longitude[unit="degrees_east"],sst[unit="degC"]',
			...[...daily(start, end, value)]
				.filter(([date]) => date !== without)
				.map(([date, v]) => `${date}T00:00:00Z,Grid,-17.625,-149.875,${v}`)
		].join('\n');
	};
	return { get, urls };
}

test('a blocked ERD costs one request, then PSL fills only missing final days', async () => {
	const { get, urls } = blockedErd();
	const previous = daily('2013-08-01', '2026-11-14', 25);
	const rows = await readOisst({
		previous,
		start: '2013-08-01',
		end: '2026-12-20',
		get,
		sleep: async () => {}
	});
	assert.equal(urls.filter((url) => url.includes('.pfeg.noaa.gov')).length, 1);
	assert.equal(urls.length, 2);
	assert.equal(rows.get('2026-11-14').sst, 25);
	assert.equal(rows.get('2026-11-15').sst, 26);
	assert.equal([...rows.keys()].sort().at(-1), '2026-11-20');
});

test('the PSL fallback skips the new year file until its days are final', async () => {
	const { get, urls } = blockedErd();
	const read = (end) =>
		readOisst({
			previous: daily('2026-08-01', '2026-11-30', 25),
			start: '2026-08-01',
			end,
			get,
			sleep: async () => {}
		});
	await read('2027-01-04');
	assert.ok(!urls.some((url) => url.includes('sst.day.mean.2027')));
	await read('2027-02-03');
	assert.ok(urls.some((url) => url.includes('sst.day.mean.2027')));
});

test('the PSL fallback fails on a missing day', async () => {
	for (const options of [{ without: '2026-11-16' }, { value: -9.96921e36 }])
		await assert.rejects(
			readOisst({
				previous: daily('2026-08-01', '2026-11-14', 25),
				start: '2026-08-01',
				end: '2026-12-20',
				get: blockedErd(options).get,
				sleep: async () => {}
			}),
			/PSL OISST: missing daily value/
		);
});

test('a chlorophyll pair that loses its connection is fetched week by week', async () => {
	const times = chlorophyllOptions.times.slice(0, 2);
	const get = async (url) => {
		const [, start, end] = decodeURIComponent(url).match(/\[\(([^)]+)\):1:\(([^)]+)\)\]/);
		if (start !== end) throw new Error('fetch failed');
		return chlorophyllCsv([start]);
	};
	assert.equal((await collectChlorophyll({ times, get })).length, 2 * 342);
});
