// Unit tests for the admin-managed service widget registry and parsers.
// Run: npm test

import { test } from 'node:test';
import assert from 'node:assert/strict';
import definitions from '../src/lib/server/serviceWidgets/definitions.js';
import {
	getServiceWidgetDefinition,
	listServiceWidgetTypes,
	mergeWidgetSecrets,
	metricsFromResult,
	normalizeVisibleFields,
	redactWidgetConfig,
	testServiceWidget,
	validateWidgetConfig,
	REDACTED
} from '../src/lib/server/serviceWidgets/registry.js';
import { normalizeBaseUrl, parseExtraHeaders, WidgetError } from '../src/lib/server/serviceWidgets/http.js';
import { calendarSummary, parseEvents } from '../src/lib/server/serviceWidgets/ical.js';

test('every widget type has unique client-safe metadata', () => {
	const types = listServiceWidgetTypes();
	assert.equal(types.length, Object.keys(definitions).length);
	assert.equal(new Set(types.map((type) => type.id)).size, types.length);
	for (const type of types) {
		assert.ok(type.name, `${type.id} has a name`);
		assert.ok(type.description, `${type.id} has a description`);
		assert.ok(type.fields.some((field) => field.key === 'url' || field.key === 'slug'), `${type.id} has a target field`);
		assert.ok(type.metrics.length, `${type.id} has metrics`);
		assert.ok(type.defaultFields.length, `${type.id} has default fields`);
		for (const field of type.fields) assert.equal(typeof field.key, 'string');
		assert.equal(type.fetch, undefined, 'fetch functions do not leave the server');
	}
});

test('visible fields are filtered to known metrics and fall back to defaults', () => {
	const immich = getServiceWidgetDefinition('immich');
	assert.deepEqual(normalizeVisibleFields(immich, ['photos', 'nope', 'photos']), ['photos']);
	assert.deepEqual(normalizeVisibleFields(immich, []), immich.defaultFields);
});

test('widget config validates required fields and normalizes values', () => {
	const immich = getServiceWidgetDefinition('immich');
	assert.throws(() => validateWidgetConfig(immich, {}), /URL is required/);
	assert.throws(
		() => validateWidgetConfig(immich, { url: 'ftp://photos.example.com', key: 'x' }),
		/URL must start with http/
	);
	const clean = validateWidgetConfig(immich, {
		url: 'https://photos.example.com///',
		key: 'secret',
		version: '9'
	});
	assert.equal(clean.url, 'https://photos.example.com');
	assert.equal(clean.key, 'secret');
	assert.equal(clean.version, '1');
});

test('secrets are redacted for the admin response and restored on save', () => {
	const immich = getServiceWidgetDefinition('immich');
	const stored = { url: 'https://photos.example.com', key: 'real-key', version: '2' };
	const redacted = redactWidgetConfig(immich, stored);
	assert.equal(redacted.key, REDACTED);
	assert.equal(redacted.url, stored.url);
	const merged = mergeWidgetSecrets(immich, { ...redacted, url: 'https://new.example.com' }, stored);
	assert.equal(merged.key, 'real-key');
	assert.equal(merged.url, 'https://new.example.com');
});

test('metrics keep definition order, labels and selected fields', () => {
	const immich = getServiceWidgetDefinition('immich');
	const result = {
		values: { users: '3', photos: 1234, videos: 56, storage: '118 MiB' },
		labels: { users: 'People' }
	};
	assert.deepEqual(metricsFromResult(immich, ['storage', 'photos', 'users'], result), [
		{ key: 'users', label: 'People', value: '3' },
		{ key: 'photos', label: 'Photos', value: '1234' },
		{ key: 'storage', label: 'Storage', value: '118 MiB' }
	]);
});

test('normalizeBaseUrl only accepts http(s) origins and paths', () => {
	assert.equal(normalizeBaseUrl('http://immich:2283/'), 'http://immich:2283');
	assert.throws(() => normalizeBaseUrl('file:///etc/passwd'), WidgetError);
	assert.throws(() => normalizeBaseUrl('not a url'), WidgetError);
});

test('extra headers must be a JSON object of string values', () => {
	assert.deepEqual(parseExtraHeaders('{"X-Test":"yes"}'), { 'X-Test': 'yes' });
	assert.deepEqual(parseExtraHeaders({ 'X-Test': 'yes' }), { 'X-Test': 'yes' });
	assert.throws(() => parseExtraHeaders('not json'), /JSON object/);
	assert.throws(() => parseExtraHeaders('["x"]'), /JSON object/);
	assert.throws(() => parseExtraHeaders('{"X-Test":1}'), /string values/);
});

test('Immich v2 fetches server version and statistics with its API key', async () => {
	const calls = [];
	const fetch = async (url, options) => {
		calls.push({ url, options });
		const body = url.endsWith('/api/server/version')
			? { major: 1, minor: 120 }
			: { photos: 1234, videos: 56, usage: 123456789, usageByUser: [{}, {}, {}] };
		return { ok: true, status: 200, text: async () => JSON.stringify(body) };
	};
	const result = await getServiceWidgetDefinition('immich').fetch({
		config: { url: 'http://immich:2283', key: 'test-key', version: '2' },
		fetch
	});
	assert.equal(result.values.users, '3');
	assert.equal(result.values.photos, '1,234');
	assert.equal(result.values.videos, '56');
	assert.equal(result.values.storage, '118 MiB');
	assert.equal(calls.length, 2);
	assert.ok(calls.every((call) => call.options.headers['x-api-key'] === 'test-key'));
	assert.equal(calls[0].url, 'http://immich:2283/api/server/version');
});

