import { describe, expect, it } from 'vitest';
import type { Dataset } from '../data';
import {
	AGE_FIRST_MIN,
	FROM_BIRTH_GROUPS,
	ageAtFirstCapture,
	ageAtLastCapture,
	birthTiming,
	birthTimingEffects,
	gestationSst,
	RECRUIT_FIRST_DAY,
	growthFromBirth,
	recruitment,
	sizeAtBirthSst,
	uwcAtRecapture,
	uwcBirthdays
} from './birthdays';

const cap = (individualId: string, date: string, uwc: number | null, extra = {}) =>
	({
		species: 'Cm',
		kind: 'field',
		season: '2022-2023',
		individualId,
		date,
		uwc,
		captureMin: null,
		toLab: null,
		...extra
	}) as unknown as Dataset['captures'][number];

describe('uwcAtRecapture', () => {
	it('follows pups first caught at UWC 1 until a lab stay', () => {
		const d = {
			individuals: [{ id: 'A' }, { id: 'B' }, { id: 'C' }, { id: 'D', conflict: 'sex' }],
			labSharks: [{ individualId: 'C', arrivalDate: '2022-11-20', releaseDate: '2022-11-25' }],
			captures: [
				// A: UWC 1, then UWC 2 after 10 days, UWC 4 after 30 days; same-day repeat ignored.
				cap('A', '2022-11-01', 1),
				cap('A', '2022-11-01', 1),
				cap('A', '2022-11-11', 2),
				cap('A', '2022-12-01', 4),
				// B: first scored at UWC 3, so not an anchor.
				cap('B', '2022-11-01', 3),
				cap('B', '2022-11-15', 4),
				// C: second capture is after a lab stay, so dropped.
				cap('C', '2022-11-10', 1),
				cap('C', '2022-11-30', 3),
				// D: identity conflict.
				cap('D', '2022-11-01', 1),
				cap('D', '2022-11-20', 4),
				// Lemons and captures without a class are ignored.
				cap('A', '2022-11-20', null),
				cap('E', '2022-11-01', 1, { species: 'Na' }),
				cap('E', '2022-11-20', 4, { species: 'Na' })
			] as Dataset['captures']
		} as unknown as Pick<Dataset, 'captures' | 'individuals' | 'labSharks'>;
		const r = uwcAtRecapture(d);
		expect(r.n).toBe(2);
		expect(r.pups).toBe(1);
		// 10 days → first bin (UWC 2); 30 days → 28–34 bin (UWC 4).
		expect(r.counts[1][0]).toBe(1);
		expect(r.counts[3][3]).toBe(1);
		expect(r.counts.flat().reduce((a, b) => a + b, 0)).toBe(2);
		// Halfway between the class ages (6, 18, 30, 36 d), counted from a UWC 1 capture.
		expect(r.expectUwc3).toBe(18);
		expect(r.expectUwc4).toBe(27);
	});
});

describe('growthFromBirth', () => {
	it('plots length against age for pups with a UWC 1–3 birthday', () => {
		const tl = (tlMm: number, birthday: string | null = null) => ({ tlMm, birthday });
		const d = {
			individuals: [
				{ id: 'A', birthday: '2022-10-26' },
				{ id: 'B', birthday: '2022-09-26' },
				{ id: 'C', birthday: '2022-10-01' },
				{ id: 'D', birthday: '2022-10-26', conflict: 'sex' }
			],
			labSharks: [{ individualId: 'C', arrivalDate: '2022-11-20', releaseDate: '2022-11-25' }],
			captures: [
				// A: scored at UWC 1 (6 days old), then 30 and 60 days later.
				cap('A', '2022-11-01', 1, tl(560, '2022-10-26')),
				cap('A', '2022-12-01', 4, tl(570, '2022-10-26')),
				cap('A', '2022-12-31', 4, tl(580, '2022-10-26')),
				// B: birthday from a healed wound, so left out.
				cap('B', '2022-11-01', 4, tl(600, '2022-09-26')),
				// C: an earlier capture with no class (before the birthday), then a lab stay.
				cap('C', '2022-09-01', null, tl(540)),
				cap('C', '2022-10-31', 3, tl(590, '2022-10-01')),
				cap('C', '2022-12-15', 4, tl(640, '2022-10-01')),
				// D: identity conflict.
				cap('D', '2022-11-01', 1, tl(560, '2022-10-26'))
			] as Dataset['captures']
		} as unknown as Pick<Dataset, 'captures' | 'individuals' | 'labSharks'>;
		const g = growthFromBirth(d);
		expect(g.points.map((p) => [p.label, p.x, p.y, p.g])).toEqual([
			['A', 6, 560, FROM_BIRTH_GROUPS.scored],
			['A', 36, 570, FROM_BIRTH_GROUPS.later],
			['A', 66, 580, FROM_BIRTH_GROUPS.later],
			['C', 30, 590, FROM_BIRTH_GROUPS.scored]
		]);
		expect(g.sharks).toBe(2);
		expect(g.laterSharks).toBe(1);
		expect(g.beforeBirth).toBe(1);
		expect(g.maxAge).toBe(66);
		// Only A is caught more than once: 10 mm per 30 days within the pup.
		expect(g.mmPerDay).toBeCloseTo(0.33, 2);
		// Intercept averages length minus growth over every capture: (560−2 + 570−12 + 580−22 + 590−10) / 4.
		expect(g.birthTl).toBe(564);
		expect(g.line).toHaveLength(2);
	});
});

