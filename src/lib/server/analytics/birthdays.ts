/**
 * Estimated birthdays and umbilical wound class (UWC) from the curated blacktip workbooks.
 *
 * A birthday is back-calculated from the UWC at capture (Debaere et al. 2023: UWC 1 ≈ 6 days old,
 * 2 ≈ 18, 3 ≈ 30, 4 ≈ 36); recaptured sharks that don't fit the model keep the birthday of their
 * earliest capture. Both are estimates, so the page labels them as such. One birthday per shark.
 */
import type { Dataset } from '../data';
import { daysBetween } from '../import/normalize';
import { round, siteName, boxOf, fulton, firstPerSeason, seasonDay } from './common';
import { fitText, groupsText, rankText, tableText, trendText } from './tests';
import { UWC_AGE_DAYS } from '../import/curated';
import { chiSquareP, linearFit, mean, median, quantile, tTestP, wilson } from '#lib/stats';
import { invertSpd, naturalSpline } from './glm';
import { fitBinomialGlmm } from './glmm';
import { num, pValue } from '#lib/format';

export type BirthTiming = 'early' | 'peak' | 'late';

/** Use the capture season so a July birth before August stays in the early tail. */
export function birthTiming(birthday: string, season: string): BirthTiming {
	const november = season.slice(0, 4) + '-11';
	const month = birthday.slice(0, 7);
	return month < november ? 'early' : month === november ? 'peak' : 'late';
}

export const TIMING_LABEL: Record<BirthTiming, string> = {
	early: 'Early (before Nov)',
	peak: 'Peak (Nov)',
	late: 'Late (after Nov)'
};

/** Days from 1 August of the capture season (negative for a July birthday). */
const birthDay = (r: { birthday: string; season: string }) =>
	daysBetween(`${r.season.slice(0, 4)}-08-01`, r.birthday);

export function birthdays(d: Dataset) {
	const caps = d.captures.filter((c) => c.species === 'Cm' && c.kind !== 'hook');
	const ind = new Map(d.individuals.map((i) => [i.id, i]));

	// One row per shark: its estimated birthday and the capture that birthday came from.
	const born = new Map<
		string,
		{
			birthday: string;
			season: string;
			site: string | null;
			uwc: number | null;
			k: number | null;
			tl: number | null;
		}
	>();
	for (const c of caps) {
		const b = ind.get(c.individualId ?? '')?.birthday;
		if (!b || born.has(c.individualId!) || c.birthday !== b) continue;
		born.set(c.individualId!, {
			birthday: b,
			season: c.season,
			site: c.siteId,
			uwc: c.uwc,
			k: fulton(c),
			tl: c.tlMm
		});
	}
	// A healed wound (UWC 4) only says "at least about a month old" (some pups reach it in three
	// weeks, #196), so its birthday mostly tracks when nets went out: birth timing uses sharks
	// first scored at UWC 1–3.
	const all = [...born.values()];
	const rows = all.filter((r) => r.uwc != null && r.uwc <= 3);
	const seasons = [...new Set(rows.map((r) => r.season))].sort();

	// Births per week of the season, all seasons pooled.
	const lo = Math.min(0, ...rows.map((r) => Math.floor(birthDay(r) / 7) * 7));
	const hi = Math.max(...rows.map((r) => birthDay(r)), 7 * 26) + 7;
	const edges: number[] = [];
	for (let x = lo; x <= hi; x += 7) edges.push(x);
	const counts = edges.slice(0, -1).map(() => 0);
	for (const r of rows) {
		const i = Math.floor((birthDay(r) - lo) / 7);
		if (i >= 0 && i < counts.length) counts[i]++;
	}

	const bySeason = seasons
		.map((s) => ({
			name: s,
			stats: boxOf(rows.filter((r) => r.season === s).map((r) => birthDay(r)))
		}))
		.filter((b) => b.stats && b.stats.n >= 10);

	const nurseries = [...new Set(rows.map((r) => r.site).filter(Boolean))] as string[];
	const bySite = nurseries
		.map((id) => ({
			name: siteName(d, id),
			values: rows.filter((r) => r.site === id).map((r) => birthDay(r))
		}))
		.filter((g) => g.values.length >= 10)
		.sort((a, b) => (median(a.values) ?? 0) - (median(b.values) ?? 0));

	// Size at capture by UWC: first capture per shark per season with a class.
	const seen = new Set<string>();
	const firstUwc = caps.filter((c) => {
		if (c.uwc == null || c.tlMm == null) return false;
		const k = `${c.individualId}|${c.season}`;
		if (seen.has(k)) return false;
		seen.add(k);
		return true;
	});
	const uwcSize = [1, 2, 3, 4].map((u) => ({
		name: `UWC ${u}`,
		values: firstUwc.filter((c) => c.uwc === u).map((c) => c.tlMm)
	}));

	// Condition at the birthday's own capture, by birth timing (neonates, UWC 1–3).
	const timings: BirthTiming[] = ['early', 'peak', 'late'];
	const kTiming = timings.map((t) => ({
		name: TIMING_LABEL[t],
		values: rows.filter((r) => birthTiming(r.birthday, r.season) === t).map((r) => r.k)
	}));
	const timingShare = seasons.map((s) => {
		const inS = rows.filter((r) => r.season === s);
		return {
			season: s,
			...Object.fromEntries(
				timings.map((t) => [t, inS.filter((r) => birthTiming(r.birthday, r.season) === t).length])
			)
		} as {
			season: string;
		} & Record<BirthTiming, number>;
	});

	return {
		n: rows.length,
		nAll: all.length,
		nHealed: all.filter((r) => r.uwc === 4).length,
		nSeasons: seasons.length,
		firstSeason: seasons[0] ?? null,
		lastSeason: seasons[seasons.length - 1] ?? null,
		fromUwc: caps.filter((c) => c.birthdayFromUwc === 1).length,
		carried: caps.filter((c) => c.birthdayFromUwc === 0).length,
		medianDay: round(median(rows.map((r) => birthDay(r))), 0),
		edges,
		counts,
		bySeason,
		bySite: bySite.map((g) => ({ name: g.name, stats: boxOf(g.values) })),
		uwcSize: uwcSize.map((g) => ({ name: g.name, stats: boxOf(g.values) })),
		kTiming: kTiming.map((g) => ({ name: g.name, stats: boxOf(g.values) })),
		timingShare,
		stats: {
			season: trendText(
				bySeason.map((b) => b.stats?.median ?? null),
				'days'
			),
			site: groupsText(
				bySite.map((g) => g.values),
				'nurseries'
			),
			uwc: groupsText(
				uwcSize.map((g) => g.values),
				'wound classes'
			),
			timing: tableText(
				timingShare.map((r) => timings.map((t) => r[t])),
				'seasons in the share of early, peak and late births'
			),
			k: groupsText(
				kTiming.map((g) => g.values),
				'early, peak and late births'
			)
		}
	};
}

