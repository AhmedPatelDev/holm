import http from 'http';
import { json } from '@sveltejs/kit';
import { isAdmin } from '$lib/server/appAccess.js';
import { getSessionUser } from '$lib/server/session.js';

const DOCKER_SOCKET = '/var/run/docker.sock';
const TIMEOUT_MS = 2_000;

function gate({ cookies, url }) {
	const user = getSessionUser(cookies, url);
	if (!user) return { response: json({ error: 'Unauthorized' }, { status: 401 }) };
	if (!isAdmin(user)) return { response: json({ error: 'Forbidden' }, { status: 403 }) };
	return { user };
}

function listDockerContainers() {
	return new Promise((resolve) => {
		let settled = false;
		const finish = (value) => {
			if (settled) return;
			settled = true;
			resolve(value);
		};

		const req = http.request(
			{
				socketPath: DOCKER_SOCKET,
				path: '/containers/json?all=1',
				method: 'GET',
				timeout: TIMEOUT_MS,
				headers: { accept: 'application/json' }
			},
			(res) => {
				let body = '';
				res.setEncoding('utf8');
				res.on('data', (chunk) => {
					if (body.length < 2_000_000) body += chunk;
				});
				res.on('error', () => finish({ available: false, containers: [] }));
				res.on('end', () => {
					if (res.statusCode !== 200) return finish({ available: false, containers: [] });
					try {
						const parsed = JSON.parse(body);
						if (!Array.isArray(parsed)) return finish({ available: false, containers: [] });
						const containers = parsed
							.map((item) => {
								const rawName = Array.isArray(item?.Names) ? item.Names[0] : '';
								const name = String(rawName || '').replace(/^\/+/, '').trim();
								if (!name) return null;
								return {
									name,
									state: typeof item?.State === 'string' ? item.State : '',
									image: typeof item?.Image === 'string' ? item.Image : ''
								};
							})
							.filter(Boolean)
							.sort((a, b) => a.name.localeCompare(b.name));
						finish({ available: true, containers });
					} catch {
						finish({ available: false, containers: [] });
					}
				});
			}
		);

		req.on('timeout', () => {
			req.destroy();
			finish({ available: false, containers: [] });
		});
		req.on('error', () => finish({ available: false, containers: [] }));
		req.end();
	});
}

export async function GET(event) {
	const { response } = gate(event);
	if (response) return response;
	const result = await listDockerContainers();
	return json(result, { headers: { 'cache-control': 'no-store' } });
}