describe('recruitment', () => {
	it('shares wound classes among first captures per fortnight', () => {
		// 1 Aug + 42 days = 12 Sep 2022: the first fortnight.
		const day = (n: number) =>
			new Date(Date.UTC(2022, 7, 1 + RECRUIT_FIRST_DAY + n)).toISOString().slice(0, 10);
		const caps = [
			// Eight new pups at UWC 1 and two at UWC 4 in the first fortnight.
			...Array.from({ length: 8 }, (_, i) => cap(`P${i}`, day(i), 1)),
			cap('Q0', day(1), 4),
			cap('Q1', day(2), 4),
			// A recapture of P0 is not a new shark.
			cap('P0', day(10), 2),
			// R's first capture has no class, so its later scored capture doesn't count as new.
			cap('R', day(0), null),
			cap('R', day(5), 1),
			// Lemons and the next fortnight with too few sharks are ignored.
			cap('L', day(3), 1, { species: 'Na' }),
			cap('S', day(20), 1)
		] as Dataset['captures'];
		const r = recruitment({ captures: caps } as Pick<Dataset, 'captures'>);
		expect(r.n).toBe(11);
		expect(r.bins).toEqual([{ day: RECRUIT_FIRST_DAY, n: 10, share: [0.8, 0, 0, 0.2] }]);
	});
});

describe('ageAtFirstCapture', () => {
	it('shares age classes at first capture per nursery, new sharks only', () => {
		const date = (i: number) =>
			new Date(Date.UTC(2022, 9, 1 + (i % 60))).toISOString().slice(0, 10);
		const caps = [
			// X: 30 new pups, two in three at UWC 1, the rest at UWC 2.
			...Array.from({ length: AGE_FIRST_MIN }, (_, i) =>
				cap(`X${i}`, date(i * 2), i % 3 ? 1 : 2, { siteId: 'x' })
			),
			// Y: 30 new pups, one in five at UWC 1, the rest at UWC 3.
			...Array.from({ length: AGE_FIRST_MIN }, (_, i) =>
				cap(`Y${i}`, date(i * 2 + 1), i % 5 ? 3 : 1, { siteId: 'y' })
			),
			// A shark first caught the season before (no class then) is not new this season.
			cap('Old', '2021-11-01', null, { siteId: 'y', season: '2021-2022' }),
			cap('Old', '2022-11-01', 4, { siteId: 'y' }),
			// Z has too few sharks to show.
			cap('Z0', date(3), 1, { siteId: 'z' })
		] as Dataset['captures'];
		const d = {
			captures: caps,
			siteById: new Map([
				['x', { name: 'Xnursery' }],
				['y', { name: 'Ynursery' }]
			])
		} as unknown as Dataset;
		const r = ageAtFirstCapture(d);
		expect(r.sites.map((x) => [x.name, x.n, x.share])).toEqual([
			['Xnursery', 30, [0.667, 0.333, 0, 0]],
			['Ynursery', 30, [0.2, 0, 0.8, 0]]
		]);
		expect(r.n).toBe(60);
		expect(r.nNewborn).toBe(60);
		expect(r.stats).toMatch(
			/differs between nurseries with season and day of the season held fixed/
		);
	});
});

describe('gestationSst', () => {
	it('averages 1 December to 30 September before the season, OISST first', () => {
		const ocean = [
			{ date: '2021-11-30', oisst: 40, crwSst: null }, // before the window
			{ date: '2021-12-01', oisst: 26, crwSst: 99 },
			{ date: '2022-06-15', oisst: null, crwSst: 28 }, // Coral Reef Watch fills a gap
			{ date: '2022-09-30', oisst: 27, crwSst: null },
			{ date: '2022-10-01', oisst: 40, crwSst: null } // the season has started
		] as unknown as Dataset['ocean'];
		expect(gestationSst({ ocean }, '2022-2023')).toBe(27);
	});
});

