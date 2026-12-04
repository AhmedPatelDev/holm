<script>
	import { onMount } from 'svelte';
	import AppIcon from '$lib/components/AppIcon.svelte';

	let loading = $state(true);
	let loadError = $state('');
	let database = $state(true);
	let apps = $state([]);
	let types = $state([]);
	let widgets = $state([]);
	let form = $state(null);
	let saving = $state(false);
	let testing = $state(false);
	let testingId = $state(null);
	let togglingId = $state(null);
	let testStatus = $state(null);
	let formError = $state('');

	const configuredIds = $derived(new Set(widgets.map((widget) => widget.appId)));
	const availableApps = $derived(
		apps
			.filter((app) => form?.mode === 'edit' && app.id === form.appId ? true : !configuredIds.has(app.id))
			.sort((a, b) => Number(a.service) - Number(b.service) || a.name.localeCompare(b.name))
	);
	const definition = $derived(form ? types.find((type) => type.id === form.type) || null : null);

	function appFor(id) {
		return apps.find((app) => app.id === id) || { id, name: id, icon: '' };
	}

	function typeFor(id) {
		return types.find((type) => type.id === id) || null;
	}

	function widgetFor(id) {
		return widgets.find((widget) => widget.appId === id) || null;
	}

	async function load() {
		loading = true;
		loadError = '';
		try {
			const res = await fetch('/api/admin/service-widgets', { headers: { accept: 'application/json' } });
			const data = await res.json().catch(() => ({}));
			if (!res.ok) throw new Error(data.error || `Could not load service widgets (${res.status})`);
			database = data.database !== false;
			apps = data.apps || [];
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

	function suggestedType(appId) {
		const normalized = String(appId || '').toLowerCase().replace(/[^a-z0-9]/g, '');
		const aliases = {
			jellyseerr: 'seerr',
			overseerr: 'seerr',
			pihole: 'pihole',
			homeassistant: 'homeassistant',
			homebox: 'homebox',
			uptimekuma: 'uptimekuma',
			audiobookshelf: 'audiobookshelf',
			bookorbit: 'bookorbit',
			qbittorrent: 'qbittorrent',
			sabnzbd: 'sabnzbd',
			prowlarr: 'prowlarr',
			radarr: 'radarr',
			sonarr: 'sonarr',
			bazarr: 'bazarr',
			tdarr: 'tdarr',
			gluetun: 'gluetun',
			portainer: 'portainer',
			caddy: 'caddy',
			backrest: 'backrest',
			jellyfin: 'jellyfin',
			immich: 'immich',
			mealie: 'mealie',
			dispatcharr: 'dispatcharr',
			esphome: 'esphome',
			minecraft: 'minecraft'
		};
		return aliases[normalized] || '';
	}

	function startAdd() {
		testStatus = null;
		formError = '';
		form = { mode: 'add', appId: '', type: '', config: {}, fields: [] };
	}

	function startEdit(widget) {
		testStatus = null;
		formError = '';
		form = {
			mode: 'edit',
			appId: widget.appId,
			type: widget.type,
			config: { ...widget.config },
			fields: [...(widget.fields || [])]
		};
	}

	function cancelForm() {
		form = null;
		formError = '';
		testStatus = null;
	}

	function changeApp() {
		if (!form || form.mode !== 'add' || form.type) return;
		const suggested = suggestedType(form.appId);
		if (suggested && types.some((type) => type.id === suggested)) changeType(suggested);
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
		return { appId: form.appId, type: form.type, config: form.config, fields: form.fields };
	}

	async function testForm() {
		if (!form?.appId || !form?.type) {
			testStatus = { ok: false, message: 'Choose an app and widget type first.' };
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
		testingId = widget.appId;
		testStatus = null;
		try {
			const res = await fetch('/api/admin/service-widgets/test', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ appId: widget.appId, type: widget.type, config: widget.config })
			});
			const data = await res.json().catch(() => ({}));
			testStatus = res.ok
				? { ok: true, message: `${appFor(widget.appId).name}: ${data.message || 'Connection succeeded.'}` }
				: { ok: false, message: `${appFor(widget.appId).name}: ${data.error || `Test failed (${res.status})`}` };
		} catch (error) {
			testStatus = { ok: false, message: error.message || 'Test failed' };
		} finally {
			testingId = null;
		}
	}

	async function toggleWidget(widget, enabled) {
		if (togglingId) return;
		togglingId = widget.appId;
		testStatus = null;
		try {
			const res = await fetch(`/api/admin/service-widgets/${encodeURIComponent(widget.appId)}`, {
				method: 'PATCH',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ enabled })
			});
			const data = await res.json().catch(() => ({}));
			if (!res.ok) throw new Error(data.error || `Update failed (${res.status})`);
			widgets = widgets.map((entry) =>
				entry.appId === widget.appId ? { ...entry, enabled } : entry
			);
			if (typeof window !== 'undefined') {
				window.dispatchEvent(new CustomEvent('holm:service-widgets-changed'));
			}
		} catch (error) {
			testStatus = {
				ok: false,
				message: `${appFor(widget.appId).name}: ${error.message || 'Could not update widget'}`
			};
		} finally {
			togglingId = null;
		}
	}

	async function saveForm(event) {
		event?.preventDefault();
		if (!form?.appId || !form?.type) {
			formError = 'Choose an app and widget type first.';
			return;
		}
		saving = true;
		formError = '';
		try {
			const res = await fetch(`/api/admin/service-widgets/${encodeURIComponent(form.appId)}`, {
				method: 'PUT',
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
		const app = appFor(widget.appId);
		if (!confirm(`Remove the ${typeFor(widget.type)?.name || widget.type} widget from ${app.name}?`)) return;
		try {
			const res = await fetch(`/api/admin/service-widgets/${encodeURIComponent(widget.appId)}`, { method: 'DELETE' });
			const data = await res.json().catch(() => ({}));
			if (!res.ok) throw new Error(data.error || `Remove failed (${res.status})`);
			await load();
			if (form?.appId === widget.appId) form = null;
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

<div class="px-6 py-5 max-md:px-4">
	<header class="mb-5">
		<div class="flex items-center gap-2 flex-wrap">
			<h3 class="text-[0.95rem] font-semibold text-content m-0">Service widgets</h3>
			<span class="text-[0.6rem] font-mono uppercase tracking-wider px-1.5 py-0.5 rounded-full bg-surface-input text-content-dim border border-border-card">Admin</span>
		</div>
		<p class="text-[0.72rem] text-content-dim mt-1 max-w-2xl leading-relaxed">
			Add live metric tiles to the Dashboard tab. Credentials stay on the server, encrypted at rest, and only the selected metric values are sent to the page. Enabled widgets appear automatically on Dashboard.
		</p>
	</header>

	{#if loading}
		<div class="text-[0.75rem] text-content-dim font-mono py-4">Loading service widgets…</div>
	{:else if loadError}
		<div class="rounded-xl border border-red-500/30 bg-red-500/5 px-3 py-2.5 text-[0.72rem] text-red-400" role="alert">{loadError}</div>
	{:else if !database}
		<div class="rounded-xl border border-amber-500/30 bg-amber-500/5 px-3 py-2.5 text-[0.72rem] text-amber-300">
			Service widgets need <span class="font-mono">database.enabled: true</span>. Credentials have nowhere to live without the database.
		</div>
	{:else}
		{#if testStatus}
			<div
				class={`mb-4 rounded-xl border px-3 py-2.5 text-[0.72rem] ${testStatus.ok ? 'border-emerald-500/30 bg-emerald-500/5 text-emerald-300' : 'border-red-500/30 bg-red-500/5 text-red-400'}`}
				role="status"
			>{testStatus.message}</div>
		{/if}

		{#if form}
			<form
				class="mb-5 rounded-xl border border-border-card bg-surface-input/40 p-4"
				data-unsaved
				onsubmit={saveForm}
			>
				<div class="flex items-center justify-between gap-3 mb-3">
					<div class="text-[0.8rem] font-semibold text-content">{form.mode === 'edit' ? `Edit ${appFor(form.appId).name}` : 'Add a service widget'}</div>
					<button type="button" class="text-[0.7rem] text-content-dim hover:text-content bg-transparent border-none cursor-pointer" onclick={cancelForm}>Cancel</button>
				</div>

				<div class="grid gap-3 md:grid-cols-2">
					<label class="flex flex-col gap-1">
						<span class="text-[0.66rem] font-medium text-content-dim uppercase tracking-wider">App or service</span>
						<select
							class="rounded-lg border border-border-card bg-surface-input text-content text-[0.75rem] px-2.5 py-2"
							bind:value={form.appId}
							disabled={form.mode === 'edit'}
							onchange={changeApp}
							required
						>
							<option value="">Choose an app…</option>
							{#each availableApps as app (app.id)}
								<option value={app.id}>{app.name}{app.service ? ' · Service' : ''}</option>
							{/each}
						</select>
					</label>

					<label class="flex flex-col gap-1">
						<span class="text-[0.66rem] font-medium text-content-dim uppercase tracking-wider">Widget</span>
						<select
							class="rounded-lg border border-border-card bg-surface-input text-content text-[0.75rem] px-2.5 py-2"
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
				</div>

				{#if definition}
					<p class="text-[0.68rem] text-content-dim mt-2">{definition.description}</p>

					<div class="mt-4 grid gap-3 md:grid-cols-2">
						{#each definition.fields as field (field.key)}
							{@const inputId = `service-widget-${form.mode}-${field.key}`}
							{#if field.type === 'boolean'}
								<label class="flex items-start gap-2 rounded-lg border border-border-card bg-surface-input px-3 py-2.5 cursor-pointer md:col-span-2">
									<input type="checkbox" class="mt-0.5 accent-current" bind:checked={form.config[field.key]} />
									<span class="min-w-0">
										<span class="block text-[0.74rem] text-content">{field.label}</span>
										{#if field.help}<span class="block text-[0.66rem] text-content-dim mt-0.5">{field.help}</span>{/if}
									</span>
								</label>
							{:else}
								<label class="flex flex-col gap-1 {field.type === 'textarea' ? 'md:col-span-2' : ''}" for={inputId}>
									<span class="text-[0.66rem] font-medium text-content-dim uppercase tracking-wider">
										{field.label}{#if field.required}<span class="text-red-400"> *</span>{/if}
									</span>
									{#if field.type === 'select'}
										<select id={inputId} class="rounded-lg border border-border-card bg-surface-input text-content text-[0.75rem] px-2.5 py-2" bind:value={form.config[field.key]}>
											{#each field.options || [] as option (option.value)}
												<option value={option.value}>{option.label}</option>
											{/each}
										</select>
									{:else if field.type === 'textarea'}
										<textarea
											id={inputId}
											rows="3"
											class="rounded-lg border border-border-card bg-surface-input text-content text-[0.75rem] px-2.5 py-2 font-mono resize-y"
											placeholder={field.placeholder || ''}
											bind:value={form.config[field.key]}
										></textarea>
									{:else}
										<input
											id={inputId}
											type={field.type === 'password' ? 'password' : field.type === 'url' ? 'url' : 'text'}
											class="rounded-lg border border-border-card bg-surface-input text-content text-[0.75rem] px-2.5 py-2"
											placeholder={field.placeholder || ''}
											autocomplete={field.autocomplete || 'off'}
											bind:value={form.config[field.key]}
										/>
									{/if}
									{#if field.help}<span class="text-[0.64rem] text-content-dim leading-relaxed">{field.help}</span>{/if}
								</label>
							{/if}
						{/each}
					</div>

					<div class="mt-4">
						<div class="text-[0.66rem] font-medium text-content-dim uppercase tracking-wider mb-2">Visible card fields</div>
						<div class="flex flex-wrap gap-2">
							{#each definition.metrics as metric (metric.key)}
								<label class="inline-flex items-center gap-1.5 rounded-full border border-border-card bg-surface-input px-2.5 py-1 text-[0.68rem] text-content-dim cursor-pointer">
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
						<div class="mt-3 text-[0.7rem] text-red-400" role="alert">{formError}</div>
					{/if}

					<div class="mt-4 flex items-center gap-2 flex-wrap">
						<button
							type="submit"
							class="px-3 py-1.5 rounded-lg border border-border-card bg-surface-card-strong text-content text-[0.72rem] font-medium cursor-pointer hover:brightness-110 disabled:opacity-40 disabled:cursor-not-allowed transition"
							disabled={saving || testing}
						>{saving ? 'Saving…' : 'Save widget'}</button>
						<button
							type="button"
							class="px-3 py-1.5 rounded-lg border border-border-card bg-surface-input text-content text-[0.72rem] font-medium cursor-pointer hover:brightness-110 disabled:opacity-40 disabled:cursor-not-allowed transition"
							onclick={testForm}
							disabled={saving || testing}
						>{testing ? 'Testing…' : 'Test connection'}</button>
						<button type="button" class="px-2 py-1.5 text-[0.72rem] text-content-dim bg-transparent border-none cursor-pointer hover:text-content" onclick={cancelForm}>Cancel</button>
					</div>
				{/if}
			</form>
		{/if}

		<div class="flex items-center justify-between gap-3 mb-3">
			<div class="text-[0.72rem] font-semibold text-content">Attached widgets</div>
			{#if !form}
				<button
					type="button"
					class="px-3 py-1.5 rounded-lg border border-border-card bg-surface-card-strong text-content text-[0.72rem] font-medium cursor-pointer hover:brightness-110 transition"
					onclick={startAdd}
				>Add widget</button>
			{/if}
		</div>

		{#if widgets.length === 0}
			<div class="rounded-xl border border-dashed border-border-card px-4 py-6 text-center">
				<div class="text-[0.75rem] text-content">No service widgets yet.</div>
				<div class="text-[0.68rem] text-content-dim mt-1">Attach one to an app or service to add a live tile to the Dashboard.</div>
			</div>
		{:else}
			<div class="flex flex-col gap-2">
				{#each widgets as widget (widget.appId)}
					{@const app = appFor(widget.appId)}
					{@const type = typeFor(widget.type)}
					<div class="rounded-xl border border-border-card bg-surface-input/30 px-3 py-2.5 flex items-center gap-3">
						<span class="w-8 h-8 rounded-lg flex items-center justify-center bg-surface-card-strong shrink-0 overflow-hidden">
							<AppIcon icon={app.icon} name={app.name} size="w-4 h-4" iconStyle="white" />
						</span>
						<div class="min-w-0 flex-1">
							<div class="flex items-center gap-1.5 min-w-0">
								<span class="text-[0.76rem] font-medium text-content truncate">{app.name}</span>
								{#if app.service}<span class="text-[0.58rem] font-mono uppercase tracking-wider text-content-dim shrink-0">Service</span>{/if}
							</div>
							<div class="text-[0.66rem] text-content-dim truncate">{type?.name || widget.type} · {metricExample(widget)}</div>
						</div>
						<div class="flex items-center gap-1 shrink-0 flex-wrap justify-end">
							<label
								class="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[0.66rem] text-content-dim border border-border-card cursor-pointer"
								title="Show this widget on the Dashboard tab"
							>
								<input
									type="checkbox"
									class="accent-current"
									checked={widget.enabled !== false}
									disabled={togglingId === widget.appId}
									onchange={(event) => toggleWidget(widget, event.currentTarget.checked)}
								/>
								<span>On Dashboard</span>
							</label>
							<button
								type="button"
								class="px-2 py-1 rounded-md text-[0.66rem] text-content-dim bg-transparent border border-border-card cursor-pointer hover:text-content disabled:opacity-40"
								onclick={() => testSaved(widget)}
								disabled={testingId === widget.appId}
							>{testingId === widget.appId ? 'Testing…' : 'Test'}</button>
							<button
								type="button"
								class="px-2 py-1 rounded-md text-[0.66rem] text-content-dim bg-transparent border border-border-card cursor-pointer hover:text-content"
								onclick={() => startEdit(widget)}
							>Edit</button>
							<button
								type="button"
								class="px-2 py-1 rounded-md text-[0.66rem] text-red-400 bg-transparent border border-red-500/20 cursor-pointer hover:border-red-500/40"
								onclick={() => removeWidget(widget)}
							>Remove</button>
						</div>
					</div>
				{/each}
			</div>
		{/if}
	{/if}
</div>
