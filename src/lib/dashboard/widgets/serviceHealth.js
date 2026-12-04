// Pure health aggregation for the admin Dashboard's Service Health widget.
// Combines both portal health sources already tracked on the page:
//   - admin per-app `health_check` targets (/api/admin/health-checks: HTTP, TCP, ICMP, docker://)
//   - portal external / HTTP health monitors (/api/health: Uptime Kuma, Kener, Gatus, Cachet, HTTP)
//
// No Svelte, DOM or I/O imports so this stays directly unit-testable with Node.

const DEGRADED_PORTAL_STATES = new Set(['slow', 'maintenance']);
const OFFLINE_PORTAL_STATES = new Set(['down', 'failed']);

function formatCheckDetail(check, status) {
	if (typeof check?.detail === 'string' && check.detail.trim()) {
		return check.detail.trim();
	}
	if (status === 'pending') return 'Checking health…';
	if (status === 'online') {
		return Number.isFinite(check?.latency) ? `${Math.round(check.latency)} ms` : 'Online';
	}
	return 'Offline';
}

function classifyHealthCheck(app, healthChecks) {
	const check = healthChecks && app?.id ? healthChecks[app.id] : null;
	if (!app?.healthCheck && !check) return null;
	if (!check || check.state === 'pending') {
		return {
			status: 'pending',
			tone: 'pending',
			detail: formatCheckDetail(check, 'pending')
		};
	}
	if (check.state === 'online') {
		return {
			status: 'online',
			tone: 'online',
			detail: formatCheckDetail(check, 'online')
		};
	}
	return {
		status: 'offline',
		tone: 'offline',
		detail: formatCheckDetail(check, 'offline')
	};
}

function formatPortalDetail(entry) {
	if (typeof entry?.detail === 'string' && entry.detail.trim()) {
		const text = entry.detail.trim();
		return text[0].toUpperCase() + text.slice(1);
	}
	if (entry?.state === 'up') return 'Online';
	if (entry?.state === 'slow') return 'Slow';
	if (entry?.state === 'maintenance') return 'Maintenance';
	if (entry?.state === 'failed') return 'Status unknown';
	return 'Down';
}

function classifyPortalHealth(app, health) {
	const entry = health && app?.id ? health[app.id] : null;
	if (!entry || typeof entry.state !== 'string') return null;
	if (entry.state === 'up') {
		return { status: 'online', tone: 'online', detail: formatPortalDetail(entry) };
	}
	if (DEGRADED_PORTAL_STATES.has(entry.state)) {
		return { status: 'offline', tone: 'degraded', detail: formatPortalDetail(entry) };
	}
	if (OFFLINE_PORTAL_STATES.has(entry.state)) {
		return { status: 'offline', tone: 'offline', detail: formatPortalDetail(entry) };
	}
	return { status: 'offline', tone: 'offline', detail: formatPortalDetail(entry) };
}

/**
 * Resolve one app/service's effective health across both sources.
 * Worst state wins when an app has both a per-app health_check and an external monitor.
 * Returns null when the app has no monitoring configured or reported.
 */
export function resolveAppHealth(app, healthChecks = {}, health = {}) {
	const check = classifyHealthCheck(app, healthChecks);
	const portal = classifyPortalHealth(app, health);
	if (!check && !portal) return null;
	if (check && !portal) return check;
	if (portal && !check) return portal;

	if (check.status === 'offline') return check;
	if (portal.status === 'offline') return portal;
	if (check.status === 'pending') return check;
	return check;
}

/**
 * Aggregate live health counts and issue details across all configured Apps and Services.
 */
export function summarizeServiceHealth(apps = [], healthChecks = {}, health = {}) {
	let online = 0;
	let offline = 0;
	let pending = 0;
	let appsTotal = 0;
	let servicesTotal = 0;
	const offlineItems = [];
	const pendingItems = [];

	for (const app of Array.isArray(apps) ? apps : []) {
		if (!app?.id) continue;
		const resolved = resolveAppHealth(app, healthChecks, health);
		if (!resolved) continue;

		const kind = app.service ? 'service' : 'app';
		if (kind === 'service') servicesTotal += 1;
		else appsTotal += 1;

		if (resolved.status === 'online') {
			online += 1;
		} else if (resolved.status === 'pending') {
			pending += 1;
			pendingItems.push({
				id: app.id,
				name: app.name || app.id,
				kind,
				detail: resolved.detail
			});
		} else {
			offline += 1;
			offlineItems.push({
				id: app.id,
				name: app.name || app.id,
				kind,
				detail: resolved.detail,
				tone: resolved.tone,
				url: typeof app.url === 'string' ? app.url : ''
			});
		}
	}

	// Hard offline failures first, then degraded (slow/maintenance), then alphabetical.
	offlineItems.sort((a, b) => {
		if (a.tone !== b.tone) return a.tone === 'offline' ? -1 : 1;
		return a.name.localeCompare(b.name);
	});
	pendingItems.sort((a, b) => a.name.localeCompare(b.name));

	const total = online + offline + pending;
	const settled = online + offline;
	const uptimePercent = settled > 0 ? Math.round((online / settled) * 100) : null;

	return {
		total,
		online,
		offline,
		pending,
		appsTotal,
		servicesTotal,
		uptimePercent,
		offlineItems,
		pendingItems
	};
}
