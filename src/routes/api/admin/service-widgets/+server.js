import { json } from '@sveltejs/kit';
import { isAdmin } from '$lib/server/appAccess.js';
import { getAppsConfig } from '$lib/server/config.js';
import { getSessionUser } from '$lib/server/session.js';
import { listServiceWidgetTypes } from '$lib/server/serviceWidgets/registry.js';
import { databaseReady, listServiceWidgetsForAdmin } from '$lib/server/serviceWidgets/store.js';

function gate({ cookies, url }) {
	const user = getSessionUser(cookies, url);
	if (!user) return { response: json({ error: 'Unauthorized' }, { status: 401 }) };
	if (!isAdmin(user)) return { response: json({ error: 'Forbidden' }, { status: 403 }) };
	return { user };
}

export async function GET(event) {
	const { response } = gate(event);
	if (response) return response;
	const enabled = await databaseReady();
	const apps = getAppsConfig().map((app) => ({
		id: app.id,
		name: app.name,
		sidebar_name: app.sidebar_name || '',
		url: app.url,
		service: app.service === true,
		category: app.category || '',
		icon: app.icon || '',
		iconStyle: app.iconStyle || ''
	}));
	return json(
		{
			database: enabled,
			apps,
			types: listServiceWidgetTypes(),
			widgets: enabled ? await listServiceWidgetsForAdmin() : []
		},
		{ headers: { 'cache-control': 'no-store' } }
	);
}
