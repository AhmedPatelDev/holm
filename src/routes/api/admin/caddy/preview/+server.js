import { json } from '@sveltejs/kit';
import { isAdmin } from '$lib/server/appAccess.js';
import { getSessionUser } from '$lib/server/session.js';
import { getAppsConfig } from '$lib/server/config.js';
import { getCaddySettings, isDatabaseEnabled, listCaddyRoutes } from '$lib/server/db.js';
import { compileCaddyfile } from '$lib/caddy.js';
import { readOrSeedBaseCaddyfile } from '$lib/server/caddy/service.js';

function gate({ cookies, url }) {
	const user = getSessionUser(cookies, url);
	if (!user) return { response: json({ error: 'Unauthorized' }, { status: 401 }) };
	if (!isAdmin(user)) return { response: json({ error: 'Forbidden' }, { status: 403 }) };
	return { user };
}

export async function POST(event) {
	const { response } = gate(event);
	if (response) return response;

	let body = {};
	try {
		body = (await event.request.json()) || {};
	} catch {
		body = {};
	}

	const database = await isDatabaseEnabled();
	const saved = database ? await getCaddySettings() : null;

	let baseCaddyfile;
	if (typeof body?.baseCaddyfile === 'string') {
		baseCaddyfile = body.baseCaddyfile;
	} else {
		const loaded = readOrSeedBaseCaddyfile(saved?.caddyfilePath);
		baseCaddyfile = loaded.ok ? loaded.content : '';
	}

	const appOrder = getAppsConfig().filter((app) => app?.id).map((app) => app.id);
	const validIds = new Set(appOrder);
	const routes = Array.isArray(body?.routes)
		? body.routes
		: database
			? (await listCaddyRoutes()).filter((route) => validIds.has(route.appId))
			: [];

	const compiled = compileCaddyfile(baseCaddyfile, routes, { appOrder });

	return json(
		{
			ok: true,
			compiled
		},
		{ headers: { 'cache-control': 'no-store' } }
	);
}
