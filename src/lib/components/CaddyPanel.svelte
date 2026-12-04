<script>
	import { onMount, tick } from 'svelte';
	import {
		DEFAULT_CADDY_ADMIN_URL,
		DEFAULT_CADDYFILE_PATH,
		compileCaddyfile,
		formatSnippetSignature,
		parseSnippets
	} from '$lib/caddy.js';

	let loading = $state(true);
	let loadError = $state('');
	let database = $state(true);

	let enabled = $state(false);
	let adminUrl = $state(DEFAULT_CADDY_ADMIN_URL);
	let caddyfilePath = $state(DEFAULT_CADDYFILE_PATH);
	let baseCaddyfile = $state('');
	let savedSnapshot = $state('');

	let routes = $state([]);
	let fileInfo = $state(null);

	let saving = $state(false);
	let reloading = $state(false);
	let testing = $state(false);
	let importing = $state(false);

	let statusBanner = $state(null);
	let validationErrors = $state([]);
	let validationWarnings = $state([]);
	let previewOpen = $state(false);
	let copiedPreview = $state(false);

	let textareaEl = $state(null);
	let gutterEl = $state(null);

	const detectedSnippets = $derived(parseSnippets(baseCaddyfile));
	const enabledRoutesCount = $derived(routes.filter((r) => r.enabled && r.domain).length);
	const compiledPreview = $derived(compileCaddyfile(baseCaddyfile, routes, detectedSnippets));

	const currentSnapshot = $derived(
		JSON.stringify({ enabled, adminUrl: adminUrl.trim(), caddyfilePath: caddyfilePath.trim(), baseCaddyfile })
	);
	const isDirty = $derived(!loading && database && savedSnapshot !== '' && currentSnapshot !== savedSnapshot);

	const lineCount = $derived(Math.max(1, baseCaddyfile.split('\n').length));
	const lineNumbers = $derived(Array.from({ length: lineCount }, (_, index) => index + 1));
	const errorLines = $derived(new Set(validationErrors.filter((err) => err?.line).map((err) => err.line)));

	const previewLines = $derived(compiledPreview ? compiledPreview.replace(/\n$/, '').split('\n') : []);

	async function load() {
		loading = true;
		loadError = '';
		try {
			const res = await fetch('/api/admin/caddy', { headers: { accept: 'application/json' } });
			const data = await res.json().catch(() => ({}));
			if (!res.ok) throw new Error(data.error || `Could not load Caddy settings (HTTP ${res.status}).`);
			database = data.database !== false;
			enabled = data.settings?.enabled === true;
			adminUrl = data.settings?.adminUrl || DEFAULT_CADDY_ADMIN_URL;
			caddyfilePath = data.settings?.caddyfilePath || DEFAULT_CADDYFILE_PATH;
			baseCaddyfile = data.settings?.baseCaddyfile || '';
			routes = Array.isArray(data.routes) ? data.routes : [];
			fileInfo = data.file || null;
			savedSnapshot = JSON.stringify({
				enabled,
				adminUrl: adminUrl.trim(),
				caddyfilePath: caddyfilePath.trim(),
				baseCaddyfile
			});
		} catch (err) {
			loadError = err?.message || 'Could not load Caddy settings.';
		} finally {
			loading = false;
		}
	}

	onMount(load);

	function notifyChanged() {
		if (typeof window !== 'undefined') {
			window.dispatchEvent(new CustomEvent('holm:caddy-changed'));
		}
	}

	async function testConnection() {
		if (testing) return;
		testing = true;
		statusBanner = null;
		try {
			const res = await fetch('/api/admin/caddy/test', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ adminUrl: adminUrl.trim() || DEFAULT_CADDY_ADMIN_URL })
			});
			const data = await res.json().catch(() => ({}));
			if (res.ok && data.ok) {
				statusBanner = { ok: true, message: data.message || 'Connected to Caddy Admin API.' };
			} else {
				statusBanner = { ok: false, message: data.error || `Connection failed (HTTP ${res.status}).` };
			}
		} catch (err) {
			statusBanner = { ok: false, message: err?.message || 'Connection test failed.' };
		} finally {
			testing = false;
		}
	}

	async function importExisting() {
		if (importing) return;
		if (baseCaddyfile.trim() && !confirm('Replace the current Base Caddyfile editor contents with the existing file on disk?')) {
			return;
		}
		importing = true;
		statusBanner = null;
		validationErrors = [];
		validationWarnings = [];
		try {
			const res = await fetch('/api/admin/caddy/import', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ caddyfilePath: caddyfilePath.trim() || DEFAULT_CADDYFILE_PATH })
			});
			const data = await res.json().catch(() => ({}));
			if (!res.ok || !data.ok) {
				statusBanner = { ok: false, message: data.error || `Could not import Caddyfile (HTTP ${res.status}).` };
				return;
			}
			baseCaddyfile = data.content || '';
			statusBanner = {
				ok: true,
				message: `Imported Base Caddyfile from ${data.path} (${(data.snippets || []).length} snippets detected). Save Base Config or Save & Reload Caddy to apply.`
			};
		} catch (err) {
			statusBanner = { ok: false, message: err?.message || 'Could not import Caddyfile.' };
		} finally {
			importing = false;
		}
	}

	async function save({ reload = false } = {}) {
		if (saving || reloading) return;
		if (reload) reloading = true;
		else saving = true;
		statusBanner = null;
		validationErrors = [];
		validationWarnings = [];

		try {
			const res = await fetch('/api/admin/caddy', {
				method: 'PUT',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					enabled,
					adminUrl: adminUrl.trim() || DEFAULT_CADDY_ADMIN_URL,
					caddyfilePath: caddyfilePath.trim() || DEFAULT_CADDYFILE_PATH,
					baseCaddyfile,
					reload
				})
			});
			const data = await res.json().catch(() => ({}));

			if (!res.ok || !data.ok) {
				validationErrors = Array.isArray(data.errors) && data.errors.length
					? data.errors
					: [{ message: data.error || `Save failed (HTTP ${res.status}).` }];
				validationWarnings = Array.isArray(data.warnings) ? data.warnings : [];
				const prefix = data.stage === 'adapt'
					? 'Caddy validation (/adapt) failed'
					: data.stage === 'load'
						? data.rolledBack
							? 'Caddy reload (/load) failed — previous Caddyfile restored'
							: 'Caddy reload (/load) failed'
						: data.stage === 'write'
							? 'Could not write Caddyfile to disk'
							: 'Save failed';
				statusBanner = { ok: false, message: `${prefix}: ${data.error || validationErrors[0]?.message}` };
				return;
			}

			enabled = data.settings?.enabled === true;
			adminUrl = data.settings?.adminUrl || adminUrl;
			caddyfilePath = data.settings?.caddyfilePath || caddyfilePath;
			baseCaddyfile = data.settings?.baseCaddyfile ?? baseCaddyfile;
			routes = Array.isArray(data.routes) ? data.routes : routes;
			fileInfo = data.file || fileInfo;
			validationWarnings = Array.isArray(data.warnings) ? data.warnings : [];
			savedSnapshot = JSON.stringify({
				enabled,
				adminUrl: adminUrl.trim(),
				caddyfilePath: caddyfilePath.trim(),
				baseCaddyfile
			});

			statusBanner = {
				ok: true,
				message: reload
					? `Validated, written to ${fileInfo?.path || caddyfilePath}, and live-reloaded in Caddy.`
					: 'Base Caddy configuration saved.'
			};
			notifyChanged();
		} catch (err) {
			statusBanner = { ok: false, message: err?.message || 'Could not save Caddy configuration.' };
		} finally {
			saving = false;
			reloading = false;
		}
	}

	function syncScroll() {
		if (gutterEl && textareaEl) gutterEl.scrollTop = textareaEl.scrollTop;
	}

	function onEditorKeydown(event) {
		if (event.key !== 'Tab') return;
		event.preventDefault();
		const el = event.currentTarget;
		const start = el.selectionStart;
		const end = el.selectionEnd;
		baseCaddyfile = `${baseCaddyfile.slice(0, start)}\t${baseCaddyfile.slice(end)}`;
		tick().then(() => {
			el.selectionStart = el.selectionEnd = start + 1;
		});
	}

	function focusLine(line) {
		if (!line || !textareaEl) return;
		const lines = baseCaddyfile.split('\n');
		const index = Math.max(0, Math.min(lines.length - 1, line - 1));
		let offset = 0;
		for (let i = 0; i < index; i += 1) offset += lines[i].length + 1;
		textareaEl.focus();
		textareaEl.setSelectionRange(offset, offset + (lines[index]?.length || 0));
		const lineHeight = parseFloat(getComputedStyle(textareaEl).lineHeight) || 19;
		textareaEl.scrollTop = Math.max(0, (index - 2) * lineHeight);
		syncScroll();
	}

	async function copyPreview() {
		if (!compiledPreview || typeof navigator === 'undefined') return;
		try {
			await navigator.clipboard.writeText(compiledPreview);
			copiedPreview = true;
			setTimeout(() => (copiedPreview = false), 1800);
		} catch {
			/* ignore clipboard errors */
		}
	}
