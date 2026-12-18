/**
 * Estimated birthdays and umbilical wound class (UWC) from the curated blacktip workbooks.
 *
 * A birthday is back-calculated from the UWC at capture (Debaere et al. 2023: UWC 1 ≈ 6 days old,
 * 2 ≈ 18, 3 ≈ 30, 4 ≈ 36); recaptured sharks that don't fit the model keep the birthday of their
 * earliest capture. Both are estimates, so the page labels them as such. One birthday per shark.
 */
import type { Dataset } from '../data';
import { daysBetween } from '../import/normalize';
import { round, siteName, boxOf, fulton } from './common';
import { groupsText, tableText, trendText } from './tests';
import { median } from '#lib/stats';

export type BirthTiming = 'early' | 'peak' | 'late';

/** Early = August–October, peak = November, late = December onwards (the lab's grouping). */
export function birthTiming(birthday: string): BirthTiming {
	const m = Number(birthday.slice(5, 7));
	if (m >= 8 && m <= 10) return 'early';
	if (m === 11) return 'peak';
	return 'late';
}

export const TIMING_LABEL: Record<BirthTiming, string> = {
	early: 'Early (Aug–Oct)',
	peak: 'Peak (Nov)',
	late: 'Late (Dec–Feb)'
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
		values: rows.filter((r) => birthTiming(r.birthday) === t).map((r) => r.k)
	}));
	const timingShare = seasons.map((s) => {
		const inS = rows.filter((r) => r.season === s);
		return {
			season: s,
			...Object.fromEntries(
				timings.map((t) => [t, inS.filter((r) => birthTiming(r.birthday) === t).length])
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
