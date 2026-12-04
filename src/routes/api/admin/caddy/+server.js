import { json } from '@sveltejs/kit';
import { isAdmin } from '$lib/server/appAccess.js';
import { getSessionUser } from '$lib/server/session.js';
import { getAppsConfig } from '$lib/server/config.js';
import {
	getCaddySettings,
	isDatabaseEnabled,
	listCaddyRoutes,
	pruneOrphanedCaddyRoutes,
	saveCaddySettings
} from '$lib/server/db.js';
import {
	DEFAULT_CADDY_ADMIN_URL,
	DEFAULT_CADDYFILE_PATH,
	compileCaddyfile
} from '$lib/caddy.js';
import { parseAdminEndpoint } from '$lib/server/caddy/client.js';
import {
	compileAndDeployCaddyfile,
	inspectCaddyfilePath,
	readBaseFromCaddyfile
} from '$lib/server/caddy/service.js';

function gate({ cookies, url }) {
	const user = getSessionUser(cookies, url);
	if (!user) return { response: json({ error: 'Unauthorized' }, { status: 401 }) };
	if (!isAdmin(user)) return { response: json({ error: 'Forbidden' }, { status: 403 }) };
	return { user };
}

function existingAppsMeta() {
	const apps = getAppsConfig().filter((app) => app?.id);
	const appOrder = apps.map((app) => app.id);
	return { appOrder, validIds: new Set(appOrder) };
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
					updatedAt: null
				},
				baseCaddyfile: '',
				routes: [],
				appOrder: [],
				file: inspectCaddyfilePath(DEFAULT_CADDYFILE_PATH),
				compiledPreview: ''
			},
			{ headers: { 'cache-control': 'no-store' } }
		);
	}

	const settings = await getCaddySettings();
	const { appOrder, validIds } = existingAppsMeta();
	await pruneOrphanedCaddyRoutes(validIds);

	const routes = (await listCaddyRoutes()).filter((route) => validIds.has(route.appId));
	const base = readBaseFromCaddyfile(settings.caddyfilePath);
	const baseCaddyfile = base.ok ? base.content : '';
	const compiledPreview = compileCaddyfile(baseCaddyfile, settings.enabled ? routes : [], {
		appOrder
	});

	return json(
		{
			database: true,
			settings,
			baseCaddyfile,
			baseReadError: base.ok ? null : base.error,
			routes,
			appOrder,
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
	const hasBaseUpdate = typeof body?.baseCaddyfile === 'string';
	const nextBase = hasBaseUpdate ? body.baseCaddyfile : undefined;

	if (typeof nextBase === 'string' && nextBase.length > 512 * 1024) {
		return json({ error: 'Base Caddyfile is too large to save (max 512 KB).' }, { status: 413 });
	}

	try {
		parseAdminEndpoint(nextAdminUrl);
	} catch (err) {
		return json({ error: err.message, errors: [{ message: err.message }] }, { status: 400 });
	}

	const { appOrder, validIds } = existingAppsMeta();
	await pruneOrphanedCaddyRoutes(validIds);
	const allRoutes = (await listCaddyRoutes()).filter((route) => validIds.has(route.appId));

	// When integration is enabled, compile Base + enabled app blocks from holm.db.
	// When disabled (including toggling off), compile ONLY Base so zero managed
	// routes remain on disk or in Caddy's active memory.
	const routesForCompile = nextEnabled ? allRoutes : [];

	const shouldDeploy =
		nextEnabled || current.enabled || body?.reload === true || hasBaseUpdate;

	if (shouldDeploy) {
		const deployed = await compileAndDeployCaddyfile({
			baseCaddyfile: nextBase,
			routes: routesForCompile,
			adminUrl: nextAdminUrl,
			caddyfilePath: nextPath,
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
					compiledPreview: deployed.compiled
				},
				{ status: deployed.status || 422 }
			);
		}

		const saved = await saveCaddySettings({
			enabled: nextEnabled,
			adminUrl: nextAdminUrl,
			caddyfilePath: nextPath
		});

		return json(
			{
				ok: true,
				reloaded: true,
				settings: saved,
				baseCaddyfile: deployed.baseCaddyfile,
				routes: allRoutes,
				appOrder,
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
		caddyfilePath: nextPath
	});
	const loaded = readBaseFromCaddyfile(saved.caddyfilePath);
	const baseText = loaded.ok ? loaded.content : '';
	const compiledPreview = compileCaddyfile(baseText, [], { appOrder });

	return json(
		{
			ok: true,
			reloaded: false,
			settings: saved,
			baseCaddyfile: baseText,
			routes: allRoutes,
			appOrder,
			file: inspectCaddyfilePath(saved.caddyfilePath),
			warnings: [],
			compiledPreview
		},
		{ headers: { 'cache-control': 'no-store' } }
	);
}