/** Bins of days since the UWC 1 capture: [from, to) and their labels. */
export const RECAP_BINS: [number, number, string][] = [
	[1, 14, '1–13 d'],
	[14, 21, '14–20 d'],
	[21, 28, '21–27 d'],
	[28, 35, '28–34 d'],
	[35, 49, '35–48 d'],
	[49, Infinity, '49+ d']
];

/**
 * Wound class at later captures of pups first caught at UWC 1 (#196): checks the class ages
 * against our own recaptures. Anchor = a pup's first field capture of the season with a UWC, if
 * it was UWC 1; every later field capture that season counts, until a lab stay. Sharks with an
 * identity conflict and captures on the anchor's day are left out.
 */
export function uwcAtRecapture(d: Pick<Dataset, 'captures' | 'individuals' | 'labSharks'>) {
	const conflicts = new Set(d.individuals.filter((i) => i.conflict).map((i) => i.id));
	const byPup = new Map<string, Dataset['captures']>();
	for (const c of d.captures) {
		if (c.species !== 'Cm' || c.kind !== 'field' || c.uwc == null || !c.date) continue;
		if (!c.individualId || conflicts.has(c.individualId)) continue;
		const k = `${c.individualId}|${c.season}`;
		const l = byPup.get(k);
		if (l) l.push(c);
		else byPup.set(k, [c]);
	}
	const obs: { pup: string; days: number; uwc: number }[] = [];
	for (const [pup, list] of byPup) {
		list.sort(
			(x, y) => x.date!.localeCompare(y.date!) || (x.captureMin ?? 0) - (y.captureMin ?? 0)
		);
		const a = list[0];
		if (a.uwc !== 1) continue;
		for (const b of list.slice(1)) {
			const days = daysBetween(a.date!, b.date!);
			if (days < 1) continue;
			const lab =
				a.toLab ||
				d.labSharks.some(
					(l) =>
						l.individualId === a.individualId &&
						(!l.arrivalDate || l.arrivalDate <= b.date!) &&
						(!l.releaseDate || l.releaseDate >= a.date!)
				);
			if (lab) break;
			obs.push({ pup, days, uwc: b.uwc! });
		}
	}
	// Class boundaries halfway between the model's ages, as days after a UWC 1 capture.
	const age = UWC_AGE_DAYS;
	const after = (k: number) => Math.round((age[k - 1] + age[k]) / 2 - age[1]);
	const first = new Map<string, { days: number; uwc: number }>();
	for (const o of obs)
		if (!first.has(o.pup) || first.get(o.pup)!.days > o.days) first.set(o.pup, o);
	const rank = rankText([...first.values()].map((o) => [o.days, o.uwc]));
	return {
		n: obs.length,
		pups: first.size,
		categories: RECAP_BINS.map((b) => b[2]),
		counts: [1, 2, 3, 4].map((u) =>
			RECAP_BINS.map(
				([lo, hi]) => obs.filter((o) => o.uwc === u && o.days >= lo && o.days < hi).length
			)
		),
		expectUwc3: after(3),
		expectUwc4: after(4),
		stats: rank ? `First recapture of each pup against days since the UWC 1 capture: ${rank}` : null
	};
}

export const FROM_BIRTH_GROUPS = {
	scored: 'Capture the birthday was scored at',
	later: 'Later captures'
} as const;

