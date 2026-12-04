// Unit tests for Caddyfile snippet introspection, route compilation,
// error parsing, Admin API client, and the validate → backup → write → reload pipeline.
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
	effectiveUseReverseProxy,
	formatSnippetSignature,
	parseCaddyErrors,
	parseSnippets,
	renderRouteBlock,
	stripManagedRoutesSection,
	suggestDomainFromUrl,
	suggestUpstreamFromApp,
	validateRoutes
} from '../src/lib/caddy.js';
import {
	caddyAdapt,
	caddyLoad,
	caddyTestConnection,
	parseAdminEndpoint
} from '../src/lib/server/caddy/client.js';
import {
	compileAndDeployCaddyfile,
	importExistingCaddyfile
} from '../src/lib/server/caddy/service.js';

const SAMPLE_BASE = `{
	email admin@example.com
}

(logging) {
	log {
		output stdout
	}
}

(authelia) {
	forward_auth authelia:9091 {
		uri /api/authz/forward-auth
	}
}

(proxy) {
	reverse_proxy {args[0]}
}

(protected_proxy) {
	import logging
	import authelia
	reverse_proxy {args[0]}
}

(legacy_two_arg) {
	# reverse_proxy in a comment must not count as includesProxy
	header {args.0} {args.1}
}

(tls_insecure) {
	transport http {
		tls_insecure_skip_verify
	}
}

manual.example.com {
	respond "hello"
}
`;

test('parseSnippets discovers top-level snippets, arg counts (new & legacy) and includesProxy', () => {
	const snippets = parseSnippets(SAMPLE_BASE);
	assert.deepEqual(
		snippets.map((s) => [s.name, s.argCount, s.includesProxy, formatSnippetSignature(s)]),
		[
			['logging', 0, false, 'logging (0 args)'],
			['authelia', 0, false, 'authelia (0 args)'],
			['proxy', 1, true, 'proxy (1 arg)'],
			['protected_proxy', 1, true, 'protected_proxy (1 arg)'],
			['legacy_two_arg', 2, false, 'legacy_two_arg (2 args)'],
			['tls_insecure', 0, false, 'tls_insecure (0 args)']
		]
	);
});

test('renderRouteBlock handles parameterized proxy snippet and auto-hides standalone reverse_proxy', () => {
	const snippets = parseSnippets(SAMPLE_BASE);
	const route = {
		id: 'r1',
		appId: 'sonarr',
		enabled: true,
		domain: 'sonarr.ahmedpatel.dev',
		imports: [{ snippet: 'protected_proxy', args: ['10.0.0.25:8989'] }],
		useReverseProxy: null,
		upstream: '10.0.0.25:8989',
		tlsInsecure: false,
		extraDirectives: ''
	};

	assert.equal(effectiveUseReverseProxy(route, snippets), false);
	assert.equal(
		renderRouteBlock(route, snippets),
		'sonarr.ahmedpatel.dev {\n\timport protected_proxy 10.0.0.25:8989\n}'
	);
});

test('renderRouteBlock handles mixin snippets + standalone reverse_proxy + tls_insecure_skip_verify + extra directives', () => {
	const snippets = parseSnippets(SAMPLE_BASE);
	const route = {
		id: 'r2',
		appId: 'proxmox',
		enabled: true,
		domain: 'proxmox.ahmedpatel.dev',
		imports: [
			{ snippet: 'logging', args: [] },
			{ snippet: 'authelia', args: [] }
		],
		useReverseProxy: null,
		upstream: 'https://10.0.0.10:8006',
		tlsInsecure: true,
		extraDirectives: 'encode gzip'
	};

	assert.equal(effectiveUseReverseProxy(route, snippets), true);
	assert.equal(
		renderRouteBlock(route, snippets),
		[
			'proxmox.ahmedpatel.dev {',
			'\timport logging',
			'\timport authelia',
			'\treverse_proxy https://10.0.0.10:8006 {',
			'\t\ttransport http {',
			'\t\t\ttls_insecure_skip_verify',
			'\t\t}',
			'\t}',
			'\tencode gzip',
			'}'
		].join('\n')
	);
});

