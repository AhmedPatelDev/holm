<script>
	// Simple raw Caddy config block editor embedded inside ConfigManager's
	// App/Service entry inspector whenever Caddy Integration is enabled.
	import { tick } from 'svelte';

	let {
		route = $bindable({ caddy_enabled: false, caddy_config: '' }),
		caddyErrors = [],
		caddyWarnings = [],
		disabled = false
	} = $props();

	const hasContent = $derived(Boolean(route?.caddy_enabled || route?.caddy_config?.trim()));

	function toggleEnabled() {
		if (disabled) return;
		route = { ...route, caddy_enabled: !route.caddy_enabled };
	}

	function setCaddyConfig(value) {
		route = { ...route, caddy_config: value };
	}

	function clearRoute() {
		if (disabled) return;
		route = { ...route, caddy_enabled: false, caddy_config: '' };
	}

	function onKeydown(event) {
		if (event.key !== 'Tab') return;
		event.preventDefault();
		const el = event.currentTarget;
		const start = el.selectionStart;
		const end = el.selectionEnd;
		const current = route.caddy_config || '';
		setCaddyConfig(`${current.slice(0, start)}\t${current.slice(end)}`);
		tick().then(() => {
			el.selectionStart = el.selectionEnd = start + 1;
		});
	}
</script>

