/**
 * Curated blacktip workbooks (Courtney's cleaned body-condition, recapture and set-log files).
 *
 * They are cleaned copies of rows the season logs already hold, so they only ENRICH existing
 * captures: umbilical wound class (UWC 1–4, Debaere et al. 2023), life stage, and a birthday
 * back-calculated from the UWC. They never add captures or sets (that would shift every catch
 * rate and abundance estimate). Where a cleaned value disagrees with the season log, or a row
 * can't be matched, the Data quality page says so; nothing is overwritten.
 *
 * Recognised by their header signature (`Code`, `UWC`, `Birthday`, `LifeStage`), not their file
 * name, so the files can live anywhere under DATA_DIR.
 */
import type { Sheet, Workbook } from './xlsx';
import type { IssueLog, SourceRef } from './issues';
import type { RawCapture, RawSet } from './logs';
import {
	dateOf,
	daysBetween,
	durationOf,
	fixSeasonYear,
	headerKey,
	int,
	num,
	sexOf,
	str,
	tagsOf,
	timeOf
} from './normalize';
import { resolveSite } from './sites';

export type LifeStage = 'neonate' | 'juvenile' | 'juvenile_1' | 'subadult' | 'adult';

export interface CuratedCapture {
	season: string;
	code: string | null;
	sharkNo: string | null;
	captureNo: number | null;
	labRelease: boolean;
	date: string | null;
	tags: string[];
	siteId: string | null;
	sex: 'M' | 'F' | null;
	uwc: number | null;
	lifeStage: LifeStage | null;
	birthday: string | null;
	tlMm: number | null;
	ref: SourceRef;
}

export interface CuratedSet {
	season: string;
	siteId: string | null;
	siteRaw: string | null;
	date: string;
	startMin: number | null;
	durationMin: number | null;
	ref: SourceRef;
}

/** Days from birth to capture for each umbilical wound class (Debaere et al. 2023). */
export const UWC_AGE_DAYS: Record<number, number> = { 1: 6, 2: 18, 3: 30, 4: 36 };

const keys = (sheet: Sheet, row = 0) => (sheet.rows[row]?.cells ?? []).map(headerKey);

/** Header row of a curated capture sheet: shark code, UWC, birthday and life stage. */
export function isCuratedCaptureSheet(sheet: Sheet): boolean {
	const h = new Set(keys(sheet));
	return h.has('code') && h.has('uwc') && h.has('birthday') && h.has('lifestage');
}

/** The cleaned neonate set log: season sheets named like `16_17` with site, date and hours. */
export function isCuratedSetLog(wb: Workbook): boolean {
	const seasons = wb.sheets.filter((s) => /^\d\d_\d\d$/.test(s.name.trim()));
	return (
		seasons.length >= 2 &&
		seasons.every((s) => {
			const h = keys(s);
			return h.includes('site') && h.includes('hours');
		})
	);
}

/** `16_17` → `2016-2017`. */
export function curatedSeason(v: unknown): string | null {
	const m = String(v ?? '')
		.trim()
		.match(/^(\d\d)\s*_\s*(\d\d)$/);
	return m && Number(m[2]) === Number(m[1]) + 1 ? `20${m[1]}-20${m[2]}` : null;
}

export function lifeStageOf(v: unknown): LifeStage | null {
	const s = String(v ?? '')
		.trim()
		.toLowerCase()
		.replace(/[\s-]+/g, '');
	if (!s) return null;
	if (s.startsWith('neonate')) return 'neonate';
	if (s === 'juvenile_1' || s === 'juvenile1') return 'juvenile_1';
	if (s.startsWith('juvenile')) return 'juvenile';
	if (s.startsWith('subadult')) return 'subadult';
	if (s.startsWith('adult')) return 'adult';
	return null;
}

/**
 * Site numbers → site ids. The workbook's `data_info` sheet lists them (`Site` | `No.`); without
 * it, the Physioshark numbering is assumed.
 */
