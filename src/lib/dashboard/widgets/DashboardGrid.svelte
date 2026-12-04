<script>
	import WidgetCard from './WidgetCard.svelte';

	let {
		widgets = [],
		editing = false,
		onmove = () => {},
		onreorder = () => {},
		onspan = () => {}
	} = $props();

	let draggedId = $state(null);
	let dragOverId = $state(null);

	function beginDrag(event, widget) {
		if (!editing || widget.locked) return;
		draggedId = widget.id;
		dragOverId = null;
		if (event.dataTransfer) {
			event.dataTransfer.effectAllowed = 'move';
			event.dataTransfer.setData('text/plain', widget.id);
		}
	}

	function dragOver(event, widget) {
		if (!editing || widget.locked || !draggedId || draggedId === widget.id) return;
		event.preventDefault();
		if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
		dragOverId = widget.id;
	}

	function drop(event, widget) {
		if (!editing || widget.locked) return;
		event.preventDefault();
		const from = draggedId;
		draggedId = null;
		dragOverId = null;
		if (from && from !== widget.id) onreorder(from, widget.id);
	}

	function endDrag() {
		draggedId = null;
		dragOverId = null;
	}
</script>

<div class="dashboard-grid" class:is-editing={editing} role="list" aria-label="Dashboard widgets">
	{#each widgets as widget, index (widget.id)}
		{@const Widget = widget.component}
		<div
			class="dashboard-grid-item span-{widget.span}"
			class:is-dragging={draggedId === widget.id}
			class:is-drop-target={dragOverId === widget.id}
			role="listitem"
			draggable={editing && !widget.locked}
			ondragstart={(event) => beginDrag(event, widget)}
			ondragend={endDrag}
			ondragover={(event) => dragOver(event, widget)}
			ondrop={(event) => drop(event, widget)}
		>
			{#if Widget}
				<WidgetCard
					title={widget.title}
					description={widget.description}
					span={widget.span}
					variant={widget.variant || 'card'}
					editing={editing && !widget.locked}
					canMoveUp={index > 0}
					canMoveDown={index < widgets.length - 1}
					onmove={(direction) => onmove(widget.id, direction)}
					onspan={(span) => onspan(widget.id, span)}
				>
					<Widget config={widget.config || {}} isEditMode={editing} />
				</WidgetCard>
			{/if}
		</div>
	{/each}
</div>

<style>
	.dashboard-grid {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 1rem;
		align-items: stretch;
		width: 100%;
	}
	.dashboard-grid-item {
		min-width: 0;
		grid-column: span 1;
		border-radius: 0.9rem;
		transition: opacity 140ms ease, transform 140ms ease, box-shadow 140ms ease;
	}
	.dashboard-grid-item.is-dragging {
		opacity: 0.4;
	}
	.dashboard-grid-item.is-drop-target {
		box-shadow: 0 0 0 1px color-mix(in srgb, var(--accent) 55%, transparent);
	}
	@media (min-width: 768px) {
		.dashboard-grid {
			grid-template-columns: repeat(6, minmax(0, 1fr));
		}
		.dashboard-grid-item.span-1 { grid-column: span 1; }
		.dashboard-grid-item.span-2 { grid-column: span 2; }
		.dashboard-grid-item.span-3 { grid-column: span 3; }
		.dashboard-grid-item.span-4 { grid-column: span 4; }
		.dashboard-grid-item.span-5 { grid-column: span 5; }
		.dashboard-grid-item.span-6,
		.dashboard-grid-item.span-7,
		.dashboard-grid-item.span-8,
		.dashboard-grid-item.span-9,
		.dashboard-grid-item.span-10,
		.dashboard-grid-item.span-11,
		.dashboard-grid-item.span-12 { grid-column: span 6; }
	}
	@media (min-width: 1280px) {
		.dashboard-grid {
			grid-template-columns: repeat(12, minmax(0, 1fr));
		}
		.dashboard-grid-item.span-1 { grid-column: span 1; }
		.dashboard-grid-item.span-2 { grid-column: span 2; }
		.dashboard-grid-item.span-3 { grid-column: span 3; }
		.dashboard-grid-item.span-4 { grid-column: span 4; }
		.dashboard-grid-item.span-5 { grid-column: span 5; }
		.dashboard-grid-item.span-6 { grid-column: span 6; }
		.dashboard-grid-item.span-7 { grid-column: span 7; }
		.dashboard-grid-item.span-8 { grid-column: span 8; }
		.dashboard-grid-item.span-9 { grid-column: span 9; }
		.dashboard-grid-item.span-10 { grid-column: span 10; }
		.dashboard-grid-item.span-11 { grid-column: span 11; }
		.dashboard-grid-item.span-12 { grid-column: span 12; }
	}
</style>
