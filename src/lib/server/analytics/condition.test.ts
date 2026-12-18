import { describe, expect, it } from 'vitest';
import { fultonPcl, girthFactor } from './common';

describe('cleaned-data condition measures', () => {
	it('computes K on precaudal length as 100·W(g)/PCL(cm)³', () => {
		// 1 kg at 40 cm PCL: 100 · 1000 / 64 000.
		expect(fultonPcl({ massKg: 1, pclMm: 400 })).toBeCloseTo(1.5625, 4);
		expect(fultonPcl({ massKg: null, pclMm: 400 })).toBeNull();
		expect(fultonPcl({ massKg: 10, pclMm: 400 })).toBeNull(); // implausible
	});

	it('computes the girth factor as the sum of three girths over PCL', () => {
		const c = { pecGirthMm: 200, dorsGirthMm: 190, caudGirthMm: 70, pclMm: 400 };
		expect(girthFactor(c)).toBeCloseTo(1.15, 4);
		expect(girthFactor({ ...c, caudGirthMm: null })).toBeNull();
		expect(girthFactor({ ...c, pclMm: 0 })).toBeNull();
		expect(girthFactor({ ...c, pecGirthMm: 2000 })).toBeNull(); // implausible
	});
});