/**
 * Blacktip birthdays that rest on an unhealed wound: the earliest capture carrying the shark's
 * birthday was scored UWC 1–3 (UWC 4 only bounds it). Sharks with an identity conflict are left
 * out. Shark id → { birthday, capture id it was scored at }.
 */
export function uwcBirthdays(d: Pick<Dataset, 'captures' | 'individuals'>) {
	const birthday = new Map(
		d.individuals.filter((i) => i.birthday && !i.conflict).map((i) => [i.id, i.birthday!])
	);
	const src = new Map<string, Dataset['captures'][number]>();
	for (const c of d.captures) {
		const b = c.individualId ? birthday.get(c.individualId) : undefined;
		if (c.species !== 'Cm' || !b || c.birthday !== b || !c.date) continue;
		const prev = src.get(c.individualId!);
		if (!prev || c.date < prev.date!) src.set(c.individualId!, c);
	}
	const out = new Map<string, { birthday: string; from: Dataset['captures'][number] }>();
	for (const [id, c] of src)
		if (c.uwc != null && c.uwc <= 3) out.set(id, { birthday: birthday.get(id)!, from: c });
	return out;
}

/** First day each shark was taken to the lab (arrival, else release): later captures aren't wild. */
function labStarts(d: Pick<Dataset, 'labSharks' | 'captures'>) {
	const out = new Map<string, string>();
	for (const c of d.captures) {
		if (!c.toLab || !c.individualId || !c.date) continue;
		const prev = out.get(c.individualId);
		if (!prev || c.date < prev) out.set(c.individualId, c.date);
	}
	for (const l of d.labSharks) {
		const at = l.arrivalDate ?? l.releaseDate;
		if (!l.individualId || !at) continue;
		const prev = out.get(l.individualId);
		if (!prev || at < prev) out.set(l.individualId, at);
	}
	return out;
}

/**
 * Length against estimated age (#196): blacktips whose birthday was scored at UWC 1–3 (a healed
 * wound only bounds it), every measured field capture of them before any lab stay. The straight
 * line's slope comes from repeat captures of the same pup only (pup as a fixed effect): pooled
 * over pups it mostly measures size differences between pups and moved with the age window
 * (0.31–0.52 mm/day on the real data, against 0.58–0.61 within pups). Its intercept, length at
 * birth, averages every capture. A capture dated before its birthday (an earlier capture with
 * no class) is left out and counted.
 */
export function growthFromBirth(d: Pick<Dataset, 'captures' | 'individuals' | 'labSharks'>) {
	const born = uwcBirthdays(d);
	const labFrom = labStarts(d);
	const byShark = new Map<string, Dataset['captures']>();
	for (const c of d.captures) {
		if (c.species !== 'Cm' || !c.individualId || !born.has(c.individualId) || !c.date) continue;
		const l = byShark.get(c.individualId);
		if (l) l.push(c);
		else byShark.set(c.individualId, [c]);
	}
	const points: { x: number; y: number; g: string; label: string }[] = [];
	let beforeBirth = 0;
	const sharks = new Set<string>();
	const later = new Set<string>();
	for (const [id, list] of byShark) {
		list.sort((x, y) => x.date!.localeCompare(y.date!));
		const { birthday: b, from: src } = born.get(id)!;
		const lab = labFrom.get(id);
		for (const c of list) {
			if (c.kind !== 'field' || c.tlMm == null || (lab && c.date! >= lab)) continue;
			const age = daysBetween(b, c.date!);
			if (age < 0) {
				beforeBirth++;
				continue;
			}
			const scored = c === src;
			sharks.add(id);
			if (!scored) later.add(id);
			points.push({
				x: age,
				y: c.tlMm,
				g: scored ? FROM_BIRTH_GROUPS.scored : FROM_BIRTH_GROUPS.later,
				label: id
			});
		}
	}
	// Within-pup regression: centre age and length on each pup caught more than once.
	const byPup = new Map<string, typeof points>();
	for (const p of points) {
		const l = byPup.get(p.label);
		if (l) l.push(p);
		else byPup.set(p.label, [p]);
	}
	const multi = [...byPup.values()].filter((l) => l.length > 1);
	let sxy = 0;
	let sxx = 0;
	for (const l of multi) {
		const mx = l.reduce((a, p) => a + p.x, 0) / l.length;
		const my = l.reduce((a, p) => a + p.y, 0) / l.length;
		for (const p of l) {
			sxy += (p.x - mx) * (p.y - my);
			sxx += (p.x - mx) ** 2;
		}
	}
	const nMulti = multi.reduce((a, l) => a + l.length, 0);
	const df = nMulti - multi.length - 1;
	let f: { slope: number; intercept: number; se: number; p: number } | null = null;
	if (sxx > 0 && df > 0) {
		const slope = sxy / sxx;
		let sse = 0;
		for (const l of multi) {
			const mx = l.reduce((a, p) => a + p.x, 0) / l.length;
			const my = l.reduce((a, p) => a + p.y, 0) / l.length;
			for (const p of l) sse += (p.y - my - slope * (p.x - mx)) ** 2;
		}
		const se = Math.sqrt(sse / df / sxx);
		const intercept = points.reduce((a, p) => a + p.y - slope * p.x, 0) / points.length;
		f = { slope, intercept, se, p: tTestP(slope / se, df) };
	}
	const maxAge = Math.max(0, ...points.map((p) => p.x));
	return {
		points,
		sharks: sharks.size,
		laterSharks: later.size,
		laterPoints: points.filter((p) => p.g === FROM_BIRTH_GROUPS.later).length,
		beforeBirth,
		maxAge,
		birthTl: f ? round(f.intercept, 0) : null,
		mmPerDay: f ? round(f.slope, 2) : null,
		mmPerDayLo: f ? round(f.slope - 1.96 * f.se, 2) : null,
		mmPerDayHi: f ? round(f.slope + 1.96 * f.se, 2) : null,
		line: f
			? [
					{ x: 0, y: round(f.intercept, 1)! },
					{ x: maxAge, y: round(f.intercept + f.slope * maxAge, 1)! }
				]
			: [],
		stats: f
			? `Within-pup slope ${f.slope >= 0 ? '+' : '−'}${num(Math.abs(f.slope), 2)} mm/day (95% CI ${num(f.slope - 1.96 * f.se, 2)} to ${num(f.slope + 1.96 * f.se, 2)}), t(${df}) = ${num(f.slope / f.se, 1)}, ${pValue(f.p)}, from ${num(nMulti)} captures of ${num(multi.length)} pups caught more than once.`
			: null
	};
}

