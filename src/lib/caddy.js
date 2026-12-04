// Pure Caddyfile lexer, snippet introspector, site-block compiler and error parser.
// Shared between the browser (live previews, detected-snippet badges, duplicate
// domain checks) and the server (compilation, /adapt validation error parsing).
// No Node or Svelte imports so everything here runs cleanly in both environments
// and is directly unit-testable.

export const MANAGED_ROUTES_SEPARATOR = '# --- MANAGED APP ROUTES ---';
export const DEFAULT_CADDY_ADMIN_URL = 'http://127.0.0.1:2019';
export const DEFAULT_CADDYFILE_PATH = '/etc/caddy/Caddyfile';

const SNIPPET_HEADER_RE = /^\(([^()\s{}]+)\)$/;
const POSITIONAL_ARG_RE = /\{args(?:\[(\d+)(?::\d*)?\]|\.(\d+))\}/g;
const VARIADIC_ARG_RE = /\{args(?:\[\*\]|\[\d+:\])\}/;

/**
 * Tokenize a Caddyfile following Caddy's lexer boundaries (quotes, backticks,
 * heredocs, comments, newlines, braces). Adapted from caddy-ui's block scanner.
 */
export function scanCaddyfile(source) {
	const text = typeof source === 'string' ? source : '';
	const tokens = [];
	let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
	let line = 1;

	while (i < text.length) {
		const start = i;
		const startLine = line;

		if (text[i] === '\n') {
			tokens.push({ value: '\n', kind: 'newline', start, end: ++i, line: startLine });
			line += 1;
			continue;
		}
		if (text[i] === '\r') {
			i += 1;
			continue;
		}
		if (/\s/.test(text[i])) {
			i += 1;
			continue;
		}
		if (text[i] === '#') {
			while (i < text.length && text[i] !== '\n') i += 1;
			continue;
		}

		let value = '';
		let quoted = false;

		if (text[i] === '"' || text[i] === '`') {
			quoted = true;
			const quote = text[i++];
			while (i < text.length && text[i] !== quote) {
				if (text[i] === '\n') line += 1;
				if (quote === '"' && text[i] === '\\' && i + 1 < text.length) {
					if (text[i + 1] === '"') {
						i += 1;
					} else {
						value += text[i++];
					}
				}
				value += text[i++];
			}
			if (i === text.length) throw new SyntaxError(`Unclosed Caddyfile string at line ${startLine}`);
			i += 1;
		} else {
			let escapedHeredoc = false;
			while (i < text.length) {
				if (text[i] === '\r' && text[i + 1] !== '\n') {
					i += 1;
					continue;
				}
				if (/\s/.test(text[i])) break;
				if (text[i] === '\\' && /^(?:\r?\n)/.test(text.slice(i + 1, i + 3))) {
					i += text[i + 1] === '\r' ? 3 : 2;
					line += 1;
					break;
				}
				if (text[i] === '\\' && text[i + 1] === '<') {
					escapedHeredoc = true;
					i += 1;
				}
				value += text[i++];
			}

			const newlineLength = text[i] === '\n' ? 1 : text.slice(i, i + 2) === '\r\n' ? 2 : 0;
			if (!escapedHeredoc && value.startsWith('<<') && newlineLength) {
				const marker = value.slice(2);
				if (!/^[A-Za-z0-9_-]+$/.test(marker)) {
					throw new SyntaxError(`Invalid Caddyfile heredoc marker at line ${startLine}`);
				}
				const bodyStart = i + newlineLength;
				const closing = text.indexOf(marker, bodyStart);
				if (closing === -1) {
					throw new SyntaxError(`Unclosed Caddyfile heredoc at line ${startLine}`);
				}
				const bodySlice = text.slice(bodyStart, closing);
				line += 1 + (bodySlice.match(/\n/g)?.length || 0);
				const lineStart = text.lastIndexOf('\n', closing - 1) + 1;
				const padding = text.slice(lineStart, closing);
				value = text
					.slice(bodyStart, lineStart)
					.split('\n')
					.map((row) => row.slice(padding.length))
					.join('\n')
					.replace(/\r/g, '')
					.replace(/\n$/, '');
				i = closing + marker.length;
				quoted = true;
			}
		}

		if (i === start) throw new SyntaxError(`Cannot scan Caddyfile token at line ${startLine}`);
		if (!value && !quoted) continue;
		const kind = !quoted && (value === '{' || value === '}') ? value : 'word';
		tokens.push({ value, kind, quoted, start, end: i, line: startLine });
	}

	return tokens;
}

