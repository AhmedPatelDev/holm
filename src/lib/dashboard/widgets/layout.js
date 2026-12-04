// Pure helpers for the admin Dashboard widget layout. No Svelte, no DOM,
// no I/O: the registry passes its definitions in, which keeps this testable
// with plain Node and lets future widgets join without layout changes.

export const DASHBOARD_GRID_COLUMNS = 12;

export const WIDGET_SPAN_OPTIONS = [
	{ value: 12, label: 'Full width', shortLabel: 'Full' },
	{ value: 6, label: 'Half width', shortLabel: '1/2' },
	{ value: 4, label: 'One third', shortLabel: '1/3' },
	{ value: 3, label: 'One quarter', shortLabel: '1/4' }
];

/** Clamp any stored span to an integer between 1 and 12 columns. */
export function normalizeWidgetSpan(value, fallback = DASHBOARD_GRID_COLUMNS) {
	const fallbackValue = Number(fallback);
	const safeFallback = Number.isFinite(fallbackValue) ? fallbackValue : DASHBOARD_GRID_COLUMNS;
	const numeric = Number(value);
	const selected = Number.isFinite(numeric) ? numeric : safeFallback;
	return Math.min(DASHBOARD_GRID_COLUMNS, Math.max(1, Math.round(selected)));
}

/** Human label for a column span. Unknown widths still get a useful label. */
export function widgetSpanLabel(value) {
	const span = normalizeWidgetSpan(value);
	return WIDGET_SPAN_OPTIONS.find((option) => option.value === span)?.label || `${span} columns`;
}

/** Build the default persisted row for one registry definition. */
export function defaultWidgetRow(definition) {
	return {
		id: definition.id,
		enabled: definition.defaultEnabled !== false,
		span: normalizeWidgetSpan(definition.defaultSpan),
		config: { ...(definition.defaultConfig || {}) }
	};
}

/**
 * Merge saved rows with the registry.
 *
 * Saved order wins for known widgets. Widgets that were added to the registry
 * after the user's last save are appended with their registry defaults, so a
 * new widget appears without touching the Dashboard layout code.
 */
export function resolveDashboardWidgets(saved, definitions) {
	const defaults = new Map(
		definitions.map((definition) => [definition.id, defaultWidgetRow(definition)])
	);
	const rows = [];
	const seen = new Set();

	if (Array.isArray(saved)) {
		for (const entry of saved) {
			if (!entry || typeof entry !== 'object') continue;
			const id = typeof entry.id === 'string' ? entry.id : '';
			const fallback = defaults.get(id);
			if (!fallback || seen.has(id)) continue;
			const config =
				entry.config && typeof entry.config === 'object' && !Array.isArray(entry.config)
					? { ...entry.config }
					: fallback.config;
			rows.push({
				id,
				enabled: typeof entry.enabled === 'boolean' ? entry.enabled : fallback.enabled,
				span: normalizeWidgetSpan(entry.span, fallback.span),
				config
			});
			seen.add(id);
		}
	}

	for (const definition of definitions) {
		if (!seen.has(definition.id)) rows.push(defaults.get(definition.id));
	}

	return rows;
}

/** Enabled widgets in display order, merged with their registry definitions. */
export function enabledDashboardWidgets(saved, definitions) {
	const byId = new Map(definitions.map((definition) => [definition.id, definition]));
	return resolveDashboardWidgets(saved, definitions)
		.filter((row) => row.enabled)
		.map((row) => {
			const definition = byId.get(row.id);
			return {
				...definition,
				...row,
				span: normalizeWidgetSpan(row.span, definition.defaultSpan)
			};
		});
}

export function setWidgetEnabled(saved, id, enabled, definitions) {
	return resolveDashboardWidgets(saved, definitions).map((row) =>
		row.id === id ? { ...row, enabled: Boolean(enabled) } : row
	);
}

export function setWidgetSpan(saved, id, span, definitions) {
	return resolveDashboardWidgets(saved, definitions).map((row) =>
		row.id === id ? { ...row, span: normalizeWidgetSpan(span, row.span) } : row
	);
}

/** Move a widget one slot up or down in the persisted order. */
export function moveWidget(saved, id, direction, definitions) {
	const rows = resolveDashboardWidgets(saved, definitions);
	const index = rows.findIndex((row) => row.id === id);
	if (index < 0) return rows;
	const target = index + (Number(direction) < 0 ? -1 : 1);
	if (target < 0 || target >= rows.length) return rows;
	const next = [...rows];
	const [row] = next.splice(index, 1);
	next.splice(target, 0, row);
	return next;
}

/** Move a dragged widget before another widget in the persisted order. */
export function moveWidgetBefore(saved, fromId, toId, definitions) {
	const rows = resolveDashboardWidgets(saved, definitions);
	if (fromId === toId) return rows;
	const from = rows.findIndex((row) => row.id === fromId);
	const to = rows.findIndex((row) => row.id === toId);
	if (from < 0 || to < 0) return rows;
	const next = [...rows];
	const [row] = next.splice(from, 1);
	const target = next.findIndex((candidate) => candidate.id === toId);
	if (target < 0) return rows;
	next.splice(target, 0, row);
	return next;
}
