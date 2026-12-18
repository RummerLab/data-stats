import { describe, expect, it } from 'vitest';
import type { Dataset } from '../data';
import { uwcAtRecapture } from './birthdays';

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
