<script>
	import { onMount } from 'svelte';
	import { resolveIcon } from '$lib/apps.js';
	import AppIcon from '$lib/components/AppIcon.svelte';
	import { getDashboardWidget } from '$lib/dashboard/widgets/registry.js';
	import { WIDGET_SPAN_OPTIONS } from '$lib/dashboard/widgets/layout.js';

	let {
		telemetryMode = 'numbers',
		onTelemetryModeChange = () => {},
		dashboardWidgets = [],
		onDashboardWidgetToggle = () => {},
		onDashboardWidgetMove = () => {},
		onDashboardWidgetSpan = () => {}
	} = $props();

	let loading = $state(true);
	let loadError = $state('');
	let database = $state(true);
	let types = $state([]);
	let widgets = $state([]);
	let form = $state(null);
	let saving = $state(false);
	let testing = $state(false);
	let testingId = $state(null);
	let togglingId = $state(null);
	let testStatus = $state(null);
	let formError = $state('');

	const definition = $derived(form ? types.find((type) => type.id === form.type) || null : null);
	const builtInWidgets = $derived(
		(Array.isArray(dashboardWidgets) ? dashboardWidgets : []).filter((row) =>
			getDashboardWidget(row.id)
		)
	);

	function typeFor(id) {
		return types.find((type) => type.id === id) || null;
	}

	async function load() {
		loading = true;
		loadError = '';
		try {
			const res = await fetch('/api/admin/service-widgets', { headers: { accept: 'application/json' } });
			const data = await res.json().catch(() => ({}));
			if (!res.ok) throw new Error(data.error || `Could not load service widgets (${res.status})`);
			database = data.database !== false;
			types = data.types || [];
			widgets = data.widgets || [];
		} catch (error) {
			loadError = error.message || 'Could not load service widgets';
		} finally {
			loading = false;
		}
	}

	onMount(load);

	function blankConfig(type) {
		const config = {};
		for (const field of type?.fields || []) {
			if (field.type === 'boolean') config[field.key] = field.default === true;
			else config[field.key] = field.default ?? '';
		}
		return config;
	}

	export function startAdd() {
		testStatus = null;
		formError = '';
		form = { mode: 'add', id: null, type: '', label: '', config: {}, fields: [] };
	}

	function startEdit(widget) {
		testStatus = null;
		formError = '';
		form = {
			mode: 'edit',
			id: widget.id,
			type: widget.type,
			label: widget.label || '',
			config: { ...widget.config },
			fields: [...(widget.fields || [])]
		};
	}

	function cancelForm() {
		form = null;
		formError = '';
		testStatus = null;
	}

	function changeType(typeId) {
		if (!form) return;
		const type = typeFor(typeId);
		form.type = typeId;
		form.config = blankConfig(type);
		form.fields = [...(type?.defaultFields || [])];
		testStatus = null;
		formError = '';
	}

	function toggleField(key, on) {
		if (!form) return;
		if (on) {
			if (!form.fields.includes(key)) form.fields = [...form.fields, key];
		} else {
			form.fields = form.fields.filter((entry) => entry !== key);
		}
	}

	function payload() {
		return {
			id: form.id,
			type: form.type,
			label: form.label,
			config: form.config,
			fields: form.fields
		};
	}

	async function testForm() {
		if (!form?.type) {
			testStatus = { ok: false, message: 'Choose a widget type first.' };
			return;
		}
		testing = true;
		testStatus = null;
		try {
			const res = await fetch('/api/admin/service-widgets/test', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(payload())
			});
			const data = await res.json().catch(() => ({}));
			testStatus = res.ok
				? { ok: true, message: data.message || 'Connection succeeded.' }
				: { ok: false, message: data.error || `Test failed (${res.status})` };
		} catch (error) {
			testStatus = { ok: false, message: error.message || 'Test failed' };
		} finally {
			testing = false;
		}
	}

	async function testSaved(widget) {
		if (testingId) return;
		testingId = widget.id;
		testStatus = null;
		try {
			const res = await fetch('/api/admin/service-widgets/test', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ id: widget.id, type: widget.type, config: widget.config })
			});
			const data = await res.json().catch(() => ({}));
			testStatus = res.ok
				? { ok: true, message: `${widget.label}: ${data.message || 'Connection succeeded.'}` }
				: { ok: false, message: `${widget.label}: ${data.error || `Test failed (${res.status})`}` };
		} catch (error) {
			testStatus = { ok: false, message: error.message || 'Test failed' };
		} finally {
			testingId = null;
		}
	}

	async function toggleWidget(widget, enabled) {
		if (togglingId) return;
		togglingId = widget.id;
		testStatus = null;
		try {
			const res = await fetch(`/api/admin/service-widgets/${encodeURIComponent(widget.id)}`, {
				method: 'PATCH',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ enabled })
			});
			const data = await res.json().catch(() => ({}));
			if (!res.ok) throw new Error(data.error || `Update failed (${res.status})`);
			widgets = widgets.map((entry) =>
				entry.id === widget.id ? { ...entry, enabled } : entry
			);
			if (typeof window !== 'undefined') {
				window.dispatchEvent(new CustomEvent('holm:service-widgets-changed'));
			}
		} catch (error) {
			testStatus = {
				ok: false,
				message: `${widget.label}: ${error.message || 'Could not update widget'}`
			};
		} finally {
			togglingId = null;
		}
	}

	async function saveForm(event) {
		event?.preventDefault();
		if (!form?.type) {
			formError = 'Choose a widget type first.';
			return;
		}
		saving = true;
		formError = '';
		try {
			const endpoint =
				form.mode === 'edit'
					? `/api/admin/service-widgets/${encodeURIComponent(form.id)}`
					: '/api/admin/service-widgets';
			const res = await fetch(endpoint, {
				method: form.mode === 'edit' ? 'PUT' : 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(payload())
			});
			const data = await res.json().catch(() => ({}));
			if (!res.ok) throw new Error(data.error || `Save failed (${res.status})`);
			await load();
			form = null;
			testStatus = null;
			if (typeof window !== 'undefined') {
				window.dispatchEvent(new CustomEvent('holm:service-widgets-changed'));
			}
		} catch (error) {
			formError = error.message || 'Save failed';
		} finally {
			saving = false;
		}
	}

	async function removeWidget(widget) {
		if (!confirm(`Remove the ${widget.label} widget?`)) return;
		try {
			const res = await fetch(`/api/admin/service-widgets/${encodeURIComponent(widget.id)}`, { method: 'DELETE' });
			const data = await res.json().catch(() => ({}));
			if (!res.ok) throw new Error(data.error || `Remove failed (${res.status})`);
			await load();
			if (form?.id === widget.id) form = null;
			if (typeof window !== 'undefined') {
				window.dispatchEvent(new CustomEvent('holm:service-widgets-changed'));
			}
		} catch (error) {
			loadError = error.message || 'Remove failed';
		}
	}

	function metricExample(widget) {
		const type = typeFor(widget.type);
		const labels = (widget.fields || [])
			.map((key) => type?.metrics.find((metric) => metric.key === key)?.label || key)
			.slice(0, 4);
		return labels.join(' · ') || 'No fields selected';
	}