const DEFAULT_SITE_NUMBERS: Record<number, string> = {
	1: 'Pihaena',
	2: 'Maharepa',
	3: 'Vaiare',
	4: 'Paorea',
	5: 'Valorie',
	6: 'Vaiane',
	7: 'Apaura',
	8: 'Haapiti',
	9: 'Tiki',
	10: 'Papetoai'
};

export function curatedSiteNumbers(wb: Workbook): Map<number, string | null> {
	const out = new Map<number, string | null>();
	const info = wb.sheets.find((s) => /data.?info/i.test(s.name));
	if (info) {
		for (const r of info.rows) {
			const i = r.cells.findIndex((c) => headerKey(c) === 'site');
			if (i < 0) continue;
			// A header row: the names and numbers sit in the rows below it.
			for (const rr of info.rows.filter((x) => x.r > r.r)) {
				const name = str(rr.cells[i]);
				const no = int(rr.cells[i + 1]);
				if (!name || no == null) break;
				out.set(no, resolveSite(name));
			}
			break;
		}
	}
	if (out.size === 0)
		for (const [no, name] of Object.entries(DEFAULT_SITE_NUMBERS))
			out.set(Number(no), resolveSite(name));
	return out;
}

export function parseCuratedCaptures(
	sheet: Sheet,
	sites: Map<number, string | null>,
	file: string,
	log: IssueLog
): CuratedCapture[] {
	const head = keys(sheet);
	const col = (...names: string[]) => head.findIndex((h) => names.includes(h));
	const c = {
		season: col('season'),
		code: col('code'),
		sno: col('seasonno', 'season no'),
		capNo: col('captureno', 'capture no'),
		date: col('date'),
		tag: col('tagno', 'tag no', 'tag'),
		site: col('site'),
		sex: col('sex'),
		uwc: col('uwc'),
		stage: col('lifestage', 'life stage'),
		birthday: col('birthday'),
		tl: col('tl cm', 'tl')
	};
	const out: CuratedCapture[] = [];
	for (const row of sheet.rows.slice(1)) {
		const cell = (i: number) => (i >= 0 ? row.cells[i] : undefined);
		const ref = { file, sheet: sheet.name, row: row.r };
		const season = curatedSeason(cell(c.season));
		if (!season) {
			if (str(cell(c.code)))
				log.add(
					'warning',
					'curated',
					'Season not readable; row skipped',
					ref,
					'Season',
					cell(c.season)
				);
			continue;
		}
		let date = dateOf(cell(c.date));
		if (!date && str(cell(c.date)))
			log.add('warning', 'curated', 'Date not readable', ref, 'Date', cell(c.date));
		if (date) {
			const fixed = fixSeasonYear(date, season);
			if (fixed.fixed)
				log.add(
					'info',
					'curated',
					`Date ${date} is outside season ${season}; read as ${fixed.date}`,
					ref,
					'Date',
					date
				);
			date = fixed.date;
		}
		const capRaw = cell(c.capNo);
		const labRelease = typeof capRaw === 'string' && /release|lab/i.test(capRaw);
		const siteNo = int(cell(c.site));
		const uwc = int(cell(c.uwc));
		const tl = num(cell(c.tl));
		out.push({
			season,
			code: str(cell(c.code)),
			// `CM17_2` is shark 17's second capture that season: the number is 17.
			sharkNo:
				str(cell(c.sno))
					?.replace(/^cm\s*/i, '')
					.replace(/_\d+$/, '')
					.trim() || null,
			captureNo: labRelease ? null : int(capRaw),
			labRelease,
			date,
			tags: tagsOf(cell(c.tag)),
			siteId: siteNo == null || siteNo === 0 ? null : (sites.get(siteNo) ?? null),
			sex: sexOf(cell(c.sex)),
			uwc: uwc != null && uwc >= 1 && uwc <= 4 ? uwc : null,
			lifeStage: lifeStageOf(cell(c.stage)),
			birthday: dateOf(cell(c.birthday)),
			tlMm: tl != null && tl > 0 ? Math.round(tl * 100) / 10 : null,
			ref
		});
	}
	return out;
}

