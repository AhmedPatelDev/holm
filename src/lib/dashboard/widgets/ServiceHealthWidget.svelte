<script>
	// Built-in Dashboard widget summarizing live health states across all
	// configured Portal Apps and Services. Reuses the health-check and external
	// health state already polled by Dashboard.svelte via context.
	import { getContext } from 'svelte';
	import { prefs } from '$lib/stores/prefs.js';
	import { summarizeServiceHealth } from './serviceHealth.js';

	let { config = {}, isEditMode = false } = $props();

	const MAX_VISIBLE_ISSUES = 4;
	const fallback = { apps: [], healthChecks: {}, health: {} };
	const healthContext = getContext('dashboard-service-health') || fallback;
	const openInNewTab = $derived($prefs.openInNewTab ?? false);

	const summary = $derived(
		summarizeServiceHealth(healthContext.apps, healthContext.healthChecks, healthContext.health)
	);

	const overallTone = $derived.by(() => {
		if (summary.total === 0) return 'idle';
		if (summary.offline > 0) return 'offline';
		if (summary.online > 0) return 'online';
		return 'pending';
	});

	const onlineWidth = $derived(summary.total > 0 ? (summary.online / summary.total) * 100 : 0);
	const offlineWidth = $derived(summary.total > 0 ? (summary.offline / summary.total) * 100 : 0);
	const pendingWidth = $derived(summary.total > 0 ? (summary.pending / summary.total) * 100 : 0);

	const statusPillText = $derived.by(() => {
		if (summary.total === 0) return '';
		if (summary.uptimePercent !== null) return `${summary.uptimePercent}%`;
		return 'Checking…';
	});

	const scopeBreakdown = $derived.by(() => {
		const parts = [];
		if (summary.appsTotal > 0) {
			parts.push(`${summary.appsTotal} ${summary.appsTotal === 1 ? 'app' : 'apps'}`);
		}
		if (summary.servicesTotal > 0) {
			parts.push(`${summary.servicesTotal} ${summary.servicesTotal === 1 ? 'service' : 'services'}`);
		}
		return parts.join(' · ');
	});

	const offlineTooltip = $derived.by(() => {
		if (!summary.offlineItems.length) return 'No offline or unhealthy items';
		return summary.offlineItems
			.map((item) => `${item.name} (${item.detail})`)
			.join('\n');
	});

	const totalTooltip = $derived.by(() => {
		if (summary.total === 0) return 'No monitored items';
		const parts = [];
		if (scopeBreakdown) parts.push(scopeBreakdown);
		if (summary.pending > 0) parts.push(`${summary.pending} pending`);
		return parts.join(' · ');
	});

	const barAriaLabel = $derived.by(() => {
		if (summary.total === 0) return 'No monitored apps or services';
		const parts = [`${summary.online} online`, `${summary.offline} offline`];
		if (summary.pending > 0) parts.push(`${summary.pending} pending`);
		parts.push(`${summary.total} total monitored`);
		return parts.join(', ');
	});

	const visibleIssues = $derived(summary.offlineItems.slice(0, MAX_VISIBLE_ISSUES));
	const hiddenIssues = $derived(summary.offlineItems.slice(MAX_VISIBLE_ISSUES));
	const hiddenIssuesTooltip = $derived(
		hiddenIssues.map((item) => `${item.name} (${item.detail})`).join('\n')
	);
</script>

