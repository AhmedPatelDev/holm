// Admin Dashboard widget registry.
//
// Adding a widget means adding one self-contained Svelte component and one
// entry here. The grid, persistence, picker and edit controls all read this
// list, so no layout code needs to change.
//
// Widget definition contract:
//   id             unique slug
//   title          display name
//   description    short subtitle for Configure → Widgets
//   defaultSpan    desktop width in the 12-column grid (1–12)
//   defaultEnabled whether a new admin sees it before saving a layout
//   component      Svelte component receiving { config, isEditMode }
//   variant        optional WidgetCard layout hint: 'card' | 'strip' | 'bleed'
//   defaultConfig  optional starting config passed to the component
//   icon           optional SVG path for the Configure list

import SystemTelemetryWidget from './SystemTelemetryWidget.svelte';
import {
	enabledDashboardWidgets as enabledLayout,
	moveWidget,
	moveWidgetBefore,
	resolveDashboardWidgets as resolveLayout,
	setWidgetEnabled,
	setWidgetSpan
} from './layout.js';

export const DASHBOARD_WIDGETS = [
	{
		id: 'system-telemetry',
		title: 'System Telemetry',
		description: 'CPU, GPU and RAM usage for this host',
		defaultSpan: 12,
		defaultEnabled: true,
		component: SystemTelemetryWidget,
		variant: 'strip',
		defaultConfig: {},
		icon: 'M9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3M6 6h12v12H6z'
	}
];

export function listDashboardWidgets() {
	return DASHBOARD_WIDGETS;
}

export function getDashboardWidget(id) {
	return DASHBOARD_WIDGETS.find((widget) => widget.id === id) || null;
}

export function resolveDashboardWidgets(saved) {
	return resolveLayout(saved, DASHBOARD_WIDGETS);
}

export function enabledDashboardWidgets(saved) {
	return enabledLayout(saved, DASHBOARD_WIDGETS);
}

export function setDashboardWidgetEnabled(saved, id, enabled) {
	return setWidgetEnabled(saved, id, enabled, DASHBOARD_WIDGETS);
}

export function setDashboardWidgetSpan(saved, id, span) {
	return setWidgetSpan(saved, id, span, DASHBOARD_WIDGETS);
}

export function moveDashboardWidget(saved, id, direction) {
	return moveWidget(saved, id, direction, DASHBOARD_WIDGETS);
}

export function moveDashboardWidgetBefore(saved, fromId, toId) {
	return moveWidgetBefore(saved, fromId, toId, DASHBOARD_WIDGETS);
}
