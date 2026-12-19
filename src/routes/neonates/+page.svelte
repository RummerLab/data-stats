<script lang="ts">
	import ScarTransitions from '#lib/components/ScarTransitions.svelte';
	import ChartCard from '#lib/components/ChartCard.svelte';
	import BarChart from '#lib/components/charts/BarChart.svelte';
	import BoxPlot from '#lib/components/charts/BoxPlot.svelte';
	import Histogram from '#lib/components/charts/Histogram.svelte';
	import LineChart from '#lib/components/charts/LineChart.svelte';
	import Scatter from '#lib/components/charts/Scatter.svelte';
	import { num, pct, pValue, season } from '#lib/format';
	import { SPECIES } from '#lib/species';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const dayLabel = (day: number) => {
		const d = new Date(Date.UTC(2001, 7, 1) + day * 86_400_000);
		return `${d.getUTCDate()} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()]}`;
	};
	const withWindow = $derived(data.window.filter((w) => w.n >= 5));
	const b = $derived(data.birthdays);
	const te = $derived(data.timingEffects);
	const bs = $derived(data.birthSize);
	const r = $derived(data.uwcRecap);
	const rc = $derived(data.recruit);
	const af = $derived(data.ageFirst);
	const al = $derived(data.ageLast);
</script>

<div class="container">
	<header class="page-head">
		<p class="eyebrow">Biology</p>
		<h1>Newborns</h1>
		<p class="lede">
			A newborn shark carries an umbilical scar that heals over a few weeks, which lets field teams
			tell this year's pups from older juveniles. Tracking open scars through the season reveals
			when mothers give birth, and how big pups are when they arrive.
		</p>
	</header>

	<section class="section grid-2">
		<ChartCard
			title="Share of pups with an unhealed scar, week by week"
			papers={['debaere2023umbilicus', 'debaere2025injuries']}
			subtitle="Open or healing umbilical scars among first captures (weeks with ≥ 5 sharks)"
			stats={data.stats.open}
		>
			<LineChart
				series={[
					{
						name: SPECIES.Cm.common,
						color: SPECIES.Cm.color,
						dots: true,
						points: data.weeks.map((w, i) => ({ x: w * 7, y: data.openCm[i] }))
					},
					{
						name: SPECIES.Na.common,
						color: SPECIES.Na.color,
						dots: true,
						points: data.weeks.map((w, i) => ({ x: w * 7, y: data.openNa[i] }))
					}
				]}
				xFormat={dayLabel}
				yFormat={(v) => pct(v)}
				yDomain={[0, 1]}
			/>
		</ChartCard>
		<ChartCard
			title="Pups get bigger as the season goes on"
			subtitle="Total length at first capture against date"
			note={[
				data.fitCm
					? `Blacktip: +${num(data.fitCm.slope * 30, 1)} mm per month (R² ${num(data.fitCm.r2, 2)}).`
					: '',
				data.fitNa
					? `Sicklefin lemon: +${num(data.fitNa.slope * 30, 1)} mm per month (R² ${num(data.fitNa.r2, 2)}).`
					: ''
			].join(' ')}
			stats={data.stats.size}
		>
			<Scatter
				points={data.sizeScatter.map((p) => ({
					...p,
					g: p.g === 'Cm' ? SPECIES.Cm.common : SPECIES.Na.common
				}))}
				groups={[
					{ name: SPECIES.Cm.common, color: SPECIES.Cm.color },
					{ name: SPECIES.Na.common, color: SPECIES.Na.color }
				]}
				fits={[
					...(data.fitCm
						? [{ name: 'Blacktip trend', color: 'var(--ink)', points: data.fitCm.points }]
						: []),
					...(data.fitNa
						? [
								{
									name: 'Lemon trend',
									color: 'var(--ink-2)',
									points: data.fitNa.points,
									dashed: true
								}
							]
						: [])
				]}
				xFormat={dayLabel}
				xLabel="Date in season"
				yLabel="TL (mm)"
				r={2.5}
				opacity={0.45}
			/>
		</ChartCard>
		<ChartCard
			title="Birth window by season"
			papers={['debaere2023umbilicus']}
			subtitle="When open-scar pups were caught: 10th, 50th and 90th percentile dates (seasons with ≥ 5 open-scar pups)"
			stats={data.stats.window}
		>
			<LineChart
				series={[
					{
						name: 'Early (10%)',
						color: 'var(--series-3)',
						dots: true,
						points: withWindow.map((w, i) => ({ x: i, y: w.q10 }))
					},
					{
						name: 'Median',
						color: 'var(--series-1)',
						dots: true,
						points: withWindow.map((w, i) => ({ x: i, y: w.q50 }))
					},
					{
						name: 'Late (90%)',
						color: 'var(--series-7)',
						dots: true,
						points: withWindow.map((w, i) => ({ x: i, y: w.q90 }))
					}
				]}
				xFormat={(v) => season(withWindow[Math.round(v)]?.season ?? '')}
				yFormat={dayLabel}
			/>
		</ChartCard>
		<ChartCard
			title="Newborn size and sea temperature during pregnancy"
			subtitle="Mean TL of open-scar blacktips per season against mean SST from December to September before the season"
			note={data.gFit
				? `Slope ${num(data.gFit.slope, 1)} mm per °C, R² ${num(data.gFit.r2, 2)}, ${pValue(data.gFit.p)}, ${data.gFit.n} seasons. Few seasons: treat as a hypothesis, not a result.`
				: 'Not enough seasons yet.'}
		>
			<Scatter
				points={data.bySeason
					.filter((r) => r.n >= 10 && r.gSst != null && r.tl != null)
					.map((r) => ({ x: r.gSst!, y: r.tl!, label: `${season(r.season)} (n = ${r.n})` }))}
				xLabel="Gestation SST (°C)"
				yLabel="Newborn TL (mm)"
				xFormat={(v) => num(v, 1)}
				r={6}
				opacity={0.85}
			/>
		</ChartCard>
		<ChartCard
			title="Newborns and juveniles each season"
			subtitle="Age class at first capture (newborn = neonate or unhealed scar)"
			stats={data.stats.ageMix}
		>
			<BarChart
				stacked
				categories={data.ageMix.map((r) => season(r.season))}
				series={[
					{ name: 'Newborn', color: 'var(--series-3)', values: data.ageMix.map((r) => r.neonate) },
					{
						name: 'Older juvenile',
						color: 'var(--series-1)',
						values: data.ageMix.map((r) => r.juvenile)
					},
					{ name: 'Not recorded', color: 'var(--axis)', values: data.ageMix.map((r) => r.unknown) }
				]}
			/>
		</ChartCard>
		<ChartCard
			title="Size by scar stage"
			papers={['debaere2023umbilicus']}
			subtitle="Mean TL at first capture: open → healing → healed"
			stats={data.stats.scar}
		>
			<BarChart
				categories={data.usSize.map((u) => u.u)}
				series={[
					{
						name: SPECIES.Cm.common,
						color: SPECIES.Cm.color,
						values: data.usSize.map((u) => u.cm)
					},
					{ name: SPECIES.Na.common, color: SPECIES.Na.color, values: data.usSize.map((u) => u.na) }
				]}
				valueFormat={(v) => num(v)}
			/>
		</ChartCard>
	</section>

	<ScarTransitions groups={data.scarTransitions} />

	<section class="section" id="birthdays">
		<h2 class="h">Estimated birthdays</h2>
		{#if b.n}
			<p class="muted">
				The lab's curated blacktip dataset scores the umbilical wound class (UWC 1–4) at each
				capture and back-calculates a birthday from it: about 6, 18, 30 and 36 days before capture
				for classes 1 to 4 (Debaere et al. 2023). Recaptured pups that don't fit the model keep the
				birthday from their earliest capture. These are estimates, good to about one to two weeks
				for a single shark, one per shark. A healed wound (UWC 4) only says a pup is at least about
				a month old (recaptures show some get there in three weeks), so the {num(b.nHealed)} sharks first
				scored at UWC 4 are left out of the charts below: they use the {num(b.n)} blacktips first scored
				at UWC 1–3, from {season(b.firstSeason ?? '')} to {season(b.lastSeason ?? '')}.
			</p>
		{:else}
			<p class="muted">
				No curated blacktip workbook with umbilical wound classes and birthdays has been imported.
			</p>
		{/if}
	</section>

	{#if b.n}
		<section class="section grid-2">
			<ChartCard
				title="When blacktip pups are born"
				papers={['debaere2023umbilicus']}
				subtitle="Estimated birthdays by week, all seasons together (one per shark, UWC 1–3)"
				note={b.medianDay != null ? `Median estimated birthday: ${dayLabel(b.medianDay)}.` : ''}
			>
				<Histogram
					edges={b.edges}
					series={[{ name: 'Births', color: SPECIES.Cm.color, counts: b.counts }]}
					xFormat={dayLabel}
					xLabel="Estimated birthday"
					yLabel="Sharks"
					markers={b.medianDay != null ? [{ x: b.medianDay, label: 'Median' }] : []}
				/>
			</ChartCard>
			{#if rc.bins.length}
				<ChartCard
					title="Recruitment curve"
					papers={['debaere2023umbilicus']}
					subtitle="Wound class of blacktips caught for the first time that season, by fortnight (all seasons with UWC together)"
					note={`${num(rc.n)} first captures over ${rc.nSeasons} seasons; fortnights with ≥ 10 sharks, labelled by their first day. UWC 1 means born within about the last 12 days, UWC 1–3 under about a month old, so the lower three bands are this season's recruits. A first capture without a class is left out.`}
					stats={rc.stats}
				>
					<BarChart
						stacked
						categories={rc.bins.map((x) => dayLabel(x.day))}
						yLabel="Share of new blacktips"
						valueFormat={(v) => pct(v)}
						series={[
							{
								name: 'UWC 1 (fresh)',
								color: 'var(--seq-2)',
								values: rc.bins.map((x) => x.share[0])
							},
							{ name: 'UWC 2', color: 'var(--seq-3)', values: rc.bins.map((x) => x.share[1]) },
							{ name: 'UWC 3', color: 'var(--seq-5)', values: rc.bins.map((x) => x.share[2]) },
							{
								name: 'UWC 4 (healed)',
								color: 'var(--seq-7)',
								values: rc.bins.map((x) => x.share[3])
							}
						]}
					/>
				</ChartCard>
			{/if}
			{#if af.sites.length > 1}
				<ChartCard
					title="Age at first capture by nursery"
					papers={['debaere2023umbilicus']}
					subtitle="Estimated age of each blacktip at its first capture, from the wound class (nurseries with ≥ 30 new sharks, most caught at about 6 days first)"
					note={`${num(af.n)} first captures of sharks not caught in an earlier season. A month or more (UWC 4) also holds older juveniles born the season before, so the test below only compares pups first caught under a month old. Nurseries were sampled in different seasons and weeks, and the age mix shifts through the season (see the recruitment curve), so read the bars with that in mind.`}
					stats={af.stats}
				>
					<BarChart
						stacked
						horizontal
						categories={af.sites.map((x) => `${x.name} (n = ${num(x.n)})`)}
						valueFormat={(v) => pct(v)}
						series={af.labels.map((name, i) => ({
							name,
							color: ['var(--seq-2)', 'var(--seq-3)', 'var(--seq-5)', 'var(--seq-7)'][i],
							values: af.sites.map((x) => x.share[i])
						}))}
					/>
				</ChartCard>
			{/if}
			{#if al.sites.length > 0}
				<ChartCard
					title="Estimated age when last caught"
					papers={['debaere2023umbilicus']}
					subtitle="Days from each blacktip's estimated birthday (UWC 1–3) to its last capture at the same nursery in its birth season, for pups caught again there (nurseries with ≥ 10)"
					note={`${num(al.seen)} of ${num(al.pups)} pups with a birthday from UWC 1–3 were caught again at the nursery where it was scored; only they are shown, because for the rest the last capture is the one that dated them.${al.elsewhere ? ` ${num(al.elsewhere)} more were caught again only at another nursery.` : ''} ${num(al.lab)} pups taken to the lab in their birth season are left out. This is a minimum: a pup not caught again may have died, left or simply been missed, so it is not time spent in the nursery (apparent survival on the Recaptures page estimates that). Netting at their nurseries went on until these pups were a median of ${num(al.follow)} days old; their median age when last caught is ${num(al.median)} days.${al.small.length ? ` Not drawn (fewer than 10 seen again): ${al.small.map((x) => `${x.name} ${x.seen}`).join(', ')}.` : ''}`}
					stats={al.stats}
				>
					<BoxPlot
						boxes={al.sites.map((x) => ({
							name: `${x.name} (${num(x.seen)} of ${num(x.pups)})`,
							stats: x.stats,
							color: SPECIES.Cm.color
						}))}
						yLabel="Days since birth"
						yFormat={(v) => num(v, 0)}
					/>
				</ChartCard>
			{/if}
			<ChartCard
				title="Birth timing by season"
				papers={['debaere2023umbilicus']}
				subtitle="Estimated birthdays per season (UWC 1–3, seasons with ≥ 10 sharks)"
				stats={b.stats.season}
			>
				<BoxPlot
					boxes={b.bySeason.map((x) => ({ ...x, name: season(x.name), stats: x.stats! }))}
					yLabel="Birthday"
					yFormat={dayLabel}
				/>
			</ChartCard>
			{#if data.birthSst.points.length >= 5}
				<ChartCard
					title="Birth timing and sea temperature during pregnancy"
					papers={['debaere2023umbilicus']}
					subtitle="Median estimated birthday per season (UWC 1–3, ≥ 10 sharks) against mean SST from December to September before the season"
					note={`${data.birthSst.points.length} seasons, and each birthday is good to about one to two weeks. Warmer water could speed up pregnancy and bring births forward. ${{ earlier: 'These seasons line up with that, but so few seasons can only suggest it: treat it as a hypothesis.', later: 'In these seasons warmer years had later births instead, but so few seasons can only suggest it: treat it as a hypothesis.', none: 'These seasons show no detectable link, and so few seasons could miss a modest one.' }[data.birthSst.link ?? 'none']}`}
					stats={data.birthSst.stats}
				>
					<Scatter
						points={data.birthSst.points.map((p) => ({
							x: p.sst,
							y: p.day,
							label: `${season(p.season)} (n = ${num(p.n)})`
						}))}
						xLabel="Gestation SST (°C)"
						yLabel="Median birthday"
						xFormat={(v) => num(v, 1)}
						yFormat={dayLabel}
						r={6}
						opacity={0.85}
					/>
				</ChartCard>
			{/if}
			{#if bs.points.length >= 3}
				<ChartCard
					title="Size at birth and sea temperature during pregnancy"
					papers={['debaere2023umbilicus']}
					subtitle="Mean estimated length at birth per season (UWC 1–3, ≥ 10 pups) against mean SST from December to September before the season"
					note={`Length at birth = TL at the capture that scored the birthday minus ${num(bs.rate, 2)} mm/day (the within-pup growth rate on the Growth page) times the estimated age, so it is a back-calculation, not a measurement. ${bs.link === 'none' ? 'No detectable link.' : bs.link === 'larger' ? 'Larger newborns after warmer pregnancies.' : 'Smaller newborns after warmer pregnancies.'} The seasons span ${num(Math.max(...bs.points.map((p) => p.sst)) - Math.min(...bs.points.map((p) => p.sst)), 1)} °C (${num(Math.min(...bs.points.map((p) => p.sst)), 1)}–${num(Math.max(...bs.points.map((p) => p.sst)), 1)} °C), so this can't speak to larger differences.${bs.uwc1.stats ? ` UWC 1 pups only (about 6 days old, little back-calculation): ${bs.uwc1.stats}` : ''}`}
					stats={bs.stats}
				>
					<Scatter
						points={bs.points.map((p) => ({
							x: p.sst,
							y: p.tl,
							label: `${season(p.season)} (n = ${num(p.n)})`
						}))}
						xLabel="Gestation SST (°C)"
						yLabel="Length at birth (mm)"
						xFormat={(v) => num(v, 1)}
						r={6}
						opacity={0.85}
					/>
				</ChartCard>
			{/if}
			<ChartCard
				title="Early, peak and late births each season"
				subtitle="Estimated birth month of pups first scored at UWC 1–3: before, during, or after November of the capture season"
				stats={b.stats.timing}
			>
				<BarChart
					stacked
					categories={b.timingShare.map((r) => season(r.season))}
					series={[
						{
							name: 'Early (before Nov)',
							color: 'var(--series-3)',
							values: b.timingShare.map((r) => r.early)
						},
						{
							name: 'Peak (Nov)',
							color: 'var(--series-1)',
							values: b.timingShare.map((r) => r.peak)
						},
						{
							name: 'Late (after Nov)',
							color: 'var(--series-7)',
							values: b.timingShare.map((r) => r.late)
						}
					]}
				/>
			</ChartCard>
			<ChartCard
				title="Birth timing by nursery"
				papers={['debaere2023umbilicus']}
				subtitle="Estimated birthdays by the nursery where the wound was scored (UWC 1–3, ≥ 10 sharks), earliest median first"
				stats={b.stats.site}
			>
				<BoxPlot
					boxes={b.bySite.filter((x) => x.stats).map((x) => ({ ...x, stats: x.stats! }))}
					yLabel="Birthday"
					yFormat={dayLabel}
				/>
			</ChartCard>
			<ChartCard
				title="Size by umbilical wound class"
				papers={['debaere2023umbilicus']}
				subtitle="Blacktip total length at the first capture of the season with a UWC (1 = fresh wound, 4 = healed)"
				stats={b.stats.uwc}
			>
				<BoxPlot
					boxes={b.uwcSize.filter((x) => x.stats).map((x) => ({ ...x, stats: x.stats! }))}
					yLabel="TL (mm)"
					yFormat={(v) => num(v)}
				/>
			</ChartCard>
			{#if r.n >= 10}
				<ChartCard
					title="Wound class at recapture"
					papers={['debaere2023umbilicus']}
					subtitle="Later captures of blacktip pups first caught at UWC 1 that season, by days since that capture"
					note={`${num(r.n)} recaptures of ${num(r.pups)} pups, none after a lab stay. A UWC 1 pup is about 6 days old, so the class ages predict UWC 3 about ${r.expectUwc3} days and UWC 4 about ${r.expectUwc4} days later.`}
					stats={r.stats}
				>
					<BarChart
						stacked
						categories={r.categories}
						yLabel="Recaptures"
						series={[
							{ name: 'UWC 1 (fresh)', color: 'var(--seq-2)', values: r.counts[0] },
							{ name: 'UWC 2', color: 'var(--seq-3)', values: r.counts[1] },
							{ name: 'UWC 3', color: 'var(--seq-5)', values: r.counts[2] },
							{ name: 'UWC 4 (healed)', color: 'var(--seq-7)', values: r.counts[3] }
						]}
					/>
				</ChartCard>
			{/if}
			<ChartCard
				title="Body condition and birth timing"
				subtitle="Fulton's K of newborns (UWC 1–3) at the capture their birthday was scored from"
				stats={b.stats.k}
			>
				<BoxPlot
					boxes={b.kTiming.filter((x) => x.stats).map((x) => ({ ...x, stats: x.stats! }))}
					yLabel="K"
					yFormat={(v) => num(v, 2)}
				/>
			</ChartCard>
			{#if te.growth.boxes.filter((x) => x.stats && x.stats.n >= 10).length > 1}
				<ChartCard
					title="Growth and birth timing"
					subtitle="Blacktip growth (mm/day) from the capture that scored the birthday (UWC 1–3) to the next one that season, at least 7 days later"
					note={`Tested on birth day, not the three groups.${te.growth.dropped ? ` ${num(te.growth.dropped)} pups from seasons or nurseries with fewer than 10 are left out.` : ''} Late-born pups are also caught later in the season, so birth timing and the time of year move together.`}
					stats={te.growth.stats}
				>
					<BoxPlot
						boxes={te.growth.boxes
							.filter((x) => x.stats && x.stats.n >= 10)
							.map((x) => ({ ...x, stats: x.stats!, color: SPECIES.Cm.color }))}
						yLabel="mm/day"
						yFormat={(v) => num(v, 2)}
					/>
				</ChartCard>
			{/if}
			{#if te.seen.groups.filter((g) => g.n >= 10).length > 1}
				<ChartCard
					title="Seen again and birth timing"
					subtitle={`Share of blacktip pups caught again within ${te.seen.window} days of the capture that scored their birthday (UWC 1–3). Whiskers: 95% Wilson interval.`}
					note={`Only pups whose nursery was still being netted ${te.seen.window} days later and that weren't taken to the lab in that time (${num(te.seen.notFollowed)} left out), so late-born pups aren't counted as missed after fieldwork ended. Being seen again depends on survival, staying in the nursery and being caught, so it is not a survival rate.${te.seen.dropped ? ` ${num(te.seen.dropped)} more from seasons or nurseries with fewer than 10 pups are left out.` : ''}`}
					stats={te.seen.stats}
				>
					<BarChart
						categories={te.seen.groups
							.filter((g) => g.n >= 10)
							.map((g) => `${g.name} (n = ${num(g.n)})`)}
						series={[
							{
								name: 'Seen again',
								color: SPECIES.Cm.color,
								values: te.seen.groups.filter((g) => g.n >= 10).map((g) => g.share)
							}
						]}
						errors={te.seen.groups
							.filter((g) => g.n >= 10)
							.map((g) => (g.lo != null && g.hi != null ? [g.lo, g.hi] : null))}
						valueFormat={(v) => pct(v)}
					/>
				</ChartCard>
			{/if}
		</section>
	{/if}
</div>