/** Fortnights of the season (days from 1 August), mid-September to mid-March. */
export const RECRUIT_FIRST_DAY = 42;
export const RECRUIT_LAST_DAY = 224;
export const RECRUIT_MIN = 10;

/**
 * Recruitment curve (#196): the wound class of blacktips caught for the first time in a season,
 * per fortnight, all seasons with UWC together. UWC 1 means born within about the last 12 days,
 * UWC 1–3 under about a month old. A first capture without a class is left out rather than
 * replaced by a later one (that pup wasn't new then).
 */
export function recruitment(d: Pick<Dataset, 'captures'>) {
	const first = firstPerSeason(
		d.captures.filter((c) => c.kind === 'field' && c.species === 'Cm' && c.date)
	).filter((c) => c.uwc != null);
	const bins: { day: number; n: number; share: number[] }[] = [];
	for (let day = RECRUIT_FIRST_DAY; day < RECRUIT_LAST_DAY; day += 14) {
		const inBin = first.filter((c) => {
			const s = seasonDay(c.date!);
			return s >= day && s < day + 14;
		});
		if (inBin.length < RECRUIT_MIN) continue;
		bins.push({
			day,
			n: inBin.length,
			share: [1, 2, 3, 4].map((u) =>
				round(inBin.filter((c) => c.uwc === u).length / inBin.length, 3)!
			)
		});
	}
	const rank = rankText(first.map((c) => [seasonDay(c.date!), c.uwc!]));
	return {
		n: first.length,
		nSeasons: new Set(first.map((c) => c.season)).size,
		bins,
		stats: rank
			? `Wound class at first capture against day of the season (one point per pup and season): ${rank}`
			: null
	};
}

export const AGE_FIRST_MIN = 30;
/** Age class at first capture, from the wound class (Debaere et al. 2023 ages). */
export const AGE_FIRST_LABELS = [
	'About 6 days (UWC 1)',
	'About 18 days (UWC 2)',
	'About 30 days (UWC 3)',
	'A month or more (UWC 4)'
];

const effectCode = (levels: string[], v: string) =>
	levels.slice(0, -1).map((l) => (v === levels[levels.length - 1] ? -1 : v === l ? 1 : 0));

/**
 * Age at first capture by nursery (#196): the wound class of each blacktip's first capture of the
 * season, for sharks not caught in an earlier season. UWC 4 also holds older juveniles, so the
 * test asks only about this season's newborns (first caught at UWC 1–3): is the share caught at
 * UWC 1 (within about 12 days of birth) different between nurseries once season and day of the
 * season are held fixed? Nurseries were sampled in different seasons and weeks, and the class
 * mix shifts through the season. Logistic regression (`fitBinomialGlmm` with no random effects).
 * Don't swap in a Poisson log-link fit: about 65% of these pups are UWC 1, where its variance
 * overstates the binomial one about threefold (p = 0.13 against < 0.001 on the real data).
 */
