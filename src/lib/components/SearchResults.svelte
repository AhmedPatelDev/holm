<script>
	import AppIcon from './AppIcon.svelte';
	import Keys from './Keys.svelte';

	// Raycast-style result list. SearchBar owns the data, the selection and
	// the keyboard; this only renders. Focus never leaves the input: the
	// selected row is announced through aria-activedescendant.
	//
	// sections: [{ id, label, layout: 'list'|'answer', loading, error, items }]
	// item:     { key, title, subtitle?, accessory?, appIcon?, svg?, color?,
	//             iconStyle?, actions: [{ label, hint?, run }],
	//             answer?: { from: { value, label }, to: { value, label }, also?: [...] } }
	let {
		sections = [],
		selectedKey = null,
		panelOpen = false,
		panelIndex = $bindable(0),
		listId = 'launcher-list',
		emptyText = '',
		onselect = () => {},
		onrun = () => {},
		onaction = () => {},
		onpanel = () => {},
		answerCopied = -1,
		oncopyanswer = () => {}
	} = $props();

	const flat = $derived(sections.flatMap((s) => s.items));
	// The ⌘K panel floats over the list, so a short list (one web result) would
	// cut it off at the top: the launcher grows to fit it while it's open. 54px
	// is its offset above the footer (46px) plus a gap above it.
	let actionsHeight = $state(0);
	const selected = $derived(flat.find((i) => i.key === selectedKey) || null);
	$effect(() => {
		if (panelOpen) panelIndex = 0;
	});

	export function panelKey(e) {
		if (!panelOpen || !selected) return false;
		const n = selected.actions.length;
		if (e.key === 'ArrowDown') panelIndex = (panelIndex + 1) % n;
		else if (e.key === 'ArrowUp') panelIndex = (panelIndex - 1 + n) % n;
		else if (e.key === 'Enter') onaction(selected, selected.actions[panelIndex]);
		else return false;
		e.preventDefault();
		return true;
	}

	function enter(node, cls) {
		if (!cls) return;
		node.classList.add(cls);
		const done = (e) => {
			if (e.target !== node) return;
			node.classList.remove(cls);
			node.removeEventListener('animationend', done);
		};
		node.addEventListener('animationend', done);
	}

	function scrollIntoView(node, isSelected) {
		const run = (sel) => { if (sel) node.scrollIntoView({ block: 'nearest' }); };
		run(isSelected);
		return { update: run };
	}
</script>

