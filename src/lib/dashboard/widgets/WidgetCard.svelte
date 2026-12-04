<script>
	import { WIDGET_SPAN_OPTIONS } from './layout.js';

	let {
		title = '',
		description = '',
		span = 12,
		variant = 'card',
		editing = false,
		canMoveUp = true,
		canMoveDown = true,
		onmove = () => {},
		onspan = () => {},
		spanOptions = WIDGET_SPAN_OPTIONS,
		children
	} = $props();

	const choices = $derived.by(() => {
		if (spanOptions.some((option) => option.value === span)) return spanOptions;
		return [...spanOptions, { value: span, label: `${span} columns`, shortLabel: `${span}/12` }].sort(
			(a, b) => b.value - a.value
		);
	});
</script>

<section
	class="widget-card variant-{variant}"
	class:is-editing={editing}
	aria-label={title || undefined}
>
	{#if editing}
		<header class="widget-card-header">
			<span class="widget-drag-handle" title="Drag to reorder" aria-hidden="true">
				<svg viewBox="0 0 12 18" fill="currentColor">
					<circle cx="3" cy="4" r="1.2" />
					<circle cx="9" cy="4" r="1.2" />
					<circle cx="3" cy="9" r="1.2" />
					<circle cx="9" cy="9" r="1.2" />
					<circle cx="3" cy="14" r="1.2" />
					<circle cx="9" cy="14" r="1.2" />
				</svg>
			</span>
			<div class="widget-card-copy">
				<span class="widget-card-title">{title}</span>
				{#if description}<span class="widget-card-description">{description}</span>{/if}
			</div>
			<div class="widget-card-tools">
				<div class="widget-order-buttons">
					<button
						type="button"
						class="widget-tool-btn"
						disabled={!canMoveUp}
						onclick={() => onmove(-1)}
						title="Move widget up"
						aria-label="Move {title || 'widget'} up"
					>↑</button>
					<button
						type="button"
						class="widget-tool-btn"
						disabled={!canMoveDown}
						onclick={() => onmove(1)}
						title="Move widget down"
						aria-label="Move {title || 'widget'} down"
					>↓</button>
				</div>
				<label class="widget-width-picker">
					<span class="sr-only">Width for {title || 'widget'}</span>
					<select
						value={span}
						onchange={(event) => onspan(Number(event.currentTarget.value))}
					>
						{#each choices as option (option.value)}
							<option value={option.value}>{option.label}</option>
						{/each}
					</select>
				</label>
			</div>
		</header>
	{/if}
	<div class="widget-card-body">
		{@render children?.()}
	</div>
</section>

<style>
	.widget-card {
		display: flex;
		flex-direction: column;
		width: 100%;
		height: 100%;
		min-width: 0;
		border: 1px solid var(--card-border, var(--glass-border));
		border-radius: 0.9rem;
		background: var(--card-bg, var(--input-bg));
		box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.035);
		transition: border-color 160ms ease, box-shadow 160ms ease, background 160ms ease;
	}
	.widget-card.is-editing {
		border-color: color-mix(in srgb, var(--accent) 45%, var(--glass-border));
		box-shadow:
			0 0 0 1px color-mix(in srgb, var(--accent) 18%, transparent),
			inset 0 1px 0 rgba(255, 255, 255, 0.035);
	}
	.widget-card-header {
		display: flex;
		align-items: center;
		gap: 0.55rem;
		padding: 0.5rem 0.65rem;
		border-bottom: 1px solid var(--glass-border);
		background: color-mix(in srgb, var(--input-bg) 55%, transparent);
		border-radius: 0.9rem 0.9rem 0 0;
	}
	.widget-drag-handle {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 1rem;
		height: 1.5rem;
		flex: 0 0 auto;
		color: var(--text-dim);
		opacity: 0.55;
		cursor: grab;
	}
	.widget-drag-handle svg {
		width: 0.7rem;
		height: 1.05rem;
	}
	.widget-card-copy {
		display: flex;
		flex-direction: column;
		gap: 0.05rem;
		min-width: 0;
	}
	.widget-card-title {
		color: var(--text);
		font-size: 0.72rem;
		font-weight: 600;
		line-height: 1.2;
	}
	.widget-card-description {
		overflow: hidden;
		color: var(--text-dim);
		font-size: 0.62rem;
		line-height: 1.35;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.widget-card-tools {
		display: flex;
		align-items: center;
		gap: 0.45rem;
		margin-left: auto;
	}
	.widget-order-buttons {
		display: flex;
		gap: 0.2rem;
	}
	.widget-tool-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 1.45rem;
		height: 1.45rem;
		padding: 0;
		border: 1px solid var(--glass-border);
		border-radius: 0.4rem;
		background: transparent;
		color: var(--text-dim);
		font: inherit;
		font-size: 0.65rem;
		line-height: 1;
		cursor: pointer;
		transition: color 140ms ease, border-color 140ms ease, background 140ms ease;
	}
	.widget-tool-btn:hover:not(:disabled) {
		border-color: var(--text-dim);
		background: var(--input-bg);
		color: var(--text);
	}
	.widget-tool-btn:disabled {
		opacity: 0.35;
		cursor: default;
	}
	.widget-width-picker select {
		height: 1.45rem;
		padding: 0 0.35rem;
		border: 1px solid var(--glass-border);
		border-radius: 0.4rem;
		background: transparent;
		color: var(--text-dim);
		font: inherit;
		font-size: 0.62rem;
		cursor: pointer;
	}
	.widget-width-picker select:focus-visible {
		outline: 1px solid var(--accent);
		outline-offset: 2px;
	}
	.widget-card-body {
		flex: 1 1 auto;
		min-height: 0;
		padding: 1rem;
	}
	.variant-strip .widget-card-body {
		display: flex;
		align-items: center;
		justify-content: center;
		padding: 0.75rem 1rem;
	}
	.variant-bleed .widget-card-body {
		padding: 0;
	}
	.sr-only {
		position: absolute;
		width: 1px;
		height: 1px;
		padding: 0;
		margin: -1px;
		overflow: hidden;
		clip: rect(0, 0, 0, 0);
		white-space: nowrap;
		border: 0;
	}
	@media (max-width: 640px) {
		.widget-card-header {
			flex-wrap: wrap;
		}
		.widget-card-tools {
			width: 100%;
			justify-content: flex-end;
		}
		.widget-card-description {
			white-space: normal;
		}
	}
</style>