test('compileCaddyfile concatenates Base, separator, and only enabled routes without duplicating', () => {
	const snippets = parseSnippets(SAMPLE_BASE);
	const routes = [
		{
			id: 'r1',
			appId: 'sonarr',
			enabled: true,
			domain: 'sonarr.ahmedpatel.dev',
			imports: [{ snippet: 'protected_proxy', args: ['10.0.0.25:8989'] }],
			useReverseProxy: null,
			upstream: ''
		},
		{
			id: 'r2',
			appId: 'radarr',
			enabled: false,
			domain: 'radarr.ahmedpatel.dev',
			imports: [{ snippet: 'protected_proxy', args: ['10.0.0.25:7878'] }],
			useReverseProxy: null,
			upstream: ''
		}
	];

	const compiled = compileCaddyfile(SAMPLE_BASE, routes, snippets);
	assert.ok(compiled.includes(MANAGED_ROUTES_SEPARATOR));
	assert.ok(compiled.includes('sonarr.ahmedpatel.dev {\n\timport protected_proxy 10.0.0.25:8989\n}'));
	assert.ok(!compiled.includes('radarr.ahmedpatel.dev'));

	// Re-compiling from already-compiled text strips the previous managed section cleanly.
	assert.equal(stripManagedRoutesSection(compiled), SAMPLE_BASE.trimEnd());
	assert.equal(compileCaddyfile(compiled, routes, snippets), compiled);
});

test('validateRoutes catches duplicate domains, missing snippet args and unknown snippets', () => {
	const snippets = parseSnippets(SAMPLE_BASE);
	const errors = validateRoutes(
		[
			{
				id: 'r1',
				appId: 'sonarr',
				enabled: true,
				domain: 'https://media.example.com',
				imports: [{ snippet: 'protected_proxy', args: ['10.0.0.25:8989'] }]
			},
			{
				id: 'r2',
				appId: 'radarr',
				enabled: true,
				domain: 'media.example.com',
				imports: [{ snippet: 'protected_proxy', args: [''] }]
			},
			{
				id: 'r3',
				appId: 'other',
				enabled: true,
				domain: 'other.example.com',
				imports: [{ snippet: 'nonexistent', args: [] }]
			}
		],
		snippets,
		{ appNamesById: { sonarr: 'Sonarr', radarr: 'Radarr', other: 'Other' } }
	);

	assert.ok(errors.some((e) => /Duplicate domain "media\.example\.com".*Sonarr/.test(e.message)));
	assert.ok(errors.some((e) => /requires Arg 0/.test(e.message)));
	assert.ok(errors.some((e) => /not defined in the Base Caddyfile/.test(e.message)));
});

test('suggestDomainFromUrl and suggestUpstreamFromApp provide smart defaults', () => {
	assert.equal(suggestDomainFromUrl('https://sonarr.ahmedpatel.dev/calendar'), 'sonarr.ahmedpatel.dev');
	assert.equal(suggestDomainFromUrl('http://10.0.0.25:8989'), '');
	assert.equal(
		suggestUpstreamFromApp({ url: 'https://sonarr.ahmedpatel.dev', health_check: '10.0.0.25:8989' }),
		'10.0.0.25:8989'
	);
	assert.equal(
		suggestUpstreamFromApp({ url: 'https://10.0.0.10:8006', health_check: 'docker://pve' }),
		'https://10.0.0.10:8006'
	);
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

test('compileAndDeployCaddyfile validates before writing, writes .bak, and rolls back on /load failure', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'holm-caddy-'));
	const caddyfilePath = join(dir, 'Caddyfile');
	const initialContent = '# original\nexample.com {\n\trespond "old"\n}\n';
	writeFileSync(caddyfilePath, initialContent, 'utf8');

	try {
		// 1. /adapt failure aborts without touching disk or calling /load.
		let loadCalled = false;
		const failedAdapt = await compileAndDeployCaddyfile({
			baseCaddyfile: SAMPLE_BASE,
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
		assert.equal(existsSync(`${caddyfilePath}.bak`), false);

		// 2. /load failure restores the previous Caddyfile on disk.
		const failedLoad = await compileAndDeployCaddyfile({
			baseCaddyfile: SAMPLE_BASE,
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

		// 3. Successful deploy writes .bak, writes compiled file, and calls /load.
		let loadedPayload = '';
		const okDeploy = await compileAndDeployCaddyfile({
			baseCaddyfile: SAMPLE_BASE,
			routes: [
				{
					id: 'r1',
					appId: 'sonarr',
					enabled: true,
					domain: 'sonarr.ahmedpatel.dev',
					imports: [{ snippet: 'protected_proxy', args: ['10.0.0.25:8989'] }]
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
		assert.ok(loadedPayload.includes('import protected_proxy 10.0.0.25:8989'));

		// 4. importExistingCaddyfile strips managed routes section cleanly.
		const imported = importExistingCaddyfile(caddyfilePath);
		assert.equal(imported.ok, true);
		assert.equal(imported.content, SAMPLE_BASE.trimEnd());
		assert.equal(imported.snippets.length, 6);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
