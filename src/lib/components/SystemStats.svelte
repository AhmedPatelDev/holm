<script>
	// Admin-only host telemetry strip, mounted by the Dashboard tab. Polls the
	// admin-gated endpoint only while mounted; the Dashboard parent keeps the
	// rolling history so switching tabs does not reset the sparklines.
	import { browser } from '$app/environment';
	import { prefs } from '$lib/stores/prefs.js';
	import { SPARK_HISTORY, createTelemetryHistory } from '$lib/telemetryHistory.js';

	const POLL = 4_000;
	const SPARK_W = 56;
	const SPARK_H = 16;

	let {
		stats = $bindable(null),
		history = $bindable(createTelemetryHistory()),
		bare = false
	} = $props();
	let failed = $state(false);

	// Keep the stored values (`numbers` / `meters`) for backward compatibility,
	// but name the two presentations after what they actually render.
	const mode = $derived($prefs.telemetryMode === 'meters' ? 'sparklines' : 'bars');

	function pushHistory(key, value) {
		if (!Number.isFinite(value)) return;
		const next = [...(history[key] || []), Math.max(0, Math.min(100, value))].slice(-SPARK_HISTORY);
		history = { ...history, [key]: next };
	}

	async function load() {
		try {
			const res = await fetch('/api/admin/system-stats', { headers: { accept: 'application/json' } });
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			const next = await res.json();
			stats = next;
			failed = false;
			pushHistory('cpu', next.cpu?.percent);
			if (next.gpu?.available) pushHistory('gpu', next.gpu.utilization);
			pushHistory('ram', next.ram?.percent);
		} catch {
			failed = true;
		}
	}

	$effect(() => {
		if (!browser) return;
		load();
		const timer = setInterval(() => {
			if (document.visibilityState === 'visible') load();
		}, POLL);
		const onVisible = () => document.visibilityState === 'visible' && load();
		document.addEventListener('visibilitychange', onVisible);
		return () => {
			clearInterval(timer);
			document.removeEventListener('visibilitychange', onVisible);
		};
	});

	const percent = (value) => (Number.isFinite(value) ? `${Math.round(value)}%` : '—');
	const gb = (mb) => (Number.isFinite(mb) ? (mb / 1024).toFixed(mb / 1024 >= 10 ? 0 : 1) : '—');
	const width = (value) => (Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : 0);

	function sparkPoints(values) {
		if (!values || values.length < 2) return '';
		return values
			.map((value, index) => {
				const x = (index / (values.length - 1)) * SPARK_W;
				const y = SPARK_H - (Math.max(0, Math.min(100, value)) / 100) * SPARK_H;
				return `${x.toFixed(1)},${y.toFixed(1)}`;
			})
			.join(' ');
	}

	const cpuTitle = $derived.by(() => {
		if (!stats?.cpu) return 'CPU';
		return `${stats.cpu.cores} cores · load ${(stats.cpu.load || []).join(' / ')}`;
	});
	const gpuTitle = $derived.by(() => {
		const gpu = stats?.gpu;
		if (!gpu?.available) return 'No NVIDIA GPU detected';
		return [gpu.name, Number.isFinite(gpu.temperature) ? `${gpu.temperature}°C` : null]
			.filter(Boolean)
			.join(' · ');
	});
	const ramTitle = $derived.by(() => {
		const ram = stats?.ram;
		if (!ram) return 'RAM';
		return `${ram.usedGb} GB used of ${ram.totalGb} GB`;
	});

	const gpuUsage = $derived.by(() => {
		const gpu = stats?.gpu;
		if (!gpu?.available) return '';
		if (!Number.isFinite(gpu.memoryUsed) || !Number.isFinite(gpu.memoryTotal)) return '';
		return `${gb(gpu.memoryUsed)} / ${gb(gpu.memoryTotal)} GB`;
	});
	const ramUsage = $derived.by(() => {
		const ram = stats?.ram;
		if (!ram || !Number.isFinite(ram.usedGb) || !Number.isFinite(ram.totalGb)) return '';
		return `${ram.usedGb} / ${ram.totalGb} GB`;
	});
	const gpuAria = $derived(gpuUsage ? `${gpuTitle}, ${gpuUsage}` : gpuTitle);
	const ramAria = $derived(ramUsage ? `RAM ${percent(stats?.ram?.percent)}, ${ramUsage}` : ramTitle);
