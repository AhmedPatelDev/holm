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
