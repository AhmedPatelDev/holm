<script>
	// Per-app & per-service Caddy reverse-proxy route editor embedded inside
	// ConfigManager's entry inspector whenever Caddy Integration is enabled.
	import {
		domainCollisionKey,
		effectiveUseReverseProxy,
		findSnippet,
		formatSnippetSignature,
		proxyProvidingSnippet,
		renderRouteBlock,
		suggestDomainFromUrl,
		suggestUpstreamFromApp
	} from '$lib/caddy.js';

	let {
		routes = $bindable([]),
		snippets = [],
		otherRoutes = [],
		appNamesById = {},
		appId = '',
		appUrl = '',
		healthCheck = '',
		caddyErrors = [],
		caddyWarnings = [],
		disabled = false
	} = $props();

	let selectedSnippetByRoute = $state({});

	const suggestedDomain = $derived(suggestDomainFromUrl(appUrl));
	const suggestedUpstream = $derived(suggestUpstreamFromApp({ url: appUrl, health_check: healthCheck }));

	function makeRouteId() {
		if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
			return crypto.randomUUID();
		}
		return `route-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
	}

	function addRoute() {
		const usedDomains = new Set(
			[...otherRoutes, ...routes]
				.filter((r) => r.enabled && r.domain)
				.map((r) => domainCollisionKey(r.domain))
		);
		const autoDomain =
			suggestedDomain && !usedDomains.has(domainCollisionKey(suggestedDomain))
				? suggestedDomain
				: '';
		const nextRoute = {
			id: makeRouteId(),
			appId,
			enabled: true,
			domain: autoDomain,
			imports: [],
			useReverseProxy: null,
			upstream: suggestedUpstream,
			tlsInsecure: false,
			extraDirectives: ''
		};
		routes = [...routes, nextRoute];
	}

	function removeRoute(index) {
		routes = routes.filter((_, idx) => idx !== index);
	}

	function updateRoute(index, patch) {
		routes = routes.map((route, idx) => (idx === index ? { ...route, ...patch } : route));
	}

	function addImport(routeIndex) {
		const route = routes[routeIndex];
		if (!route) return;
		const chosen = selectedSnippetByRoute[route.id] || snippets[0]?.name || '';
		if (!chosen) return;
		const def = findSnippet(snippets, chosen);
		const argCount = def?.argCount || 0;
		const args = Array.from({ length: argCount }, (_, idx) => {
			if (idx === 0) return route.upstream || suggestedUpstream || '';
			return '';
		});
		const nextImports = [...(route.imports || []), { snippet: chosen, args }];
		updateRoute(routeIndex, { imports: nextImports });
	}

	function removeImport(routeIndex, importIndex) {
		const route = routes[routeIndex];
		if (!route) return;
		const nextImports = (route.imports || []).filter((_, idx) => idx !== importIndex);
		updateRoute(routeIndex, { imports: nextImports });
	}

	function moveImport(routeIndex, importIndex, delta) {
		const route = routes[routeIndex];
		if (!route) return;
		const list = [...(route.imports || [])];
		const target = importIndex + delta;
		if (target < 0 || target >= list.length) return;
		const [item] = list.splice(importIndex, 1);
		list.splice(target, 0, item);
		updateRoute(routeIndex, { imports: list });
	}

	function setImportArg(routeIndex, importIndex, argIndex, value) {
		const route = routes[routeIndex];
		if (!route) return;
		const nextImports = (route.imports || []).map((entry, idx) => {
			if (idx !== importIndex) return entry;
			const nextArgs = [...(entry.args || [])];
			while (nextArgs.length <= argIndex) nextArgs.push('');
			nextArgs[argIndex] = value;
			return { ...entry, args: nextArgs };
		});
		updateRoute(routeIndex, { imports: nextImports });
	}

	function collisionFor(route, routeIndex) {
		if (!route.enabled || !route.domain?.trim()) return '';
		const key = domainCollisionKey(route.domain);
		if (!key) return '';

		const sibling = routes.find(
			(candidate, idx) => idx !== routeIndex && candidate.enabled && domainCollisionKey(candidate.domain) === key
		);
		if (sibling) return `Duplicate domain "${route.domain}" on this entry.`;

		const external = otherRoutes.find(
			(candidate) => candidate.enabled && domainCollisionKey(candidate.domain) === key
		);
		if (external) {
			const otherName = appNamesById[external.appId] || external.appId || 'another app';
			return `Duplicate domain "${route.domain}" (already used by ${otherName}).`;
		}
		return '';
	}
</script>

<div class="caddy-routes-section">
	<div class="caddy-section-head">
		<div>
			<div class="caddy-section-title">Caddy / Reverse Proxy</div>
			<div class="caddy-section-hint">
				Attach one or more Caddy site blocks using snippets parsed from your Base Caddyfile.
			</div>
		</div>
		<button
			type="button"
			class="caddy-add-btn"
			onclick={addRoute}
			{disabled}
		>+ Add Route</button>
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

	{#if routes.length === 0}
		<div class="caddy-empty">
			No Caddy routes configured for this entry. Click <strong>+ Add Route</strong> to expose it via Caddy.
		</div>
	{:else}
		<div class="caddy-route-list">
			{#each routes as route, routeIndex (route.id || routeIndex)}
				{@const collision = collisionFor(route, routeIndex)}
				{@const proxySnippet = proxyProvidingSnippet(route, snippets)}
				{@const usesProxy = effectiveUseReverseProxy(route, snippets)}
				{@const blockPreview = renderRouteBlock(route, snippets)}
				<div class="caddy-route-card" class:is-disabled={!route.enabled}>
					<div class="caddy-route-head">
						<span class="caddy-route-title">
							Route {routeIndex + 1}{#if route.domain} · <span class="mono">{route.domain}</span>{/if}
						</span>
						<div class="caddy-route-actions">
							<label class="caddy-inline-check" title="Enable this route in the compiled Caddyfile">
								<input
									type="checkbox"
									checked={route.enabled}
									{disabled}
									onchange={(e) => updateRoute(routeIndex, { enabled: e.currentTarget.checked })}
								/>
								<span>Enabled</span>
							</label>
							<button
								type="button"
								class="caddy-remove-btn"
								onclick={() => removeRoute(routeIndex)}
								{disabled}
								title="Remove this route"
							>Remove</button>
						</div>
					</div>

					<!-- Domain / Subdomain -->
					<div class="caddy-field-block">
						<div class="caddy-field-head">
							<label class="caddy-field-label" for={`caddy-domain-${route.id || routeIndex}`}>Domain / Subdomain</label>
							{#if !route.domain && suggestedDomain}
								<button
									type="button"
									class="caddy-quickfill"
									onclick={() => updateRoute(routeIndex, { domain: suggestedDomain })}
									{disabled}
								>Use {suggestedDomain}</button>
							{/if}
						</div>
						<input
							id={`caddy-domain-${route.id || routeIndex}`}
							class="caddy-input mono"
							class:has-error={!!collision}
							type="text"
							placeholder="sonarr.ahmedpatel.dev"
							value={route.domain}
							{disabled}
							oninput={(e) => updateRoute(routeIndex, { domain: e.currentTarget.value })}
						/>
						{#if collision}
							<div class="caddy-field-error" role="alert">{collision}</div>
						{/if}
					</div>

					<!-- Dynamic Imports from Base Caddyfile -->
					<div class="caddy-field-block">
						<span class="caddy-field-label">Imports (from Base Caddyfile)</span>
						{#if route.imports?.length}
							<div class="caddy-imports-list">
								{#each route.imports as imp, importIndex (`${imp.snippet}-${importIndex}`)}
									{@const def = findSnippet(snippets, imp.snippet)}
									{@const argCount = def ? def.argCount : (imp.args?.length || 0)}
									<div class="caddy-import-item" class:is-missing={!def}>
										<div class="caddy-import-top">
											<span class="caddy-import-pill">
												<span class="mono">import {imp.snippet}</span>
												{#if !def}
													<span class="caddy-missing-badge">missing in Base</span>
												{:else if def.includesProxy}
													<span class="caddy-proxy-badge">proxy</span>
												{/if}
											</span>
											<div class="caddy-import-tools">
												<button
													type="button"
													class="caddy-mini-btn"
													disabled={disabled || importIndex === 0}
													onclick={() => moveImport(routeIndex, importIndex, -1)}
													title="Move import up"
													aria-label="Move import {imp.snippet} up"
												>&uarr;</button>
												<button
													type="button"
													class="caddy-mini-btn"
													disabled={disabled || importIndex === route.imports.length - 1}
													onclick={() => moveImport(routeIndex, importIndex, 1)}
													title="Move import down"
													aria-label="Move import {imp.snippet} down"
												>&darr;</button>
												<button
													type="button"
													class="caddy-mini-btn danger"
													{disabled}
													onclick={() => removeImport(routeIndex, importIndex)}
													title="Remove import"
													aria-label="Remove import {imp.snippet}"
												>&times;</button>
											</div>
										</div>
										{#if argCount > 0}
											<div class="caddy-import-args">
												{#each Array.from({ length: argCount }, (_, a) => a) as argIdx (argIdx)}
													{@const argVal = imp.args?.[argIdx] ?? ''}
													<div class="caddy-arg-field">
														<div class="caddy-field-head">
															<label
																class="caddy-arg-label"
																for={`caddy-arg-${route.id || routeIndex}-${importIndex}-${argIdx}`}
															>Arg {argIdx}</label>
															{#if argIdx === 0 && !argVal.trim() && (route.upstream || suggestedUpstream)}
																<button
																	type="button"
																	class="caddy-quickfill"
																	onclick={() => setImportArg(routeIndex, importIndex, 0, route.upstream || suggestedUpstream)}
																	{disabled}
																>Use {route.upstream || suggestedUpstream}</button>
															{/if}
														</div>
														<input
															id={`caddy-arg-${route.id || routeIndex}-${importIndex}-${argIdx}`}
															class="caddy-input mono"
															type="text"
															placeholder={argIdx === 0 ? (suggestedUpstream || '10.0.0.25:8989') : `Argument ${argIdx}`}
															value={argVal}
															{disabled}
															oninput={(e) => setImportArg(routeIndex, importIndex, argIdx, e.currentTarget.value)}
														/>
													</div>
												{/each}
											</div>
										{/if}
									</div>
								{/each}
							</div>
						{/if}

						{#if snippets.length}
							<div class="caddy-add-import-row">
								<select
									class="caddy-input mono"
									aria-label="Choose snippet to import"
									value={selectedSnippetByRoute[route.id] || snippets[0]?.name || ''}
									{disabled}
									onchange={(e) => {
										selectedSnippetByRoute = {
											...selectedSnippetByRoute,
											[route.id]: e.currentTarget.value
										};
									}}
								>
									{#each snippets as snippet (snippet.name)}
										<option value={snippet.name}>
											{formatSnippetSignature(snippet)}{snippet.includesProxy ? ' [proxy]' : ''}
										</option>
									{/each}
								</select>
								<button
									type="button"
									class="caddy-add-btn"
									onclick={() => addImport(routeIndex)}
									{disabled}
								>+ Add Import</button>
							</div>
						{:else}
							<div class="caddy-hint">
								No snippets found in Base Caddyfile yet. Define <span class="mono">(snippet_name) &#123; … &#125;</span> in Configure → Caddy to import them here.
							</div>
						{/if}
					</div>

					<!-- Upstream reverse_proxy (Smart Toggle) -->
					<div class="caddy-field-block">
						{#if proxySnippet && !usesProxy}
							<div class="caddy-proxy-auto-note">
								<span>
									Standalone <span class="mono">reverse_proxy</span> hidden — handled by snippet <span class="mono">{proxySnippet}</span>.
								</span>
								<label class="caddy-inline-check">
									<input
										type="checkbox"
										checked={false}
										{disabled}
										onchange={(e) => updateRoute(routeIndex, { useReverseProxy: e.currentTarget.checked ? true : null })}
									/>
									<span>Override</span>
								</label>
							</div>
						{:else}
							<div class="caddy-field-head">
								<label class="caddy-field-label" for={`caddy-upstream-${route.id || routeIndex}`}>
									Upstream <span class="mono">reverse_proxy</span> Target
								</label>
								<div class="caddy-head-actions">
									{#if !route.upstream && suggestedUpstream}
										<button
											type="button"
											class="caddy-quickfill"
											onclick={() => updateRoute(routeIndex, { upstream: suggestedUpstream })}
											{disabled}
										>Use {suggestedUpstream}</button>
									{/if}
									{#if proxySnippet}
										<button
											type="button"
											class="caddy-quickfill"
											onclick={() => updateRoute(routeIndex, { useReverseProxy: null })}
											{disabled}
											title="Let the imported snippet handle reverse_proxy"
										>Use snippet proxy</button>
									{/if}
								</div>
							</div>
							<input
								id={`caddy-upstream-${route.id || routeIndex}`}
								class="caddy-input mono"
								type="text"
								placeholder="10.0.0.25:8989 or https://10.0.0.10:8006"
								value={route.upstream}
								{disabled}
								oninput={(e) => updateRoute(routeIndex, { upstream: e.currentTarget.value })}
							/>
							<label class="caddy-inline-check mt-1">
								<input
									type="checkbox"
									checked={route.tlsInsecure}
									{disabled}
									onchange={(e) => updateRoute(routeIndex, { tlsInsecure: e.currentTarget.checked })}
								/>
								<span>Skip TLS verification (<span class="mono">tls_insecure_skip_verify</span>)</span>
							</label>
						{/if}
					</div>

					<!-- Extra Directives (Raw Escape Hatch) -->
					<div class="caddy-field-block">
						<label class="caddy-field-label" for={`caddy-extra-${route.id || routeIndex}`}>
							Extra Directives <span class="caddy-optional">(optional)</span>
						</label>
						<textarea
							id={`caddy-extra-${route.id || routeIndex}`}
							class="caddy-input mono caddy-extra-textarea"
							rows="2"
							spellcheck="false"
							placeholder="e.g. flush_interval -1 or encode gzip"
							value={route.extraDirectives}
							{disabled}
							oninput={(e) => updateRoute(routeIndex, { extraDirectives: e.currentTarget.value })}
						></textarea>
					</div>

					<!-- Live Site-Block Preview -->
					<div class="caddy-preview-wrap">
						<div class="caddy-preview-head">
							<span>Live site-block preview</span>
							{#if !route.enabled}<span class="caddy-disabled-tag">Disabled</span>{/if}
						</div>
						<pre class="caddy-preview-code">{blockPreview || '# Enter a domain above to preview this site block'}</pre>
					</div>
				</div>
			{/each}
		</div>
	{/if}
</div>

<style>
	.caddy-routes-section {
		display: flex;
		flex-direction: column;
		gap: 0.7rem;
	}
	.caddy-section-head {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 0.75rem;
	}
	.caddy-section-title {
		font-size: 0.65rem;
		font-weight: 700;
		text-transform: uppercase;
		letter-spacing: 0.14em;
		color: var(--text-dim);
	}
	.caddy-section-hint,
	.caddy-hint {
		font-size: 0.66rem;
		color: var(--text-dim);
		line-height: 1.4;
		margin-top: 0.15rem;
	}
	.caddy-add-btn {
		flex: 0 0 auto;
		padding: 0.32rem 0.6rem;
		border: 1px solid var(--card-border, var(--glass-border));
		border-radius: 0.5rem;
		background: var(--input-bg);
		color: var(--text);
		font-size: 0.68rem;
		font-weight: 500;
		cursor: pointer;
		white-space: nowrap;
		transition: background 140ms ease, border-color 140ms ease;
	}
	.caddy-add-btn:hover:not(:disabled) {
		background: var(--card-bg-strong, var(--input-bg));
		border-color: var(--pill-border, var(--glass-border));
	}
	.caddy-add-btn:disabled {
		opacity: 0.45;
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
	.caddy-empty {
		padding: 0.75rem;
		border: 1px dashed var(--card-border, var(--glass-border));
		border-radius: 0.65rem;
		color: var(--text-dim);
		font-size: 0.68rem;
		text-align: center;
	}
	.caddy-route-list {
		display: flex;
		flex-direction: column;
		gap: 0.75rem;
	}
	.caddy-route-card {
		display: flex;
		flex-direction: column;
		gap: 0.65rem;
		padding: 0.75rem;
		border: 1px solid var(--card-border, var(--glass-border));
		border-radius: 0.7rem;
		background: color-mix(in srgb, var(--input-bg) 50%, transparent);
	}
	.caddy-route-card.is-disabled {
		opacity: 0.72;
	}
	.caddy-route-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
		flex-wrap: wrap;
	}
	.caddy-route-title {
		font-size: 0.72rem;
		font-weight: 600;
		color: var(--text);
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.caddy-route-actions {
		display: flex;
		align-items: center;
		gap: 0.45rem;
	}
	.caddy-inline-check {
		display: inline-flex;
		align-items: center;
		gap: 0.3rem;
		font-size: 0.66rem;
		color: var(--text-dim);
		cursor: pointer;
	}
	.caddy-inline-check input {
		accent-color: var(--accent);
	}
	.caddy-remove-btn {
		padding: 0.18rem 0.45rem;
		border: 1px solid rgba(239, 68, 68, 0.28);
		border-radius: 0.4rem;
		background: transparent;
		color: #f87171;
		font-size: 0.64rem;
		cursor: pointer;
	}
	.caddy-remove-btn:hover:not(:disabled) {
		border-color: rgba(239, 68, 68, 0.5);
	}
	.caddy-field-block {
		display: flex;
		flex-direction: column;
		gap: 0.3rem;
	}
	.caddy-field-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.4rem;
		flex-wrap: wrap;
	}
	.caddy-head-actions {
		display: flex;
		align-items: center;
		gap: 0.4rem;
	}
	.caddy-field-label,
	.caddy-arg-label {
		font-size: 0.66rem;
		font-weight: 500;
		color: var(--text-dim);
	}
	.caddy-optional {
		font-weight: 400;
		opacity: 0.8;
	}
	.caddy-quickfill {
		padding: 0;
		border: 0;
		background: transparent;
		color: var(--accent);
		font-family: var(--font-mono, ui-monospace, monospace);
		font-size: 0.62rem;
		cursor: pointer;
	}
	.caddy-quickfill:hover {
		text-decoration: underline;
	}
	.caddy-input {
		width: 100%;
		padding: 0.42rem 0.58rem;
		border: 1px solid var(--input-border, var(--card-border));
		border-radius: 0.5rem;
		background: var(--input-bg);
		color: var(--text);
		font-size: 0.72rem;
		outline: none;
	}
	.caddy-input:focus {
		border-color: var(--accent);
	}
	.caddy-input.has-error {
		border-color: rgba(239, 68, 68, 0.65);
	}
	.caddy-field-error {
		font-size: 0.65rem;
		color: #f87171;
	}
	.caddy-imports-list {
		display: flex;
		flex-direction: column;
		gap: 0.4rem;
	}
	.caddy-import-item {
		display: flex;
		flex-direction: column;
		gap: 0.4rem;
		padding: 0.42rem 0.55rem;
		border: 1px solid var(--card-border, var(--glass-border));
		border-radius: 0.55rem;
		background: color-mix(in srgb, var(--input-bg) 72%, transparent);
	}
	.caddy-import-item.is-missing {
		border-color: rgba(245, 158, 11, 0.45);
	}
	.caddy-import-top {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.4rem;
	}
	.caddy-import-pill {
		display: inline-flex;
		align-items: center;
		gap: 0.35rem;
		font-size: 0.68rem;
		color: var(--text);
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.caddy-proxy-badge {
		padding: 0.06rem 0.32rem;
		border-radius: 9999px;
		background: color-mix(in srgb, var(--accent) 18%, transparent);
		color: var(--accent);
		font-family: var(--font-mono, ui-monospace, monospace);
		font-size: 0.54rem;
		text-transform: uppercase;
		letter-spacing: 0.05em;
	}
	.caddy-missing-badge {
		padding: 0.06rem 0.32rem;
		border-radius: 9999px;
		background: rgba(245, 158, 11, 0.16);
		color: #fcd34d;
		font-size: 0.56rem;
	}
	.caddy-import-tools {
		display: flex;
		align-items: center;
		gap: 0.2rem;
		flex: 0 0 auto;
	}
	.caddy-mini-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 1.35rem;
		height: 1.35rem;
		padding: 0;
		border: 1px solid var(--card-border, var(--glass-border));
		border-radius: 0.35rem;
		background: transparent;
		color: var(--text-dim);
		font-size: 0.66rem;
		cursor: pointer;
	}
	.caddy-mini-btn:hover:not(:disabled) {
		color: var(--text);
		background: var(--input-bg);
	}
	.caddy-mini-btn.danger:hover:not(:disabled) {
		color: #f87171;
		border-color: rgba(239, 68, 68, 0.45);
	}
	.caddy-mini-btn:disabled {
		opacity: 0.35;
		cursor: default;
	}
	.caddy-import-args {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(10rem, 1fr));
		gap: 0.4rem;
	}
	.caddy-arg-field {
		display: flex;
		flex-direction: column;
		gap: 0.2rem;
	}
	.caddy-add-import-row {
		display: flex;
		align-items: center;
		gap: 0.4rem;
	}
	.caddy-add-import-row select {
		flex: 1 1 auto;
		min-width: 0;
	}
	.caddy-proxy-auto-note {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
		flex-wrap: wrap;
		padding: 0.45rem 0.6rem;
		border: 1px solid color-mix(in srgb, var(--accent) 28%, var(--card-border, var(--glass-border)));
		border-radius: 0.55rem;
		background: color-mix(in srgb, var(--accent) 7%, transparent);
		font-size: 0.66rem;
		color: var(--text-muted);
	}
	.caddy-extra-textarea {
		resize: vertical;
		line-height: 1.45;
		tab-size: 4;
	}
	.caddy-preview-wrap {
		border: 1px solid var(--card-border, var(--glass-border));
		border-radius: 0.55rem;
		background: color-mix(in srgb, var(--input-bg) 82%, transparent);
		overflow: hidden;
	}
	.caddy-preview-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 0.28rem 0.55rem;
		border-bottom: 1px solid var(--card-border, var(--glass-border));
		font-size: 0.6rem;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.08em;
		color: var(--text-dim);
	}
	.caddy-disabled-tag {
		padding: 0.05rem 0.35rem;
		border-radius: 9999px;
		background: var(--input-bg);
		color: var(--text-dim);
	}
	.caddy-preview-code {
		margin: 0;
		padding: 0.5rem 0.6rem;
		color: var(--text);
		font-family: var(--font-mono, ui-monospace, monospace);
		font-size: 0.67rem;
		line-height: 1.48;
		tab-size: 4;
		overflow-x: auto;
		white-space: pre;
	}
	.mono {
		font-family: var(--font-mono, ui-monospace, monospace);
	}
</style>