/**
 * Merge curated sources: the first source holding a row (season + code + date) wins, so the
 * newer body-condition file takes precedence over the recaptures file it supersedes.
 */
export function mergeCurated(sources: CuratedCapture[][], log: IssueLog): CuratedCapture[] {
	const seen = new Set<string>();
	const out: CuratedCapture[] = [];
	const key = (r: CuratedCapture) =>
		`${r.season}|${r.code}|${r.date}|${r.captureNo ?? (r.labRelease ? 'lab' : '')}`;
	sources.forEach((rows, i) => {
		// Only rows already taken from an earlier file are skipped: within one file every row
		// stands (a shark can be caught twice in a night).
		const earlier = new Set(seen);
		for (const r of rows) {
			const k = key(r);
			seen.add(k);
			if (earlier.has(k)) continue;
			if (i > 0)
				log.add(
					'info',
					'curated',
					`Shark ${r.code} (${r.season}, ${r.date}) is only in this curated file, not in the larger one`,
					r.ref
				);
			out.push(r);
		}
	});
	return out;
}

export function parseCuratedSetLog(wb: Workbook, file: string): CuratedSet[] {
	const out: CuratedSet[] = [];
	for (const sheet of wb.sheets) {
		const season = curatedSeason(sheet.name);
		if (!season || sheet.rows.length < 2) continue;
		const head = keys(sheet);
		const first = (...names: string[]) => head.findIndex((h) => names.includes(h));
		const site = first('site');
		const hours = first('hours');
		const start = first('set start', 'net in', 'arrival time');
		const end = first('set end', 'net out', 'departure time');
		// The date header is garbled in one sheet (`16(`): take the first column holding dates.
		const body = sheet.rows.slice(1);
		let date = first('date');
		if (date < 0)
			date = head.findIndex(
				(_, i) => body.filter((r) => dateOf(r.cells[i])).length > body.length / 2
			);
		if (site < 0 || date < 0) continue;
		for (const row of body) {
			const d = dateOf(row.cells[date]);
			const siteRaw = str(row.cells[site]);
			if (!d || !siteRaw) continue;
			const s = timeOf(row.cells[start]);
			const e = timeOf(row.cells[end]);
			const h = num(row.cells[hours]);
			out.push({
				season,
				siteId: resolveSite(siteRaw),
				siteRaw,
				date: d,
				startMin: s,
				durationMin:
					h != null && h > 0 && h < 24
						? Math.round(h * 60)
						: s != null && e != null && e > s
							? e - s
							: durationOf(row.cells[hours]),
				ref: { file, sheet: sheet.name, row: row.r }
			});
		}
	}
	return out;
}

type Cap = Pick<
	RawCapture,
	'season' | 'species' | 'date' | 'tags' | 'sharkNo' | 'siteId' | 'sex' | 'tlMm' | 'kind' | 'ref'
> & { id: number };

export interface CuratedLink {
	row: CuratedCapture;
	captureId: number;
	how: 'tag' | 'shark number' | 'size';
}

/**
 * Match curated rows to imported blacktip captures, one to one, within a season and ±1 day:
 * a shared tag first, then the season's shark number, then same day + nursery + sex with the
 * same total length (±1 cm; for the untagged early seasons). Unmatched rows are logged.
 */