<div class="caddy-block-section">
	<div class="caddy-block-head">
		<div class="min-w-0">
			<div class="caddy-block-title">Caddy / Reverse Proxy</div>
			<div class="caddy-block-hint">
				Raw Caddyfile site block(s) written under the managed routes marker when enabled.
			</div>
		</div>
		<div class="caddy-block-controls">
			<label class="caddy-enable-wrap">
				<span>Enabled</span>
				<button
					type="button"
					class="caddy-switch"
					role="switch"
					aria-checked={route.caddy_enabled}
					aria-label="Enable Caddy route for this entry"
					{disabled}
					onclick={toggleEnabled}
				>
					<span class="caddy-switch-track" class:is-on={route.caddy_enabled}>
						<span class="caddy-switch-knob"></span>
					</span>
				</button>
			</label>
			{#if hasContent}
				<button
					type="button"
					class="caddy-clear-btn"
					onclick={clearRoute}
					{disabled}
					title="Clear the raw Caddy config block and disable this route"
				>Clear / Remove Route</button>
			{/if}
		</div>
	</div>

	{#if caddyErrors.length}
		<div class="caddy-alert is-error" role="alert">
			<div class="caddy-alert-title">Caddy validation failed</div>
			{#each caddyErrors as err, idx (idx)}
				<div class="caddy-alert-line">
					{#if err.line}<strong>Line {err.line}:</strong> {/if}{err.message}
				</div>
			{/each}
		</div>
	{/if}

	{#if caddyWarnings.length}
		<div class="caddy-alert is-warn" role="status">
			<div class="caddy-alert-title">Caddy warnings</div>
			{#each caddyWarnings as warn, idx (idx)}
				<div class="caddy-alert-line">
					{#if warn.line}<strong>Line {warn.line}:</strong> {/if}{warn.message}
				</div>
			{/each}
		</div>
	{/if}

	<label class="caddy-textarea-label">
		<span>Raw Caddy Config Block</span>
		<textarea
			class="caddy-raw-textarea"
			class:is-disabled={!route.caddy_enabled}
			rows="5"
			spellcheck="false"
			placeholder={`jellyfin.ahmedpatel.dev {\n\timport protected_proxy 10.0.0.4:30013\n}`}
			value={route.caddy_config}
			{disabled}
			oninput={(e) => setCaddyConfig(e.currentTarget.value)}
			onkeydown={onKeydown}
		></textarea>
	</label>
	<div class="caddy-block-foot">
		{#if route.caddy_enabled && !route.caddy_config.trim()}
			Route is enabled, but the block is empty — nothing will be emitted until you add a site block.
		{:else if !route.caddy_enabled && route.caddy_config.trim()}
			Route is disabled — saving purges it from the compiled Caddyfile and reloads Caddy immediately.
		{:else}
			Saving recompiles from the Base section of <span class="mono">Caddyfile</span>, validates via <span class="mono">/adapt</span>, and reloads Caddy via <span class="mono">/load</span>.
		{/if}
	</div>
</div>

<style>
	.caddy-block-section {
		display: flex;
		flex-direction: column;
		gap: 0.6rem;
	}
	.caddy-block-head {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 0.75rem;
		flex-wrap: wrap;
	}
	.caddy-block-title {
		font-size: 0.65rem;
		font-weight: 700;
		text-transform: uppercase;
		letter-spacing: 0.14em;
		color: var(--text-dim);
	}
	.caddy-block-hint,
	.caddy-block-foot {
		font-size: 0.65rem;
		color: var(--text-dim);
		line-height: 1.4;
		margin-top: 0.15rem;
	}
	.caddy-block-controls {
		display: flex;
		align-items: center;
		gap: 0.55rem;
		flex-wrap: wrap;
	}
	.caddy-enable-wrap {
		display: inline-flex;
		align-items: center;
		gap: 0.4rem;
		font-size: 0.68rem;
		color: var(--text-muted);
	}
	.caddy-switch {
		padding: 0;
		border: 0;
		background: transparent;
		cursor: pointer;
	}
	.caddy-switch:disabled {
		opacity: 0.45;
		cursor: not-allowed;
	}
	.caddy-switch-track {
		position: relative;
		display: block;
		width: 2.1rem;
		height: 1.15rem;
		border-radius: 9999px;
		background: var(--toggle-off);
		transition: background 180ms ease;
	}
	.caddy-switch-track.is-on {
		background: var(--toggle-on);
	}
	.caddy-switch-knob {
		position: absolute;
		top: 0.125rem;
		left: 0.125rem;
		width: 0.9rem;
		height: 0.9rem;
		border-radius: 9999px;
		background: var(--toggle-knob);
		transition: transform 180ms ease;
	}
	.caddy-switch-track.is-on .caddy-switch-knob {
		transform: translateX(0.95rem);
	}
	.caddy-clear-btn {
		padding: 0.24rem 0.55rem;
		border: 1px solid rgba(239, 68, 68, 0.3);
		border-radius: 0.45rem;
		background: transparent;
		color: #f87171;
		font-size: 0.64rem;
		cursor: pointer;
		transition: border-color 140ms ease, background 140ms ease;
	}
	.caddy-clear-btn:hover:not(:disabled) {
		border-color: rgba(239, 68, 68, 0.55);
		background: rgba(239, 68, 68, 0.08);
	}
	.caddy-clear-btn:disabled {
		opacity: 0.4;
		cursor: not-allowed;
	}
	.caddy-alert {
		padding: 0.55rem 0.7rem;
		border-radius: 0.6rem;
		font-size: 0.68rem;
		line-height: 1.45;
	}
	.caddy-alert.is-error {
		border: 1px solid rgba(239, 68, 68, 0.35);
		background: rgba(239, 68, 68, 0.08);
		color: #fca5a5;
	}
	.caddy-alert.is-warn {
		border: 1px solid rgba(245, 158, 11, 0.35);
		background: rgba(245, 158, 11, 0.08);
		color: #fcd34d;
	}
	.caddy-alert-title {
		font-weight: 600;
		margin-bottom: 0.2rem;
	}
	.caddy-alert-line {
		font-family: var(--font-mono, ui-monospace, monospace);
		font-size: 0.66rem;
		word-break: break-word;
	}
	.caddy-textarea-label {
		display: flex;
		flex-direction: column;
		gap: 0.3rem;
		font-size: 0.66rem;
		font-weight: 500;
		color: var(--text-dim);
	}
	.caddy-raw-textarea {
		width: 100%;
		padding: 0.55rem 0.7rem;
		border: 1px solid var(--input-border, var(--card-border));
		border-radius: 0.55rem;
		background: var(--input-bg);
		color: var(--text);
		font-family: var(--font-mono, ui-monospace, monospace);
		font-size: 0.72rem;
		line-height: 1.5;
		tab-size: 4;
		resize: vertical;
		outline: none;
	}
	.caddy-raw-textarea:focus {
		border-color: var(--accent);
	}
	.caddy-raw-textarea.is-disabled {
		opacity: 0.7;
	}
	.mono {
		font-family: var(--font-mono, ui-monospace, monospace);
	}
</style>
