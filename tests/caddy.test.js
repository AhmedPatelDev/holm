// Unit tests for disk-backed Caddyfile.base management, raw per-app block
// compilation, zero-ghost-route reloads, error parsing, and Admin API client.
// Run: npm test

import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import {
	MANAGED_ROUTES_SEPARATOR,
	compileCaddyfile,
	parseCaddyErrors,
	stripManagedRoutesSection
} from '../src/lib/caddy.js';
import {
	caddyAdapt,
	caddyLoad,
	caddyTestConnection,
	parseAdminEndpoint
} from '../src/lib/server/caddy/client.js';
import {
	compileAndDeployCaddyfile,
	readOrSeedBaseCaddyfile,
	resolveBaseCaddyfilePath
} from '../src/lib/server/caddy/service.js';

const SAMPLE_BASE = `{
	admin 0.0.0.0:2019
}

(protected_proxy) {
	reverse_proxy {args[0]}
}

manual.example.com {
	respond "hello"
}
`;

test('compileCaddyfile deterministically orders enabled raw blocks and omits disabled/empty ones', () => {
	const routes = [
		{
			appId: 'sonarr',
			enabled: true,
			rawConfig: 'sonarr.example.com {\n\timport protected_proxy 10.0.0.25:8989\n}'
		},
		{
			appId: 'radarr',
			enabled: false,
			rawConfig: 'radarr.example.com {\n\timport protected_proxy 10.0.0.25:7878\n}'
		},
		{
			appId: 'jellyfin',
			enabled: true,
			rawConfig: 'jellyfin.example.com {\n\timport protected_proxy 10.0.0.4:30013\n}'
		},
		{
			appId: 'empty',
			enabled: true,
			rawConfig: '   \n\t  '
		}
	];

	const compiled = compileCaddyfile(SAMPLE_BASE, routes, { appOrder: ['jellyfin', 'sonarr', 'radarr'] });
	assert.ok(compiled.includes(MANAGED_ROUTES_SEPARATOR));
	assert.ok(compiled.includes('jellyfin.example.com'));
	assert.ok(compiled.includes('sonarr.example.com'));
	assert.ok(!compiled.includes('radarr.example.com'));
	// jellyfin appears before sonarr following appOrder
	assert.ok(compiled.indexOf('jellyfin.example.com') < compiled.indexOf('sonarr.example.com'));

	// Re-compiling from already-compiled text strips the old managed section cleanly.
	assert.equal(stripManagedRoutesSection(compiled), SAMPLE_BASE.trimEnd());
});

test('compileCaddyfile with zero enabled routes emits only Base Caddyfile (zero ghost routes)', () => {
	const compiled = compileCaddyfile(SAMPLE_BASE, [
		{ appId: 'sonarr', enabled: false, rawConfig: 'sonarr.example.com {\n\trespond "gone"\n}' }
	]);
	assert.equal(compiled, `${SAMPLE_BASE.trimEnd()}\n`);
	assert.ok(!compiled.includes(MANAGED_ROUTES_SEPARATOR));
	assert.ok(!compiled.includes('sonarr.example.com'));
});

