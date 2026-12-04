<script>
	// A configured service widget rendered as a normal Dashboard tile. The
	// server sends only the selected metric labels and values; the browser never
	// receives the upstream URL or credentials.
	import AppIcon from '$lib/components/AppIcon.svelte';
	import { serviceWidgets } from '$lib/stores/serviceWidgets.js';

	let { config = {}, isEditMode = false } = $props();

	const metrics = $derived($serviceWidgets.widgets[config.widgetId]?.metrics || []);
	const loaded = $derived($serviceWidgets.loaded);
</script>

<div class="service-widget" data-editing={isEditMode || undefined}>
	<div class="service-widget-head">
		<span class="service-widget-icon">
			<AppIcon
				icon={config.icon}
				name={config.label || 'Service'}
				size="w-5 h-5"
				iconStyle={config.iconStyle || 'colored'}
			/>
		</span>
		<span class="service-widget-name">{config.label || 'Service'}</span>
	</div>

	{#if metrics.length}
		<div class="service-widget-metrics" aria-label={`${config.label || 'Service'} metrics`}>
			{#each metrics as metric (metric.key)}
				<div class="service-widget-metric">
					<span class="service-widget-label">{metric.label}</span>
					<span class="service-widget-value" title={metric.value}>{metric.value}</span>
				</div>
			{/each}
		</div>
	{:else}
		<p class="service-widget-empty">
			{loaded ? 'No metrics reported. Check the widget in Configure → Dashboard & Integrations.' : 'Loading metrics…'}
		</p>
	{/if}
</div>

<style>
	.service-widget {
		display: flex;
		flex-direction: column;
		gap: 0.8rem;
		min-height: 100%;
	}
	.service-widget-head {
		display: flex;
		align-items: center;
		gap: 0.55rem;
		min-width: 0;
	}
	.service-widget-icon {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 2rem;
		height: 2rem;
		flex: 0 0 auto;
		border: 1px solid var(--glass-border);
		border-radius: 0.65rem;
		background: color-mix(in srgb, var(--input-bg) 72%, transparent);
	}
	.service-widget-name {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		color: var(--text);
		font-size: 0.8rem;
		font-weight: 600;
		letter-spacing: 0.01em;
	}
	.service-widget-metrics {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(5rem, 1fr));
		gap: 0.45rem;
	}
	.service-widget-metric {
		display: flex;
		flex-direction: column;
		gap: 0.15rem;
		min-width: 0;
		padding: 0.5rem 0.6rem;
		border: 1px solid color-mix(in srgb, var(--glass-border) 70%, transparent);
		border-radius: 0.6rem;
		background: color-mix(in srgb, var(--input-bg) 58%, transparent);
	}
	.service-widget-label {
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
	.service-widget-value {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		color: var(--text);
		font-family: var(--font-mono, ui-monospace, monospace);
		font-size: 0.72rem;
		font-weight: 600;
		line-height: 1.25;
	}
	.service-widget-empty {
		margin: 0;
		color: var(--text-dim);
		font-size: 0.68rem;
		line-height: 1.45;
	}
</style>
