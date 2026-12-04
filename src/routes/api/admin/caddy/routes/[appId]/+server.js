import { json } from '@sveltejs/kit';
import { isAdmin } from '$lib/server/appAccess.js';
import { getSessionUser } from '$lib/server/session.js';
import { getAppsConfig } from '$lib/server/config.js';
import {
	deleteAppCaddyRoute,
	getCaddySettings,
	isDatabaseEnabled,
	listCaddyRoutes,
	pruneOrphanedCaddyRoutes,
	upsertAppCaddyRoute
} from '$lib/server/db.js';
import { normalizeAppCaddyRoute } from '$lib/caddy.js';
import { compileAndDeployCaddyfile } from '$lib/server/caddy/service.js';

function gate({ cookies, url }) {
	const user = getSessionUser(cookies, url);
	if (!user) return { response: json({ error: 'Unauthorized' }, { status: 401 }) };
	if (!isAdmin(user)) return { response: json({ error: 'Forbidden' }, { status: 403 }) };
	return { user };
}

export async function PUT(event) {
	const { response } = gate(event);
	if (response) return response;

	if (!(await isDatabaseEnabled())) {
		return json({ error: 'Caddy routes require database.enabled: true.' }, { status: 503 });
	}

	const appId = String(event.params.appId || '').trim();
	if (!appId) return json({ error: 'Missing app ID.' }, { status: 400 });

	let body;
	try {
		body = await event.request.json();
	} catch {
		return json({ error: 'Invalid JSON body.' }, { status: 400 });
	}

	const incoming = normalizeAppCaddyRoute(
		{
			appId,
			enabled: body?.enabled === true,
			rawConfig: typeof body?.rawConfig === 'string' ? body.rawConfig : ''
		},
		appId
	);

	if (incoming.rawConfig.length > 128 * 1024) {
		return json({ error: 'Caddy route block is too large (max 128 KB).' }, { status: 413 });
	}

	const previousAppId =
		typeof body?.previousAppId === 'string' && body.previousAppId.trim()
			? body.previousAppId.trim()
			: null;

	const settings = await getCaddySettings();
	const configuredAppIds = getAppsConfig().filter((app) => app?.id).map((app) => app.id);
	const validIds = new Set(configuredAppIds);
	// Include the app being saved (it may be a newly added draft entry not yet written to config.yml).
	validIds.add(appId);
	if (previousAppId && previousAppId !== appId) validIds.delete(previousAppId);

	const appOrder = configuredAppIds.includes(appId) ? configuredAppIds : [...configuredAppIds, appId];

	const existingAll = await listCaddyRoutes();
	const otherRoutes = existingAll.filter(
		(route) =>
			route.appId !== appId &&
			(!previousAppId || route.appId !== previousAppId) &&
			validIds.has(route.appId)
	);
	const nextRoutes =
		incoming.enabled && incoming.rawConfig.trim()
			? [...otherRoutes, incoming]
			: otherRoutes;

	let deployed = null;
	if (settings.enabled) {
		// Re-reads Caddyfile.base fresh from disk, compiles strictly from existing
		// enabled app blocks, validates via /adapt, backs up + writes Caddyfile,
		// and reloads via /load (even when 0 enabled app routes remain).
		deployed = await compileAndDeployCaddyfile({
			routes: nextRoutes,
			adminUrl: settings.adminUrl,
			caddyfilePath: settings.caddyfilePath,
			appOrder
		});

		if (!deployed.ok) {
			return json(
				{
					ok: false,
					stage: deployed.stage,
					rolledBack: deployed.rolledBack,
					error: deployed.error,
					errors: deployed.errors,
					warnings: deployed.warnings || [],
					compiled: deployed.compiled
				},
				{ status: deployed.status || 422 }
			);
		}
	}

	const savedRoute = await upsertAppCaddyRoute(appId, incoming, { previousAppId });
	await pruneOrphanedCaddyRoutes(validIds);
	const allRoutes = await listCaddyRoutes();

	return json(
		{
			ok: true,
			reloaded: Boolean(deployed?.ok),
			route: savedRoute,
			routes: allRoutes,
			warnings: deployed?.warnings || [],
			compiled: deployed?.compiled
		},
		{ headers: { 'cache-control': 'no-store' } }
	);
}

export async function DELETE(event) {
	const { response } = gate(event);
	if (response) return response;

	if (!(await isDatabaseEnabled())) {
		return json({ error: 'Caddy routes require database.enabled: true.' }, { status: 503 });
	}

	const appId = String(event.params.appId || '').trim();
	if (!appId) return json({ error: 'Missing app ID.' }, { status: 400 });

	const settings = await getCaddySettings();
	const configuredAppIds = getAppsConfig()
		.filter((app) => app?.id && app.id !== appId)
		.map((app) => app.id);
	const validIds = new Set(configuredAppIds);

	const existingAll = await listCaddyRoutes();
	const remaining = existingAll.filter(
		(route) => route.appId !== appId && validIds.has(route.appId)
	);

	let deployed = null;
	if (settings.enabled) {
		// Always re-read Caddyfile.base from disk and reload Caddy so deleting an app
		// never leaves a ghost route in memory or on disk.
		deployed = await compileAndDeployCaddyfile({
			routes: remaining,
			adminUrl: settings.adminUrl,
			caddyfilePath: settings.caddyfilePath,
			appOrder: configuredAppIds
		});

		if (!deployed.ok) {
			return json(
				{
					ok: false,
					stage: deployed.stage,
					rolledBack: deployed.rolledBack,
					error: deployed.error,
					errors: deployed.errors,
					warnings: deployed.warnings || []
				},
				{ status: deployed.status || 422 }
			);
		}
	}

	await deleteAppCaddyRoute(appId);
	await pruneOrphanedCaddyRoutes(validIds);
	const allRoutes = await listCaddyRoutes();

	return json(
		{
			ok: true,
			reloaded: Boolean(deployed?.ok),
			routes: allRoutes,
			warnings: deployed?.warnings || []
		},
		{ headers: { 'cache-control': 'no-store' } }
	);
}