export function linkCurated(rows: CuratedCapture[], caps: Cap[], log: IssueLog): CuratedLink[] {
	const bySeason = new Map<string, Cap[]>();
	for (const c of caps)
		if (c.species === 'Cm') {
			const l = bySeason.get(c.season);
			if (l) l.push(c);
			else bySeason.set(c.season, [c]);
		}
	const used = new Set<number>();
	const near = (a: string | null, b: string | null) =>
		!!a && !!b && Math.abs(daysBetween(a, b)) <= 1;
	const links: CuratedLink[] = [];
	const unmatched: CuratedCapture[] = [];
	// Strong keys first across all rows, so a weak match can't take a capture a tag would claim.
	const passes: [CuratedLink['how'], (r: CuratedCapture, c: Cap) => boolean][] = [
		['tag', (r, c) => r.tags.some((t) => c.tags.includes(t)) && near(r.date, c.date)],
		['shark number', (r, c) => !!r.sharkNo && r.sharkNo === c.sharkNo && near(r.date, c.date)],
		[
			'size',
			(r, c) =>
				!!r.date &&
				r.date === c.date &&
				r.tlMm != null &&
				c.tlMm != null &&
				Math.abs(r.tlMm - c.tlMm) <= 10 &&
				!!r.siteId &&
				r.siteId === c.siteId &&
				!!r.sex &&
				r.sex === c.sex
		]
	];
	let pending = rows.filter((r) => !r.labRelease);
	for (const [how, test] of passes) {
		const left: CuratedCapture[] = [];
		for (const r of pending) {
			const cands = (bySeason.get(r.season) ?? []).filter(
				(c) =>
					!used.has(c.id) &&
					(!r.tags.length || !c.tags.length || r.tags.some((t) => c.tags.includes(t))) &&
					test(r, c)
			);
			// Prefer the same day, then the closest length.
			cands.sort(
				(a, b) =>
					Number(a.date !== r.date) - Number(b.date !== r.date) ||
					Math.abs((a.tlMm ?? 1e9) - (r.tlMm ?? 0)) - Math.abs((b.tlMm ?? 1e9) - (r.tlMm ?? 0))
			);
			if (cands.length === 0 || (how === 'size' && cands.length > 1)) left.push(r);
			else {
				used.add(cands[0].id);
				links.push({ row: r, captureId: cands[0].id, how });
			}
		}
		pending = left;
	}
	unmatched.push(...pending);
	for (const r of unmatched)
		log.add(
			'info',
			'curated',
			`Curated row for shark ${r.code ?? '?'} (${r.date ?? 'no date'}) matches no capture in the ${r.season} season log`,
			r.ref,
			'Code',
			r.code
		);
	return links;
}

/** Log where a cleaned value differs from the season log (the season log is kept). */
export function compareCurated(links: CuratedLink[], caps: Map<number, Cap>, log: IssueLog) {
	// A size link is the same day, nursery, sex and length by construction: nothing to compare.
	for (const { row: r, captureId, how } of links) {
		if (how === 'size') continue;
		const c = caps.get(captureId)!;
		const diffs: string[] = [];
		if (r.sex && c.sex && r.sex !== c.sex) diffs.push(`sex ${r.sex} (log ${c.sex})`);
		if (r.siteId && c.siteId && r.siteId !== c.siteId)
			diffs.push(`nursery ${r.siteId} (log ${c.siteId})`);
		if (r.date && c.date && r.date !== c.date) diffs.push(`date ${r.date} (log ${c.date})`);
		if (r.tlMm != null && c.tlMm != null && Math.abs(r.tlMm - c.tlMm) > 5)
			diffs.push(`TL ${r.tlMm} mm (log ${c.tlMm} mm)`);
		if (diffs.length)
			log.add(
				'info',
				'curated',
				`Curated row for shark ${r.code} differs from the season log: ${diffs.join('; ')}. The season log is used.`,
				r.ref,
				null,
				`${c.ref.file} › ${c.ref.sheet} row ${c.ref.row ?? '?'}`
			);
	}
}