<div class="health-widget" data-editing={isEditMode || undefined} data-tone={overallTone}>
	<div class="health-widget-head">
		<span class="health-widget-icon tone-{overallTone}" aria-hidden="true">
			<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round">
				<path d="M3 12h4l3-8 4 16 3-8h4" />
			</svg>
		</span>
		<span class="health-widget-name">Service Health</span>
		{#if statusPillText}
			<span
				class="health-status-pill tone-{overallTone}"
				title={summary.offline > 0 ? offlineTooltip : totalTooltip}
			>
				<span class="status-dot" aria-hidden="true"></span>
				<span>{statusPillText}</span>
			</span>
		{/if}
	</div>

	{#if summary.total > 0}
		<div class="health-bar" role="img" aria-label={barAriaLabel} title={barAriaLabel}>
			{#if summary.online > 0}
				<span class="health-bar-seg is-online" style={`width: ${onlineWidth}%`}></span>
			{/if}
			{#if summary.offline > 0}
				<span class="health-bar-seg is-offline" style={`width: ${offlineWidth}%`}></span>
			{/if}
			{#if summary.pending > 0}
				<span class="health-bar-seg is-pending" style={`width: ${pendingWidth}%`}></span>
			{/if}
		</div>

		<div class="health-metrics" aria-label="Service health counts">
			<div class="health-metric">
				<span class="health-metric-label">
					<span class="metric-dot is-online" aria-hidden="true"></span>
					Online
				</span>
				<span class="health-metric-value">{summary.online}</span>
			</div>
			<div
				class="health-metric"
				class:has-issues={summary.offline > 0}
				title={offlineTooltip}
			>
				<span class="health-metric-label">
					<span class="metric-dot is-offline" aria-hidden="true"></span>
					Offline
				</span>
				<span class="health-metric-value">{summary.offline}</span>
			</div>
			<div class="health-metric" title={totalTooltip}>
				<span class="health-metric-label">Total</span>
				<span class="health-metric-value">{summary.total}</span>
			</div>
		</div>

		{#if visibleIssues.length > 0}
			<div class="health-issues" aria-label="Offline or unhealthy items">
				{#each visibleIssues as item (item.id)}
					{@const rowTitle = `${item.name} (${item.kind === 'service' ? 'Service' : 'App'}) — ${item.detail}`}
					{#if item.url && !isEditMode}
						<a
							class="health-issue-row is-link"
							href={item.url}
							target={openInNewTab ? '_blank' : undefined}
							rel={openInNewTab ? 'noopener noreferrer' : undefined}
							title={rowTitle}
						>
							<span class="issue-dot tone-{item.tone}" aria-hidden="true"></span>
							<span class="issue-name">{item.name}</span>
							<span class="issue-detail">{item.detail}</span>
						</a>
					{:else}
						<div class="health-issue-row" title={rowTitle}>
							<span class="issue-dot tone-{item.tone}" aria-hidden="true"></span>
							<span class="issue-name">{item.name}</span>
							<span class="issue-detail">{item.detail}</span>
						</div>
					{/if}
				{/each}
				{#if hiddenIssues.length > 0}
					<div class="health-issues-more" title={hiddenIssuesTooltip}>
						+{hiddenIssues.length} more offline
					</div>
				{/if}
			</div>
		{:else}
			<div class="health-foot" title={totalTooltip}>
				{#if summary.pending > 0}
					<span>Checking {summary.pending} {summary.pending === 1 ? 'item' : 'items'}…</span>
				{:else}
					<span>All monitored items healthy</span>
				{/if}
				{#if scopeBreakdown}
					<span class="health-foot-scope">{scopeBreakdown}</span>
				{/if}
			</div>
		{/if}
	{:else}
		<p class="health-empty">
			No health checks configured yet. Add a health check target in Configure → Config or enable health monitoring.
		</p>
	{/if}
</div>

<style>
	.health-widget {
		display: flex;
		flex-direction: column;
		gap: 0.7rem;
		min-height: 100%;
	}
	.health-widget-head {
		display: flex;
		align-items: center;
		gap: 0.55rem;
		min-width: 0;
	}
	.health-widget-icon {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 2rem;
		height: 2rem;
		flex: 0 0 auto;
		border: 1px solid var(--glass-border);
		border-radius: 0.65rem;
		background: color-mix(in srgb, var(--input-bg) 72%, transparent);
		color: var(--text-dim);
	}
	.health-widget-icon svg {
		width: 1.05rem;
		height: 1.05rem;
	}
	.health-widget-icon.tone-online {
		color: #10b981;
		border-color: color-mix(in srgb, #10b981 35%, var(--glass-border));
		background: color-mix(in srgb, #10b981 10%, var(--input-bg));
	}
	.health-widget-icon.tone-offline {
		color: #ef4444;
		border-color: color-mix(in srgb, #ef4444 38%, var(--glass-border));
		background: color-mix(in srgb, #ef4444 10%, var(--input-bg));
	}
	.health-widget-name {
		min-width: 0;
		flex: 1 1 auto;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		color: var(--text);
		font-size: 0.8rem;
		font-weight: 600;
		letter-spacing: 0.01em;
	}
	.health-status-pill {
		display: inline-flex;
		align-items: center;
		gap: 0.3rem;
		flex: 0 0 auto;
		padding: 0.2rem 0.5rem;
		border: 1px solid var(--glass-border);
		border-radius: 9999px;
		background: color-mix(in srgb, var(--input-bg) 70%, transparent);
		color: var(--text-dim);
		font-family: var(--font-mono, ui-monospace, monospace);
		font-size: 0.58rem;
		font-weight: 600;
		font-variant-numeric: tabular-nums;
		line-height: 1;
	}
	.health-status-pill .status-dot {
		width: 0.38rem;
		height: 0.38rem;
		border-radius: 9999px;
		background: #64748b;
	}
	.health-status-pill.tone-online {
		color: #10b981;
		border-color: color-mix(in srgb, #10b981 32%, var(--glass-border));
		background: color-mix(in srgb, #10b981 10%, transparent);
	}
	.health-status-pill.tone-online .status-dot {
		background: #10b981;
	}
	.health-status-pill.tone-offline {
		color: #ef4444;
		border-color: color-mix(in srgb, #ef4444 35%, var(--glass-border));
		background: color-mix(in srgb, #ef4444 10%, transparent);
	}
	.health-status-pill.tone-offline .status-dot {
		background: #ef4444;
	}
	.health-bar {
		display: flex;
		width: 100%;
		height: 0.4rem;
		gap: 2px;
		border-radius: 9999px;
		background: var(--toggle-off);
		overflow: hidden;
	}
	.health-bar-seg {
		display: block;
		height: 100%;
		transition: width 260ms ease;
	}
	.health-bar-seg.is-online {
		background: #10b981;
	}
	.health-bar-seg.is-offline {
		background: #ef4444;
	}
	.health-bar-seg.is-pending {
		background: #64748b;
	}
	.health-metrics {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 0.45rem;
	}
	.health-metric {
		display: flex;
		flex-direction: column;
		gap: 0.15rem;
		min-width: 0;
		padding: 0.5rem 0.6rem;
		border: 1px solid color-mix(in srgb, var(--glass-border) 70%, transparent);
		border-radius: 0.6rem;
		background: color-mix(in srgb, var(--input-bg) 58%, transparent);
	}
	.health-metric.has-issues {
		border-color: color-mix(in srgb, #ef4444 40%, var(--glass-border));
		background: color-mix(in srgb, #ef4444 8%, var(--input-bg));
	}
	.health-metric-label {
		display: inline-flex;
		align-items: center;
		gap: 0.28rem;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		color: var(--text-dim);
		font-family: var(--font-mono, ui-monospace, monospace);
		font-size: 0.54rem;
		letter-spacing: 0.06em;
		line-height: 1.2;
		text-transform: uppercase;
	}
	.metric-dot {
		width: 0.36rem;
		height: 0.36rem;
		border-radius: 9999px;
		flex: 0 0 auto;
	}
	.metric-dot.is-online {
		background: #10b981;
	}
	.metric-dot.is-offline {
		background: #ef4444;
	}
	.health-metric-value {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		color: var(--text);
		font-family: var(--font-mono, ui-monospace, monospace);
		font-size: 0.82rem;
		font-weight: 600;
		font-variant-numeric: tabular-nums;
		line-height: 1.25;
	}
	.health-metric.has-issues .health-metric-value {
		color: #f87171;
	}
	.health-issues {
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
	}
	.health-issue-row {
		display: flex;
		align-items: center;
		gap: 0.45rem;
		min-width: 0;
		padding: 0.32rem 0.5rem;
		border: 1px solid color-mix(in srgb, #ef4444 26%, var(--glass-border));
		border-radius: 0.5rem;
		background: color-mix(in srgb, #ef4444 7%, var(--input-bg));
		color: var(--text);
		text-decoration: none;
		font-size: 0.66rem;
		line-height: 1.25;
		transition: border-color 140ms ease, background 140ms ease;
	}
	.health-issue-row.is-link:hover {
		border-color: color-mix(in srgb, #ef4444 50%, var(--glass-border));
		background: color-mix(in srgb, #ef4444 12%, var(--input-bg));
	}
	.issue-dot {
		width: 0.4rem;
		height: 0.4rem;
		border-radius: 9999px;
		flex: 0 0 auto;
		background: #ef4444;
	}
	.issue-dot.tone-degraded {
		background: #f59e0b;
	}
	.issue-name {
		min-width: 0;
		flex: 1 1 auto;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-weight: 500;
	}
	.issue-detail {
		flex: 0 1 auto;
		max-width: 48%;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		color: var(--text-dim);
		font-family: var(--font-mono, ui-monospace, monospace);
		font-size: 0.56rem;
	}
	.health-issues-more {
		padding: 0.1rem 0.2rem 0;
		color: var(--text-dim);
		font-family: var(--font-mono, ui-monospace, monospace);
		font-size: 0.58rem;
		cursor: help;
	}
	.health-foot {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
		flex-wrap: wrap;
		color: var(--text-dim);
		font-size: 0.64rem;
		line-height: 1.35;
	}
	.health-foot-scope {
		font-family: var(--font-mono, ui-monospace, monospace);
		font-size: 0.58rem;
		opacity: 0.85;
	}
	.health-empty {
		margin: 0;
		color: var(--text-dim);
		font-size: 0.68rem;
		line-height: 1.45;
	}
</style>