export function ageAtFirstCapture(d: Dataset) {
	const cm = d.captures
		.filter((c) => c.kind === 'field' && c.species === 'Cm' && c.date && c.individualId)
		.sort((a, b) => a.date!.localeCompare(b.date!));
	const firstSeason = new Map<string, string>();
	for (const c of cm)
		if (!firstSeason.has(c.individualId!)) firstSeason.set(c.individualId!, c.season);
	const first = firstPerSeason(cm).filter(
		(c) => c.uwc != null && c.siteId && firstSeason.get(c.individualId!) === c.season
	);
	const perSite = new Map<string, typeof first>();
	for (const c of first) {
		const l = perSite.get(c.siteId!);
		if (l) l.push(c);
		else perSite.set(c.siteId!, [c]);
	}
	const sites = [...perSite.entries()]
		.filter(([, l]) => l.length >= AGE_FIRST_MIN)
		.map(([id, l]) => {
			const counts = [1, 2, 3, 4].map((u) => l.filter((c) => c.uwc === u).length);
			return {
				id,
				name: siteName(d, id),
				n: l.length,
				share: counts.map((k) => round(k / l.length, 3)!),
				counts
			};
		})
		.sort((a, b) => b.share[0] - a.share[0]);
	const kept = new Set(sites.map((x) => x.id));

	// Adjusted test among newborns (UWC 1–3) at the nurseries shown.
	const rows = first.filter((c) => kept.has(c.siteId!) && c.uwc! <= 3);
	let adjusted: { lr: number; df: number; p: number } | null = null;
	const siteIds = [...new Set(rows.map((c) => c.siteId!))].sort();
	const seasons = [...new Set(rows.map((c) => c.season))].sort();
	const days = rows.map((c) => seasonDay(c.date!));
	const knots = [0, 0.25, 0.5, 0.75, 1].map((q) => quantile(days, q)!);
	if (siteIds.length > 1 && rows.length >= 30 && new Set(knots).size === knots.length) {
		const spline = naturalSpline(knots);
		const base = rows.map((c, i) => [
			1,
			...spline(days[i]),
			...(seasons.length > 1 ? effectCode(seasons, c.season) : [])
		]);
		const y = rows.map((c) => (c.uwc === 1 ? 1 : 0));
		const reduced = fitBinomialGlmm(y, base, []);
		const full = fitBinomialGlmm(
			y,
			base.map((r, i) => [...r, ...effectCode(siteIds, rows[i].siteId!)]),
			[]
		);
		if (reduced && full && reduced.converged && full.converged) {
			const lr = Math.max(0, 2 * (full.loglik - reduced.loglik));
			const df = siteIds.length - 1;
			adjusted = { lr, df, p: chiSquareP(lr, df) };
		}
	}
	const raw = tableText(
		sites.map((x) => x.counts),
		'nurseries in age at first capture'
	);
	const adj = adjusted
		? `Among pups first caught under a month old (UWC 1–3, n = ${num(rows.length)}), the share caught at about 6 days old ${adjusted.p < 0.05 ? 'differs' : 'shows no detectable difference'} between nurseries with season and day of the season held fixed (likelihood-ratio χ²(${adjusted.df}) = ${num(adjusted.lr, 1)}, ${pValue(adjusted.p)}; logistic regression).`
		: null;
	return {
		n: sites.reduce((a, x) => a + x.n, 0),
		nNewborn: rows.length,
		labels: AGE_FIRST_LABELS,
		sites: sites.map(({ name, n, share }) => ({ name, n, share })),
		stats: [raw, adj].filter(Boolean).join(' ') || null
	};
}

/** Nurseries need this many pups seen again to get a box (fixed before the test was run). */
export const AGE_LAST_MIN = 10;

/**
 * Estimated age when last caught (#196, idea D): for blacktips whose birthday was scored at
 * UWC 1–3, days from the birthday to the last field capture at the same nursery in the birth
 * season. Only pups seen again there are charted: for the rest the last capture is the one that
 * scored the birthday, so their "age" is just the class age (6/18/30 days). Pups taken to the
 * lab in their birth season are left out and counted (lab study pups caught again after release
 * aren't wild; most 2018-19 and 2019-20 recaptures are of this kind). It is a minimum: not being
 * caught again can mean death, leaving or being missed, so it is not time in the nursery or
 * survival (the Cormack–Jolly–Seber model on /recaptures estimates that). The nursery's netting
 * window (age at its last gillnet set that season) is reported beside it. The 10-pup threshold
 * matches `TIMING_MIN_LEVEL`; the per-nursery medians had been looked at before the test was added.
 */