describe('uwcBirthdays', () => {
	it('keeps birthdays scored at UWC 1–3 on the earliest capture carrying them', () => {
		const d = {
			individuals: [
				{ id: 'A', birthday: '2022-10-26' },
				{ id: 'B', birthday: '2022-09-26' },
				{ id: 'C', birthday: '2022-10-26', conflict: 'sex' },
				{ id: 'D', birthday: null }
			],
			captures: [
				// A: birthday from UWC 1; a later UWC 4 capture with the same birthday doesn't change it.
				cap('A', '2022-12-01', 4, { birthday: '2022-10-26' }),
				cap('A', '2022-11-01', 1, { birthday: '2022-10-26' }),
				// B: birthday from a healed wound only bounds it.
				cap('B', '2022-11-01', 4, { birthday: '2022-09-26' }),
				cap('C', '2022-11-01', 1, { birthday: '2022-10-26' }),
				cap('D', '2022-11-01', 1)
			]
		} as unknown as Dataset;
		const out = uwcBirthdays(d);
		expect([...out.keys()]).toEqual(['A']);
		expect(out.get('A')!.birthday).toBe('2022-10-26');
		expect(out.get('A')!.from.date).toBe('2022-11-01');
	});
});

describe('birthTimingEffects', () => {
	it('places July on the correct side of the capture season November', () => {
		const season = '2022-2023';
		expect(birthTiming('2022-07-30', season)).toBe('early');
		expect(birthTiming('2022-11-30', season)).toBe('peak');
		expect(birthTiming('2022-12-01', season)).toBe('late');
		expect(birthTiming('2023-07-01', season)).toBe('late');
	});
	it('fits growth on birth day and counts pups seen again only where followed up', () => {
		const day = (start: string, n: number) =>
			new Date(Date.parse(start) + n * 864e5).toISOString().slice(0, 10);
		const individuals: unknown[] = [];
		const captures: unknown[] = [];
		const site = { siteId: 'x' };
		// 24 pups born a week apart from 25 Sep; every other one recaptured 10 days later, growing
		// 0.3 mm/day plus 0.1 per 30 days of later birth (± 0.02 so the fit has residuals).
		for (let i = 0; i < 24; i++) {
			const id = `P${i}`;
			const first = day('2022-10-01', 7 * i);
			const b = day(first, -6);
			individuals.push({ id, birthday: b });
			captures.push(cap(id, first, 1, { ...site, birthday: b, tlMm: 550 }));
			if (i % 2 === 0) {
				const x = (Date.parse(b) - Date.parse('2022-08-01')) / 864e5 / 30;
				const rate = 0.3 + 0.1 * x + (i % 4 === 0 ? 0.02 : -0.02);
				captures.push(cap(id, day(first, 10), null, { ...site, tlMm: 550 + 10 * rate }));
			}
		}
		// Caught within 30 days of the last set (30 Mar): not followed up, like pups 22 and 23.
		individuals.push({ id: 'Late', birthday: '2023-03-20' });
		captures.push(cap('Late', '2023-03-26', 1, { ...site, birthday: '2023-03-20', tlMm: 550 }));
		// Taken to the lab within the window.
		individuals.push({ id: 'Lab', birthday: '2022-10-04' });
		captures.push(cap('Lab', '2022-10-10', 1, { ...site, birthday: '2022-10-04', tlMm: 550 }));
		for (const id of ['SameDay', 'FlagOnly']) {
			individuals.push({ id, birthday: '2022-10-04' });
			captures.push(
				cap(id, '2022-10-10', 1, {
					...site,
					birthday: '2022-10-04',
					tlMm: 550,
					toLab: id === 'FlagOnly' ? 1 : null
				})
			);
			captures.push(cap(id, '2022-10-20', null, { ...site, tlMm: 555 }));
		}
		const sets = Array.from({ length: 37 }, (_, k) => ({
			season: '2022-2023',
			siteId: 'x',
			date: day('2022-10-01', 5 * k),
			gear: 'Gillnet'
		}));
		const d = {
			individuals,
			captures,
			sets,
			labSharks: [
				{ individualId: 'SameDay', arrivalDate: '2022-10-10', releaseDate: '2022-10-12' },
				{ individualId: 'Lab', arrivalDate: '2022-10-15', releaseDate: null }
			]
		} as unknown as Dataset;
		const r = birthTimingEffects(d);
		expect(r.growth.n).toBe(12);
		expect(r.growth.perMonth).toBeCloseTo(0.1, 1);
		expect(r.seen.notFollowed).toBe(6);
		expect(r.seen.n).toBe(22);
		expect(r.seen.groups.reduce((a, g) => a + g.seen, 0)).toBe(11);
	});
});

