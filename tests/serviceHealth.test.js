// Unit tests for the Dashboard Service Health summary aggregation helper.
// Run: npm test

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
	resolveAppHealth,
	summarizeServiceHealth
} from '../src/lib/dashboard/widgets/serviceHealth.js';
import {
	enabledDashboardWidgets,
	resolveDashboardWidgets,
	setWidgetEnabled
} from '../src/lib/dashboard/widgets/layout.js';

test('unmonitored apps produce an empty summary', () => {
	const summary = summarizeServiceHealth(
		[
			{ id: 'wiki', name: 'Wiki', url: 'https://wiki.example.com', service: false },
			{ id: 'proxy', name: 'Proxy', url: 'https://proxy.example.com', service: true }
		],
		{},
		{}
	);
	assert.deepEqual(summary, {
		total: 0,
		online: 0,
		offline: 0,
		pending: 0,
		appsTotal: 0,
		servicesTotal: 0,
		uptimePercent: null,
		offlineItems: [],
		pendingItems: []
	});
});

test('aggregates admin health_check and Docker states across Apps and Services', () => {
	const apps = [
		{ id: 'nextcloud', name: 'Nextcloud', url: 'https://cloud.local', service: false, healthCheck: true },
		{ id: 'immich', name: 'Immich', url: 'https://photos.local', service: false, healthCheck: true },
		{ id: 'fail2ban', name: 'Fail2ban', url: 'https://f2b.local', service: true, healthCheck: true },
		{ id: 'gluetun', name: 'Gluetun', url: 'https://vpn.local', service: true, healthCheck: true },
		{ id: 'notes', name: 'Notes', url: 'https://notes.local', service: false, healthCheck: false }
	];
	const healthChecks = {
		nextcloud: { state: 'online', latency: 14 },
		immich: { state: 'offline' },
		fail2ban: { state: 'offline', detail: 'Stopped' }
		// gluetun has healthCheck: true but no response yet → pending
	};

	const summary = summarizeServiceHealth(apps, healthChecks, {});
	assert.equal(summary.total, 4);
	assert.equal(summary.online, 1);
	assert.equal(summary.offline, 2);
	assert.equal(summary.pending, 1);
	assert.equal(summary.appsTotal, 2);
	assert.equal(summary.servicesTotal, 2);
	// Settled = 1 online + 2 offline = 3 → 33%
	assert.equal(summary.uptimePercent, 33);
	assert.deepEqual(
		summary.offlineItems.map((item) => [item.id, item.kind, item.detail, item.tone]),
		[
			['fail2ban', 'service', 'Stopped', 'offline'],
			['immich', 'app', 'Offline', 'offline']
		]
	);
	assert.deepEqual(
		summary.pendingItems.map((item) => [item.id, item.kind]),
		[['gluetun', 'service']]
	);
});

test('aggregates portal /api/health monitors and sorts offline before degraded', () => {
	const apps = [
		{ id: 'plex', name: 'Plex', url: 'https://plex.local', service: false },
		{ id: 'grafana', name: 'Grafana', url: 'https://grafana.local', service: true },
		{ id: 'jellyfin', name: 'Jellyfin', url: 'https://jellyfin.local', service: false },
		{ id: 'caddy', name: 'Caddy', url: 'https://caddy.local', service: true }
	];
	const portalHealth = {
		plex: { state: 'up', source: 'Uptime Kuma' },
		grafana: { state: 'slow', source: 'Kener', detail: 'high latency' },
		jellyfin: { state: 'down', source: 'Uptime Kuma' },
		caddy: { state: 'maintenance', source: 'Kener', detail: 'planned upgrade' }
	};

	const summary = summarizeServiceHealth(apps, {}, portalHealth);
	assert.equal(summary.total, 4);
	assert.equal(summary.online, 1);
	assert.equal(summary.offline, 3);
	assert.equal(summary.pending, 0);
	assert.equal(summary.uptimePercent, 25);
	assert.deepEqual(
		summary.offlineItems.map((item) => [item.id, item.tone, item.detail]),
		[
			['jellyfin', 'offline', 'Down'],
			['caddy', 'degraded', 'Planned upgrade'],
			['grafana', 'degraded', 'High latency']
		]
	);
});

test('worst state wins when an app has both health_check and portal health', () => {
	const app = { id: 'db', name: 'Database', url: 'https://db.local', service: true, healthCheck: true };

	assert.deepEqual(
		resolveAppHealth(app, { db: { state: 'online', latency: 8 } }, { db: { state: 'down' } }),
		{ status: 'offline', tone: 'offline', detail: 'Down' }
	);

	assert.deepEqual(
		resolveAppHealth(app, { db: { state: 'offline', detail: 'Unhealthy' } }, { db: { state: 'up' } }),
		{ status: 'offline', tone: 'offline', detail: 'Unhealthy' }
	);

	assert.deepEqual(
		resolveAppHealth(app, { db: { state: 'pending' } }, { db: { state: 'up' } }),
		{ status: 'pending', tone: 'pending', detail: 'Checking health…' }
	);

	assert.deepEqual(
		resolveAppHealth(app, { db: { state: 'online', detail: 'Running' } }, { db: { state: 'up' } }),
		{ status: 'online', tone: 'online', detail: 'Running' }
	);
});

test('service-health joins saved layouts by default and toggles cleanly', () => {
	const definitions = [
		{ id: 'system-telemetry', title: 'System Telemetry', defaultSpan: 12, defaultEnabled: true, defaultConfig: {} },
		{ id: 'service-health', title: 'Service Health', defaultSpan: 4, defaultEnabled: true, defaultConfig: {} }
	];

	// Existing admin layout saved before service-health was added appends it enabled.
	const saved = [{ id: 'system-telemetry', enabled: true, span: 12 }];
	const resolved = resolveDashboardWidgets(saved, definitions);
	assert.deepEqual(
		resolved.map((row) => [row.id, row.enabled, row.span]),
		[
			['system-telemetry', true, 12],
			['service-health', true, 4]
		]
	);

	const disabled = setWidgetEnabled(resolved, 'service-health', false, definitions);
	assert.deepEqual(
		enabledDashboardWidgets(disabled, definitions).map((w) => w.id),
		['system-telemetry']
	);

	const reenabled = setWidgetEnabled(disabled, 'service-health', true, definitions);
	assert.deepEqual(
		enabledDashboardWidgets(reenabled, definitions).map((w) => w.id),
		['system-telemetry', 'service-health']
	);
});