export function ageAtLastCapture(
	d: Pick<Dataset, 'captures' | 'individuals' | 'labSharks' | 'sets' | 'siteById'>
) {
	const born = uwcBirthdays(d);
	const lab = labStarts(d);
	const field = new Map<string, Dataset['captures']>();
	for (const c of d.captures) {
		if (c.kind !== 'field' || !c.date || !c.individualId || !born.has(c.individualId)) continue;
		const l = field.get(c.individualId);
		if (l) l.push(c);
		else field.set(c.individualId, [c]);
	}
	const lastSet = new Map<string, string>();
	for (const s of d.sets) {
		if (s.gear !== 'Gillnet' || !s.date || !s.siteId) continue;
		const key = `${s.season}|${s.siteId}`;
		if (!lastSet.has(key) || s.date > lastSet.get(key)!) lastSet.set(key, s.date);
	}

	type Row = { site: string; age: number; follow: number | null };
	const perSite = new Map<string, { pups: number; seen: Row[] }>();
	let pups = 0;
	let labbed = 0;
	let elsewhere = 0;
	for (const [id, { birthday, from }] of born) {
		if (from.kind !== 'field' || !from.date || !from.siteId) continue;
		const y = Number(from.season.slice(0, 4));
		const labAt = lab.get(id);
		if (labAt && labAt >= `${y}-08-01` && labAt <= `${y + 1}-07-31`) {
			labbed++;
			continue;
		}
		pups++;
		const site = perSite.get(from.siteId) ?? { pups: 0, seen: [] };
		perSite.set(from.siteId, site);
		site.pups++;
		const later = (field.get(id) ?? []).filter(
			(c) => c.season === from.season && c.date! > from.date!
		);
		const here = later.filter((c) => c.siteId === from.siteId);
		if (!here.length) {
			if (later.length) elsewhere++;
			continue;
		}
		const last = here.reduce((m, c) => (c.date! > m ? c.date! : m), from.date);
		const end = lastSet.get(`${from.season}|${from.siteId}`);
		site.seen.push({
			site: from.siteId,
			age: daysBetween(birthday, last),
			follow: end ? daysBetween(birthday, end) : null
		});
	}

	const all = [...perSite.values()].flatMap((s) => s.seen);
	const shown = [...perSite.entries()]
		.filter(([, s]) => s.seen.length >= AGE_LAST_MIN)
		.map(([id, s]) => ({
			name: siteName(d as Dataset, id),
			pups: s.pups,
			seen: s.seen.length,
			stats: boxOf(s.seen.map((r) => r.age))!,
			follow: round(median(s.seen.flatMap((r) => (r.follow != null ? [r.follow] : []))), 0)
		}))
		.sort((a, b) => a.name.localeCompare(b.name));
	const small = [...perSite.entries()]
		.filter(([, s]) => s.seen.length > 0 && s.seen.length < AGE_LAST_MIN)
		.map(([id, s]) => ({ name: siteName(d as Dataset, id), seen: s.seen.length }))
		.sort((a, b) => b.seen - a.seen || a.name.localeCompare(b.name));
	return {
		pups,
		lab: labbed,
		seen: all.length,
		elsewhere,
		median: round(median(all.map((r) => r.age)), 0),
		follow: round(median(all.flatMap((r) => (r.follow != null ? [r.follow] : []))), 0),
		sites: shown,
		small,
		stats:
			shown.length > 1
				? groupsText(
						[...perSite.values()]
							.filter((s) => s.seen.length >= AGE_LAST_MIN)
							.map((s) => s.seen.map((r) => r.age)),
						'nurseries in estimated age when last caught'
					)
				: null
	};
}

/**
 * Mean sea-surface temperature during pregnancy for pups born in a season: 1 December to
 * 30 September before it (about a ten-month gestation). OISST, else Coral Reef Watch.
 */
export function gestationSst(d: Pick<Dataset, 'ocean'>, season: string) {
	const y = Number(season.slice(0, 4));
	return mean(
		d.ocean
			.filter((o) => o.date >= `${y - 1}-12-01` && o.date <= `${y}-09-30`)
			.map((o) => o.oisst ?? o.crwSst)
	);
}

/**
 * Birth timing and sea temperature (#196): each season's median estimated birthday (pups first
 * scored at UWC 1–3, seasons with ≥ 10) against mean SST during pregnancy. Few seasons and
 * birthdays good to ± 1–2 weeks each: a hypothesis to test, not a finding.
 */
export function birthTimingSst(d: Dataset) {
	const { bySeason } = birthdays(d);
	const points = bySeason
		.map((b) => ({
			season: b.name,
			day: b.stats!.median,
			n: b.stats!.n,
			sst: round(gestationSst(d, b.name), 2)
		}))
		.filter((p): p is typeof p & { sst: number } => p.sst != null);
	const xy = points.map((p) => [p.sst, p.day] as [number, number]);
	const f = linearFit(xy);
	return {
		points,
		// 'earlier' or 'later' births in warmer years when p < 0.05, 'none' otherwise.
		link: !f ? null : f.p >= 0.05 ? 'none' : f.slope < 0 ? 'earlier' : 'later',
		stats: fitText(xy, 'days per °C')
	};
}

/** Seasons need this many pups for a size-at-birth point. */
export const BIRTH_SIZE_MIN = 10;

/**
 * Size at birth against sea temperature during pregnancy (#196, idea G). Each blacktip whose
 * birthday was scored at UWC 1–3 gets a back-calculated length at birth: its TL at that capture
 * minus the within-pup growth rate (`growthFromBirth`) times its estimated age (6, 18 or 30
 * days). The season mean (≥ 10 pups) is set against mean SST from December to September before
 * the season, as on the open-scar chart. `uwc1` repeats it with UWC 1 pups only (about 6 days
 * old, so the back-calculation barely matters) as a check on the growth rate's influence.
 */