</script>

{#snippet sparkline(values, muted = false)}
	<span class="spark-frame" class:is-muted={muted} aria-hidden="true">
		<span class="spark-bracket">[</span>
		<svg class="spark" viewBox={`0 0 ${SPARK_W} ${SPARK_H}`} preserveAspectRatio="none" aria-hidden="true">
			<polyline points={sparkPoints(values)} />
		</svg>
		<span class="spark-bracket">]</span>
	</span>
{/snippet}

{#if stats || !failed}
	<div class="system-stats" class:is-sparklines={mode === 'sparklines'} class:is-loading={!stats} class:is-bare={bare} role="group" aria-label="System telemetry">
		<span class="stat" title={cpuTitle}>
			<span class="label">CPU</span>
			<span class="value">{percent(stats?.cpu?.percent)}</span>
			{#if mode === 'bars'}
				<span class="meter" aria-hidden="true"><span class="meter-fill" style={`width: ${width(stats?.cpu?.percent)}%`}></span></span>
			{:else}
				{@render sparkline(history.cpu)}
			{/if}
		</span>
		<span class="divider" aria-hidden="true"></span>
		<button
			type="button"
			class="stat"
			class:has-usage={!!gpuUsage}
			aria-label={gpuUsage ? gpuAria : undefined}
		>
			<span class="label">GPU</span>
			<span class="value">{stats?.gpu?.available ? percent(stats.gpu.utilization) : '—'}</span>
			{#if mode === 'bars' && stats?.gpu?.available}
				<span class="meter" aria-hidden="true"><span class="meter-fill" style={`width: ${width(stats.gpu.utilization)}%`}></span></span>
			{:else if mode === 'sparklines'}
				{@render sparkline(history.gpu, !stats?.gpu?.available)}
			{/if}
			{#if gpuUsage}
				<span class="usage-popover" aria-hidden="true">{gpuUsage}</span>
			{/if}
		</button>
		<span class="divider" aria-hidden="true"></span>
		<button
			type="button"
			class="stat"
			class:has-usage={!!ramUsage}
			aria-label={ramUsage ? ramAria : undefined}
		>
			<span class="label">RAM</span>
			<span class="value">{percent(stats?.ram?.percent)}</span>
			{#if mode === 'bars'}
				<span class="meter" aria-hidden="true"><span class="meter-fill" style={`width: ${width(stats?.ram?.percent)}%`}></span></span>
			{:else}
				{@render sparkline(history.ram)}
			{/if}
			{#if ramUsage}
				<span class="usage-popover" aria-hidden="true">{ramUsage}</span>
			{/if}
		</button>
	</div>
{:else}
	<div class="system-stats is-failed" role="status">System telemetry unavailable</div>
{/if}

<style>
	.system-stats {
		position: relative;
		display: inline-flex;
		align-items: center;
		gap: 0.6rem;
		max-width: 100%;
		padding: 0.32rem 0.72rem;
		border: 1px solid var(--glass-border);
		border-radius: 9999px;
		background: var(--input-bg);
		backdrop-filter: blur(12px);
		-webkit-backdrop-filter: blur(12px);
		color: var(--text-muted);
		font-family: var(--font-mono, ui-monospace, monospace);
		font-size: 0.66rem;
		line-height: 1;
		white-space: nowrap;
	}
	.system-stats.is-bare {
		padding: 0;
		border: 0;
		border-radius: 0;
		background: transparent;
		backdrop-filter: none;
		-webkit-backdrop-filter: none;
	}
	.stat {
		appearance: none;
		position: relative;
		display: inline-flex;
		align-items: center;
		gap: 0.3rem;
		min-width: 0;
		margin: 0;
		padding: 0;
		border: 0;
		background: none;
		color: inherit;
		font: inherit;
		text-align: inherit;
	}
	.stat.has-usage {
		cursor: help;
	}
	.stat.has-usage:focus-visible {
		outline: 1px solid var(--accent);
		outline-offset: 3px;
		border-radius: 4px;
	}
	.label {
		color: var(--text-dim);
		font-size: 0.56rem;
		letter-spacing: 0.1em;
		text-transform: uppercase;
	}
	.value {
		display: inline-block;
		min-width: 3ch;
		color: var(--text);
		font-weight: 600;
		font-variant-numeric: tabular-nums;
	}
	.divider {
		width: 1px;
		height: 0.85rem;
		background: var(--divider);
		flex: 0 0 auto;
	}
	.is-sparklines {
		gap: 0.75rem;
	}
	.meter {
		display: inline-block;
		width: 3.5rem;
		height: 0.375rem;
		border-radius: 9999px;
		background: var(--toggle-off);
		overflow: hidden;
		flex: 0 0 auto;
	}
	.meter-fill {
		display: block;
		height: 100%;
		border-radius: inherit;
		background: var(--accent);
		transition: width 0.4s ease;
	}
	.stat:nth-child(3) .meter-fill {
		background: #a855f7;
	}
	.stat:nth-child(5) .meter-fill {
		background: #38bdf8;
	}
	.spark-frame {
		display: inline-flex;
		align-items: center;
		width: 4rem;
		height: 1rem;
		flex: 0 0 auto;
		gap: 0.12rem;
		opacity: 1;
		transition: opacity 160ms ease;
	}
	.spark-frame.is-muted {
		opacity: 0.38;
	}
	.spark-bracket {
		color: var(--text-dim);
		font-size: 0.6rem;
		font-weight: 500;
		line-height: 1;
		opacity: 0.55;
		user-select: none;
	}
	.spark {
		width: auto;
		min-width: 0;
		height: 1rem;
		flex: 1 1 auto;
		overflow: visible;
	}
	.spark polyline {
		fill: none;
		stroke: var(--accent);
		stroke-width: 1.25;
		stroke-linejoin: round;
		stroke-linecap: round;
		vector-effect: non-scaling-stroke;
	}
	.stat:nth-child(3) .spark polyline {
		stroke: #a855f7;
	}
	.stat:nth-child(5) .spark polyline {
		stroke: #38bdf8;
	}
	.usage-popover {
		position: absolute;
		top: calc(100% + 0.5rem);
		left: 50%;
		z-index: 30;
		transform: translate(-50%, -0.15rem);
		padding: 0.3rem 0.55rem;
		border: 1px solid var(--glass-border);
		border-radius: 0.45rem;
		background: var(--glass-menu-bg, var(--input-bg));
		box-shadow: 0 10px 30px rgba(0, 0, 0, 0.35);
		backdrop-filter: blur(12px);
		-webkit-backdrop-filter: blur(12px);
		color: var(--text);
		font-size: 0.6rem;
		font-weight: 500;
		font-variant-numeric: tabular-nums;
		letter-spacing: 0.02em;
		opacity: 0;
		visibility: hidden;
		pointer-events: none;
		transition: opacity 140ms ease, transform 140ms ease, visibility 140ms;
	}
	.usage-popover::before {
		content: '';
		position: absolute;
		top: -4px;
		left: 50%;
		width: 7px;
		height: 7px;
		transform: translateX(-50%) rotate(45deg);
		border-top: 1px solid var(--glass-border);
		border-left: 1px solid var(--glass-border);
		background: inherit;
	}
	.stat.has-usage:hover .usage-popover,
	.stat.has-usage:focus .usage-popover {
		opacity: 1;
		visibility: visible;
		transform: translate(-50%, 0);
	}
	.is-failed {
		color: var(--text-dim);
	}
	@media (max-width: 767px) {
		.system-stats {
			gap: 0.45rem;
			padding: 0.28rem 0.55rem;
			font-size: 0.6rem;
		}
		.is-sparklines {
			gap: 0.5rem;
		}
	}
</style>