<div class="launcher-panel hero-search-results" style:min-height={panelOpen && actionsHeight ? `${actionsHeight + 54}px` : null}>
	<div class="launcher-scroll" id={listId} role="listbox" aria-label="Results">
		{#each sections as section (section.id)}
			{#if section.items.length || section.error}
				<div class="launcher-section" role="group" aria-labelledby="{listId}-{section.id}">
					<div class="launcher-section-label" id="{listId}-{section.id}">
						<span>{section.label}</span>
					</div>
					{#if section.error}
						<div class="launcher-error">{section.error}</div>
					{/if}
					<div class={section.layout === 'answer' ? 'launcher-answers' : 'launcher-rows'}>
						{#each section.items as item, i (item.key)}
							{@const isSel = item.key === selectedKey}
							<!-- Keyboard lives on the search input (combobox + aria-activedescendant). -->
							<!-- svelte-ignore a11y_click_events_have_key_events -->
							<div
								id="{listId}-{item.key}"
								role="option"
								aria-selected={isSel}
								aria-label={section.layout === 'list' ? undefined : item.answer ? `${item.answer.from.value} = ${[item.answer.to, ...(item.answer.also || [])].map((r) => r.value).join(' = ')}` : [item.title, item.subtitle].filter(Boolean).join(', ')}
								tabindex="-1"
								class="launcher-item {section.layout === 'answer' ? 'is-answer' : 'is-row'}"
								class:is-selected={isSel}
								use:scrollIntoView={isSel}
								use:enter={'is-rising'}
								style:--i={Math.min(i, 5)}
								onpointermove={() => { if (!isSel) onselect(item.key); }}
								onmousedown={(e) => e.preventDefault()}
								onclick={(e) => onrun(item, e)}
								onauxclick={(e) => { if (e.button === 1) { e.preventDefault(); onrun(item, e); } }}
							>
								{#if item.answer}
									<!-- Instant answer: the question on the left, the answer on the right. -->
									<div class="launcher-answer-side">
										<span class="launcher-answer-value">{item.answer.from.value}</span>
										<span class="launcher-answer-label">{item.answer.from.label}</span>
									</div>
									<svg class="launcher-answer-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14"/><path d="m13 6 6 6-6 6"/></svg>
									<div class="launcher-answer-results">
										{#each [item.answer.to, ...(item.answer.also || [])] as result, j}
											<!-- Each value copies itself; the card copies the first. -->
											<button
												type="button"
												tabindex="-1"
												class="launcher-answer-side launcher-answer-copy"
												class:is-copied={answerCopied === j}
												title="Copy {result.value}"
												onclick={(e) => { e.stopPropagation(); oncopyanswer(item, j); }}
											>
												<span class="launcher-answer-value is-result">{result.value}</span>
												<span class="launcher-answer-label">{answerCopied === j ? '✓ Copied' : result.label}</span>
											</button>
										{/each}
									</div>
								{:else}
									<span class="launcher-icon">
										{#if item.appIcon !== undefined}
											<!-- Key by result so a reused row cannot keep another result's icon state. -->
											{#key item.key}
												<AppIcon icon={item.appIcon} name={item.title} size="w-[18px] h-[18px]" wrapSize="w-7 h-7" iconStyle={item.iconStyle || 'colored'} wrap />
											{/key}
										{:else}
											<span class="launcher-icon-box" style:color={item.color}>
												<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">{@html item.svg || ''}</svg>
											</span>
										{/if}
									</span>
									<span class="launcher-text">
										<span class="launcher-title">{item.title}</span>
										{#if item.subtitle}<span class="launcher-subtitle">{item.subtitle}</span>{/if}
									</span>
									{#if item.accessory}<span class="launcher-accessory">{item.accessory}</span>{/if}
								{/if}
							</div>
						{/each}
					</div>
				</div>
			{/if}
		{/each}
		{#if !flat.length && emptyText}
			<div class="launcher-empty">{emptyText}</div>
		{/if}
	</div>

	<!-- Footer bar: what Enter does, and where the rest of the actions live. -->
	<div class="launcher-footer">
		<span class="launcher-footer-hint">
			<Keys keys="↑ ↓" /> to move
		</span>
		{#if selected}
			<button type="button" class="launcher-footer-btn" onmousedown={(e) => e.preventDefault()} onclick={(e) => onrun(selected, e)}>
				{selected.actions[0]?.label || 'Open'} <Keys keys="↵" />
			</button>
			{#if selected.actions.length > 1}
				<span class="launcher-footer-sep"></span>
				<button type="button" class="launcher-footer-btn" aria-expanded={panelOpen} onmousedown={(e) => e.preventDefault()} onclick={onpanel}>
					Actions <Keys keys="⌘ K" />
				</button>
			{/if}
		{/if}
	</div>

	{#if panelOpen && selected}
		<div class="launcher-actions" role="menu" aria-label="Actions for {selected.title}" bind:offsetHeight={actionsHeight}>
			<div class="launcher-actions-title">{selected.title}</div>
			{#each selected.actions as action, i}
				<button
					type="button"
					id="{listId}-action-{i}"
						role="menuitem"
					class="launcher-action"
					class:is-selected={i === panelIndex}
					onpointermove={() => (panelIndex = i)}
					onmousedown={(e) => e.preventDefault()}
					onclick={() => onaction(selected, action)}
				>
					<span>{action.label}</span>
					{#if action.hint}<span class="launcher-action-hint"><Keys keys={action.hint} /></span>{/if}
				</button>
			{/each}
		</div>
	{/if}
</div>