</script>

<div class="caddy-panel px-6 py-5 max-md:px-4" data-unsaved={isDirty ? '' : undefined}>
	<header class="mb-5">
		<div class="flex items-center gap-2 flex-wrap">
			<h3 class="text-[0.95rem] font-semibold text-content m-0">Caddy reverse proxy</h3>
			<span class="text-[0.6rem] font-mono uppercase tracking-wider px-1.5 py-0.5 rounded-full bg-surface-input text-content-dim border border-border-card">Admin</span>
			{#if isDirty}
				<span class="text-[0.6rem] font-mono uppercase tracking-wider px-1.5 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30">Unsaved</span>
			{/if}
		</div>
		<p class="text-[0.72rem] text-content-dim mt-1 max-w-2xl leading-relaxed">
			Manage a Base <span class="font-mono">Caddyfile</span> with reusable snippets and compile per-app reverse-proxy site blocks beneath it. Every reload validates via <span class="font-mono">POST /adapt</span> before writing a <span class="font-mono">.bak</span> backup and calling <span class="font-mono">POST /load</span>.
		</p>
	</header>

	{#if loading}
		<div class="text-[0.75rem] text-content-dim font-mono py-4">Loading Caddy settings…</div>
	{:else if loadError}
		<div class="rounded-xl border border-red-500/30 bg-red-500/5 px-3 py-2.5 text-[0.72rem] text-red-400" role="alert">{loadError}</div>
	{:else if !database}
		<div class="rounded-xl border border-amber-500/30 bg-amber-500/5 px-3 py-2.5 text-[0.72rem] text-amber-300">
			Caddy integration needs <span class="font-mono">database.enabled: true</span> so your Base Caddyfile and app routes can be stored in SQLite.
		</div>
	{:else}
		{#if statusBanner}
			<div
				class={`mb-4 rounded-xl border px-3 py-2.5 text-[0.72rem] leading-relaxed ${statusBanner.ok ? 'border-emerald-500/30 bg-emerald-500/5 text-emerald-300' : 'border-red-500/30 bg-red-500/5 text-red-400'}`}
				role={statusBanner.ok ? 'status' : 'alert'}
			>{statusBanner.message}</div>
		{/if}

		<!-- 1. Connection & File Settings -->
		<section class="mb-5 rounded-xl border border-border-card bg-surface-input/30 p-4" aria-labelledby="caddy-connection-title">
			<div class="flex items-start justify-between gap-3 mb-3.5">
				<div class="min-w-0">
					<div class="text-[0.8rem] font-semibold text-content" id="caddy-connection-title">Connection &amp; output file</div>
					<p class="text-[0.68rem] text-content-dim mt-0.5 leading-relaxed">
						Enable Caddy integration to expose per-app Reverse Proxy route controls inside <span class="font-mono">Configure → Config</span>.
					</p>
				</div>
				<button
					type="button"
					class="bg-transparent border-none cursor-pointer p-0 shrink-0 mt-0.5"
					role="switch"
					aria-checked={enabled}
					aria-label="Enable Caddy Integration"
					onclick={() => (enabled = !enabled)}
				>
					<div class="w-9 h-5 rounded-full transition-colors duration-200 relative shrink-0 {enabled ? 'bg-surface-toggle-on' : 'bg-surface-toggle-off'}">
						<div class="absolute top-0.5 w-4 h-4 rounded-full bg-surface-toggle-knob shadow transition-transform duration-200 {enabled ? 'translate-x-4' : 'translate-x-0.5'}"></div>
					</div>
				</button>
			</div>

			<div class="grid gap-3 md:grid-cols-2">
				<label class="flex flex-col gap-1">
					<span class="text-[0.64rem] font-medium text-content-dim uppercase tracking-wider">Caddy Admin API Endpoint</span>
					<input
						type="text"
						class="rounded-lg border border-border-card bg-surface-input text-content text-[0.74rem] font-mono px-2.5 py-2"
						placeholder="http://127.0.0.1:2019 or unix:///run/caddy/admin.sock"
						bind:value={adminUrl}
					/>
					<span class="text-[0.62rem] text-content-dim leading-relaxed">
						Supports TCP URLs (<span class="font-mono">http://host.docker.internal:2019</span>) or Unix sockets (<span class="font-mono">unix:///run/caddy/admin.sock</span>).
					</span>
				</label>

				<label class="flex flex-col gap-1">
					<span class="text-[0.64rem] font-medium text-content-dim uppercase tracking-wider">Compiled Caddyfile Output Path</span>
					<input
						type="text"
						class="rounded-lg border border-border-card bg-surface-input text-content text-[0.74rem] font-mono px-2.5 py-2"
						placeholder="/etc/caddy/Caddyfile"
						bind:value={caddyfilePath}
					/>
					<span class="text-[0.62rem] text-content-dim leading-relaxed">
						{#if fileInfo?.exists}
							File exists at path{fileInfo.writable ? ' (writable)' : ' (read-only)'}.
							{#if fileInfo.backup?.exists}Backup: <span class="font-mono">{fileInfo.backup.path}</span>.{/if}
						{:else}
							File will be created on reload. Previous versions are backed up as <span class="font-mono">.bak</span>.
						{/if}
					</span>
				</label>
			</div>

			<div class="mt-3.5 flex items-center gap-2 flex-wrap">
				<button
					type="button"
					class="px-3 py-1.5 rounded-lg border border-border-card bg-surface-input text-content text-[0.72rem] font-medium cursor-pointer hover:brightness-110 disabled:opacity-40 disabled:cursor-not-allowed transition"
					onclick={testConnection}
					disabled={testing}
				>{testing ? 'Testing…' : 'Test Connection'}</button>
				<span class="text-[0.64rem] text-content-dim font-mono">
					{enabledRoutesCount} enabled managed {enabledRoutesCount === 1 ? 'route' : 'routes'}
				</span>
			</div>
		</section>

		<!-- 2. Base Caddyfile Editor & Detected Snippets -->
		<section class="mb-5 rounded-xl border border-border-card bg-surface-input/30 p-4" aria-labelledby="caddy-base-title">
			<div class="flex items-start justify-between gap-3 flex-wrap mb-3">
				<div class="min-w-0">
					<div class="text-[0.8rem] font-semibold text-content" id="caddy-base-title">Base Caddyfile</div>
					<p class="text-[0.68rem] text-content-dim mt-0.5 max-w-2xl leading-relaxed">
						Global options, reusable <span class="font-mono">(snippet_name) &#123; … &#125;</span> definitions, and manual site blocks. Managed app routes are appended cleanly underneath during compilation.
					</p>
				</div>
				<button
					type="button"
					class="px-2.5 py-1.5 rounded-lg border border-border-card bg-surface-input text-content text-[0.68rem] font-medium cursor-pointer hover:brightness-110 disabled:opacity-40 disabled:cursor-not-allowed transition shrink-0"
					onclick={importExisting}
					disabled={importing}
					title="Load the existing Caddyfile at the output path into this Base editor"
				>{importing ? 'Importing…' : 'Import Existing Caddyfile as Base'}</button>
			</div>

			<div class="caddy-editor-frame">
				<div class="caddy-gutter" bind:this={gutterEl} aria-hidden="true">
					{#each lineNumbers as num (num)}
						<div class="caddy-line-num" class:is-error={errorLines.has(num)}>{num}</div>
					{/each}
				</div>
				<textarea
					bind:this={textareaEl}
					class="caddy-textarea"
					spellcheck="false"
					wrap="off"
					aria-label="Base Caddyfile"
					placeholder={`{\n\temail admin@example.com\n}\n\n(logging) {\n\tlog {\n\t\toutput stdout\n\t}\n}\n\n(protected_proxy) {\n\timport logging\n\treverse_proxy {args[0]}\n}`}
					bind:value={baseCaddyfile}
					onscroll={syncScroll}
					onkeydown={onEditorKeydown}
				></textarea>
			</div>

			<!-- Detected Snippets Bar -->
			<div class="mt-3 rounded-lg border border-border-card bg-surface-input/40 px-3 py-2.5">
				<div class="flex items-center justify-between gap-2 mb-1.5">
					<span class="text-[0.62rem] font-semibold uppercase tracking-wider text-content-dim">Detected Snippets</span>
					<span class="text-[0.62rem] font-mono text-content-dim">{detectedSnippets.length} found</span>
				</div>
				{#if detectedSnippets.length}
					<div class="flex flex-wrap gap-1.5" role="list" aria-label="Detected Base Caddyfile snippets">
						{#each detectedSnippets as snippet (snippet.name)}
							<span
								class="snippet-pill"
								class:has-proxy={snippet.includesProxy}
								role="listitem"
								title={snippet.includesProxy
									? `Snippet "${snippet.name}" takes ${snippet.argCount} arg(s) and includes reverse_proxy`
									: `Snippet "${snippet.name}" takes ${snippet.argCount} arg(s)`}
							>
								<span>{formatSnippetSignature(snippet)}</span>
								{#if snippet.includesProxy}
									<span class="snippet-proxy-tag">proxy</span>
								{/if}
							</span>
						{/each}
					</div>
				{:else}
					<p class="text-[0.66rem] text-content-dim m-0">
						No top-level <span class="font-mono">(snippet_name) &#123; … &#125;</span> blocks detected yet. Define snippets above to use them dynamically on App &amp; Service routes.
					</p>
				{/if}
			</div>

			<!-- Validation Errors & Warnings -->
			{#if validationErrors.length}
				<div class="mt-3 rounded-lg border border-red-500/35 bg-red-500/8 p-3" role="alert">
					<div class="text-[0.66rem] font-semibold uppercase tracking-wider text-red-400 mb-1.5">Validation errors</div>
					<div class="flex flex-col gap-1">
						{#each validationErrors as err, idx (idx)}
							{#if err.line}
								<button
									type="button"
									class="text-left text-[0.7rem] font-mono text-red-300 bg-transparent border-none p-0 cursor-pointer hover:underline"
									onclick={() => focusLine(err.line)}
								>
									<span class="text-red-400 font-semibold">Line {err.line}:</span> {err.message}
								</button>
							{:else}
								<div class="text-[0.7rem] font-mono text-red-300">{err.message}</div>
							{/if}
						{/each}
					</div>
				</div>
			{/if}

			{#if validationWarnings.length}
				<div class="mt-3 rounded-lg border border-amber-500/35 bg-amber-500/8 p-3" role="status">
					<div class="text-[0.66rem] font-semibold uppercase tracking-wider text-amber-300 mb-1.5">Warnings</div>
					<div class="flex flex-col gap-1">
						{#each validationWarnings as warn, idx (idx)}
							<div class="text-[0.7rem] font-mono text-amber-200">
								{#if warn.line}<span class="font-semibold">Line {warn.line}:</span> {/if}{warn.message}
							</div>
						{/each}
					</div>
				</div>
			{/if}

			<!-- Action Buttons -->
			<div class="mt-4 flex items-center gap-2 flex-wrap">
				<button
					type="button"
					class="px-3 py-1.5 rounded-lg border border-border-card bg-surface-input text-content text-[0.72rem] font-medium cursor-pointer hover:brightness-110 disabled:opacity-40 disabled:cursor-not-allowed transition"
					onclick={() => save({ reload: false })}
					disabled={saving || reloading}
				>{saving ? 'Saving…' : 'Save Base Config'}</button>
				<button
					type="button"
					class="px-3 py-1.5 rounded-lg border border-border-card bg-surface-card-strong text-content text-[0.72rem] font-medium cursor-pointer hover:brightness-110 disabled:opacity-40 disabled:cursor-not-allowed transition"
					onclick={() => save({ reload: true })}
					disabled={saving || reloading}
				>{reloading ? 'Validating & Reloading…' : 'Save & Reload Caddy'}</button>
				<button
					type="button"
					class="px-3 py-1.5 rounded-lg border border-border-card bg-transparent text-content-dim text-[0.72rem] font-medium cursor-pointer hover:text-content transition"
					onclick={() => (previewOpen = !previewOpen)}
					aria-expanded={previewOpen}
				>{previewOpen ? 'Hide Compiled Preview' : 'Preview Compiled Caddyfile'}</button>
			</div>
		</section>

		<!-- 3. Compiled Caddyfile Preview -->
		{#if previewOpen}
			<section class="rounded-xl border border-border-card bg-surface-input/30 p-4" aria-label="Compiled Caddyfile preview">
				<div class="flex items-center justify-between gap-2 mb-2.5 flex-wrap">
					<div>
						<div class="text-[0.78rem] font-semibold text-content">Compiled Caddyfile preview</div>
						<div class="text-[0.64rem] text-content-dim">
							Base Caddyfile + {enabledRoutesCount} enabled App/Service {enabledRoutesCount === 1 ? 'route' : 'routes'}
						</div>
					</div>
					<button
						type="button"
						class="px-2.5 py-1 rounded-md border border-border-card bg-surface-input text-content-dim text-[0.66rem] cursor-pointer hover:text-content transition"
						onclick={copyPreview}
						disabled={!compiledPreview}
					>{copiedPreview ? 'Copied' : 'Copy'}</button>
				</div>
				{#if compiledPreview}
					<div class="caddy-preview-box">
						{#each previewLines as line, idx (idx)}
							<div class="caddy-preview-line">
								<span class="caddy-preview-num">{idx + 1}</span>
								<span class="caddy-preview-code">{line || ' '}</span>
							</div>
						{/each}
					</div>
				{:else}
					<div class="text-[0.7rem] text-content-dim font-mono py-3">Compiled Caddyfile is currently empty.</div>
				{/if}
			</section>
		{/if}
	{/if}
</div>

<style>
	.caddy-editor-frame {
		display: flex;
		width: 100%;
		min-height: 16rem;
		max-height: 24rem;
		border: 1px solid var(--card-border, var(--glass-border));
		border-radius: 0.7rem;
		background: color-mix(in srgb, var(--input-bg) 80%, transparent);
		overflow: hidden;
	}
	.caddy-gutter {
		flex: 0 0 auto;
		min-width: 2.6rem;
		padding: 0.65rem 0.45rem;
		border-right: 1px solid var(--card-border, var(--glass-border));
		background: color-mix(in srgb, var(--input-bg) 60%, transparent);
		color: var(--text-dim);
		font-family: var(--font-mono, ui-monospace, monospace);
		font-size: 0.72rem;
		line-height: 1.55;
		text-align: right;
		user-select: none;
		overflow: hidden;
	}
	.caddy-line-num.is-error {
		color: #f87171;
		font-weight: 700;
	}
	.caddy-textarea {
		flex: 1 1 auto;
		min-width: 0;
		width: 100%;
		padding: 0.65rem 0.75rem;
		border: 0;
		background: transparent;
		color: var(--text);
		font-family: var(--font-mono, ui-monospace, monospace);
		font-size: 0.72rem;
		line-height: 1.55;
		tab-size: 4;
		resize: vertical;
		outline: none;
		overflow: auto;
	}
	.snippet-pill {
		display: inline-flex;
		align-items: center;
		gap: 0.35rem;
		padding: 0.22rem 0.55rem;
		border: 1px solid var(--card-border, var(--glass-border));
		border-radius: 9999px;
		background: var(--input-bg);
		color: var(--text-muted);
		font-family: var(--font-mono, ui-monospace, monospace);
		font-size: 0.64rem;
		line-height: 1.2;
	}
	.snippet-pill.has-proxy {
		border-color: color-mix(in srgb, var(--accent) 42%, var(--card-border, var(--glass-border)));
	}
	.snippet-proxy-tag {
		padding: 0.08rem 0.34rem;
		border-radius: 9999px;
		background: color-mix(in srgb, var(--accent) 18%, transparent);
		color: var(--accent);
		font-size: 0.54rem;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.05em;
	}
	.caddy-preview-box {
		max-height: 22rem;
		overflow: auto;
		padding: 0.65rem 0;
		border: 1px solid var(--card-border, var(--glass-border));
		border-radius: 0.7rem;
		background: color-mix(in srgb, var(--input-bg) 82%, transparent);
		font-family: var(--font-mono, ui-monospace, monospace);
		font-size: 0.7rem;
		line-height: 1.5;
		tab-size: 4;
	}
	.caddy-preview-line {
		display: flex;
		gap: 0.75rem;
		padding: 0 0.75rem 0 0.45rem;
		white-space: pre;
	}
	.caddy-preview-num {
		flex: 0 0 2.2rem;
		text-align: right;
		color: var(--text-dim);
		opacity: 0.65;
		user-select: none;
	}
	.caddy-preview-code {
		color: var(--text);
	}
</style>
