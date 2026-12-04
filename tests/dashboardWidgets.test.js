// Unit tests for the admin Dashboard widget layout helpers.
// Run: npm test

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
	enabledDashboardWidgets,
	moveWidget,
	moveWidgetBefore,
	normalizeWidgetSpan,
	resolveDashboardWidgets,
	setWidgetEnabled,
	setWidgetSpan
} from '../src/lib/dashboard/widgets/layout.js';

const definitions = [
	{
		id: 'system-telemetry',
		title: 'System Telemetry',
		defaultSpan: 12,
		defaultEnabled: true,
		defaultConfig: {}
	},
	{
		id: 'calendar',
		title: 'Calendar',
		defaultSpan: 6,
		defaultEnabled: false,
		defaultConfig: { view: 'week' }
	},
	{
		id: 'notes',
		title: 'Notes',
		defaultSpan: 4,
		defaultEnabled: true,
		defaultConfig: {}
	}
];

test('unset layout follows registry defaults', () => {
	const rows = resolveDashboardWidgets(undefined, definitions);
	assert.deepEqual(
		rows.map((row) => [row.id, row.enabled, row.span]),
		[
			['system-telemetry', true, 12],
			['calendar', false, 6],
			['notes', true, 4]
		]
	);
	assert.deepEqual(rows[1].config, { view: 'week' });
});

test('saved order wins and newly registered widgets are appended', () => {
	const rows = resolveDashboardWidgets(
		[
			{ id: 'calendar', enabled: true, span: 4 },
			{ id: 'system-telemetry', enabled: false, span: 6 }
		],
		definitions
	);
	assert.deepEqual(
		rows.map((row) => [row.id, row.enabled, row.span]),
		[
			['calendar', true, 4],
			['system-telemetry', false, 6],
			['notes', true, 4]
		]
	);
});

test('unknown and duplicate saved widgets are ignored', () => {
	const rows = resolveDashboardWidgets(
		[
			{ id: 'ghost' },
			{ id: 'notes', enabled: false },
			{ id: 'notes', enabled: true }
		],
		definitions
	);
	assert.deepEqual(
		rows.map((row) => [row.id, row.enabled]),
		[
			['notes', false],
			['system-telemetry', true],
			['calendar', false]
		]
	);
});

test('span values clamp to the 12-column grid', () => {
	assert.equal(normalizeWidgetSpan(0), 1);
	assert.equal(normalizeWidgetSpan(99), 12);
	assert.equal(normalizeWidgetSpan(4.6), 5);
	assert.equal(normalizeWidgetSpan('not a number', 6), 6);
	assert.equal(setWidgetSpan(undefined, 'notes', 8, definitions).find((row) => row.id === 'notes').span, 8);
});

test('enable, move and drop helpers keep a stable order', () => {
	const toggled = setWidgetEnabled(undefined, 'calendar', true, definitions);
	assert.equal(toggled.find((row) => row.id === 'calendar').enabled, true);

	const moved = moveWidget(toggled, 'notes', -1, definitions);
	assert.deepEqual(moved.map((row) => row.id), ['system-telemetry', 'notes', 'calendar']);
	assert.deepEqual(moveWidget(moved, 'notes', -1, definitions).map((row) => row.id), ['notes', 'system-telemetry', 'calendar']);

	const dropped = moveWidgetBefore(undefined, 'notes', 'system-telemetry', definitions);
	assert.deepEqual(dropped.map((row) => row.id), ['notes', 'system-telemetry', 'calendar']);
});

test('enabled widgets are filtered and merged with their definitions', () => {
	const widgets = enabledDashboardWidgets(undefined, definitions);
	assert.deepEqual(widgets.map((widget) => widget.id), ['system-telemetry', 'notes']);
	assert.equal(widgets[0].title, 'System Telemetry');
	assert.equal(widgets[0].span, 12);
});

test('service widget rows survive static layout edits', () => {
	const saved = [
		{ id: 'system-telemetry', enabled: true, span: 12 },
		{ id: 'service-widget-immich-1', enabled: true, span: 6, config: { widgetId: 'immich-1' } },
		{ id: 'notes', enabled: true, span: 4 }
	];
	const rows = resolveDashboardWidgets(saved, definitions);
	assert.deepEqual(
		rows.map((row) => [row.id, row.span]),
		[
			['system-telemetry', 12],
			['service-widget-immich-1', 6],
			['notes', 4],
			['calendar', 6]
		]
	);
	assert.deepEqual(rows[1].config, { widgetId: 'immich-1' });

	// The static Configure list must preserve the service row when a static
	// widget's enabled state changes.
	const toggled = setWidgetEnabled(saved, 'calendar', true, definitions);
	assert.equal(toggled.find((row) => row.id === 'service-widget-immich-1').span, 6);

	// Enabled display filtering only includes definitions supplied to it, so a
	// static render never tries to mount the dynamic service row.
	assert.deepEqual(
		enabledDashboardWidgets(saved, definitions).map((widget) => widget.id),
		['system-telemetry', 'notes']
	);
});

test('service widget definitions join the shared Dashboard order', () => {
	const withService = [
		...definitions,
		{
			id: 'service-widget-immich-1',
			title: 'Immich',
			defaultSpan: 4,
			defaultEnabled: true,
			defaultConfig: { widgetId: 'immich-1' }
		}
	];
	const saved = [
		{ id: 'service-widget-immich-1', enabled: true, span: 6 },
		{ id: 'notes', enabled: true, span: 4 },
		{ id: 'system-telemetry', enabled: true, span: 12 }
	];
	const widgets = enabledDashboardWidgets(saved, withService);
	assert.deepEqual(widgets.map((widget) => widget.id), [
		'service-widget-immich-1',
		'notes',
		'system-telemetry'
	]);
	assert.equal(widgets[0].span, 6);
	assert.deepEqual(widgets[0].config, { widgetId: 'immich-1' });

	const moved = moveWidget(saved, 'service-widget-immich-1', 1, withService);
	assert.deepEqual(moved.map((row) => row.id), [
		'notes',
		'service-widget-immich-1',
		'system-telemetry',
		'calendar'
	]);
	assert.equal(
		setWidgetSpan(moved, 'service-widget-immich-1', 12, withService).find(
			(row) => row.id === 'service-widget-immich-1'
		).span,
		12
	);
});

test('static arrows skip service rows in Configure', () => {
	const saved = [
		{ id: 'system-telemetry', enabled: true, span: 12 },
		{ id: 'service-widget-immich-1', enabled: true, span: 4 },
		{ id: 'notes', enabled: true, span: 4 }
	];
	const moved = moveWidget(saved, 'system-telemetry', 1, definitions);
	assert.deepEqual(
		moved.filter((row) => !row.id.startsWith('service-widget-')).map((row) => row.id),
		['notes', 'system-telemetry', 'calendar']
	);
});
