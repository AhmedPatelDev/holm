import { json } from '@sveltejs/kit';
import { isAdmin } from '$lib/server/appAccess.js';
import { getSessionUser } from '$lib/server/session.js';
import { getAppsConfig } from '$lib/server/config.js';
import { readAdminConfig, saveAdminConfig } from '$lib/server/configAdmin.js';
import {
	getCaddySettings,
	isDatabaseEnabled,
	listCaddyRoutes,
	pruneOrphanedCaddyRoutes
} from '$lib/server/db.js';
import { compileAndDeployCaddyfile } from '$lib/server/caddy/service.js';

// Reading or writing config.yml is admin-only. The check runs on every
// request here, not just in the UI: the tab is hidden from everyone else, but
// a crafted request must still get 403.
function gate({ cookies, url }) {
	const user = getSessionUser(cookies, url);
	if (!user) return { response: json({ error: 'Unauthorized' }, { status: 401 }) };
	if (!isAdmin(user)) return { response: json({ error: 'Forbidden' }, { status: 403 }) };
	return { user };
}

export function GET(event) {
	const { response } = gate(event);
	if (response) return response;
	try {
		return json(readAdminConfig(), { headers: { 'cache-control': 'no-store' } });
	} catch (err) {
		return json({ error: `Could not read config.yml: ${err.message}` }, { status: 500 });
	}
}

export async function PUT(event) {
	const { response } = gate(event);
	if (response) return response;

	let body;
	try {
		body = await event.request.json();
	} catch {
		return json({ error: 'Invalid JSON' }, { status: 400 });
	}
	if (typeof body?.yaml !== 'string') {
		return json({ error: 'Missing yaml field' }, { status: 400 });
	}

	const result = saveAdminConfig(body.yaml);
	if (!result.ok) {
		const { status = 400, ...payload } = result;
		return json(payload, { status });
	}

	// Prune any orphaned Caddy routes for apps removed via visual or raw YAML edits,
	// and recompile + reload Caddy so zero ghost routes linger after config.yml changes.
	let caddyWarning = null;
	try {
		if (await isDatabaseEnabled()) {
			const appOrder = getAppsConfig().filter((app) => app?.id).map((app) => app.id);
			const validIds = new Set(appOrder);
			const pruned = await pruneOrphanedCaddyRoutes(validIds);
			const settings = await getCaddySettings();
			if (settings?.enabled && pruned > 0) {
				const remaining = (await listCaddyRoutes()).filter((route) => validIds.has(route.appId));
				const deployed = await compileAndDeployCaddyfile({
					routes: remaining,
					adminUrl: settings.adminUrl,
					caddyfilePath: settings.caddyfilePath,
					appOrder
				});
				if (!deployed.ok) {
					caddyWarning = `Removed ${pruned} orphaned Caddy route(s), but Caddy reload failed: ${deployed.error}`;
				}
			}
		}
	} catch (err) {
		caddyWarning = `Could not sync Caddy after config save: ${err?.message || err}`;
	}

	return json(
		{ ...result, ...(caddyWarning ? { caddyWarning } : {}) },
		{ headers: { 'cache-control': 'no-store' } }
	);
}
