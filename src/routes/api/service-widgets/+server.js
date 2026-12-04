import { json } from '@sveltejs/kit';
import { isAdmin } from '$lib/server/appAccess.js';
import { getSessionUser } from '$lib/server/session.js';
import { databaseReady, listServiceWidgetConfigs } from '$lib/server/serviceWidgets/store.js';
import { metricsForWidget } from '$lib/server/serviceWidgets/runtime.js';

export async function GET({ cookies, url, fetch }) {
	const user = getSessionUser(cookies, url);
	if (!user) return json({ error: 'Unauthorized' }, { status: 401 });
	// Service widgets live only on the admin Dashboard. Keep their metrics out
	// of non-admin sessions rather than relying on the UI to hide them.
	if (!isAdmin(user)) return json({ widgets: {} }, { headers: { 'cache-control': 'no-store' } });
	if (!(await databaseReady())) return json({ widgets: {} });

	const configs = (await listServiceWidgetConfigs()).filter((widget) => widget.enabled !== false);
	const entries = await Promise.all(
		configs.map(async (widget) => {
			const result = await metricsForWidget(widget, fetch);
			// Only widget metadata and metric values leave the server. Upstream
			// errors can name internal hosts, so they stay in the log and admin
			// test route.
			return [
				widget.id,
				{
					label: widget.label,
					type: widget.type,
					icon: widget.icon,
					metrics: result.metrics
				}
			];
		})
	);

	return json(
		{ widgets: Object.fromEntries(entries) },
		{ headers: { 'cache-control': 'no-store' } }
	);
}
