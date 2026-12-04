import { json } from '@sveltejs/kit';
import { isAdmin } from '$lib/server/appAccess.js';
import { getSessionUser } from '$lib/server/session.js';
import { getAppsConfig } from '$lib/server/config.js';
import {
	deleteAppCaddyRoutes,
	getCaddySettings,
	isDatabaseEnabled,
	listCaddyRoutes,
	replaceAppCaddyRoutes
} from '$lib/server/db.js';
import { normalizeRoute, parseSnippets, validateRoutes } from '$lib/caddy.js';
import { compileAndDeployCaddyfile } from '$lib/server/caddy/service.js';

function gate({ cookies, url }) {
	const user = getSessionUser(cookies, url);
	if (!user) return { response: json({ error: 'Unauthorized' }, { status: 401 }) };
	if (!isAdmin(user)) return { response: json({ error: 'Forbidden' }, { status: 403 }) };
	return { user };
}

function appNamesMap(extraAppId, extraAppName) {
	const map = {};
	for (const app of getAppsConfig()) {
		if (app?.id) map[app.id] = app.name || app.id;
	}
	if (extraAppId && extraAppName) map[extraAppId] = extraAppName;
	return map;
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

	const incomingRoutes = Array.isArray(body?.routes)
		? body.routes.map((route) => normalizeRoute(route, appId))
		: [];
	const previousAppId =
		typeof body?.previousAppId === 'string' && body.previousAppId.trim()
			? body.previousAppId.trim()
			: null;
	const appName = typeof body?.appName === 'string' ? body.appName.trim() : '';

	const settings = await getCaddySettings();
	const existingAll = await listCaddyRoutes();
	const otherRoutes = existingAll.filter(
		(route) => route.appId !== appId && (!previousAppId || route.appId !== previousAppId)
	);
	const mergedRoutes = [...otherRoutes, ...incomingRoutes];
	const namesById = appNamesMap(appId, appName);
	const snippets = parseSnippets(settings.baseCaddyfile);

	const routeErrors = validateRoutes(mergedRoutes, snippets, { appNamesById: namesById });
	if (routeErrors.length) {
		return json(
			{
				ok: false,
				stage: 'routes',
				error: routeErrors[0].message,
				errors: routeErrors.map((err) => ({
					message: err.message,
					field: err.field,
					routeId: err.routeId
				})),
				warnings: []
			},
			{ status: 422 }
		);
	}

	let deployed = null;
	if (settings.enabled) {
		deployed = await compileAndDeployCaddyfile({
			baseCaddyfile: settings.baseCaddyfile,
			routes: mergedRoutes,
			adminUrl: settings.adminUrl,
			caddyfilePath: settings.caddyfilePath,
			appNamesById: namesById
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

	const savedAppRoutes = await replaceAppCaddyRoutes(appId, incomingRoutes, { previousAppId });
	const allRoutes = await listCaddyRoutes();

	return json(
		{
			ok: true,
			reloaded: Boolean(deployed?.ok),
			routes: savedAppRoutes,
			allRoutes,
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

	const existingAll = await listCaddyRoutes();
	const hadRoutes = existingAll.some((route) => route.appId === appId);
	if (!hadRoutes) {
		return json({ ok: true, reloaded: false, allRoutes: existingAll });
	}

	const remaining = existingAll.filter((route) => route.appId !== appId);
	const settings = await getCaddySettings();

	let deployed = null;
	if (settings.enabled) {
		deployed = await compileAndDeployCaddyfile({
			baseCaddyfile: settings.baseCaddyfile,
			routes: remaining,
			adminUrl: settings.adminUrl,
			caddyfilePath: settings.caddyfilePath,
			appNamesById: appNamesMap()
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

	await deleteAppCaddyRoutes(appId);
	const allRoutes = await listCaddyRoutes();

	return json(
		{
			ok: true,
			reloaded: Boolean(deployed?.ok),
			allRoutes,
			warnings: deployed?.warnings || []
		},
		{ headers: { 'cache-control': 'no-store' } }
	);
}