export function sizeAtBirthSst(
	d: Pick<Dataset, 'captures' | 'individuals' | 'labSharks' | 'ocean'>
) {
	const rate = growthFromBirth(d).mmPerDay;
	const pups: { season: string; tl0: number; uwc: number }[] = [];
	if (rate != null)
		for (const { birthday, from } of uwcBirthdays(d).values()) {
			if (from.kind !== 'field' || from.tlMm == null || !from.date) continue;
			const age = daysBetween(birthday, from.date);
			if (age < 0) continue;
			pups.push({ season: from.season, tl0: from.tlMm - rate * age, uwc: from.uwc! });
		}
	const bySeason = (rows: typeof pups) =>
		[...new Set(rows.map((p) => p.season))]
			.sort()
			.map((season) => {
				const v = rows.filter((p) => p.season === season).map((p) => p.tl0);
				return {
					season,
					n: v.length,
					tl: round(mean(v), 1),
					sst: round(gestationSst(d, season), 2)
				};
			})
			.filter(
				(p): p is typeof p & { tl: number; sst: number } =>
					p.n >= BIRTH_SIZE_MIN && p.tl != null && p.sst != null
			);
	const points = bySeason(pups);
	const check = bySeason(pups.filter((p) => p.uwc === 1));
	const xy = points.map((p) => [p.sst, p.tl] as [number, number]);
	const xy1 = check.map((p) => [p.sst, p.tl] as [number, number]);
	const f = linearFit(xy);
	return {
		rate,
		n: pups.length,
		points,
		link: !f ? null : f.p >= 0.05 ? 'none' : f.slope < 0 ? 'smaller' : 'larger',
		stats: fitText(xy, 'mm per °C'),
		uwc1: { seasons: check.length, stats: check.length >= 3 ? fitText(xy1, 'mm per °C') : null }
	};
}

/** Ordinary least squares with standard errors; null if X'X is singular or no residual df. */
function fitOls(y: number[], X: number[][]) {
	const n = y.length;
	const p = X[0]?.length ?? 0;
	if (!p || n <= p) return null;
	const xtx = Array.from({ length: p }, (_, i) =>
		Array.from({ length: p }, (_, j) => X.reduce((a, r) => a + r[i] * r[j], 0))
	);
	const inv = invertSpd(xtx);
	if (!inv) return null;
	const xty = Array.from({ length: p }, (_, i) => X.reduce((a, r, k) => a + r[i] * y[k], 0));
	const beta = inv.map((row) => row.reduce((a, v, j) => a + v * xty[j], 0));
	const rss = y.reduce((a, v, k) => a + (v - X[k].reduce((b, x, j) => b + x * beta[j], 0)) ** 2, 0);
	const df = n - p;
	return { beta, se: inv.map((r, i) => Math.sqrt((rss / df) * r[i])), df };
}

/** Days after the birthday capture in which "seen again" is counted. */
export const SEEN_WINDOW = 30;
/** Seasons and nurseries need this many pups to get their own term; smaller ones are left out. */
export const TIMING_MIN_LEVEL = 10;
/** Shortest gap between the two captures of a growth pair. */
const GROWTH_MIN_DAYS = 7;

/**
 * Does birth timing matter? (#196, idea E) For blacktips whose birthday was scored at UWC 1–3,
 * from the capture that scored it:
 * - growth: mm/day to the next field capture that season, at least 7 days later and before any
 *   lab stay, regressed on birth day with season and nursery held fixed (least squares);
 * - seen again: caught again (any nursery, any later day) within 30 days, only for pups whose
 *   nursery still had a gillnet set at least 30 days after that capture and that weren't taken
 *   to the lab in the window, by logistic regression on birth day with log(1 + gillnet sets at
 *   that nursery in the window), season and nursery held fixed. A late-born pup is also caught
 *   late, with less of the season left, which is why the window and its effort are fixed.
 * Birth day is continuous in both tests (per 30 days); early/peak/late groups are display only.
 * The specification was fixed before looking at results; both are reported whatever they show.
 */