function findClosingBrace(tokens, openIndex) {
	let depth = 0;
	for (let i = openIndex; i < tokens.length; i += 1) {
		if (tokens[i].kind === '{') depth += 1;
		else if (tokens[i].kind === '}') depth -= 1;
		if (depth === 0) return i;
	}
	return -1;
}

/**
 * Inspect a snippet body's token slice for positional args ({args[0]}, {args.0}, …)
 * and whether it contains a `reverse_proxy` directive.
 */
function inspectSnippetBody(bodyTokens) {
	const indices = new Set();
	let variadic = false;
	let includesProxy = false;
	let atLineStart = true;

	for (const token of bodyTokens) {
		if (token.kind === 'newline') {
			atLineStart = true;
			continue;
		}
		if (token.kind === '{' || token.kind === '}') {
			atLineStart = false;
			continue;
		}

		// A `reverse_proxy` directive appears as an unquoted word at the start of a statement
		// (or directly after a block brace, though standard Caddyfiles put it on its own line).
		if (atLineStart && !token.quoted && token.value === 'reverse_proxy') {
			includesProxy = true;
		}
		atLineStart = false;

		if (token.value.includes('{args')) {
			POSITIONAL_ARG_RE.lastIndex = 0;
			let match;
			while ((match = POSITIONAL_ARG_RE.exec(token.value)) !== null) {
				const rawIndex = match[1] ?? match[2];
				const parsed = Number.parseInt(rawIndex, 10);
				if (Number.isInteger(parsed) && parsed >= 0) indices.add(parsed);
			}
			if (VARIADIC_ARG_RE.test(token.value)) {
				variadic = true;
			}
		}
	}

	const argIndices = [...indices].sort((a, b) => a - b);
	const argCount = argIndices.length ? argIndices[argIndices.length - 1] + 1 : 0;

	return { argCount, argIndices, includesProxy, variadic };
}

/**
 * Parse all top-level `(snippet_name) { ... }` blocks from a Base Caddyfile.
 * Tolerates incomplete edits while typing (unclosed blocks/strings are skipped
 * gracefully instead of throwing).
 *
 * Returns:
 *   Array<{ name: string, argCount: number, argIndices: number[], includesProxy: boolean, variadic: boolean, line: number }>
 */
export function parseSnippets(baseCaddyfile) {
	if (typeof baseCaddyfile !== 'string' || !baseCaddyfile.trim()) return [];
	let tokens;
	try {
		tokens = scanCaddyfile(baseCaddyfile);
	} catch {
		return parseSnippetsFallback(baseCaddyfile);
	}

	const byName = new Map();
	let i = 0;

	while (i < tokens.length) {
		if (tokens[i].kind === 'newline') {
			i += 1;
			continue;
		}

		const header = [];
		while (i < tokens.length && tokens[i].kind === 'word') {
			header.push(tokens[i]);
			i += 1;
		}

		if (tokens[i]?.kind === '{') {
			const openIndex = i;
			const closeIndex = findClosingBrace(tokens, openIndex);
			if (closeIndex === -1) break;

			if (header.length === 1 && !header[0].quoted) {
				const match = header[0].value.match(SNIPPET_HEADER_RE);
				if (match) {
					const name = match[1];
					const bodyTokens = tokens.slice(openIndex + 1, closeIndex);
					const info = inspectSnippetBody(bodyTokens);
					byName.set(name, {
						name,
						argCount: info.argCount,
						argIndices: info.argIndices,
						includesProxy: info.includesProxy,
						variadic: info.variadic,
						line: header[0].line
					});
				}
			}
			i = closeIndex + 1;
		} else {
			// Skip stray closing brace or single-line top-level directive.
			i += 1;
		}
	}

	return [...byName.values()];
}