test('Backrest reads planSummaries from the dashboard response', async () => {
	const fetch = async () => ({
		ok: true,
		status: 200,
		text: async () =>
			JSON.stringify({
				planSummaries: [
					{
						recentBackups: { status: ['STATUS_SUCCESS'] },
						backupsSuccessLast30days: 2,
						backupsFailed30days: 1,
						bytesAddedLast30days: 2048
					},
					{
						recentBackups: { status: ['STATUS_ERROR'] },
						backupsSuccessLast30days: 1,
						backupsFailed30days: 3,
						bytesAddedLast30days: 1024
					}
				]
			})
	});
	const result = await getServiceWidgetDefinition('backrest').fetch({
		config: { url: 'http://backrest:9898', username: 'u', password: 'p' },
		fetch
	});
	assert.equal(result.values.plans, '2');
	assert.equal(result.values.successLatest, '1');
	assert.equal(result.values.failureLatest, '1');
	assert.equal(result.values.success30, '3');
	assert.equal(result.values.failure30, '4');
	assert.equal(result.values.added30, '3 KiB');
});

test('Audiobookshelf uses the stats already returned with each library', async () => {
	const calls = [];
	const fetch = async (url) => {
		calls.push(url);
		return {
			ok: true,
			status: 200,
			text: async () =>
				JSON.stringify([
					{ id: 'books', mediaType: 'book', stats: { totalItems: 12, totalDuration: 7200 } },
					{ id: 'podcasts', mediaType: 'podcast', stats: { totalItems: 3, totalDuration: 3600 } }
				])
		};
	};
	const result = await getServiceWidgetDefinition('audiobookshelf').fetch({
		config: { url: 'http://abs:13378', key: 'x' },
		fetch
	});
	assert.equal(result.values.books, '12');
	assert.equal(result.values.podcasts, '3');
	assert.equal(result.values.bookDuration, '2h');
	assert.equal(result.values.podcastDuration, '1h');
	assert.deepEqual(calls, ['http://abs:13378/api/libraries']);
});

test('qBittorrent can authenticate with an API key without logging in', async () => {
	const calls = [];
	const fetch = async (url, options) => {
		calls.push({ url, options });
		return {
			ok: true,
			status: 200,
			json: async () => [{ dlspeed: 1024, upspeed: 2048, progress: 1, state: 'stalledUP' }]
		};
	};
	const result = await getServiceWidgetDefinition('qbittorrent').fetch({
		config: { url: 'http://qbt:8080', key: 'api-key' },
		fetch
	});
	assert.equal(result.values.complete, '1');
	assert.equal(result.values.download, '1 KiB/s');
	assert.equal(result.values.upload, '2 KiB/s');
	assert.equal(calls.length, 1);
	assert.equal(calls[0].url, 'http://qbt:8080/api/v2/torrents/info');
	assert.equal(calls[0].options.headers.Authorization, 'Bearer api-key');
});

test('a widget test reports a useful metric count', async () => {
	const definition = getServiceWidgetDefinition('paperlessngx');
	const fetch = async () => ({
		ok: true,
		status: 200,
		text: async () => JSON.stringify({ documents_inbox: 4, documents_total: 120 })
	});
	const result = await testServiceWidget(definition, { url: 'https://paperless.example.com', key: 'x' }, fetch);
	assert.match(result.message, /2 metrics/);
});

test('iCalendar events parse all-day, timed and recurring entries', () => {
	const ics = [
		'BEGIN:VCALENDAR',
		'BEGIN:VEVENT',
		'DTSTART;VALUE=DATE:20261204',
		'SUMMARY:All day\\, with comma',
		'END:VEVENT',
		'BEGIN:VEVENT',
		'DTSTART:20261204T100000Z',
		'DTEND:20261204T103000Z',
		'SUMMARY:Standup',
		'LOCATION:Room 1',
		'END:VEVENT',
		'BEGIN:VEVENT',
		'DTSTART:20261204T120000Z',
		'DURATION:PT30M',
		'SUMMARY:Daily',
		'RRULE:FREQ=DAILY;COUNT=3',
		'END:VEVENT',
		'END:VCALENDAR'
	].join('\r\n');
	const events = parseEvents(ics, {
		windowStart: new Date('2026-12-04T00:00:00Z'),
		windowEnd: new Date('2026-12-10T00:00:00Z')
	});
	const standup = events.find((event) => event.summary === 'Standup');
	assert.equal(standup.start.toISOString(), '2026-12-04T10:00:00.000Z');
	assert.equal(standup.end.toISOString(), '2026-12-04T10:30:00.000Z');
	assert.equal(standup.location, 'Room 1');
	assert.ok(events.some((event) => event.allDay && event.summary === 'All day, with comma'));
	assert.equal(events.filter((event) => event.summary === 'Daily').length, 3);
});

test('calendar summary counts today, the next week and the next event', () => {
	const now = new Date('2026-12-04T09:00:00Z');
	const events = [
		{ start: new Date('2026-12-04T10:00:00Z'), end: new Date('2026-12-04T11:00:00Z') },
		{ start: new Date('2026-12-05T10:00:00Z'), end: new Date('2026-12-05T11:00:00Z') },
		{ start: new Date('2026-12-20T10:00:00Z'), end: new Date('2026-12-20T11:00:00Z') },
		{ start: new Date('2026-12-03T10:00:00Z'), end: new Date('2026-12-03T11:00:00Z') }
	];
	const summary = calendarSummary(events, now);
	assert.equal(summary.next, events[0]);
	assert.equal(summary.today, 1);
	assert.equal(summary.week, 2);
});
