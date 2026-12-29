import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createGet, overdueSources, refreshJobs } from './external-refresh.mjs';

for (const [header, expected] of [
	[null, 60_000],
	['5', 60_000],
	['120', 120_000],
	['Wed, 04 Nov 2026 00:02:00 GMT', 120_000],
	['invalid', 60_000]
]) {
	test(`429 recovers after Retry-After ${header}`, async () => {
		const waits = [];
		let calls = 0;
		const get = createGet({
			now: () => Date.parse('2026-11-04T00:00:00Z'),
			wait: async (ms) => waits.push(ms),
			fetch: async () =>
				calls++ === 0
					? new Response('', { status: 429, headers: header ? { 'Retry-After': header } : {} })
					: Response.json({ daily: { time: ['2026-11-01'] } })
		});
		assert.deepEqual(await get('https://example.test/weather', { json: true }), {
			daily: { time: ['2026-11-01'] }
		});
		assert.deepEqual(waits, [expected]);
		assert.equal(calls, 2);
	});
}

test('persistent 429 has bounded attempts and increasing backoff', async () => {
	const waits = [];
	let calls = 0;
	const get = createGet({
		wait: async (ms) => waits.push(ms),
		fetch: async () => {
			calls++;
			return new Response('', { status: 429 });
		}
	});
	await assert.rejects(get('https://example.test/weather', { tries: 3 }), { status: 429 });
	assert.equal(calls, 3);
	assert.deepEqual(waits, [60_000, 120_000]);
});

test('historical 404 retries, final 404 remains immediate', async () => {
	let calls = 0;
	const get = createGet({
		wait: async () => {},
		fetch: async () => (++calls % 2 ? new Response('', { status: 404 }) : new Response('recovered'))
	});
	assert.equal(await get('https://example.test/history', { retry404: true }), 'recovered');
	assert.equal(calls, 2);
	await assert.rejects(get('https://example.test/final'), { status: 404 });
	assert.equal(calls, 3);
});

test('failed response body reads retry within the attempt limit', async () => {
	let calls = 0;
	const get = createGet({
		wait: async () => {},
		fetch: async () =>
			++calls === 1
				? {
						ok: true,
						text: async () => {
							throw new Error('body timeout');
						}
					}
				: new Response('complete')
	});
	assert.equal(await get('https://example.test/body'), 'complete');
	assert.equal(calls, 2);
});

test('failed source retains all old files while other sources publish and report', async () => {
	const out = mkdtempSync(join(tmpdir(), 'external-refresh-'));
	const reports = [];
	try {
		writeFileSync(join(out, 'weather-daily.csv'), 'old daily');
		writeFileSync(join(out, 'weather-hourly.csv.gz'), 'old hourly');
		writeFileSync(join(out, 'climate.csv'), 'old climate');
		const failed = await refreshJobs(
			out,
			{
				weather: async (write) => {
					write('weather-daily.csv', 'new daily');
					write('weather-hourly.csv.gz', 'new hourly');
					throw new Error('source down');
				},
				climate: async (write) => write('climate.csv', 'new climate'),
				tide: async (write) => write('tide.csv', 'new tide')
			},
			{ report: (line) => reports.push(line) }
		);
		assert.deepEqual(failed, ['weather']);
		assert.equal(readFileSync(join(out, 'weather-daily.csv'), 'utf8'), 'old daily');
		assert.equal(readFileSync(join(out, 'weather-hourly.csv.gz'), 'utf8'), 'old hourly');
		assert.equal(readFileSync(join(out, 'climate.csv'), 'utf8'), 'new climate');
		assert.equal(readFileSync(join(out, 'tide.csv'), 'utf8'), 'new tide');
		assert.ok(reports.some((line) => line.includes('weather: FAILED')));
		assert.deepEqual(readdirSync(out).sort(), [
			'climate.csv',
			'tide.csv',
			'weather-daily.csv',
			'weather-hourly.csv.gz'
		]);
	} finally {
		rmSync(out, { recursive: true, force: true });
	}
});

test('a source is overdue from the third weekly miss, or without a recorded refresh', () => {
	const last = { tide: '2026-12-29', climate: '2026-12-29' };
	assert.deepEqual(overdueSources(['tide'], last, '2027-01-05'), []);
	assert.deepEqual(overdueSources(['tide'], last, '2027-01-13'), []);
	assert.deepEqual(overdueSources(['tide'], last, '2027-01-18'), ['tide']);
	assert.deepEqual(overdueSources(['new'], last, '2027-01-05'), ['new']);
	assert.deepEqual(overdueSources([], last, '2028-01-01'), []);
});

for (const { name, daysSince, exit, level } of [
	{ name: 'warns about a one-off weather failure', daysSince: 7, exit: 0, level: 'warning' },
	{ name: 'fails when weather is overdue', daysSince: 21, exit: 1, level: 'error' }
]) {
	test(`CLI ${name} and publishes tide data`, async () => {
		const { spawnSync } = await import('node:child_process');
		const { gunzipSync } = await import('node:zlib');
		const out = mkdtempSync(join(tmpdir(), 'external-cli-'));
		const day = (n) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
		try {
			writeFileSync(join(out, 'weather-daily.csv'), 'old weather');
			const status = join(out, 'refresh-status.json');
			writeFileSync(
				status,
				JSON.stringify({ weather: day(daysSince), tide: day(7), school: day(7) })
			);
			const mock = `globalThis.fetch = async (url) => {
				if (url.includes('archive-api.open-meteo.com')) return new Response('', { status: 404 });
				if (url.includes('/h015.csv')) return new Response('2026,11,1,12,1000');
				throw new Error('Unexpected request: ' + url);
			};`;
			const summary = join(out, 'summary.md');
			const output = join(out, 'output.txt');
			const result = spawnSync(
				process.execPath,
				[
					'--import',
					`data:text/javascript,${encodeURIComponent(mock)}`,
					'scripts/fetch-external.mjs',
					'--only=weather,tide'
				],
				{
					encoding: 'utf8',
					env: {
						...process.env,
						EXTERNAL_DIR: out,
						GITHUB_STEP_SUMMARY: summary,
						GITHUB_OUTPUT: output
					}
				}
			);
			assert.equal(result.status, exit, result.stderr);
			assert.match(result.stdout, /weather: FAILED/);
			assert.match(result.stdout, new RegExp(`^::${level}::weather failed`, 'm'));
			assert.match(result.stdout, /tide: refreshed/);
			assert.equal(readFileSync(join(out, 'weather-daily.csv'), 'utf8'), 'old weather');
			assert.match(
				gunzipSync(readFileSync(join(out, 'tide-papeete-hourly.csv.gz'))).toString(),
				/2026-11-01T02,1000/
			);
			assert.match(readFileSync(summary, 'utf8'), /weather: FAILED/);
			assert.match(readFileSync(summary, 'utf8'), /tide: refreshed/);
			assert.equal(readFileSync(output, 'utf8'), 'failed=weather\n');
			// Only the refreshed source gets today's date.
			const saved = JSON.parse(readFileSync(status, 'utf8'));
			assert.equal(saved.weather, day(daysSince));
			assert.ok(saved.tide >= day(1));
			assert.equal(saved.school, day(7));
		} finally {
			rmSync(out, { recursive: true, force: true });
		}
	});
}

test('connection failures name the reason and the host', async () => {
	const get = createGet({
		fetch: async () => {
			throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } });
		},
		wait: async () => {}
	});
	await assert.rejects(get('https://example.test/data?x=1', { tries: 1 }), {
		message: 'fetch failed (ECONNRESET) example.test'
	});
});