/**
 * Line-based fallback when the user is mid-edit (e.g., an unclosed quote elsewhere
 * in the file) so previously valid snippets stay visible while typing.
 */
function parseSnippetsFallback(source) {
	const lines = source.split('\n');
	const byName = new Map();

	for (let idx = 0; idx < lines.length; idx += 1) {
		const trimmed = lines[idx].trim();
		const match = trimmed.match(/^\(([^()\s{}]+)\)\s*\{$/);
		if (!match) continue;
		const name = match[1];
		let depth = 1;
		const bodyLines = [];
		let endIdx = idx + 1;
		while (endIdx < lines.length && depth > 0) {
			const line = lines[endIdx];
			const code = line.replace(/#.*$/, '');
			for (const ch of code) {
				if (ch === '{') depth += 1;
				else if (ch === '}') depth -= 1;
			}
			if (depth > 0) bodyLines.push(code);
			endIdx += 1;
		}
		if (depth !== 0) continue;

		const body = bodyLines.join('\n');
		const indices = new Set();
		POSITIONAL_ARG_RE.lastIndex = 0;
		let argMatch;
		while ((argMatch = POSITIONAL_ARG_RE.exec(body)) !== null) {
			const parsed = Number.parseInt(argMatch[1] ?? argMatch[2], 10);
			if (Number.isInteger(parsed) && parsed >= 0) indices.add(parsed);
		}
		const argIndices = [...indices].sort((a, b) => a - b);
		const argCount = argIndices.length ? argIndices[argIndices.length - 1] + 1 : 0;
		const includesProxy = /^\s*reverse_proxy(?:\s|$)/m.test(body);
		const variadic = VARIADIC_ARG_RE.test(body);
		byName.set(name, { name, argCount, argIndices, includesProxy, variadic, line: idx + 1 });
		idx = endIdx - 1;
	}

	return [...byName.values()];
}

/** Format a human-readable snippet signature, e.g. `protected_proxy (1 arg)`. */
export function formatSnippetSignature(snippet) {
	const count = Number(snippet?.argCount) || 0;
	const suffix = snippet?.variadic ? '+ args' : count === 1 ? ' arg' : ' args';
	return `${snippet?.name || ''} (${count}${suffix})`;
}

/** Remove `# --- MANAGED APP ROUTES ---` and everything after it from a Caddyfile. */
export function stripManagedRoutesSection(raw) {
	if (typeof raw !== 'string') return '';
	const lines = raw.replace(/\r\n/g, '\n').split('\n');
	const index = lines.findIndex((line) => line.trim() === MANAGED_ROUTES_SEPARATOR);
	if (index === -1) return raw.replace(/\r\n/g, '\n');
	return lines.slice(0, index).join('\n').trimEnd();
}

/** Normalize a domain/site-address string for display and saving. */
export function normalizeDomain(value) {
	if (typeof value !== 'string') return '';
	return value.trim().replace(/\/+$/, '');
}

/**
 * Canonical key for duplicate-domain collision detection.
 * `https://app.example.com` and `app.example.com` collide in Caddy because HTTPS
 * is the default scheme; `http://app.example.com` is distinct from `app.example.com`
 * only in scheme, while ports remain part of the key.
 */
export function domainCollisionKey(value) {
	const cleaned = normalizeDomain(value).toLowerCase();
	if (!cleaned) return '';
	if (cleaned.startsWith('https://')) return cleaned.slice('https://'.length);
	return cleaned;
}

const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;

/** Suggest a domain/subdomain from an app's URL when it uses a real hostname. */
export function suggestDomainFromUrl(url) {
	if (typeof url !== 'string' || !url.trim()) return '';
	try {
		const parsed = new URL(url.trim());
		const host = parsed.hostname.toLowerCase();
		if (!host || host === 'localhost' || IPV4_RE.test(host) || host.includes(':')) return '';
		if (!host.includes('.')) return '';
		return parsed.port ? `${host}:${parsed.port}` : host;
	} catch {
		return '';
	}
}

/**
 * Suggest an upstream target (e.g. `10.0.0.25:8989` or `https://10.0.0.10:8006`)
 * from an app's `health_check` (preferred for homelab internal IPs) or `url`.
 */
export function suggestUpstreamFromApp(app) {
	const hc = typeof app?.health_check === 'string' ? app.health_check.trim() : '';
	if (hc && !/^docker:\/\//i.test(hc)) {
		if (/^https?:\/\//i.test(hc)) {
			try {
				const parsed = new URL(hc);
				return parsed.protocol === 'https:' ? `${parsed.protocol}//${parsed.host}` : parsed.host;
			} catch {
				/* fall through */
			}
		} else {
			return hc;
		}
	}

	const rawUrl = typeof app?.url === 'string' ? app.url.trim() : '';
	if (!rawUrl) return '';
	try {
		const parsed = new URL(rawUrl);
		const host = parsed.hostname.toLowerCase();
		if (IPV4_RE.test(host) || host === 'localhost' || parsed.port) {
			return parsed.protocol === 'https:' ? `${parsed.protocol}//${parsed.host}` : parsed.host;
		}
	} catch {
		/* ignore */
	}
	return '';
}

/** Normalize one route object into a consistent shape. */
export function normalizeRoute(route, appId = '') {
	const imports = Array.isArray(route?.imports)
		? route.imports
				.filter((entry) => entry && typeof entry.snippet === 'string' && entry.snippet.trim())
				.map((entry) => ({
					snippet: entry.snippet.trim(),
					args: Array.isArray(entry.args) ? entry.args.map((arg) => String(arg ?? '')) : []
				}))
		: [];

	let useReverseProxy = null;
	if (route?.useReverseProxy === true || route?.useReverseProxy === 1) useReverseProxy = true;
	else if (route?.useReverseProxy === false || route?.useReverseProxy === 0) useReverseProxy = false;

	return {
		id: typeof route?.id === 'string' && route.id.trim() ? route.id.trim() : '',
		appId: typeof route?.appId === 'string' && route.appId.trim() ? route.appId.trim() : String(appId || ''),
		enabled: route?.enabled !== false && route?.enabled !== 0,
		domain: normalizeDomain(route?.domain || ''),
		imports,
		useReverseProxy,
		upstream: typeof route?.upstream === 'string' ? route.upstream.trim() : '',
		tlsInsecure: route?.tlsInsecure === true || route?.tlsInsecure === 1,
		extraDirectives: typeof route?.extraDirectives === 'string' ? route.extraDirectives.replace(/\r\n/g, '\n') : ''
	};
}

/** Find the snippet definition matching `name`, or null. */
export function findSnippet(snippets, name) {
	if (!name || !Array.isArray(snippets)) return null;
	return snippets.find((entry) => entry.name === name) || null;
}

/** True when any import attached to `route` already includes a `reverse_proxy` directive. */
export function routeSnippetIncludesProxy(route, snippets = []) {
	const list = Array.isArray(route?.imports) ? route.imports : [];
	return list.some((entry) => findSnippet(snippets, entry.snippet)?.includesProxy === true);
}

/** The snippet name providing `reverse_proxy`, if any. */
export function proxyProvidingSnippet(route, snippets = []) {
	const list = Array.isArray(route?.imports) ? route.imports : [];
	const match = list.find((entry) => findSnippet(snippets, entry.snippet)?.includesProxy === true);
	return match?.snippet || null;
}

/**
 * Whether a route emits a standalone `reverse_proxy` directive.
 * Explicit boolean override wins; otherwise automatically off when an attached
 * snippet already includes `reverse_proxy`.
 */
export function effectiveUseReverseProxy(route, snippets = []) {
	if (typeof route?.useReverseProxy === 'boolean') return route.useReverseProxy;
	return !routeSnippetIncludesProxy(route, snippets);
}

function formatCaddyToken(value) {
	const text = String(value ?? '').trim();
	if (!text) return '';
	if (/[\s"#{}]/.test(text)) {
		return `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
	}
	return text;
}

/** Render a single route as a formatted Caddyfile site block. */
export function renderRouteBlock(route, snippets = []) {
	const normalized = normalizeRoute(route);
	if (!normalized.domain) return '';

	const bodyLines = [];

	for (const entry of normalized.imports) {
		const def = findSnippet(snippets, entry.snippet);
		const count = def ? def.argCount : entry.args.length;
		const args = [];
		for (let i = 0; i < Math.max(count, entry.args.length); i += 1) {
			const value = String(entry.args[i] ?? '').trim();
			if (i < count || value) {
				if (value) args.push(formatCaddyToken(value));
			}
		}
		const line = args.length ? `import ${entry.snippet} ${args.join(' ')}` : `import ${entry.snippet}`;
		bodyLines.push(`\t${line}`);
	}

	if (effectiveUseReverseProxy(normalized, snippets) && normalized.upstream) {
		const target = formatCaddyToken(normalized.upstream);
		if (normalized.tlsInsecure) {
			bodyLines.push(`\treverse_proxy ${target} {`);
			bodyLines.push('\t\ttransport http {');
			bodyLines.push('\t\t\ttls_insecure_skip_verify');
			bodyLines.push('\t\t}');
			bodyLines.push('\t}');
		} else {
			bodyLines.push(`\treverse_proxy ${target}`);
		}
	}

	const extra = normalized.extraDirectives.trim();
	if (extra) {
		for (const rawLine of extra.split('\n')) {
			bodyLines.push(rawLine.trim() ? `\t${rawLine}` : '');
		}
	}

	if (!bodyLines.length) {
		return `${normalized.domain} {\n}`;
	}
	return `${normalized.domain} {\n${bodyLines.join('\n')}\n}`;
}

/**
 * Compile the Base Caddyfile + separator + all enabled App/Service site blocks.
 */
export function compileCaddyfile(baseCaddyfile = '', routes = [], snippets = null) {
	const cleanBase = stripManagedRoutesSection(baseCaddyfile).trimEnd();
	const resolvedSnippets = Array.isArray(snippets) ? snippets : parseSnippets(cleanBase);
	const renderedBlocks = [];

	for (const route of Array.isArray(routes) ? routes : []) {
		const normalized = normalizeRoute(route);
		if (!normalized.enabled || !normalized.domain) continue;
		const block = renderRouteBlock(normalized, resolvedSnippets);
		if (block) renderedBlocks.push(block);
	}

	const sections = [];
	if (cleanBase) sections.push(cleanBase);
	if (renderedBlocks.length) {
		sections.push(`${MANAGED_ROUTES_SEPARATOR}\n\n${renderedBlocks.join('\n\n')}`);
	}

	return sections.length ? `${sections.join('\n\n')}\n` : '';
}

/**
 * Validate a set of routes (usually all routes across all apps, or one app's
 * routes merged with sibling apps) for missing domains, duplicate domain
 * collisions, missing required snippet arguments, and malformed values.
 *
 * Returns an array of `{ routeId, appId, field, message }`.
 */
export function validateRoutes(routes = [], snippets = [], { appNamesById = {} } = {}) {
	const errors = [];
	const seenDomains = new Map();

	for (const rawRoute of Array.isArray(routes) ? routes : []) {
		const route = normalizeRoute(rawRoute);
		const label = appNamesById[route.appId] || route.appId || 'route';

		if (!route.domain) {
			if (route.enabled) {
				errors.push({
					routeId: route.id,
					appId: route.appId,
					field: 'domain',
					message: `${label}: domain is required when the route is enabled.`
				});
			}
			continue;
		}

		if (/[\s{}]/.test(route.domain)) {
			errors.push({
				routeId: route.id,
				appId: route.appId,
				field: 'domain',
				message: `${label}: domain "${route.domain}" cannot contain spaces or braces.`
			});
		}

		if (route.enabled) {
			const key = domainCollisionKey(route.domain);
			if (key) {
				const existing = seenDomains.get(key);
				if (existing) {
					const otherLabel = appNamesById[existing.appId] || existing.appId || 'another route';
					errors.push({
						routeId: route.id,
						appId: route.appId,
						field: 'domain',
						message: `Duplicate domain "${route.domain}" (already used by ${otherLabel}).`
					});
				} else {
					seenDomains.set(key, route);
				}
			}

			for (const entry of route.imports) {
				const def = findSnippet(snippets, entry.snippet);
				if (!def) {
					errors.push({
						routeId: route.id,
						appId: route.appId,
						field: 'imports',
						message: `${route.domain}: imported snippet "${entry.snippet}" is not defined in the Base Caddyfile.`
					});
					continue;
				}
				for (let idx = 0; idx < def.argCount; idx += 1) {
					const val = String(entry.args?.[idx] ?? '').trim();
					if (!val) {
						errors.push({
							routeId: route.id,
							appId: route.appId,
							field: 'imports',
							message: `${route.domain}: snippet "${entry.snippet}" requires Arg ${idx}.`
						});
					}
				}
			}

			const usesProxy = effectiveUseReverseProxy(route, snippets);
			if (route.upstream && /[\r\n{}]/.test(route.upstream)) {
				errors.push({
					routeId: route.id,
					appId: route.appId,
					field: 'upstream',
					message: `${route.domain}: upstream target cannot contain newlines or braces.`
				});
			}
			if (usesProxy && !route.upstream && !route.extraDirectives.trim() && route.imports.length === 0) {
				errors.push({
					routeId: route.id,
					appId: route.appId,
					field: 'upstream',
					message: `${route.domain}: specify an upstream reverse_proxy target, an import, or extra directives.`
				});
			}
		}
	}

	return errors;
}

/**
 * Parse error/warning messages returned by Caddy's Admin API (`POST /adapt` or
 * `POST /load`) into structured line-numbered items for the UI.
 */
export function parseCaddyErrors(rawResponse) {
	let text = typeof rawResponse === 'string' ? rawResponse.trim() : '';
	const warnings = [];
	const errors = [];

	if (!text) return { errors, warnings };

	try {
		const parsed = JSON.parse(text);
		if (Array.isArray(parsed?.warnings)) {
			for (const warn of parsed.warnings) {
				const line = Number.isInteger(warn?.line) && warn.line > 0 ? warn.line : undefined;
				const msg = warn?.message || warn?.directive || JSON.stringify(warn);
				warnings.push({ message: String(msg), ...(line ? { line } : {}) });
			}
		}
		if (typeof parsed?.error === 'string') {
			text = parsed.error.trim();
		} else if (parsed?.result !== undefined) {
			return { errors, warnings };
		}
	} catch {
		// Plain text error output
	}

	const extractLine = (lineText) => {
		const caddyMatch = lineText.match(/Caddyfile:(\d+)/i);
		if (caddyMatch) return Number.parseInt(caddyMatch[1], 10);
		const genericMatch = lineText.match(/\bline\s+(\d+)\b/i);
		if (genericMatch) return Number.parseInt(genericMatch[1], 10);
		return undefined;
	};

	const lines = text.split('\n').map((row) => row.trim()).filter(Boolean);
	for (const row of lines) {
		const line = extractLine(row);
		if (/\bwarn(?:ing)?\b/i.test(row) && !/\berror\b/i.test(row)) {
			warnings.push({ message: row, ...(line ? { line } : {}) });
		} else {
			errors.push({ message: row, ...(line ? { line } : {}) });
		}
	}

	return { errors, warnings };
}
