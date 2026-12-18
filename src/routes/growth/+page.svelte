<script lang="ts">
	import ChartCard from '#lib/components/ChartCard.svelte';
	import DataTable from '#lib/components/DataTable.svelte';
	import BoxPlot from '#lib/components/charts/BoxPlot.svelte';
	import Histogram from '#lib/components/charts/Histogram.svelte';
	import LineChart from '#lib/components/charts/LineChart.svelte';
	import Scatter from '#lib/components/charts/Scatter.svelte';
	import { num, pValue } from '#lib/format';
	import { SPECIES } from '#lib/species';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const groups = [
		{ name: 'Cm', color: SPECIES.Cm.color },
		{ name: 'Na', color: SPECIES.Na.color }
	];
</script>

<div class="container">
	<header class="page-head">
		<p class="eyebrow">Biology</p>
		<h1>Growth</h1>
		<p class="lede">
			Pups caught twice tell us how fast they grow. Growth here is the change in total length
			between consecutive captures of the same tagged shark, at least a week apart, within one
			season ({num(data.n)} pairs). Median: blacktip
			{num(data.medianCm, 2)} mm/day, sicklefin lemon {num(data.medianNa, 2)} mm/day.
		</p>
	</header>

	<section class="section grid-2">
		<ChartCard
			title="Growth-rate distribution"
			subtitle="mm per day between captures; small negative values are measurement error"
			stats={data.stats.dist}
		>
			<Histogram
				edges={data.edges}
				series={[
					{ name: SPECIES.Cm.common, color: SPECIES.Cm.color, counts: data.histCm },
					{ name: SPECIES.Na.common, color: SPECIES.Na.color, counts: data.histNa }
				]}
				xLabel="Growth (mm/day)"
				xFormat={(v) => num(v, 1)}
				markers={[{ x: 0, label: 'no growth' }]}
			/>
		</ChartCard>
		<ChartCard
			title="Short intervals are noisier"
			subtitle="Growth rate against days between captures"
			stats={data.stats.noise}
		>
			<Scatter
				points={data.scatter}
				{groups}
				xLabel="Days between captures"
				yLabel="mm/day"
				yFormat={(v) => num(v, 1)}
			/>
		</ChartCard>
		<ChartCard
			title="Do pups grow faster in warmer water?"
			papers={['bouyoucos2022nursery']}
			subtitle="Blacktip growth against mean sea-surface temperature between the two captures"
			note={data.sstFit
				? `Slope ${num(data.sstFit.slope, 2)} mm/day per °C, R² ${num(data.sstFit.r2, 2)}, ${pValue(data.sstFit.p)}, n = ${data.sstFit.n}. Satellite SST is offshore; nursery water is warmer and more variable (in-situ loggers: #10).`
				: ''}
		>
			<Scatter
				points={data.sstScatter}
				fits={data.sstFit
					? [{ name: 'Linear fit', color: 'var(--ink)', points: data.sstFit.points }]
					: []}
				xLabel="Mean SST (°C)"
				yLabel="mm/day"
				xFormat={(v) => num(v, 1)}
				yFormat={(v) => num(v, 1)}
			/>
		</ChartCard>
		<ChartCard
			title="Growth against starting size"
			subtitle="Growth rate against length at the first of the two captures"
			stats={data.stats.size}
		>
			<Scatter
				points={data.sizeScatter}
				{groups}
				xLabel="TL at first capture (mm)"
				yLabel="mm/day"
				yFormat={(v) => num(v, 1)}
			/>
		</ChartCard>
		<ChartCard
			title="Growth by nursery"
			papers={['bouyoucos2022nursery']}
			subtitle="Nurseries with ≥ 5 recapture pairs"
			stats={data.stats.site}
		>
			<BoxPlot boxes={data.bySite} yLabel="mm/day" yFormat={(v) => num(v, 2)} />
		</ChartCard>
		<ChartCard
			title="Mass change"
			subtitle="Grams per day between captures. Newborns can lose mass while using up the liver energy reserves from their mother."
			stats={data.stats.mass}
		>
			<Scatter points={data.mass} {groups} xLabel="Days between captures" yLabel="g/day" />
		</ChartCard>
		<ChartCard
			title="Lab vs field length growth"
			subtitle="Blacktips recaptured in the wild against sharks held at CRIOBE for experiments"
			stats={data.stats.labTl}
		>
			<BoxPlot boxes={data.labVsField} yLabel="mm/day" yFormat={(v) => num(v, 2)} />
		</ChartCard>
		<ChartCard title="Lab vs field mass change" subtitle="Grams per day" stats={data.stats.labMass}>
			<BoxPlot boxes={data.labMass} yLabel="g/day" yFormat={(v) => num(v, 1)} />
		</ChartCard>
	</section>

	{#if data.fromBirth.points.length >= 20}
		{@const g = data.fromBirth}
		<section class="section">
			<ChartCard
				title="Growth from birth"
				papers={['debaere2023umbilicus']}
				subtitle="Blacktip total length against estimated age, for pups whose birthday was scored at UWC 1–3 (every measured field capture before any lab stay)"
				note={`${num(g.points.length)} captures of ${num(g.sharks)} pups, ${num(g.laterPoints)} of them later captures of ${num(g.laterSharks)} pups.${g.birthTl != null ? ` The line's slope uses only repeat captures of the same pup, so size differences between pups don't bias it: ${num(g.mmPerDay, 2)} mm/day (95% CI ${num(g.mmPerDayLo, 2)}–${num(g.mmPerDayHi, 2)}). Its intercept puts the average length at birth at about ${num(g.birthTl)} mm.` : ''} Ages come from the wound class, so each is good to about one to two weeks, and the capture the birthday was scored at sits at 6, 18 or 30 days by construction.${data.fromBirthVbgf.length ? ' The dashed curve is the von Bertalanffy curve below over the same days; its age 0 is the mean newborn with an open scar, not birth.' : ''}${g.beforeBirth ? ` ${num(g.beforeBirth)} capture${g.beforeBirth === 1 ? ' is' : 's are'} dated before the shark's estimated birthday and left out.` : ''}`}
				stats={g.stats}
			>
				<Scatter
					points={g.points}
					groups={[
						{ name: 'Capture the birthday was scored at', color: 'var(--series-1)' },
						{ name: 'Later captures', color: 'var(--series-3)' }
					]}
					fits={[
						{ name: 'Within-pup fit', color: 'var(--ink)', points: g.line },
						...(data.fromBirthVbgf.length
							? [
									{
										name: 'Von Bertalanffy',
										color: 'var(--ink-2)',
										dashed: true,
										points: data.fromBirthVbgf
									}
								]
							: [])
					]}
					jitter={1.5}
					xLabel="Estimated age (days)"
					yLabel="Total length (mm)"
					xFormat={(x) => num(x, 0)}
					yFormat={(y) => num(y)}
				/>
			</ChartCard>
		</section>
	{/if}

	{#if data.vbgf}
		{@const v = data.vbgf}
		<section class="section">
			<ChartCard
				title="A growth curve for blacktips (von Bertalanffy)"
				subtitle={`Total length by age: starts at the newborn mean (${num(v.l0)} mm, open umbilical scar) and levels off at the mean of the largest 10% of adults (${num(v.linf)} mm, ${v.adults} adults measured)`}
				note={`Growth constant K = ${num(v.k, 2)} per year (95% bootstrap interval ${num(v.kLo, 2)}–${num(v.kHi, 2)}), fitted to ${num(v.pairs)} recapture increments at least a month apart (Fabens method).${v.ageAt1m != null ? ` On this curve a blacktip reaches 1 m at about ${num(v.ageAt1m, 1)} years.` : ''} Recaptured pups span only the first year or so, so juvenile growth alone cannot fix the adult size: the curve borrows it from the adult datasheet, and the shape beyond the nursery years is an extrapolation.`}
			>
				<LineChart
					xLabel="Age (years)"
					yLabel="Total length (mm)"
					xFormat={(x) => num(x, 0)}
					yFormat={(y) => num(y)}
					series={[
						{ name: 'Fitted curve', color: SPECIES.Cm.color, points: v.curve },
						{
							name: 'Slower (K lower limit)',
							color: 'var(--ink-2)',
							dashed: true,
							points: v.curveLo
						},
						{
							name: 'Faster (K upper limit)',
							color: 'var(--ink-2)',
							dashed: true,
							points: v.curveHi
						}
					]}
					refs={[{ y: v.linf, label: 'largest adults' }]}
				/>
			</ChartCard>
		</section>
	{/if}

	{#if data.acrossSeasons.length}
		<section class="section card">
			<h2 class="h">Sharks seen again in a later season</h2>
			<p class="muted small">
				Est. age later: days from the estimated birthday to the later capture, only where the
				birthday comes from an unhealed umbilical wound (UWC 1–3, good to about ±1–2 weeks); blank
				otherwise. Check: the captures disagree (sex, species or a shrinking length), so they may be
				two sharks sharing a tag; listed on the Data quality page.
			</p>
			<DataTable
				columns={[
					{ key: 'id', label: 'Shark', href: 'href' },
					{ key: 'species', label: 'Species' },
					{ key: 'siteA', label: 'Nursery first' },
					{ key: 'siteB', label: 'Nursery later' },
					{ key: 'tl0', label: 'TL first (mm)', num: true },
					{ key: 'days', label: 'Days apart', num: true },
					{ key: 'age', label: 'Est. age later (days)', num: true },
					{ key: 'rate', label: 'mm/day', num: true, dp: 3 },
					{ key: 'check', label: 'Check' }
				]}
				rows={data.acrossSeasons.map((r) => ({
					...r,
					href: `/sharks/${encodeURIComponent(r.id)}`
				}))}
			/>
		</section>
	{/if}
</div>

<style>
	.h {
		font-size: 1.1rem;
		margin: 0 0 8px;
	}
</style>
