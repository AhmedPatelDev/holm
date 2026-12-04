import { json } from '@sveltejs/kit';
import { isAdmin } from '$lib/server/appAccess.js';
import { getSessionUser } from '$lib/server/session.js';
import { getAppsConfig } from '$lib/server/config.js';
import { getCaddySettings, isDatabaseEnabled, listCaddyRoutes } from '$lib/server/db.js';
import { compileCaddyfile, parseSnippets, validateRoutes } from '$lib/caddy.js';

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
	const baseCaddyfile =
		typeof body?.baseCaddyfile === 'string' ? body.baseCaddyfile : saved?.baseCaddyfile || '';
	const routes = Array.isArray(body?.routes)
		? body.routes
		: database
			? await listCaddyRoutes()
			: [];

	const appNamesById = {};
	for (const app of getAppsConfig()) {
		if (app?.id) appNamesById[app.id] = app.name || app.id;
	}

	const snippets = parseSnippets(baseCaddyfile);
	const routeErrors = validateRoutes(routes, snippets, { appNamesById });
	const compiled = compileCaddyfile(baseCaddyfile, routes, snippets);

	return json(
		{
			ok: routeErrors.length === 0,
			compiled,
			snippets,
			routeErrors
		},
		{ headers: { 'cache-control': 'no-store' } }
	);
}
