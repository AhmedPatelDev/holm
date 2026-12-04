import { json } from '@sveltejs/kit';
import { isAdmin } from '$lib/server/appAccess.js';
import { getSessionUser } from '$lib/server/session.js';
import { getServiceWidgetDefinition, safeErrorMessage } from '$lib/server/serviceWidgets/registry.js';
import {
	databaseReady,
	getServiceWidgetConfig,
	removeServiceWidget,
	saveServiceWidget,
	setServiceWidgetEnabled
} from '$lib/server/serviceWidgets/store.js';
import { invalidateServiceWidget } from '$lib/server/serviceWidgets/runtime.js';

function gate({ cookies, url }) {
	const user = getSessionUser(cookies, url);
	if (!user) return { response: json({ error: 'Unauthorized' }, { status: 401 }) };
	if (!isAdmin(user)) return { response: json({ error: 'Forbidden' }, { status: 403 }) };
	return { user };
}

export async function PUT(event) {
	const { response } = gate(event);
	if (response) return response;
	if (!(await databaseReady())) {
		return json({ error: 'Service widgets need database.enabled: true' }, { status: 503 });
	}
	const id = String(event.params.id || '');
	if (!id || !(await getServiceWidgetConfig(id))) {
		return json({ error: 'Unknown service widget' }, { status: 404 });
	}

	let body;
	try {
		body = await event.request.json();
	} catch {
		return json({ error: 'Invalid JSON' }, { status: 400 });
	}
	const type = String(body?.type || '');
	const definition = getServiceWidgetDefinition(type);
	if (!definition) return json({ error: 'Unknown service widget type' }, { status: 400 });

	try {
		// store.saveServiceWidget merges secret sentinels with the stored values
		// before validating, so an unchanged password can be saved safely.
		const saved = await saveServiceWidget(
			id,
			type,
			body?.label,
			body?.config || {},
			body?.fields || [],
			body?.enabled
		);
		invalidateServiceWidget(id);
		return json({ ok: true, widget: saved }, { headers: { 'cache-control': 'no-store' } });
	} catch (error) {
		return json({ error: safeErrorMessage(error) }, { status: 400 });
	}
}

export async function PATCH(event) {
	const { response } = gate(event);
	if (response) return response;
	if (!(await databaseReady())) {
		return json({ error: 'Service widgets need database.enabled: true' }, { status: 503 });
	}
	const id = String(event.params.id || '');

	let body;
	try {
		body = await event.request.json();
	} catch {
		return json({ error: 'Invalid JSON' }, { status: 400 });
	}
	if (typeof body?.enabled !== 'boolean') {
		return json({ error: 'enabled must be true or false' }, { status: 400 });
	}

	const changed = await setServiceWidgetEnabled(id, body.enabled);
	if (!changed) return json({ error: 'Unknown service widget' }, { status: 404 });
	invalidateServiceWidget(id);
	return json(
		{ ok: true, enabled: body.enabled },
		{ headers: { 'cache-control': 'no-store' } }
	);
}

export async function DELETE(event) {
	const { response } = gate(event);
	if (response) return response;
	if (!(await databaseReady())) {
		return json({ error: 'Service widgets need database.enabled: true' }, { status: 503 });
	}
	const id = String(event.params.id || '');
	const removed = await removeServiceWidget(id);
	invalidateServiceWidget(id);
	return json({ ok: true, removed }, { headers: { 'cache-control': 'no-store' } });
}