test('readOrSeedBaseCaddyfile auto-seeds Caddyfile.base stripping managed routes and reads external SSH edits directly', () => {
	const dir = mkdtempSync(join(tmpdir(), 'holm-caddy-base-'));
	const caddyfilePath = join(dir, 'Caddyfile');
	const basePath = resolveBaseCaddyfilePath(caddyfilePath);
	assert.equal(basePath, join(dir, 'Caddyfile.base'));

	const preExistingCompiled = `${SAMPLE_BASE.trimEnd()}\n\n${MANAGED_ROUTES_SEPARATOR}\n\nold.example.com {\n\trespond "stale"\n}\n`;
	writeFileSync(caddyfilePath, preExistingCompiled, 'utf8');

	try {
		// 1. Initial read seeds Caddyfile.base automatically without the managed routes section.
		const seeded = readOrSeedBaseCaddyfile(caddyfilePath);
		assert.equal(seeded.ok, true);
		assert.equal(seeded.seeded, true);
		assert.equal(existsSync(basePath), true);
		assert.equal(seeded.content, `${SAMPLE_BASE.trimEnd()}\n`);
		assert.ok(!seeded.content.includes('old.example.com'));
		assert.equal(readFileSync(basePath, 'utf8'), seeded.content);

		// 2. External SSH edit to Caddyfile.base is picked up immediately on next read.
		const sshEdited = `${SAMPLE_BASE.trimEnd()}\n\nssh-added.example.com {\n\trespond "from-ssh"\n}\n`;
		writeFileSync(basePath, sshEdited, 'utf8');
		const reloaded = readOrSeedBaseCaddyfile(caddyfilePath);
		assert.equal(reloaded.ok, true);
		assert.equal(reloaded.seeded, false);
		assert.equal(reloaded.content, sshEdited);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test('parseCaddyErrors extracts line numbers and warnings from JSON and text responses', () => {
	const jsonErr = JSON.stringify({
		error: 'adapting config using caddyfile: Caddyfile:42 - Error during parsing: unrecognized directive: bad_dir'
	});
	const parsed = parseCaddyErrors(jsonErr);
	assert.equal(parsed.errors.length, 1);
	assert.equal(parsed.errors[0].line, 42);
	assert.match(parsed.errors[0].message, /unrecognized directive/);

	const withWarnings = JSON.stringify({
		result: {},
		warnings: [{ line: 12, message: 'input is not formatted with caddy fmt' }]
	});
	const parsedWarn = parseCaddyErrors(withWarnings);
	assert.equal(parsedWarn.errors.length, 0);
	assert.equal(parsedWarn.warnings.length, 1);
	assert.equal(parsedWarn.warnings[0].line, 12);
});

test('parseAdminEndpoint accepts TCP URLs and Unix sockets, rejects invalid schemes', () => {
	const tcp = parseAdminEndpoint('http://host.docker.internal:2019');
	assert.equal(tcp.kind, 'http');
	assert.equal(tcp.origin, 'http://0.0.0.0:2019');
	assert.deepEqual(tcp.origins, [
		'http://0.0.0.0:2019',
		'http://host.docker.internal:2019',
		'http://localhost:2019'
	]);

	const local = parseAdminEndpoint('http://127.0.0.1:2019');
	assert.equal(local.origin, 'http://127.0.0.1:2019');

	const unix = parseAdminEndpoint('unix:///run/caddy/admin.sock');
	assert.equal(unix.kind, 'unix');
	assert.equal(unix.socketPath, '/run/caddy/admin.sock');

	assert.throws(() => parseAdminEndpoint('ftp://caddy:2019'), /Unsupported Caddy endpoint scheme/);
});

test('Admin API client falls back cleanly when Caddy rejects an Origin with 403', async () => {
	const seenOrigins = [];
	const server = http.createServer((req, res) => {
		seenOrigins.push(req.headers.origin);
		if (req.headers.origin !== `http://0.0.0.0:${server.address().port}`) {
			res.writeHead(403, { 'content-type': 'text/plain' });
			res.end(`client is not allowed to access from origin '${req.headers.origin}'`);
			return;
		}
		res.writeHead(200, { 'content-type': 'application/json' });
		res.end(JSON.stringify({ apps: {} }));
	});
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	const { port } = server.address();
	try {
		const res = await caddyTestConnection(`http://127.0.0.1:${port}`);
		assert.equal(res.ok, true);
		assert.equal(seenOrigins.at(-1), `http://0.0.0.0:${port}`);
	} finally {
		await new Promise((resolve) => server.close(resolve));
	}
});

test('Admin API client sends proper headers to /config/, /adapt, and /load', async () => {
	const received = [];
	const server = http.createServer((req, res) => {
		let body = '';
		req.setEncoding('utf8');
		req.on('data', (chunk) => (body += chunk));
		req.on('end', () => {
			received.push({
				method: req.method,
				url: req.url,
				contentType: req.headers['content-type'],
				cacheControl: req.headers['cache-control'],
				body
			});
			if (req.url === '/config/') {
				res.writeHead(200, { 'content-type': 'application/json' });
				res.end(JSON.stringify({ apps: { http: { servers: { srv0: {} } } } }));
				return;
			}
			if (req.url === '/adapt') {
				if (body.includes('INVALID_DIRECTIVE')) {
					res.writeHead(400, { 'content-type': 'application/json' });
					res.end(JSON.stringify({ error: 'Caddyfile:3: unrecognized directive: INVALID_DIRECTIVE' }));
					return;
				}
				res.writeHead(200, { 'content-type': 'application/json' });
				res.end(JSON.stringify({ result: { apps: {} }, warnings: [] }));
				return;
			}
			if (req.url === '/load') {
				res.writeHead(200, { 'content-type': 'application/json' });
				res.end('');
				return;
			}
			res.writeHead(404);
			res.end();
		});
	});

	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	const { port } = server.address();
	const adminUrl = `http://127.0.0.1:${port}`;

	try {
		const conn = await caddyTestConnection(adminUrl);
		assert.equal(conn.ok, true);
		assert.equal(conn.serversCount, 1);

		const adapted = await caddyAdapt('example.com {\n\trespond "ok"\n}\n', adminUrl);
		assert.equal(adapted.ok, true);

		await assert.rejects(
			() => caddyAdapt('example.com {\n\tINVALID_DIRECTIVE\n}\n', adminUrl),
			(err) => err.status === 422 && err.errors[0]?.line === 3
		);

		const loaded = await caddyLoad('example.com {\n\trespond "ok"\n}\n', adminUrl);
		assert.equal(loaded.ok, true);

		const adaptReq = received.find((r) => r.url === '/adapt');
		assert.equal(adaptReq.contentType, 'text/caddyfile');

		const loadReq = received.find((r) => r.url === '/load');
		assert.equal(loadReq.contentType, 'text/caddyfile');
		assert.equal(loadReq.cacheControl, 'must-revalidate');
	} finally {
		await new Promise((resolve) => server.close(resolve));
	}
});

test('compileAndDeployCaddyfile reads Caddyfile.base from disk, writes .bak, rolls back on /load failure, and removes last route cleanly', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'holm-caddy-'));
	const caddyfilePath = join(dir, 'Caddyfile');
	const basePath = resolveBaseCaddyfilePath(caddyfilePath);
	const initialContent = '# original\nexample.com {\n\trespond "old"\n}\n';
	writeFileSync(caddyfilePath, initialContent, 'utf8');
	writeFileSync(basePath, SAMPLE_BASE, 'utf8');

	try {
		// 1. /adapt failure aborts without touching disk (neither Caddyfile nor Caddyfile.base) or calling /load.
		let loadCalled = false;
		const failedAdapt = await compileAndDeployCaddyfile({
			baseCaddyfile: 'broken {\n',
			writeBase: true,
			routes: [],
			adminUrl: 'http://127.0.0.1:2019',
			caddyfilePath,
			client: {
				adapt: async () => {
					const err = new Error('Caddyfile:2: syntax error');
					err.status = 422;
					err.errors = [{ line: 2, message: 'Caddyfile:2: syntax error' }];
					throw err;
				},
				load: async () => {
					loadCalled = true;
				}
			}
		});
		assert.equal(failedAdapt.ok, false);
		assert.equal(failedAdapt.stage, 'adapt');
		assert.equal(loadCalled, false);
		assert.equal(readFileSync(caddyfilePath, 'utf8'), initialContent);
		assert.equal(readFileSync(basePath, 'utf8'), SAMPLE_BASE);
		assert.equal(existsSync(`${caddyfilePath}.bak`), false);

		// 2. /load failure rolls back BOTH Caddyfile and Caddyfile.base on disk.
		const failedLoad = await compileAndDeployCaddyfile({
			baseCaddyfile: `${SAMPLE_BASE}\nnew.example.com {\n\trespond "new"\n}\n`,
			writeBase: true,
			routes: [],
			adminUrl: 'http://127.0.0.1:2019',
			caddyfilePath,
			client: {
				adapt: async () => ({ ok: true, warnings: [] }),
				load: async () => {
					throw new Error('port 443 already in use');
				}
			}
		});
		assert.equal(failedLoad.ok, false);
		assert.equal(failedLoad.stage, 'load');
		assert.equal(failedLoad.rolledBack, true);
		assert.equal(readFileSync(caddyfilePath, 'utf8'), initialContent);
		assert.equal(readFileSync(basePath, 'utf8'), SAMPLE_BASE);

		// 3. Omitting baseCaddyfile reads Caddyfile.base fresh from disk and deploys app raw blocks.
		let loadedPayload = '';
		const okDeploy = await compileAndDeployCaddyfile({
			routes: [
				{
					appId: 'jellyfin',
					enabled: true,
					rawConfig: 'jellyfin.ahmedpatel.dev {\n\timport protected_proxy 10.0.0.4:30013\n}'
				}
			],
			adminUrl: 'http://127.0.0.1:2019',
			caddyfilePath,
			client: {
				adapt: async () => ({ ok: true, warnings: [] }),
				load: async (text) => {
					loadedPayload = text;
					return { ok: true };
				}
			}
		});
		assert.equal(okDeploy.ok, true);
		assert.equal(readFileSync(`${caddyfilePath}.bak`, 'utf8'), initialContent);
		assert.equal(readFileSync(caddyfilePath, 'utf8'), loadedPayload);
		assert.ok(loadedPayload.includes(MANAGED_ROUTES_SEPARATOR));
		assert.ok(loadedPayload.includes('import protected_proxy 10.0.0.4:30013'));

		// 4. Disabling/removing the last app route compiles ONLY Caddyfile.base and calls /load (zero ghosts).
		let reloadCount = 0;
		const clearedDeploy = await compileAndDeployCaddyfile({
			routes: [],
			adminUrl: 'http://127.0.0.1:2019',
			caddyfilePath,
			client: {
				adapt: async () => ({ ok: true, warnings: [] }),
				load: async (text) => {
					reloadCount += 1;
					loadedPayload = text;
					return { ok: true };
				}
			}
		});
		assert.equal(clearedDeploy.ok, true);
		assert.equal(reloadCount, 1);
		assert.equal(loadedPayload, SAMPLE_BASE);
		assert.equal(readFileSync(caddyfilePath, 'utf8'), SAMPLE_BASE);
		assert.ok(!loadedPayload.includes('jellyfin.ahmedpatel.dev'));
		assert.ok(!loadedPayload.includes(MANAGED_ROUTES_SEPARATOR));
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
