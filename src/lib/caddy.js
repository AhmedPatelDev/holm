// Pure Caddyfile compiler and Admin API error/warning parser.
// A single Caddyfile on disk holds the user's Base section above
// MANAGED_ROUTES_SEPARATOR; everything from the marker downward is
// regenerated from scratch from enabled App/Service blocks in SQLite.

export const MANAGED_ROUTES_SEPARATOR =
	'# --- MANAGED APP ROUTES (DO NOT EDIT BELOW THIS LINE) ---';
const LEGACY_MANAGED_ROUTES_SEPARATOR = '# --- MANAGED APP ROUTES ---';
export const DEFAULT_CADDY_ADMIN_URL = 'http://127.0.0.1:2019';
export const DEFAULT_CADDYFILE_PATH = '/etc/caddy/Caddyfile';

function isManagedSeparatorLine(line) {
	const trimmed = line.trim();
	return trimmed === MANAGED_ROUTES_SEPARATOR || trimmed === LEGACY_MANAGED_ROUTES_SEPARATOR;
}

/**
 * Extract the Base section of a Caddyfile — everything above the managed
 * routes marker comment (tolerating the older marker format as well).
 */
export function stripManagedRoutesSection(raw) {
	if (typeof raw !== 'string') return '';
	const lines = raw.replace(/\r\n/g, '\n').split('\n');
	const index = lines.findIndex(isManagedSeparatorLine);
	if (index === -1) return raw.replace(/\r\n/g, '\n');
	return lines.slice(0, index).join('\n').trimEnd();
}

/** Normalize one app/service Caddy route record (`caddy_enabled`, `caddy_config`). */
export function normalizeAppCaddyRoute(route, appId = '') {
	const resolvedAppId =
		typeof route?.appId === 'string' && route.appId.trim()
			? route.appId.trim()
			: String(appId || '').trim();
	const rawEnabled =
		route?.caddy_enabled !== undefined ? route.caddy_enabled : route?.enabled;
	const rawConfig =
		typeof route?.caddy_config === 'string'
			? route.caddy_config
			: typeof route?.rawConfig === 'string'
				? route.rawConfig
				: '';
	return {
		appId: resolvedAppId,
		caddy_enabled: rawEnabled === true || rawEnabled === 1,
		caddy_config: rawConfig.replace(/\r\n/g, '\n')
	};
}

/**
 * Compile the final Caddyfile strictly from scratch:
 *   1. The Base section (everything above the managed marker)
 *   2. Only enabled, non-empty `caddy_config` blocks of currently existing
 *      Apps and Services, ordered deterministically by `appOrder` then `appId`.
 *
 * When zero enabled routes exist, emits only the Base section with no marker
 * and no stale managed blocks.
 */
export function compileCaddyfile(baseCaddyfile = '', routes = [], { appOrder = null } = {}) {
	const cleanBase = stripManagedRoutesSection(baseCaddyfile).trimEnd();
	const orderIndex = Array.isArray(appOrder)
		? new Map(appOrder.map((id, idx) => [String(id), idx]))
		: null;

	const activeRoutes = (Array.isArray(routes) ? routes : [])
		.map((route) => normalizeAppCaddyRoute(route))
		.filter((route) => route.caddy_enabled && route.caddy_config.trim().length > 0)
		.sort((a, b) => {
			if (orderIndex) {
				const ai = orderIndex.has(a.appId) ? orderIndex.get(a.appId) : Number.MAX_SAFE_INTEGER;
				const bi = orderIndex.has(b.appId) ? orderIndex.get(b.appId) : Number.MAX_SAFE_INTEGER;
				if (ai !== bi) return ai - bi;
			}
			return a.appId.localeCompare(b.appId);
		});

	const blocks = activeRoutes.map((route) => route.caddy_config.trim());

	const sections = [];
	if (cleanBase) sections.push(cleanBase);
	if (blocks.length) {
		sections.push(`${MANAGED_ROUTES_SEPARATOR}\n\n${blocks.join('\n\n')}`);
	}

	return sections.length ? `${sections.join('\n\n')}\n` : '';
}

/**
 * Parse error and warning messages returned by Caddy's Admin API (`POST /adapt`
 * or `POST /load`) into structured line-numbered items for the UI.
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
