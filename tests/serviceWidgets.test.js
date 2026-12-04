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
import { parseMinecraftAddress, pingMinecraft } from '../src/lib/server/serviceWidgets/minecraft.js';
import net from 'node:net';

test('every widget type has unique client-safe metadata', () => {
	const types = listServiceWidgetTypes();
	assert.equal(types.length, Object.keys(definitions).length);
	assert.equal(new Set(types.map((type) => type.id)).size, types.length);
	for (const type of types) {
		assert.ok(type.name, `${type.id} has a name`);
		assert.ok(type.description, `${type.id} has a description`);
		assert.match(type.icon, /^di:/, `${type.id} has an icon slug`);
		assert.ok(type.fields.some((field) => field.key === 'url' || field.key === 'slug'), `${type.id} has a target field`);
		assert.ok(type.metrics.length, `${type.id} has metrics`);
		assert.ok(type.defaultFields.length, `${type.id} has default fields`);
		for (const field of type.fields) assert.equal(typeof field.key, 'string');
		assert.equal(type.fetch, undefined, 'fetch functions do not leave the server');
	}
});

test('registry only contains allowlisted native Homepage widgets', () => {
	const allowed = new Set([
		'aiostreams',
		'aria2c',
		'atvloadly',
		'audiobookshelf',
		'authelia',
		'backrest',
		'bazarr',
		'bookorbit',
		'caddy',
		'cantinarr',
		'collabora',
		'dawarich',
		'dispatcharr',
		'dozzle',
		'eclipse-mosquitto',
		'esphome',
		'fail2ban',
		'gluetun',
		'holm',
		'homeassistant',
		'homebox',
		'immich',
		'jellyfin',
		'lldap',
		'matterserver',
		'mealie',
		'metube',
		'minecraft',
		'muxarr',
		'nexpaper',
		'ollama',
		'ovumcy',
		'pihole',
		'pingvinshare',
		'portainer',
		'prowlarr',
		'qbittorrent',
		'radarr',
		'sabnzbd',
		'seafile',
		'seerr',
		'sonarr',
		'subgen',
		'tdarr',
		'traccar',
		'uptime-kuma',
		'uptimekuma',
		'vaultwarden',
		'ytzero',
		'yuvomi',
		'zigbee2mqtt',
		'zilean'
	]);
	for (const id of Object.keys(definitions)) {
		assert.ok(allowed.has(id), `${id} is not on the service widget allowlist`);
	}
	for (const removed of ['calendar', 'paperlessngx', 'truenas']) {
		assert.equal(definitions[removed], undefined, `${removed} must not be registered`);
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
	const definition = getServiceWidgetDefinition('bazarr');
	const fetch = async () => ({
		ok: true,
		status: 200,
		text: async () => JSON.stringify({ total: 4 })
	});
	const result = await testServiceWidget(definition, { url: 'https://bazarr.example.com', key: 'x' }, fetch);
	assert.match(result.message, /2 metrics/);
});

test('Dispatcharr logs in, then reads channels and active streams', async () => {
	const calls = [];
	const fetch = async (url, options) => {
		calls.push({ url, options });
		if (url.endsWith('/api/accounts/token/')) {
			return { ok: true, status: 200, text: async () => JSON.stringify({ access: 'token-1' }) };
		}
		if (url.endsWith('/api/channels/channels/')) {
			return { ok: true, status: 200, text: async () => JSON.stringify([{}, {}, {}]) };
		}
		return { ok: true, status: 200, text: async () => JSON.stringify({ count: 2, channels: [] }) };
	};
	const result = await getServiceWidgetDefinition('dispatcharr').fetch({
		config: { url: 'http://dispatcharr:9191', username: 'admin', password: 'secret' },
		fetch
	});
	assert.equal(result.values.channels, '3');
	assert.equal(result.values.streams, '2');
	assert.equal(calls[0].url, 'http://dispatcharr:9191/api/accounts/token/');
	assert.equal(calls[1].options.headers.Authorization, 'Bearer token-1');
});

test('ESPHome counts online, offline and unknown devices', async () => {
	const calls = [];
	const fetch = async (url, options) => {
		calls.push({ url, options });
		return {
			ok: true,
			status: 200,
			text: async () => JSON.stringify({ kitchen: true, garage: false, attic: null, porch: true })
		};
	};
	const result = await getServiceWidgetDefinition('esphome').fetch({
		config: { url: 'http://esphome:6052', username: 'u', password: 'p' },
		fetch
	});
	assert.equal(result.values.online, '2');
	assert.equal(result.values.offline, '1');
	assert.equal(result.values.notOnline, '2');
	assert.equal(result.values.unknown, '1');
	assert.equal(result.values.total, '4');
	assert.equal(calls[0].url, 'http://esphome:6052/ping');
	assert.match(calls[0].options.headers.Authorization, /^Basic /);
});

test('Minecraft addresses accept hosts, ports and protocols', () => {
	assert.deepEqual(parseMinecraftAddress('minecraft.example.com'), {
		host: 'minecraft.example.com',
		port: 25565
	});
	assert.deepEqual(parseMinecraftAddress('minecraft.example.com:25566'), {
		host: 'minecraft.example.com',
		port: 25566
	});
	assert.deepEqual(parseMinecraftAddress('http://minecraft.example.com:25567'), {
		host: 'minecraft.example.com',
		port: 25567
	});
	assert.throws(() => parseMinecraftAddress(''), /required/);
	assert.throws(() => parseMinecraftAddress('minecraft.example.com:99999'), /between 1 and 65535/);
});

test('Minecraft server list ping reads the status response', async () => {
	const server = net.createServer((socket) => {
		socket.once('data', () => {
			const json = JSON.stringify({
				version: { name: '1.21' },
				players: { online: 2, max: 20 }
			});
			const body = Buffer.concat([varInt(0), varInt(Buffer.byteLength(json)), Buffer.from(json)]);
			socket.write(Buffer.concat([varInt(body.length), body]));
		});
	});
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	const { port } = server.address();
	try {
		const data = await pingMinecraft({ host: '127.0.0.1', port, timeoutMs: 2000 });
		assert.equal(data.version.name, '1.21');
		assert.equal(data.players.online, 2);
		assert.equal(typeof data.latency, 'number');
	} finally {
		await new Promise((resolve) => server.close(resolve));
	}
});

function varInt(value) {
	let remaining = Number(value) >>> 0;
	const bytes = [];
	do {
		let byte = remaining & 0x7f;
		remaining >>>= 7;
		if (remaining !== 0) byte |= 0x80;
		bytes.push(byte);
	} while (remaining !== 0);
	return Buffer.from(bytes);
}