/** True when the birthday is the capture date minus the UWC's age (the Debaere model). */
export function birthdayFromUwc(r: Pick<CuratedCapture, 'date' | 'uwc' | 'birthday'>): boolean {
	if (!r.date || !r.birthday || r.uwc == null) return false;
	return daysBetween(r.birthday, r.date) === UWC_AGE_DAYS[r.uwc];
}

/**
 * Cross-check the curated set log against the season logs' gillnet sets: one summary line per
 * season, plus a line for each curated set the season log doesn't have.
 */
export function crossCheckSetLog(
	rows: CuratedSet[],
	sets: Pick<RawSet, 'season' | 'gear' | 'date' | 'siteId' | 'startMin' | 'durationMin'>[],
	log: IssueLog
) {
	const ours = new Map<string, typeof sets>();
	for (const s of sets)
		if (s.gear === 'Gillnet' && s.date && s.siteId) {
			const k = `${s.season}|${s.date}|${s.siteId}`;
			ours.set(k, [...(ours.get(k) ?? []), s]);
		}
	const seasons = [...new Set(rows.map((r) => r.season))].sort();
	for (const season of seasons) {
		const list = rows.filter((r) => r.season === season);
		let matched = 0;
		let sameTime = 0;
		let filled = 0;
		const diffs: number[] = [];
		// Reserve exact starts before matching by duration. Consume each set once.
		const paired = new Map<CuratedSet, (typeof sets)[number]>();
		const distance = (a: number | null, b: number | null) =>
			a == null || b == null ? Infinity : Math.abs(a - b);
		for (const exact of [true, false]) {
			for (const r of list) {
				if (!r.siteId || paired.has(r)) continue;
				const pool = ours.get(`${season}|${r.date}|${r.siteId}`);
				if (!pool?.length) continue;
				const candidates = pool.filter(
					(s) => !exact || (r.startMin != null && r.startMin === s.startMin)
				);
				candidates.sort(
					(a, b) =>
						distance(r.startMin, a.startMin) - distance(r.startMin, b.startMin) ||
						distance(r.durationMin, a.durationMin) - distance(r.durationMin, b.durationMin)
				);
				const best = candidates[0];
				if (!best) continue;
				paired.set(r, best);
				pool.splice(pool.indexOf(best), 1);
			}
		}
		for (const r of list) {
			const m = paired.get(r);
			if (!m) {
				log.add(
					'info',
					'curated',
					`Curated set log has a set at ${r.siteRaw} on ${r.date} that the ${season} season log doesn't`,
					r.ref
				);
				continue;
			}
			matched++;
			const o = m.durationMin;
			if (o == null) {
				if (r.durationMin != null) filled++;
			} else if (r.durationMin != null) {
				if (Math.abs(o - r.durationMin) <= 5) sameTime++;
				else {
					diffs.push(r.durationMin - o);
					log.add(
						'info',
						'curated',
						`Net time at ${r.siteRaw} on ${r.date}: ${r.durationMin} min in the curated set log, ${o} min in the season log (used)`,
						r.ref
					);
				}
			}
		}
		let notCurated = 0;
		for (const [k, v] of ours) if (k.startsWith(`${season}|`)) notCurated += v.length;
		const seasonSets = matched + notCurated;
		const med = diffs.length ? [...diffs].sort((a, b) => a - b)[Math.floor(diffs.length / 2)] : 0;
		log.add(
			'info',
			'curated',
			`Curated set log ${season}: ${matched} of ${list.length} sets found in the season log ` +
				`(which has ${seasonSets} gillnet sets, ${notCurated} not in the curated log); ` +
				`${sameTime} with the same net time, ${diffs.length} different` +
				(diffs.length ? ` (median ${med > 0 ? '+' : ''}${med} min)` : '') +
				(filled
					? `, ${filled} with no net time in the season log (the curated log's 3 h protocol assumption is not used for catch rates)`
					: ''),
			{ file: list[0].ref.file, sheet: list[0].ref.sheet }
		);
	}
}