export function birthTimingEffects(
	d: Pick<Dataset, 'captures' | 'individuals' | 'labSharks' | 'sets'>
) {
	const born = uwcBirthdays(d);
	const lab = labStarts(d);
	const field = new Map<string, Dataset['captures']>();
	for (const c of d.captures) {
		if (c.kind !== 'field' || !c.date || !c.individualId || !born.has(c.individualId)) continue;
		const l = field.get(c.individualId);
		if (l) l.push(c);
		else field.set(c.individualId, [c]);
	}
	const nets = d.sets.filter((s) => s.gear === 'Gillnet' && s.date && s.siteId);
	const timings: BirthTiming[] = ['early', 'peak', 'late'];

	type Row = {
		y: number;
		x: number;
		season: string;
		site: string;
		timing: BirthTiming;
		e?: number;
	};
	const growth: Row[] = [];
	const seen: Row[] = [];
	let notFollowed = 0;
	for (const [id, { birthday, from }] of born) {
		if (from.kind !== 'field' || !from.date || !from.siteId) continue;
		const x = birthDay({ birthday, season: from.season }) / 30;
		const timing = birthTiming(birthday, from.season);
		const labAt = lab.get(id);
		const later = (field.get(id) ?? [])
			.filter(
				(c) => c.season === from.season && c.date! > from.date! && !(labAt && c.date! >= labAt)
			)
			.sort((a, b) => a.date!.localeCompare(b.date!));
		const base = { x, season: from.season, site: from.siteId, timing };

		const next = later.find((c) => daysBetween(from.date!, c.date!) >= GROWTH_MIN_DAYS);
		if (next && from.tlMm != null && next.tlMm != null) {
			const rate = (next.tlMm - from.tlMm) / daysBetween(from.date!, next.date!);
			if (rate > -1 && rate < 3) growth.push({ ...base, y: rate });
		}

		const end = new Date(Date.parse(from.date) + SEEN_WINDOW * 864e5).toISOString().slice(0, 10);
		const followed = nets.some(
			(s) => s.season === from.season && s.siteId === from.siteId && s.date! >= end
		);
		if (!followed || (labAt && labAt <= end)) {
			notFollowed++;
			continue;
		}
		const sets = nets.filter(
			(s) => s.siteId === from.siteId && s.date! > from.date! && s.date! <= end
		).length;
		seen.push({ ...base, y: later.some((c) => c.date! <= end) ? 1 : 0, e: Math.log1p(sets) });
	}

	// Season and nursery as effect-coded fixed effects, levels with enough pups only.
	const design = (rows: Row[], extra: (r: Row) => number[]) => {
		const keep = (key: 'season' | 'site') => {
			const n = new Map<string, number>();
			for (const r of rows) n.set(r[key], (n.get(r[key]) ?? 0) + 1);
			return [...n]
				.filter(([, k]) => k >= TIMING_MIN_LEVEL)
				.map(([l]) => l)
				.sort();
		};
		const seasons = keep('season');
		const sites = keep('site');
		const used = rows.filter((r) => seasons.includes(r.season) && sites.includes(r.site));
		const X = used.map((r) => [
			1,
			...extra(r),
			...(seasons.length > 1 ? effectCode(seasons, r.season) : []),
			...(sites.length > 1 ? effectCode(sites, r.site) : [])
		]);
		return { used, X, dropped: rows.length - used.length };
	};

	const g = design(growth, (r) => [r.x]);
	const gFit = g.used.length
		? fitOls(
				g.used.map((r) => r.y),
				g.X
			)
		: null;
	const gSlope = gFit ? gFit.beta[1] : null;
	const gSe = gFit ? gFit.se[1] : null;
	const gP = gFit && gSe ? tTestP(gSlope! / gSe, gFit.df) : null;

	const s = design(seen, (r) => [r.x, r.e!]);
	const sy = s.used.map((r) => r.y);
	const sFit = s.used.length ? fitBinomialGlmm(sy, s.X, []) : null;
	const sNull = s.used.length
		? fitBinomialGlmm(
				sy,
				s.X.map((r) => [r[0], ...r.slice(2)]),
				[]
			)
		: null;
	const sLr = sFit && sNull ? Math.max(0, 2 * (sFit.loglik - sNull.loglik)) : null;
	const sP = sLr != null ? chiSquareP(sLr, 1) : null;
	const sB = sFit?.beta[1] ?? null;
	const sSe = sFit?.betaSe[1] ?? null;

	const label = (t: BirthTiming) => TIMING_LABEL[t];
	return {
		growth: {
			n: g.used.length,
			dropped: g.dropped,
			boxes: timings.map((t) => ({
				name: label(t),
				stats: boxOf(g.used.filter((r) => r.timing === t).map((r) => r.y))
			})),
			perMonth: round(gSlope, 3),
			lo: gSlope != null && gSe != null ? round(gSlope - 1.96 * gSe, 3) : null,
			hi: gSlope != null && gSe != null ? round(gSlope + 1.96 * gSe, 3) : null,
			p: gP,
			stats: gFit
				? `Least squares with season and nursery held fixed: ${gSlope! >= 0 ? '+' : ''}${num(gSlope, 3)} mm/day per 30 days later birth (95% CI ${num(gSlope! - 1.96 * gSe!, 3)} to ${num(gSlope! + 1.96 * gSe!, 3)}), t(${gFit.df}) = ${num(gSlope! / gSe!, 2)}, ${pValue(gP)} (n = ${g.used.length} pups).`
				: null
		},
		seen: {
			n: s.used.length,
			dropped: s.dropped,
			notFollowed,
			window: SEEN_WINDOW,
			groups: timings.map((t) => {
				const rows = s.used.filter((r) => r.timing === t);
				const k = rows.filter((r) => r.y === 1).length;
				const w = wilson(k, rows.length);
				return {
					name: label(t),
					n: rows.length,
					seen: k,
					share: round(w?.p, 3),
					lo: round(w?.lo, 3),
					hi: round(w?.hi, 3)
				};
			}),
			oddsRatio: sB != null ? round(Math.exp(sB), 2) : null,
			lo: sB != null && sSe != null ? round(Math.exp(sB - 1.96 * sSe), 2) : null,
			hi: sB != null && sSe != null ? round(Math.exp(sB + 1.96 * sSe), 2) : null,
			p: sP,
			stats:
				sFit && sNull && sLr != null && sB != null && sSe != null
					? `Logistic regression with gillnet sets in the window, season and nursery held fixed: odds ratio ${num(Math.exp(sB), 2)} per 30 days later birth (95% CI ${num(Math.exp(sB - 1.96 * sSe), 2)} to ${num(Math.exp(sB + 1.96 * sSe), 2)}), likelihood-ratio χ²(1) = ${num(sLr, 2)}, ${pValue(sP)} (n = ${s.used.length} pups).`
					: null
		}
	};
}
