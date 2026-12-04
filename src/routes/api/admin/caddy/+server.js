import { json } from '@sveltejs/kit';
import { isAdmin } from '$lib/server/appAccess.js';
import { getSessionUser } from '$lib/server/session.js';
import { getAppsConfig } from '$lib/server/config.js';
import {
	getCaddySettings,
	isDatabaseEnabled,
	listCaddyRoutes,
	saveCaddySettings
} from '$lib/server/db.js';
import {
	DEFAULT_CADDY_ADMIN_URL,
	DEFAULT_CADDYFILE_PATH,
	compileCaddyfile,
	parseSnippets
} from '$lib/caddy.js';
import { parseAdminEndpoint } from '$lib/server/caddy/client.js';
import { compileAndDeployCaddyfile, inspectCaddyfilePath } from '$lib/server/caddy/service.js';

function gate({ cookies, url }) {
	const user = getSessionUser(cookies, url);
	if (!user) return { response: json({ error: 'Unauthorized' }, { status: 401 }) };
	if (!isAdmin(user)) return { response: json({ error: 'Forbidden' }, { status: 403 }) };
	return { user };
}

function appNamesMap() {
	const map = {};
	for (const app of getAppsConfig()) {
		if (app?.id) map[app.id] = app.name || app.id;
	}
	return map;
}

export async function GET(event) {
	const { response } = gate(event);
	if (response) return response;

	const database = await isDatabaseEnabled();
	if (!database) {
		return json(
			{
				database: false,
				settings: {
					enabled: false,
					adminUrl: DEFAULT_CADDY_ADMIN_URL,
					caddyfilePath: DEFAULT_CADDYFILE_PATH,
					baseCaddyfile: '',
					updatedAt: null
				},
				snippets: [],
				routes: [],
				file: inspectCaddyfilePath(DEFAULT_CADDYFILE_PATH),
				compiledPreview: ''
			},
			{ headers: { 'cache-control': 'no-store' } }
		);
	}

	const settings = await getCaddySettings();
	const routes = await listCaddyRoutes();
	const snippets = parseSnippets(settings.baseCaddyfile);
	const compiledPreview = compileCaddyfile(settings.baseCaddyfile, routes, snippets);

	return json(
		{
			database: true,
			settings,
			snippets,
			routes,
			file: inspectCaddyfilePath(settings.caddyfilePath),
			compiledPreview
		},
		{ headers: { 'cache-control': 'no-store' } }
	);
}

export async function PUT(event) {
	const { response } = gate(event);
	if (response) return response;

	if (!(await isDatabaseEnabled())) {
		return json({ error: 'Caddy integration requires database.enabled: true.' }, { status: 503 });
	}

	let body;
	try {
		body = await event.request.json();
	} catch {
		return json({ error: 'Invalid JSON body.' }, { status: 400 });
	}

	const current = await getCaddySettings();
	const nextEnabled = body?.enabled !== undefined ? Boolean(body.enabled) : current.enabled;
	const nextAdminUrl =
		typeof body?.adminUrl === 'string' && body.adminUrl.trim()
			? body.adminUrl.trim()
			: current.adminUrl;
	const nextPath =
		typeof body?.caddyfilePath === 'string' && body.caddyfilePath.trim()
			? body.caddyfilePath.trim()
			: current.caddyfilePath;
	const nextBase =
		typeof body?.baseCaddyfile === 'string' ? body.baseCaddyfile : current.baseCaddyfile;
	const reload = body?.reload === true;

	if (nextBase.length > 512 * 1024) {
		return json({ error: 'Base Caddyfile is too large to save (max 512 KB).' }, { status: 413 });
	}

	try {
		parseAdminEndpoint(nextAdminUrl);
	} catch (err) {
		return json({ error: err.message, errors: [{ message: err.message }] }, { status: 400 });
	}

	const routes = await listCaddyRoutes();

	if (reload) {
		const deployed = await compileAndDeployCaddyfile({
			baseCaddyfile: nextBase,
			routes,
			adminUrl: nextAdminUrl,
			caddyfilePath: nextPath,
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
					warnings: deployed.warnings || [],
					compiledPreview: deployed.compiled
				},
				{ status: deployed.status || 422 }
			);
		}

		const saved = await saveCaddySettings({
			enabled: nextEnabled,
			adminUrl: nextAdminUrl,
			caddyfilePath: nextPath,
			baseCaddyfile: nextBase
		});

		return json(
			{
				ok: true,
				reloaded: true,
				settings: saved,
				snippets: deployed.snippets,
				routes,
				file: deployed.file,
				backupPath: deployed.backupPath,
				warnings: deployed.warnings || [],
				compiledPreview: deployed.compiled
			},
			{ headers: { 'cache-control': 'no-store' } }
		);
	}

	const saved = await saveCaddySettings({
		enabled: nextEnabled,
		adminUrl: nextAdminUrl,
		caddyfilePath: nextPath,
		baseCaddyfile: nextBase
	});
	const snippets = parseSnippets(saved.baseCaddyfile);
	const compiledPreview = compileCaddyfile(saved.baseCaddyfile, routes, snippets);

	return json(
		{
			ok: true,
			reloaded: false,
			settings: saved,
			snippets,
			routes,
			file: inspectCaddyfilePath(saved.caddyfilePath),
			warnings: [],
			compiledPreview
		},
		{ headers: { 'cache-control': 'no-store' } }
	);
}
