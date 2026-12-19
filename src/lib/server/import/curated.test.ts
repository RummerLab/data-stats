import { describe, expect, it } from 'vitest';
import { IssueLog } from './issues';
import {
	birthdayFromUwc,
	crossCheckSetLog,
	curatedSeason,
	lifeStageOf,
	linkCurated,
	parseCuratedCaptures,
	type CuratedCapture
} from './curated';
import { ExcelDate, type Sheet } from './xlsx';

const serial = (iso: string) => new ExcelDate(Date.parse(`${iso}T00:00:00Z`) / 86_400_000 + 25_569);

describe('curated blacktip workbook', () => {
	it('reads seasons, life stages and shark numbers', () => {
		expect(curatedSeason('16_17')).toBe('2016-2017');
		expect(curatedSeason('16_18')).toBeNull();
		expect(lifeStageOf('Neonate ')).toBe('neonate');
		expect(lifeStageOf('Juvenile_1')).toBe('juvenile_1');
		expect(lifeStageOf('juvenile')).toBe('juvenile');
		expect(lifeStageOf('Sub-adult')).toBe('subadult');
		const sheet: Sheet = {
			name: 'data',
			hidden: false,
			rows: [
				{
					r: 1,
					cells: [
						'Season',
						'Code',
						'SeasonNo.',
						'CaptureNo.',
						'Date',
						'TagNo.',
						'Site',
						'Sex',
						'UWC',
						'LifeStage',
						'Birthday',
						'TL(cm)'
					]
				},
				{
					r: 2,
					cells: [
						'16_17',
						'D391',
						'CM17_2',
						2,
						serial('2016-11-07'),
						'COFA12546',
						8,
						'f',
						4,
						'Juvenile',
						serial('2016-09-29'),
						59.2
					]
				},
				{
					r: 3,
					cells: [
						'24_25',
						'L1629',
						null,
						'release lab',
						serial('2025-01-03'),
						null,
						0,
						'm',
						null,
						null,
						null,
						50
					]
				}
			]
		};
		const log = new IssueLog();
		const rows = parseCuratedCaptures(sheet, new Map([[8, 'haapiti']]), 'f.xlsx', log);
		expect(rows[0]).toMatchObject({
			season: '2016-2017',
			sharkNo: '17',
			captureNo: 2,
			tags: ['COFA 12546'],
			siteId: 'haapiti',
			sex: 'F',
			uwc: 4,
			lifeStage: 'juvenile',
			birthday: '2016-09-29',
			tlMm: 592
		});
		expect(rows[1]).toMatchObject({ labRelease: true, captureNo: null, siteId: null });
		// 39 days, not UWC 4's 36: carried from an earlier capture.
		expect(birthdayFromUwc(rows[0])).toBe(false);
		expect(birthdayFromUwc({ date: '2016-10-17', uwc: 2, birthday: '2016-09-29' })).toBe(true);
	});

	it('links one to one: tag first, then shark number, then a unique size match', () => {
		const base = {
			season: '2016-2017',
			species: 'Cm' as const,
			kind: 'field' as const,
			ref: { file: 'x', sheet: 'y' }
		};
		const caps = [
			{
				...base,
				id: 1,
				date: '2016-10-12',
				tags: ['COFA 12527'],
				sharkNo: '1',
				siteId: 'pihaena',
				sex: 'M' as const,
				tlMm: 536
			},
			{
				...base,
				id: 2,
				date: '2016-10-12',
				tags: [],
				sharkNo: '2',
				siteId: 'pihaena',
				sex: 'M' as const,
				tlMm: 516
			},
			{
				...base,
				id: 3,
				date: '2016-10-12',
				tags: [],
				sharkNo: null,
				siteId: 'pihaena',
				sex: 'F' as const,
				tlMm: 600
			}
		];
		const row = (o: Partial<CuratedCapture>): CuratedCapture => ({
			season: '2016-2017',
			code: 'X',
			sharkNo: null,
			captureNo: 1,
			labRelease: false,
			date: '2016-10-12',
			tags: [],
			siteId: 'pihaena',
			sex: null,
			uwc: 1,
			lifeStage: null,
			birthday: null,
			tlMm: null,
			ref: { file: 'c', sheet: 'data' },
			...o
		});
		const log = new IssueLog();
		const links = linkCurated(
			[
				row({ code: 'A', tags: ['COFA 12527'] }),
				row({ code: 'B', sharkNo: '2' }),
				row({ code: 'C', tlMm: 601, sex: 'F' }),
				row({ code: 'D', tlMm: 700 })
			],
			caps,
			log
		);
		expect(links.map((l) => [l.row.code, l.captureId, l.how])).toEqual([
			['A', 1, 'tag'],
			['B', 2, 'shark number'],
			['C', 3, 'size']
		]);
		expect(log.items.map((i) => i.value)).toEqual(['D']);

		const candidate = { ...caps[0], tags: ['A'] };
		const good = row({ sex: 'M', tlMm: 536 });
		for (const bad of [
			{ ...good, siteId: null },
			{ ...good, sex: null },
			{ ...good, tags: ['B'] },
			{ ...good, tags: ['B'], sharkNo: '1' }
		]) {
			expect(linkCurated([bad], [candidate], new IssueLog())).toHaveLength(0);
		}
		expect(
			linkCurated([{ ...good, date: null }], [{ ...candidate, date: null }], new IssueLog())
		).toHaveLength(0);
	});
	it('pairs repeated sets once, reserving matching start times before duration', () => {
		const base = {
			season: '2022-2023',
			date: '2022-11-01',
			siteId: 'x',
			siteRaw: 'x',
			gear: 'Gillnet',
			ref: { file: 'x', sheet: 'y' }
		};
		const sets = [
			{ ...base, startMin: 60, durationMin: 90 },
			{ ...base, startMin: 300, durationMin: 180 }
		];
		const rows = [{ ...sets[1], startMin: null }, { ...sets[0] }];
		const log = new IssueLog();
		crossCheckSetLog(rows, sets, log);
		expect(log.items).toHaveLength(1);
		expect(log.items[0].message).toContain('2 with the same net time, 0 different');
		const missing = new IssueLog();
		crossCheckSetLog(rows.slice(0, 1), sets, missing);
		expect(missing.items[0].message).toContain('1 not in the curated log');
		const extra = new IssueLog();
		crossCheckSetLog([...rows, { ...rows[0] }], sets, extra);
		expect(extra.items.at(-1)?.message).toContain('2 of 3 sets found');
	});
});
