<script>
	// The first registered Dashboard widget. Runtime telemetry lives in a
	// Dashboard-provided context so the rolling history survives this widget
	// unmounting when another tab is selected. The component still accepts the
	// standard { config, isEditMode } contract for future widget-level options.
	import { getContext } from 'svelte';
	import SystemStats from '$lib/components/SystemStats.svelte';
	import { createTelemetryHistory } from '$lib/telemetryHistory.js';

	let { config = {}, isEditMode = false } = $props();

	const fallback = $state({ stats: null, history: createTelemetryHistory() });
	const telemetry = getContext('dashboard-telemetry') || fallback;
</script>

<div class="system-telemetry-widget" data-editing={isEditMode || undefined}>
	<SystemStats bind:stats={telemetry.stats} bind:history={telemetry.history} bare />
</div>

<style>
	.system-telemetry-widget {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 100%;
	}
</style>
