import { json } from '@sveltejs/kit';
import { canSeeApp, isAdmin } from '$lib/server/appAccess.js';
import { getAppsConfig } from '$lib/server/config.js';
import { getSessionUser } from '$lib/server/session.js';
import { databaseReady, listServiceWidgetConfigs } from '$lib/server/serviceWidgets/store.js';
import { metricsForWidget } from '$lib/server/serviceWidgets/runtime.js';

export async function GET({ cookies, url, fetch }) {
	const user = getSessionUser(cookies, url);
	if (!user) return json({ error: 'Unauthorized' }, { status: 401 });
	if (!(await databaseReady())) return json({ widgets: {} });

	const admin = isAdmin(user);
	const visibleApps = new Set(
		getAppsConfig()
			.filter((app) => canSeeApp(app, user) && (admin || app.service !== true))
			.map((app) => app.id)
	);
	const configs = (await listServiceWidgetConfigs()).filter(
		(widget) => widget.enabled !== false && visibleApps.has(widget.appId)
	);
	const entries = await Promise.all(
		configs.map(async (widget) => {
			const result = await metricsForWidget(widget, fetch);
			// Only metric labels and values leave the server. Upstream errors can
			// name internal hosts, so they stay in the log and admin test route.
			return [widget.appId, { metrics: result.metrics }];
		})
	);

	return json(
		{ widgets: Object.fromEntries(entries) },
		{ headers: { 'cache-control': 'no-store' } }
	);
}
