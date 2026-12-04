import { json } from '@sveltejs/kit';
import { isAdmin } from '$lib/server/appAccess.js';
import { getSessionUser } from '$lib/server/session.js';
import { getServiceWidgetDefinition, listServiceWidgetTypes, safeErrorMessage } from '$lib/server/serviceWidgets/registry.js';
import {
	createServiceWidget,
	databaseReady,
	listServiceWidgetsForAdmin
} from '$lib/server/serviceWidgets/store.js';
import { invalidateServiceWidget } from '$lib/server/serviceWidgets/runtime.js';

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
	return json(
		{
			database: enabled,
			types: listServiceWidgetTypes(),
			widgets: enabled ? await listServiceWidgetsForAdmin() : []
		},
		{ headers: { 'cache-control': 'no-store' } }
	);
}

export async function POST(event) {
	const { response } = gate(event);
	if (response) return response;
	if (!(await databaseReady())) {
		return json({ error: 'Service widgets need database.enabled: true' }, { status: 503 });
	}

	let body;
	try {
		body = await event.request.json();
	} catch {
		return json({ error: 'Invalid JSON' }, { status: 400 });
	}
	const type = String(body?.type || '');
	if (!getServiceWidgetDefinition(type)) {
		return json({ error: 'Unknown service widget type' }, { status: 400 });
	}

	try {
		const saved = await createServiceWidget({
			type,
			label: body?.label,
			config: body?.config || {},
			fields: body?.fields || [],
			enabled: body?.enabled
		});
		invalidateServiceWidget(saved.id);
		return json(
			{ ok: true, widget: saved },
			{ headers: { 'cache-control': 'no-store' } }
		);
	} catch (error) {
		return json({ error: safeErrorMessage(error) }, { status: 400 });
	}
}
