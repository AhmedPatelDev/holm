<script>
	// Admin-only host telemetry strip. Polls the admin-gated endpoint only
	// while the tab is visible, so a hidden dashboard does not keep asking.
	import { browser } from '$app/environment';

	const POLL = 4_000;

	let stats = $state(null);
	let failed = $state(false);

	async function load() {
		try {
			const res = await fetch('/api/admin/system-stats', { headers: { accept: 'application/json' } });
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			stats = await res.json();
			failed = false;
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
</script>

{#if stats}
	<div class="system-stats" role="group" aria-label="System telemetry">
		<span class="stat" title={cpuTitle}>
			<span class="label">CPU</span>
			<span class="value">{percent(stats.cpu?.percent)}</span>
		</span>
		<span class="divider" aria-hidden="true"></span>
		<span class="stat" title={gpuTitle}>
			<span class="label">GPU</span>
			<span class="value">{stats.gpu?.available ? percent(stats.gpu.utilization) : '—'}</span>
			{#if stats.gpu?.available && Number.isFinite(stats.gpu.memoryUsed) && Number.isFinite(stats.gpu.memoryTotal)}
				<span class="sub">{gb(stats.gpu.memoryUsed)}/{gb(stats.gpu.memoryTotal)} GB</span>
			{/if}
		</span>
		<span class="divider" aria-hidden="true"></span>
		<span class="stat" title={ramTitle}>
			<span class="label">RAM</span>
			<span class="value">{percent(stats.ram?.percent)}</span>
			<span class="sub">{stats.ram?.usedGb ?? '—'}/{stats.ram?.totalGb ?? '—'} GB</span>
		</span>
	</div>
{:else if failed}
	<div class="system-stats is-failed" role="status">System telemetry unavailable</div>
{/if}

<style>
	.system-stats {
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
	.stat {
		display: inline-flex;
		align-items: baseline;
		gap: 0.3rem;
		min-width: 0;
	}
	.label {
		color: var(--text-dim);
		font-size: 0.56rem;
		letter-spacing: 0.1em;
		text-transform: uppercase;
	}
	.value {
		color: var(--text);
		font-weight: 600;
		font-variant-numeric: tabular-nums;
	}
	.sub {
		color: var(--text-dim);
		font-size: 0.6rem;
		font-variant-numeric: tabular-nums;
	}
	.divider {
		width: 1px;
		height: 0.85rem;
		background: var(--divider);
		flex: 0 0 auto;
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
		.sub {
			display: none;
		}
	}
</style>
