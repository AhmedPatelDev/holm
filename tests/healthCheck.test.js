// Unit tests for the admin-only health_check parser and config validation.
// Run: npm test

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
	healthCheckAppsError,
	healthCheckError,
	parseHealthCheck
} from '../src/lib/healthCheck.js';
import { validateConfigObject } from '../src/lib/adminConfig.js';

test('parseHealthCheck: bare IP, host:port and http(s) URL', () => {
	assert.deepEqual(parseHealthCheck('10.0.0.4'), { kind: 'icmp', host: '10.0.0.4' });
	assert.deepEqual(parseHealthCheck('10.0.0.4:8080'), { kind: 'tcp', host: '10.0.0.4', port: 8080 });
	assert.deepEqual(parseHealthCheck('https://app.example.com/health'), {
		kind: 'http',
		url: 'https://app.example.com/health'
	});
	assert.deepEqual(parseHealthCheck('[::1]:8080'), { kind: 'tcp', host: '::1', port: 8080 });
	assert.deepEqual(parseHealthCheck('::1'), { kind: 'icmp', host: '::1' });
});

test('parseHealthCheck: docker:// container names', () => {
	assert.deepEqual(parseHealthCheck('docker://fail2ban'), { kind: 'docker', name: 'fail2ban' });
	assert.deepEqual(parseHealthCheck('docker://gluetun'), { kind: 'docker', name: 'gluetun' });
	assert.deepEqual(parseHealthCheck('docker://my.container_1'), {
		kind: 'docker',
		name: 'my.container_1'
	});
	assert.equal(parseHealthCheck('docker://'), null);
	assert.equal(parseHealthCheck('docker://bad/name'), null);
	assert.equal(parseHealthCheck('docker://bad name'), null);
});

test('parseHealthCheck: blanks are disabled, junk is rejected', () => {
	assert.equal(parseHealthCheck(''), null);
	assert.equal(parseHealthCheck('   '), null);
	assert.equal(parseHealthCheck('ftp://example.com'), null);
	assert.equal(parseHealthCheck('10.0.0.4:0'), null);
	assert.equal(parseHealthCheck('10.0.0.4:70000'), null);
	assert.equal(parseHealthCheck('10.0.0.4:http'), null);
	assert.equal(parseHealthCheck('10.0.0.4:80:90'), null);
	assert.equal(parseHealthCheck('-f'), null);
	assert.equal(parseHealthCheck('host/path'), null);
	assert.equal(parseHealthCheck(42), null);
});

test('healthCheckError: only a malformed value is an error', () => {
	assert.equal(healthCheckError(undefined), null);
	assert.equal(healthCheckError(''), null);
	assert.equal(healthCheckError('10.0.0.4:8080'), null);
	assert.match(healthCheckError('nope:port'), /IP address, host:port/);
	assert.match(healthCheckError(42), /IP address, host:port/);
});

test('healthCheckAppsError names the app with a bad target', () => {
	assert.equal(healthCheckAppsError([{ id: 'ok', health_check: '10.0.0.4' }]), null);
	assert.match(
		healthCheckAppsError([{ id: 'bad', health_check: 'nope:port' }]),
		/apps "bad": health_check/
	);
});

test('the Config editor schema accepts valid health_check and rejects bad ones', () => {
	const valid = validateConfigObject({
		apps: [{ id: 'a', name: 'A', url: 'https://a.example.com', health_check: '10.0.0.4:8080' }]
	});
	assert.deepEqual(valid, []);

	const invalid = validateConfigObject({
		apps: [{ id: 'a', name: 'A', url: 'https://a.example.com', health_check: 'not a target' }]
	});
	assert.equal(invalid.length, 1);
	assert.match(invalid[0].message, /health_check must be an IP address, host:port/);
});