describe('sizeAtBirthSst', () => {
	it('back-calculates length at birth with the within-pup growth rate', () => {
		const individuals: unknown[] = [];
		const captures: unknown[] = [];
		// Ten pups first caught 6 days old (UWC 1) at 560 mm, then 20 days later at 570 mm:
		// 0.5 mm/day, so 557 mm at birth.
		for (let i = 0; i < 10; i++) {
			const id = `P${i}`;
			individuals.push({ id, birthday: '2022-11-04' });
			captures.push(cap(id, '2022-11-10', 1, { birthday: '2022-11-04', tlMm: 560 }));
			captures.push(cap(id, '2022-11-30', null, { tlMm: 570 }));
		}
		const ocean = [
			{ date: '2021-12-15', oisst: 27.5, crwSst: null },
			{ date: '2022-06-15', oisst: 28.5, crwSst: null }
		];
		const d = { individuals, captures, labSharks: [], ocean } as unknown as Dataset;
		const r = sizeAtBirthSst(d);
		expect(r.rate).toBe(0.5);
		expect(r.points).toEqual([{ season: '2022-2023', n: 10, tl: 557, sst: 28 }]);
		expect(r.uwc1.seasons).toBe(1);
	});
});

describe('ageAtLastCapture', () => {
	it('charts the age at the last capture at the same nursery, pups seen again only', () => {
		const bday = '2022-10-26';
		const plus = (days: number) =>
			new Date(Date.parse('2022-11-01') + days * 864e5).toISOString().slice(0, 10);
		const pup = (id: string, site: string, againAfter: number[], againSite = site) => [
			cap(id, '2022-11-01', 1, { siteId: site, birthday: bday }),
			...againAfter.map((k) => cap(id, plus(k), null, { siteId: againSite }))
		];
		const ids: string[] = [];
		const caps: Dataset['captures'] = [];
		const add = (id: string, l: Dataset['captures']) => (ids.push(id), caps.push(...l));
		// x: ten pups seen again, last 10–19 days after the UWC 1 capture (age 16–25 days).
		for (let i = 0; i < 10; i++) add(`X${i}`, pup(`X${i}`, 'x', [3, 10 + i]));
		// y: ten pups seen again later (age 36–45 days).
		for (let i = 0; i < 10; i++) add(`Y${i}`, pup(`Y${i}`, 'y', [30 + i]));
		// z: three seen again, too few for a box; one never seen again.
		for (let i = 0; i < 3; i++) add(`Z${i}`, pup(`Z${i}`, 'z', [20]));
		add('Z9', pup('Z9', 'z', []));
		// Caught again only at another nursery; taken to the lab in its birth season.
		add('M', pup('M', 'x', [12], 'y'));
		add('L', pup('L', 'x', [12]));
		const d = {
			captures: caps,
			individuals: ids.map((id) => ({ id, birthday: bday })),
			labSharks: [{ individualId: 'L', arrivalDate: '2022-11-05', releaseDate: null }],
			sets: [
				{ gear: 'Gillnet', season: '2022-2023', siteId: 'x', date: '2023-02-01' },
				{ gear: 'Gillnet', season: '2022-2023', siteId: 'y', date: '2023-01-01' }
			],
			siteById: new Map([
				['x', { name: 'Xnursery' }],
				['y', { name: 'Ynursery' }],
				['z', { name: 'Znursery' }]
			])
		} as unknown as Dataset;
		const r = ageAtLastCapture(d);
		expect(r.lab).toBe(1);
		expect(r.pups).toBe(25);
		expect(r.seen).toBe(23);
		expect(r.elsewhere).toBe(1);
		expect(r.sites.map((x) => [x.name, x.pups, x.seen, x.stats.median, x.follow])).toEqual([
			['Xnursery', 11, 10, 20.5, 98],
			['Ynursery', 10, 10, 40.5, 67]
		]);
		expect(r.small).toEqual([{ name: 'Znursery', seen: 3 }]);
		expect(r.stats).toMatch(/^Differs between nurseries/);
	});
});
