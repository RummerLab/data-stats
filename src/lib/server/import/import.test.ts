import { describe, expect, it } from 'vitest';
import { dataset } from '../data';
import { diet } from '../analytics/diet';
import { weatherEvents } from '../analytics/events';
import { topFindings } from '../analytics/findings';
import { seasonRewind } from '../analytics/rewind';
import { schoolDays } from '../holidays';

// DATA_DIR points at samples/fixture (synthetic) and DATABASE_PATH at :memory: (vitest.config.ts).
describe('import of the synthetic fixture', () => {
	const d = dataset();

	it('imports sets, captures and sites', () => {
		// 2021-22: 40 sets; 2022-23: 200, sized for the catch model (#153).
		expect(d.sets.length).toBe(240);
		expect(d.captures.length).toBeGreaterThan(240);
		expect(d.seasons).toEqual(['2021-2022', '2022-2023']);
		const haapiti = d.siteById.get('haapiti')!;
		expect(haapiti.lat).toBeCloseTo(-17.5542, 3);
		expect(haapiti.coordSource).toBe('Logger GPS sheet');
	});

	it('links every capture to its set and computes CPUE', () => {
		expect(d.captures.every((c) => c.setId != null)).toBe(true);
		const withCatch = d.sets.find((s) => (s.nTotal ?? 0) > 0)!;
		expect(withCatch.cpue).toBeCloseTo(withCatch.nTotal! / (withCatch.durationMin! / 60), 6);
		expect(withCatch.sunsetMin).toBeGreaterThan(17 * 60);
		expect(withCatch.moonIllum).toBeGreaterThanOrEqual(0);
	});

	it('links recaptures by tag into individuals', () => {
		const recaptured = d.individuals.filter((i) => i.nCaptures > 1);
		expect(recaptured.length).toBeGreaterThan(0);
		for (const i of recaptured)
			expect(d.captures.filter((c) => c.individualId === i.id).length).toBe(i.nCaptures);
	});

	it('enriches blacktip captures from the curated workbook without adding any', () => {
		const cm = d.captures.filter((c) => c.species === 'Cm' && c.season === '2022-2023');
		expect(cm.length).toBeGreaterThan(50);
		// Every synthetic curated row matches a capture (by tag) and carries its UWC and birthday.
		expect(cm.every((c) => c.uwc != null && c.birthday != null && c.curatedCode)).toBe(true);
		expect(d.captures.filter((c) => c.season === '2021-2022').every((c) => c.uwc == null)).toBe(
			true
		);
		const first = cm.filter((c) => c.birthdayFromUwc === 1);
		expect(first.length).toBeGreaterThan(0);
		for (const c of first) {
			const age = { 1: 6, 2: 18, 3: 30, 4: 36 }[c.uwc!]!;
			expect(Date.parse(c.date!) - Date.parse(c.birthday!)).toBe(age * 86_400_000);
		}
		const withBirthday = d.individuals.filter((i) => i.birthday);
		expect(withBirthday.length).toBe(new Set(cm.map((c) => c.individualId)).size);
		expect(
			d.issues.some((i) => i.category === 'curated' && /matches no capture/.test(i.message))
		).toBe(false);
		// The curated set log is a cross-check only: one summary per season, all sets found.
		const summary = d.issues.filter((i) => /^Curated set log 20/.test(i.message));
		expect(summary.map((i) => i.message.slice(16, 25))).toEqual(['2021-2022', '2022-2023']);
		expect(summary.every((i) => /(\d+) of \1 sets found/.test(i.message))).toBe(true);
	});

	it('imports logger CSVs and joins in-situ temperature to sets', () => {
		expect(d.loggerFiles.map((f) => [f.system, f.siteId, f.siteBasis]).sort()).toEqual([
			['EnvLogger', 'tiki', 'download GPS'],
			['HOBO', 'haapiti', 'file name']
		]);
		expect(d.loggerDaily.filter((r) => r.siteId === 'tiki').length).toBeGreaterThan(80);
		expect(d.loggerDaily.every((r) => r.max <= 40)).toBe(true);
		// UTC EnvLogger times land on local time: warmest hour near 14:00, coolest near 06:00.
		const tiki = d.loggerDiel.filter((r) => r.siteId === 'tiki' && r.month === 10);
		const warmest = tiki.reduce((a, b) => (b.temp > a.temp ? b : a));
		expect(warmest.hour).toBeGreaterThanOrEqual(12);
		expect(warmest.hour).toBeLessThanOrEqual(16);
		const joined = d.sets.filter((s) => s.insituTemp != null);
		expect(joined.length).toBeGreaterThan(5);
		expect(joined.every((s) => s.siteId === 'tiki' || s.siteId === 'haapiti')).toBe(true);
	});

	it('splits crews and keeps notes', () => {
		expect(d.crew.length).toBeGreaterThanOrEqual(40);
		expect(d.notes.some((n) => n.text.includes('ray swimming'))).toBe(true);
	});

	it('reads gastric lavage columns (#40)', () => {
		const checked = d.captures.filter((c) => c.stomach != null);
		expect(checked.length).toBeGreaterThan(5);
		expect(checked.every((c) => c.species === 'Cm' && c.lavage === 1)).toBe(true);
		expect(new Set(checked.map((c) => c.stomach))).toEqual(new Set(['empty', 'traces', 'full']));
		// "no sample" and "na" are not contents; only the full stomachs name food.
		const named = d.captures.filter((c) => c.stomachContents);
		expect(named.every((c) => c.stomach === 'full' && c.stomachContents === 'small fish')).toBe(
			true
		);
		const r = diet(d)!;
		expect(r.nCm).toBe(checked.length);
		expect(r.prey.map((p) => p.key)).toEqual(['fish']);
	});

	it('loads cyclone tracks and heavy-rain days (#24)', () => {
		// external/ is the committed public snapshot, not synthetic data.
		expect(d.cyclones.length).toBeGreaterThan(10);
		const ev = weatherEvents(d)!;
		const niko = ev.storms.find((s) => s.name === 'Niko');
		expect(niko?.date).toBe('2015-01-21');
		expect(niko!.distKm).toBeLessThan(200);
		expect(ev.byMonth).toHaveLength(12);
		expect(ev.heavyDays).toBe(ev.byMonth.reduce((a, b) => a + b, 0));
		expect(ev.threshold).toBeGreaterThan(20);
	});

	it('loads French Polynesia school holidays (#25)', () => {
		// external/ is the committed public snapshot (official calendars), not synthetic data.
		const years = new Set(d.schoolHolidays.map((b) => b.schoolYear));
		for (let y = 2013; y <= 2025; y++) expect(years.has(`${y}-${y + 1}`)).toBe(true);
		const days = schoolDays(d.schoolHolidays);
		expect(days.get('2014-12-25')).toBe('Christmas break');
		expect(days.get('2023-11-01')).toBe('November break');
		expect(days.has('2023-10-02')).toBe(false);
		for (const b of d.schoolHolidays) expect(b.start <= b.end).toBe(true);
	});

	it('loads offshore chlorophyll and joins it to sets (#23)', () => {
		// external/ is the committed public satellite snapshot, not synthetic data.
		const weeks = d.chlorophyll.filter((w) => w.chl != null);
		expect(weeks.length).toBeGreaterThan(500);
		// Open South Pacific water: well under 1 mg/m³. Coastal pixels would push this up.
		for (const w of weeks) expect(w.chl!).toBeLessThan(0.5);
		const set = d.sets.find((s) => s.date && s.chl != null)!;
		const t = Date.parse(`${set.date}T00:00:00Z`);
		const week = weeks.find(
			(w) => Math.abs(Date.parse(`${w.date}T00:00:00Z`) - t) <= 3 * 86_400_000
		);
		expect(set.chl).toBe(week?.chl);
	});

	it('computes findings without throwing', () => {
		expect(topFindings(d).length).toBeGreaterThan(3);
	});

	it('builds a season rewind', () => {
		const ids = seasonRewind(d, '2021-2022').map((f) => f.id);
		expect(ids).toContain('rewind-busiest');
		expect(ids).toContain('rewind-cpue');
		expect(ids).toContain('rewind-crew');
	});
});