</script>

<div class="flex flex-col gap-6">
	<!-- 1. Built-in Admin Dashboard Widgets (System Telemetry + Service Health) -->
	<section class="flex flex-col gap-3" aria-labelledby="builtin-dashboard-widgets-title">
		<div>
			<div class="text-[0.68rem] font-semibold uppercase tracking-[0.14em] text-content-dim" id="builtin-dashboard-widgets-title">
				Built-in Dashboard widgets
			</div>
			<p class="text-[0.72rem] text-content-dim mt-1 leading-relaxed">
				Admin-only tiles rendered on the <span class="font-medium text-content">Dashboard</span> tab. Toggle visibility, pick their grid width, or adjust order here (you can also drag them in Dashboard edit mode).
			</p>
		</div>

		<div class="flex flex-col gap-3">
			{#each builtInWidgets as row, index (row.id)}
				{@const def = getDashboardWidget(row.id)}
				{#if def}
					<div class="rounded-xl border border-border-card bg-surface-input/30 p-4.5">
						<div class="flex items-start justify-between gap-4 flex-wrap">
							<div class="flex items-start gap-3 min-w-0 flex-1">
								<span class="w-9 h-9 rounded-lg flex items-center justify-center bg-surface-card-strong border border-border-card text-content-muted shrink-0">
									<svg viewBox="0 0 24 24" class="w-4.5 h-4.5" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
										<path d={def.icon} />
									</svg>
								</span>
								<div class="min-w-0">
									<div class="text-[0.84rem] font-semibold text-content">
										{row.id === 'service-health' ? 'Service Health / Uptime Summary' : def.title}
									</div>
									<p class="text-[0.7rem] text-content-dim mt-0.5 leading-relaxed">{def.description}</p>
								</div>
							</div>

							<div class="flex items-center gap-2 shrink-0">
								<div class="inline-flex items-center gap-1" role="group" aria-label="Order for {def.title}">
									<button
										type="button"
										class="w-7 h-7 rounded-lg border border-border-card bg-transparent text-content-dim text-[0.72rem] cursor-pointer hover:text-content hover:bg-surface-input disabled:opacity-30 disabled:cursor-default transition"
										disabled={index === 0}
										onclick={() => onDashboardWidgetMove(row.id, -1)}
										title="Move {def.title} up"
										aria-label="Move {def.title} up"
									>↑</button>
									<button
										type="button"
										class="w-7 h-7 rounded-lg border border-border-card bg-transparent text-content-dim text-[0.72rem] cursor-pointer hover:text-content hover:bg-surface-input disabled:opacity-30 disabled:cursor-default transition"
										disabled={index === builtInWidgets.length - 1}
										onclick={() => onDashboardWidgetMove(row.id, 1)}
										title="Move {def.title} down"
										aria-label="Move {def.title} down"
									>↓</button>
								</div>

								<label
									class="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[0.7rem] text-content-dim border border-border-card bg-surface-input/50 cursor-pointer shrink-0"
									title="Show {def.title} on the Dashboard tab"
								>
									<input
										type="checkbox"
										class="accent-current"
										checked={row.enabled}
										onchange={(event) => onDashboardWidgetToggle(row.id, event.currentTarget.checked)}
									/>
									<span>Enabled</span>
								</label>
							</div>
						</div>

						{#if row.enabled}
							<div class="mt-3.5 pt-3.5 border-t border-border-card/60 flex flex-wrap items-center gap-x-6 gap-y-2.5">
								<div class="flex flex-wrap items-center gap-2.5">
									<span class="text-[0.64rem] font-medium text-content-dim uppercase tracking-wider">Grid width</span>
									<div class="segmented" role="radiogroup" aria-label="Width for {def.title}">
										{#each WIDGET_SPAN_OPTIONS as option (option.value)}
											<button
												type="button"
												role="radio"
												aria-checked={row.span === option.value}
												class="segmented-item"
												class:is-active={row.span === option.value}
												title={option.label}
												onclick={() => onDashboardWidgetSpan(row.id, option.value)}
											>{option.shortLabel}</button>
										{/each}
									</div>
								</div>

								{#if row.id === 'system-telemetry'}
									<div class="flex flex-wrap items-center gap-2.5">
										<span class="text-[0.64rem] font-medium text-content-dim uppercase tracking-wider">Display</span>
										<div class="segmented" role="radiogroup" aria-label="Telemetry display">
											<button
												type="button"
												role="radio"
												aria-checked={telemetryMode === 'numbers'}
												class="segmented-item"
												class:is-active={telemetryMode === 'numbers'}
												onclick={() => onTelemetryModeChange('numbers')}
											>Percentages &amp; Bars</button>
											<button
												type="button"
												role="radio"
												aria-checked={telemetryMode === 'meters'}
												class="segmented-item"
												class:is-active={telemetryMode === 'meters'}
												onclick={() => onTelemetryModeChange('meters')}
											>Sparklines &amp; Values</button>
										</div>
									</div>
								{/if}
							</div>
						{/if}
					</div>
				{/if}
			{/each}
		</div>
	</section>

	<!-- 2. Standalone Live Service Widgets (Prowlarr, Sonarr, Immich, etc.) -->
	<section class="flex flex-col gap-3.5" aria-labelledby="service-widgets-section-title">
		<div class="flex items-start justify-between gap-3 flex-wrap">
			<div>
				<div class="text-[0.68rem] font-semibold uppercase tracking-[0.14em] text-content-dim" id="service-widgets-section-title">
					Service widgets
				</div>
				<p class="text-[0.72rem] text-content-dim mt-1 max-w-2xl leading-relaxed">
					Standalone live metric tiles (Prowlarr, Sonarr, Immich, Jellyfin, and more). Credentials stay encrypted on the server and never reach the browser.
				</p>
			</div>
			{#if database && !loading && !loadError && !form}
				<button
					type="button"
					class="px-3.5 py-2 rounded-lg border border-border-card bg-surface-card-strong text-content text-[0.74rem] font-medium cursor-pointer hover:brightness-110 transition shrink-0"
					onclick={startAdd}
				>+ Add widget</button>
			{/if}
		</div>

		{#if loading}
			<div class="text-[0.75rem] text-content-dim font-mono py-4">Loading service widgets…</div>
		{:else if loadError}
			<div class="rounded-xl border border-red-500/30 bg-red-500/5 px-3.5 py-3 text-[0.74rem] text-red-400" role="alert">{loadError}</div>
		{:else if !database}
			<div class="rounded-xl border border-amber-500/30 bg-amber-500/5 px-3.5 py-3 text-[0.74rem] text-amber-300">
				Service widgets need <span class="font-mono">database.enabled: true</span>. Credentials have nowhere to live without the database.
			</div>
		{:else}
			{#if testStatus}
				<div
					class={`rounded-xl border px-3.5 py-3 text-[0.74rem] ${testStatus.ok ? 'border-emerald-500/30 bg-emerald-500/5 text-emerald-300' : 'border-red-500/30 bg-red-500/5 text-red-400'}`}
					role="status"
				>{testStatus.message}</div>
			{/if}

			{#if form}
				<form
					class="rounded-xl border border-border-card bg-surface-input/40 p-5"
					data-unsaved
					onsubmit={saveForm}
				>
					<div class="flex items-center justify-between gap-3 mb-4">
						<div class="text-[0.84rem] font-semibold text-content">{form.mode === 'edit' ? `Edit ${form.label || typeFor(form.type)?.name || 'service widget'}` : 'Add a service widget'}</div>
						<button type="button" class="text-[0.72rem] text-content-dim hover:text-content bg-transparent border-none cursor-pointer" onclick={cancelForm}>Cancel</button>
					</div>

					<div class="grid gap-4 md:grid-cols-2">
						<label class="flex flex-col gap-1.5">
							<span class="text-[0.66rem] font-medium text-content-dim uppercase tracking-wider">Widget</span>
							<select
								class="rounded-lg border border-border-card bg-surface-input text-content text-[0.78rem] px-3 py-2.5"
								value={form.type}
								onchange={(e) => changeType(e.currentTarget.value)}
								required
							>
								<option value="">Choose a widget…</option>
								{#each types as type (type.id)}
									<option value={type.id}>{type.name}</option>
								{/each}
							</select>
						</label>

						<label class="flex flex-col gap-1.5">
							<span class="text-[0.66rem] font-medium text-content-dim uppercase tracking-wider">Display label <span class="normal-case tracking-normal text-content-dim">(optional)</span></span>
							<input
								type="text"
								maxlength="80"
								class="rounded-lg border border-border-card bg-surface-input text-content text-[0.78rem] px-3 py-2.5"
								placeholder={definition?.name || 'Defaults to the widget name'}
								bind:value={form.label}
							/>
						</label>
					</div>

					{#if definition}
						<p class="text-[0.72rem] text-content-dim mt-2.5">{definition.description}</p>

						<div class="mt-4 grid gap-4 md:grid-cols-2">
							{#each definition.fields as field (field.key)}
								{@const inputId = `service-widget-${form.mode}-${field.key}`}
								{#if field.type === 'boolean'}
									<label class="flex items-start gap-2.5 rounded-lg border border-border-card bg-surface-input px-3.5 py-3 cursor-pointer md:col-span-2">
										<input type="checkbox" class="mt-0.5 accent-current" bind:checked={form.config[field.key]} />
										<span class="min-w-0">
											<span class="block text-[0.76rem] text-content">{field.label}</span>
											{#if field.help}<span class="block text-[0.68rem] text-content-dim mt-0.5">{field.help}</span>{/if}
										</span>
									</label>
								{:else}
									<label class="flex flex-col gap-1.5 {field.type === 'textarea' ? 'md:col-span-2' : ''}" for={inputId}>
										<span class="text-[0.66rem] font-medium text-content-dim uppercase tracking-wider">
											{field.label}{#if field.required}<span class="text-red-400"> *</span>{/if}
										</span>
										{#if field.type === 'select'}
											<select id={inputId} class="rounded-lg border border-border-card bg-surface-input text-content text-[0.78rem] px-3 py-2.5" bind:value={form.config[field.key]}>
												{#each field.options || [] as option (option.value)}
													<option value={option.value}>{option.label}</option>
												{/each}
											</select>
										{:else if field.type === 'textarea'}
											<textarea
												id={inputId}
												rows="3"
												class="rounded-lg border border-border-card bg-surface-input text-content text-[0.78rem] px-3 py-2.5 font-mono resize-y"
												placeholder={field.placeholder || ''}
												bind:value={form.config[field.key]}
											></textarea>
										{:else}
											<input
												id={inputId}
												type={field.type === 'password' ? 'password' : field.type === 'url' ? 'url' : 'text'}
												class="rounded-lg border border-border-card bg-surface-input text-content text-[0.78rem] px-3 py-2.5"
												placeholder={field.placeholder || ''}
												autocomplete={field.autocomplete || 'off'}
												bind:value={form.config[field.key]}
											/>
										{/if}
										{#if field.help}<span class="text-[0.66rem] text-content-dim leading-relaxed">{field.help}</span>{/if}
									</label>
								{/if}
							{/each}
						</div>

						<div class="mt-4">
							<div class="text-[0.66rem] font-medium text-content-dim uppercase tracking-wider mb-2">Visible fields</div>
							<div class="flex flex-wrap gap-2">
								{#each definition.metrics as metric (metric.key)}
									<label class="inline-flex items-center gap-1.5 rounded-full border border-border-card bg-surface-input px-3 py-1.5 text-[0.7rem] text-content-dim cursor-pointer">
										<input
											type="checkbox"
											class="accent-current"
											checked={form.fields.includes(metric.key)}
											onchange={(e) => toggleField(metric.key, e.currentTarget.checked)}
										/>
										{metric.label}
									</label>
								{/each}
							</div>
						</div>

						{#if formError}
							<div class="mt-3 text-[0.72rem] text-red-400" role="alert">{formError}</div>
						{/if}

						<div class="mt-5 flex items-center gap-2.5 flex-wrap">
							<button
								type="submit"
								class="px-3.5 py-2 rounded-lg border border-border-card bg-surface-card-strong text-content text-[0.74rem] font-medium cursor-pointer hover:brightness-110 disabled:opacity-40 disabled:cursor-not-allowed transition"
								disabled={saving || testing}
							>{saving ? 'Saving…' : 'Save widget'}</button>
							<button
								type="button"
								class="px-3.5 py-2 rounded-lg border border-border-card bg-surface-input text-content text-[0.74rem] font-medium cursor-pointer hover:brightness-110 disabled:opacity-40 disabled:cursor-not-allowed transition"
								onclick={testForm}
								disabled={saving || testing}
							>{testing ? 'Testing…' : 'Test connection'}</button>
							<button type="button" class="px-2.5 py-2 text-[0.74rem] text-content-dim bg-transparent border-none cursor-pointer hover:text-content" onclick={cancelForm}>Cancel</button>
						</div>
					{/if}
				</form>
			{/if}

			{#if widgets.length === 0}
				<div class="rounded-xl border border-dashed border-border-card px-5 py-8 text-center">
					<div class="text-[0.78rem] text-content">No service widgets yet.</div>
					<div class="text-[0.7rem] text-content-dim mt-1">Add one to place a live metric tile on the Dashboard.</div>
				</div>
			{:else}
				<div class="flex flex-col gap-2.5">
					{#each widgets as widget (widget.id)}
						{@const type = typeFor(widget.type)}
						<div class="rounded-xl border border-border-card bg-surface-input/30 px-4 py-3 flex items-center gap-3.5 flex-wrap">
							<span class="w-9 h-9 rounded-lg flex items-center justify-center bg-surface-card-strong shrink-0 overflow-hidden">
								<AppIcon icon={resolveIcon(type?.icon)} name={widget.label} size="w-4.5 h-4.5" iconStyle="white" />
							</span>
							<div class="min-w-0 flex-1">
								<div class="flex items-center gap-1.5 min-w-0">
									<span class="text-[0.8rem] font-medium text-content truncate">{widget.label}</span>
								</div>
								<div class="text-[0.68rem] text-content-dim truncate mt-0.5">{type?.name || widget.type} · {metricExample(widget)}</div>
							</div>
							<div class="flex items-center gap-1.5 shrink-0 flex-wrap justify-end">
								<label
									class="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[0.68rem] text-content-dim border border-border-card cursor-pointer"
									title="Show this widget on the Dashboard tab"
								>
									<input
										type="checkbox"
										class="accent-current"
										checked={widget.enabled !== false}
										disabled={togglingId === widget.id}
										onchange={(event) => toggleWidget(widget, event.currentTarget.checked)}
									/>
									<span>Enabled</span>
								</label>
								<button
									type="button"
									class="px-2.5 py-1.5 rounded-lg text-[0.68rem] text-content-dim bg-transparent border border-border-card cursor-pointer hover:text-content disabled:opacity-40"
									onclick={() => testSaved(widget)}
									disabled={testingId === widget.id}
								>{testingId === widget.id ? 'Testing…' : 'Test'}</button>
								<button
									type="button"
									class="px-2.5 py-1.5 rounded-lg text-[0.68rem] text-content-dim bg-transparent border border-border-card cursor-pointer hover:text-content"
									onclick={() => startEdit(widget)}
								>Edit</button>
								<button
									type="button"
									class="px-2.5 py-1.5 rounded-lg text-[0.68rem] text-red-400 bg-transparent border border-red-500/20 cursor-pointer hover:border-red-500/40"
									onclick={() => removeWidget(widget)}
								>Remove</button>
							</div>
						</div>
					{/each}
				</div>
			{/if}
		{/if}
	</section>
</div>
