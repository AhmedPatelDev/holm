// Server-side service widget definitions. Each definition knows how to reach
// one upstream API, which credentials it needs, and which compact metrics can
// safely be shown on a dashboard card. Credentials never leave this module.

import {
	WidgetError,
	basicAuth,
	bearer,
	joinUrl,
	normalizeBaseUrl,
	parseExtraHeaders,
	request,
	withQuery
} from './http.js';
import {
	formatBytes,
	formatClock,
	formatDuration,
	formatNumber,
	formatRate
} from './format.js';
import { calendarSummary, parseEvents } from './ical.js';

const URL_FIELD = {
	key: 'url',
	label: 'URL',
	type: 'url',
	required: true,
	placeholder: 'http://192.168.1.10:8080',
	help: 'The address Holm uses from the server, not the browser.'
};
const USERNAME_FIELD = { key: 'username', label: 'Username', type: 'text', autocomplete: 'username' };
const PASSWORD_FIELD = { key: 'password', label: 'Password', type: 'password', secret: true, autocomplete: 'current-password' };
const KEY_FIELD = { key: 'key', label: 'API key', type: 'password', secret: true };
const VERSION_V1_V2 = {
	key: 'version',
	label: 'API version',
	type: 'select',
	default: '1',
	options: [
		{ value: '1', label: 'v1 (older)' },
		{ value: '2', label: 'v2 (newer)' }
	]
};

function extraHeaders(config) {
	return parseExtraHeaders(config.headers);
}

function headers(config, extra = {}) {
	return { ...extraHeaders(config), ...extra };
}

function num(value) {
	const n = Number(value);
	return Number.isFinite(n) ? n : 0;
}

function json(value) {
	return value == null ? '—' : formatNumber(value);
}

function percent(value) {
	const n = Number(value);
	return Number.isFinite(n) ? `${n.toFixed(1).replace(/\.0$/, '')}%` : '—';
}

const definitions = {
	immich: {
		id: 'immich',
		name: 'Immich',
		description: 'Library size, users and storage from the Immich server API.',
		fields: [URL_FIELD, { ...KEY_FIELD, required: true }, VERSION_V1_V2],
		metrics: [
			{ key: 'users', label: 'Users' },
			{ key: 'photos', label: 'Photos' },
			{ key: 'videos', label: 'Videos' },
			{ key: 'storage', label: 'Storage' }
		],
		defaultFields: ['users', 'photos', 'videos', 'storage'],
		async fetch({ config, fetch }) {
			const base = normalizeBaseUrl(config.url);
			const version = Number(config.version || 1);
			const auth = headers(config, { 'x-api-key': config.key || '' });
			const versionData = await request(
				fetch,
				joinUrl(base, version === 2 ? '/api/server/version' : '/api/server-info/version'),
				{ headers: auth }
			);
			let statsPath = version === 2 ? '/api/server/statistics' : '/api/server-info/stats';
			if (version === 1) {
				const major = num(versionData?.major);
				const minor = num(versionData?.minor);
				if (major > 1 || (major === 1 && minor > 84)) statsPath = '/api/server-info/statistics';
			}
			const stats = await request(fetch, joinUrl(base, statsPath), { headers: auth });
			const users = Array.isArray(stats?.usageByUser) ? stats.usageByUser.length : null;
			return {
				values: {
					users: users == null ? '—' : json(users),
					photos: json(stats?.photos),
					videos: json(stats?.videos),
					storage: formatBytes(stats?.usage)
				}
			};
		}
	},

	paperlessngx: {
		id: 'paperlessngx',
		name: 'Paperless-ngx',
		description: 'Inbox and total documents from Paperless-ngx.',
		fields: [URL_FIELD, { ...KEY_FIELD, help: 'Use either an API token or a username and password.' }, USERNAME_FIELD, PASSWORD_FIELD],
		metrics: [
			{ key: 'inbox', label: 'Inbox' },
			{ key: 'total', label: 'Documents' }
		],
		defaultFields: ['inbox', 'total'],
		async fetch({ config, fetch }) {
			const base = normalizeBaseUrl(config.url);
			const auth = config.key
				? headers(config, { Authorization: `Token ${config.key}` })
				: headers(config, { Authorization: basicAuth(config.username, config.password) });
			const stats = await request(fetch, joinUrl(base, '/api/statistics/?format=json'), { headers: auth });
			return {
				values: {
					inbox: json(stats?.documents_inbox),
					total: json(stats?.documents_total)
				}
			};
		}
	},

	mealie: {
		id: 'mealie',
		name: 'Mealie',
		description: 'Recipes, categories and tags from a Mealie household.',
		fields: [URL_FIELD, { ...KEY_FIELD, required: true, label: 'API token' }, VERSION_V1_V2],
		metrics: [
			{ key: 'recipes', label: 'Recipes' },
			{ key: 'users', label: 'Users' },
			{ key: 'categories', label: 'Categories' },
			{ key: 'tags', label: 'Tags' }
		],
		defaultFields: ['recipes', 'users', 'categories', 'tags'],
		async fetch({ config, fetch }) {
			const base = normalizeBaseUrl(config.url);
			const version = Number(config.version || 1);
			const stats = await request(
				fetch,
				joinUrl(base, version === 1 ? '/api/groups/statistics' : '/api/households/statistics'),
				{ headers: headers(config, { Authorization: bearer(config.key) }) }
			);
			return {
				values: {
					recipes: json(stats?.totalRecipes),
					users: json(stats?.totalUsers),
					categories: json(stats?.totalCategories),
					tags: json(stats?.totalTags)
				}
			};
		}
	},

	calendar: {
		id: 'calendar',
		name: 'Calendar (ICS)',
		description: 'Next events and the week ahead from a read-only iCalendar feed.',
		fields: [
			{ ...URL_FIELD, label: 'ICS URL', placeholder: 'https://calendar.example.com/feed.ics' },
			USERNAME_FIELD,
			PASSWORD_FIELD,
			{ key: 'headers', label: 'Extra headers (JSON)', type: 'textarea', secret: true, placeholder: '{"Authorization":"Bearer …"}' }
		],
		metrics: [
			{ key: 'next', label: 'Next' },
			{ key: 'today', label: 'Today' },
			{ key: 'week', label: 'Next 7 days' }
		],
		defaultFields: ['next', 'today', 'week'],
		async fetch({ config, fetch }) {
			const base = normalizeBaseUrl(config.url);
			const auth = config.username || config.password
				? headers(config, { Authorization: basicAuth(config.username, config.password) })
				: extraHeaders(config);
			const text = await request(fetch, base, { headers: auth, expect: 'text' });
			if (!/BEGIN:VCALENDAR/i.test(text)) throw new WidgetError('The URL did not return an iCalendar feed');
			const now = new Date();
			const events = parseEvents(text, {
				windowStart: new Date(now.getTime() - 86400000),
				windowEnd: new Date(now.getTime() + 14 * 86400000)
			});
			const summary = calendarSummary(events, now);
			let next = 'None';
			if (summary.next) {
				const event = summary.next;
				const tomorrow = new Date(now);
				tomorrow.setDate(tomorrow.getDate() + 1);
				const isToday = event.start.toDateString() === now.toDateString();
				const isTomorrow = event.start.toDateString() === tomorrow.toDateString();
				const day = isToday
					? 'Today'
					: isTomorrow
						? 'Tomorrow'
						: event.start.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
				const when = event.allDay ? day : day === 'Today' ? formatClock(event.start.getTime()) : `${day} ${formatClock(event.start.getTime())}`;
				next = `${when} · ${event.summary}`;
			}
			return { values: { next, today: json(summary.today), week: json(summary.week) } };
		},
		async test({ config, fetch }) {
			const base = normalizeBaseUrl(config.url);
			const auth = config.username || config.password
				? headers(config, { Authorization: basicAuth(config.username, config.password) })
				: extraHeaders(config);
			const text = await request(fetch, base, { headers: auth, expect: 'text' });
			if (!/BEGIN:VCALENDAR/i.test(text)) throw new WidgetError('The URL did not return an iCalendar feed');
			const events = parseEvents(text);
			return { message: `Calendar feed parsed (${events.length} upcoming event${events.length === 1 ? '' : 's'}).` };
		}
	},

	homebox: {
		id: 'homebox',
		name: 'Homebox',
		description: 'Items, locations and insured value from Homebox.',
		fields: [URL_FIELD, { ...USERNAME_FIELD, required: true }, { ...PASSWORD_FIELD, required: true }],
		metrics: [
			{ key: 'items', label: 'Items' },
			{ key: 'locations', label: 'Locations' },
			{ key: 'labels', label: 'Labels' },
			{ key: 'users', label: 'Users' },
			{ key: 'warranty', label: 'Warranty' },
			{ key: 'value', label: 'Value' }
		],
		defaultFields: ['items', 'locations', 'value'],
		async fetch({ config, fetch }) {
			const base = normalizeBaseUrl(config.url);
			const login = await request(fetch, joinUrl(base, '/api/v1/users/login'), {
				method: 'POST',
				headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
				body: new URLSearchParams({ username: config.username || '', password: config.password || '' }).toString()
			});
			if (!login?.token) throw new WidgetError('Homebox did not return a login token');
			const auth = headers(config, { Authorization: String(login.token) });
			const [stats, group] = await Promise.all([
				request(fetch, joinUrl(base, '/api/v1/groups/statistics'), { headers: auth }),
				request(fetch, joinUrl(base, '/api/v1/groups'), { headers: auth })
			]);
			const currency = group?.currency || 'USD';
			let value = '—';
			if (Number.isFinite(Number(stats?.totalItemPrice))) {
				try {
					value = new Intl.NumberFormat('en-US', { style: 'currency', currency, maximumFractionDigits: 0 }).format(
						Number(stats.totalItemPrice)
					);
				} catch {
					value = formatNumber(stats.totalItemPrice);
				}
			}
			return {
				values: {
					items: json(stats?.totalItems),
					locations: json(stats?.totalLocations),
					labels: json(stats?.totalLabels),
					users: json(stats?.totalUsers),
					warranty: json(stats?.totalWithWarranty),
					value
				}
			};
		}
	},

	radarr: {
		id: 'radarr',
		name: 'Radarr',
		description: 'Movie library, wanted titles and the download queue.',
		fields: [URL_FIELD, { ...KEY_FIELD, required: true }, { key: 'enableQueue', label: 'Show queue count', type: 'boolean', default: true }],
		metrics: [
			{ key: 'wanted', label: 'Wanted' },
			{ key: 'missing', label: 'Missing' },
			{ key: 'queued', label: 'Queued' },
			{ key: 'movies', label: 'Movies' }
		],
		defaultFields: ['wanted', 'missing', 'queued', 'movies'],
		async fetch({ config, fetch }) {
			const base = normalizeBaseUrl(config.url);
			const auth = headers(config);
			const movies = await request(fetch, withQuery(joinUrl(base, '/api/v3/movie'), { apikey: config.key }), { headers: auth });
			const queue = config.enableQueue === false
				? null
				: await request(fetch, withQuery(joinUrl(base, '/api/v3/queue/status'), { apikey: config.key }), { headers: auth });
			const list = Array.isArray(movies) ? movies : [];
			return {
				values: {
					wanted: json(list.filter((m) => m.monitored && !m.hasFile && m.isAvailable).length),
					missing: json(list.filter((m) => m.monitored && !m.hasFile).length),
					queued: queue ? json(queue.totalCount ?? queue.count ?? 0) : '—',
					movies: json(list.filter((m) => m.hasFile).length)
				}
			};
		}
	},

	sonarr: {
		id: 'sonarr',
		name: 'Sonarr',
		description: 'Series, wanted episodes and the download queue.',
		fields: [URL_FIELD, { ...KEY_FIELD, required: true }, { key: 'enableQueue', label: 'Show queue count', type: 'boolean', default: true }],
		metrics: [
			{ key: 'wanted', label: 'Wanted' },
			{ key: 'queued', label: 'Queued' },
			{ key: 'series', label: 'Series' }
		],
		defaultFields: ['wanted', 'queued', 'series'],
		async fetch({ config, fetch }) {
			const base = normalizeBaseUrl(config.url);
			const auth = headers(config);
			const [wanted, queue, series] = await Promise.all([
				request(fetch, withQuery(joinUrl(base, '/api/v3/wanted/missing'), { apikey: config.key }), { headers: auth }),
				config.enableQueue === false
					? null
					: request(fetch, withQuery(joinUrl(base, '/api/v3/queue'), { apikey: config.key }), { headers: auth }),
				request(fetch, withQuery(joinUrl(base, '/api/v3/series'), { apikey: config.key }), { headers: auth })
			]);
			return {
				values: {
					wanted: json(wanted?.totalRecords),
					queued: queue ? json(queue.totalRecords ?? 0) : '—',
					series: json(Array.isArray(series) ? series.length : 0)
				}
			};
		}
	},

	prowlarr: {
		id: 'prowlarr',
		name: 'Prowlarr',
		description: 'Indexer grab and query totals from Prowlarr.',
		fields: [URL_FIELD, { ...KEY_FIELD, required: true }],
		metrics: [
			{ key: 'grabs', label: 'Grabs' },
			{ key: 'queries', label: 'Queries' },
			{ key: 'failedGrabs', label: 'Failed grabs' },
			{ key: 'failedQueries', label: 'Failed queries' }
		],
		defaultFields: ['grabs', 'queries', 'failedGrabs', 'failedQueries'],
		async fetch({ config, fetch }) {
			const base = normalizeBaseUrl(config.url);
			const data = await request(fetch, withQuery(joinUrl(base, '/api/v1/indexerstats'), { apikey: config.key }), {
				headers: headers(config)
			});
			const indexers = Array.isArray(data?.indexers) ? data.indexers : [];
			const sum = (key) => indexers.reduce((total, item) => total + num(item?.[key]), 0);
			return {
				values: {
					grabs: json(sum('numberOfGrabs')),
					queries: json(sum('numberOfQueries')),
					failedGrabs: json(sum('numberOfFailedGrabs')),
					failedQueries: json(sum('numberOfFailedQueries'))
				}
			};
		}
	},

	bazarr: {
		id: 'bazarr',
		name: 'Bazarr',
		description: 'Missing subtitles for movies and episodes.',
		fields: [URL_FIELD, { ...KEY_FIELD, required: true }],
		metrics: [
			{ key: 'episodes', label: 'Missing episodes' },
			{ key: 'movies', label: 'Missing movies' }
		],
		defaultFields: ['episodes', 'movies'],
		async fetch({ config, fetch }) {
			const base = normalizeBaseUrl(config.url);
			const [episodes, movies] = await Promise.all([
				request(fetch, withQuery(joinUrl(base, '/api/episodes/wanted'), { apikey: config.key }), { headers: headers(config) }),
				request(fetch, withQuery(joinUrl(base, '/api/movies/wanted'), { apikey: config.key }), { headers: headers(config) })
			]);
			return { values: { episodes: json(episodes?.total), movies: json(movies?.total) } };
		}
	},

	tdarr: {
		id: 'tdarr',
		name: 'Tdarr',
		description: 'Transcode queue, processed files and space saved.',
		fields: [URL_FIELD, { ...KEY_FIELD }],
		metrics: [
			{ key: 'queue', label: 'Queue' },
			{ key: 'processed', label: 'Processed' },
			{ key: 'errored', label: 'Errored' },
			{ key: 'saved', label: 'Saved' }
		],
		defaultFields: ['queue', 'processed', 'errored', 'saved'],
		async fetch({ config, fetch }) {
			const base = normalizeBaseUrl(config.url);
			const result = await request(fetch, joinUrl(base, '/api/v2/cruddb'), {
				method: 'POST',
				headers: headers(config, { 'content-type': 'application/json', ...(config.key ? { 'x-api-key': config.key } : {}) }),
				body: JSON.stringify({ data: { collection: 'StatisticsJSONDB', mode: 'getById', docID: 'statistics' } })
			});
			const data = result?.data && typeof result.data === 'object' ? result.data : result;
			const count = (prefix, table) => num(data?.[`table${table}ViewableCount`] ?? data?.[`table${table}Count`] ?? data?.[prefix]);
			const queue = count('table1Count', 1) + count('table4Count', 4);
			const processed = count('table2Count', 2) + count('table5Count', 5);
			const errored = count('table3Count', 3) + count('table6Count', 6);
			return {
				values: {
					queue: json(queue),
					processed: json(processed),
					errored: json(errored),
					saved: formatBytes(num(data?.sizeDiff) * 1e9)
				}
			};
		}
	},

	sabnzbd: {
		id: 'sabnzbd',
		name: 'SABnzbd',
		description: 'Queue size, speed and time remaining in SABnzbd.',
		fields: [URL_FIELD, { ...KEY_FIELD, required: true }],
		metrics: [
			{ key: 'rate', label: 'Rate' },
			{ key: 'queue', label: 'Queue' },
			{ key: 'timeleft', label: 'Time left' }
		],
		defaultFields: ['rate', 'queue', 'timeleft'],
		async fetch({ config, fetch }) {
			const base = normalizeBaseUrl(config.url);
			const data = await request(
				fetch,
				withQuery(joinUrl(base, '/api/'), { apikey: config.key, output: 'json', mode: 'queue' }),
				{ headers: headers(config) }
			);
			const queue = data?.queue || {};
			const units = { B: 0, K: 1, M: 2, G: 3, T: 4, P: 5 };
			const [amount, unit] = String(queue.speed || '').split(/\s+/);
			const rate = unit && unit in units ? Number(amount) * 1024 ** units[unit] : 0;
			return {
				values: {
					rate: formatRate(rate),
					queue: json(queue.noofslots ?? queue.size ?? 0),
					timeleft: queue.timeleft || '—'
				}
			};
		}
	},

	qbittorrent: {
		id: 'qbittorrent',
		name: 'qBittorrent',
		description: 'Download and upload rates, seeding and completed torrents.',
		fields: [URL_FIELD, { ...KEY_FIELD, help: 'Use an API key, or a username and password.' }, USERNAME_FIELD, PASSWORD_FIELD],
		metrics: [
			{ key: 'leech', label: 'Leech' },
			{ key: 'download', label: 'Down' },
			{ key: 'seed', label: 'Seed' },
			{ key: 'upload', label: 'Up' },
			{ key: 'complete', label: 'Complete' }
		],
		defaultFields: ['leech', 'download', 'seed', 'upload'],
		async fetch({ config, fetch }) {
			const base = normalizeBaseUrl(config.url);
			const torrentsUrl = joinUrl(base, '/api/v2/torrents/info');
			let response = await request(fetch, torrentsUrl, {
				expect: 'response',
				headers: headers(config, config.key ? { Authorization: bearer(config.key) } : {})
			});
			if ((response.status === 401 || response.status === 403) && !config.key) {
				const login = await request(fetch, joinUrl(base, '/api/v2/auth/login'), {
					method: 'POST',
					expect: 'response',
					headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
					body: new URLSearchParams({ username: config.username || '', password: config.password || '' }).toString()
				});
				if (!login.ok) throw new WidgetError('qBittorrent rejected the credentials');
				const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
				if (!cookie) throw new WidgetError('qBittorrent did not return a session cookie');
				response = await request(fetch, torrentsUrl, {
					expect: 'response',
					headers: headers(config, { Cookie: cookie })
				});
			}
			if (!response.ok) throw new WidgetError(`qBittorrent returned ${response.status}`);
			let torrents = [];
			try {
				torrents = await response.json();
			} catch {
				throw new WidgetError('qBittorrent did not return JSON');
			}
			const list = Array.isArray(torrents) ? torrents : [];
			const seeding = ['uploading', 'stalledUP', 'forcedUP'];
			let down = 0;
			let up = 0;
			let complete = 0;
			let seed = 0;
			for (const torrent of list) {
				down += num(torrent.dlspeed);
				up += num(torrent.upspeed);
				if (num(torrent.progress) === 1) complete++;
				if (seeding.includes(torrent.state)) seed++;
			}
			return {
				values: {
					leech: json(list.length - complete),
					download: formatRate(down),
					seed: json(seed),
					upload: formatRate(up),
					complete: json(complete)
				}
			};
		}
	},

	gluetun: {
		id: 'gluetun',
		name: 'Gluetun',
		description: 'Public IP and forwarded port from the Gluetun control server.',
		fields: [URL_FIELD, { ...KEY_FIELD }, { ...VERSION_V1_V2, label: 'Control server version' }],
		metrics: [
			{ key: 'public_ip', label: 'Public IP' },
			{ key: 'region', label: 'Region' },
			{ key: 'country', label: 'Country' },
			{ key: 'port_forwarded', label: 'Port' }
		],
		defaultFields: ['public_ip', 'region', 'country'],
		async fetch({ config, fetch }) {
			const base = normalizeBaseUrl(config.url);
			const auth = headers(config, config.key ? { 'X-API-Key': config.key } : {});
			const version = Number(config.version || 1);
			const [ip, port] = await Promise.all([
				request(fetch, joinUrl(base, '/v1/publicip/ip'), { headers: auth }),
				request(fetch, joinUrl(base, version > 1 ? '/v1/portforward' : '/v1/openvpn/portforwarded'), { headers: auth }).catch(() => null)
			]);
			return {
				values: {
					public_ip: ip?.public_ip || '—',
					region: ip?.region || '—',
					country: ip?.country || '—',
					port_forwarded: port?.port == null ? '—' : json(port.port)
				}
			};
		}
	},

	truenas: {
		id: 'truenas',
		name: 'TrueNAS',
		description: 'Load, uptime, alerts and pool health from TrueNAS.',
		fields: [
			URL_FIELD,
			{ ...KEY_FIELD, help: 'An API key, or leave blank and use a username and password.' },
			USERNAME_FIELD,
			PASSWORD_FIELD,
			{ key: 'enablePools', label: 'Show pool health', type: 'boolean', default: false }
		],
		metrics: [
			{ key: 'load', label: 'Load' },
			{ key: 'uptime', label: 'Uptime' },
			{ key: 'alerts', label: 'Alerts' },
			{ key: 'pools', label: 'Pools' }
		],
		defaultFields: ['load', 'uptime', 'alerts'],
		async fetch({ config, fetch }) {
			const base = normalizeBaseUrl(config.url);
			const auth = config.key
				? headers(config, { Authorization: bearer(config.key) })
				: headers(config, { Authorization: basicAuth(config.username, config.password) });
			const call = (path) => request(fetch, joinUrl(base, path), { headers: auth });
			const [status, alerts, pools] = await Promise.all([
				call('/api/v2.0/system/info'),
				call('/api/v2.0/alert/list'),
				config.enablePools ? call('/api/v2.0/pool') : null
			]);
			const pendingAlerts = Array.isArray(alerts) ? alerts.filter((a) => a?.dismissed === false).length : 0;
			const poolList = Array.isArray(pools) ? pools : [];
			return {
				values: {
					load: Number.isFinite(Number(status?.loadavg?.[0])) ? Number(status.loadavg[0]).toFixed(2) : '—',
					uptime: formatDuration(status?.uptime_seconds),
					alerts: json(pendingAlerts),
					pools: poolList.length ? `${poolList.filter((p) => p?.healthy).length}/${poolList.length}` : '—'
				}
			};
		}
	},

	pihole: {
		id: 'pihole',
		name: 'Pi-hole',
		description: 'DNS queries, blocked requests and gravity list size.',
		fields: [
			URL_FIELD,
			{ ...KEY_FIELD, label: 'API password', required: true },
			{
				key: 'version',
				label: 'Pi-hole version',
				type: 'select',
				default: '6',
				options: [
					{ value: '5', label: 'v5' },
					{ value: '6', label: 'v6' }
				]
			}
		],
		metrics: [
			{ key: 'queries', label: 'Queries' },
			{ key: 'blocked', label: 'Blocked' },
			{ key: 'blockedPct', label: 'Blocked %' },
			{ key: 'gravity', label: 'Gravity' }
		],
		defaultFields: ['queries', 'blocked', 'gravity'],
		async fetch({ config, fetch }) {
			const base = normalizeBaseUrl(config.url);
			const version = Number(config.version || 6);
			if (version < 6) {
				const data = await request(
					fetch,
					withQuery(joinUrl(base, '/admin/api.php'), { summaryRaw: '', auth: config.key }),
					{ headers: extraHeaders(config) }
				);
				return {
					values: {
						queries: json(data?.dns_queries_today),
						blocked: json(data?.ads_blocked_today),
						blockedPct: percent(data?.ads_percentage_today),
						gravity: json(data?.domains_being_blocked)
					}
				};
			}
			const login = await request(fetch, joinUrl(base, '/api/auth'), {
				method: 'POST',
				headers: { 'Content-Type': 'application/json', ...extraHeaders(config) },
				body: JSON.stringify({ password: config.key || '' })
			});
			const sid = login?.session?.sid;
			const data = await request(fetch, joinUrl(base, '/api/stats/summary'), {
				headers: headers(config, sid ? { 'X-FTL-SID': sid } : {})
			});
			return {
				values: {
					queries: json(data?.queries?.total),
					blocked: json(data?.queries?.blocked),
					blockedPct: percent(data?.queries?.percent_blocked),
					gravity: json(data?.gravity?.domains_being_blocked)
				}
			};
		}
	},

	uptimekuma: {
		id: 'uptimekuma',
		name: 'Uptime Kuma',
		description: 'Up/down monitors and availability from a public status page.',
		fields: [URL_FIELD, { key: 'slug', label: 'Status page slug', type: 'text', required: true, placeholder: 'my-status' }],
		metrics: [
			{ key: 'up', label: 'Up' },
			{ key: 'down', label: 'Down' },
			{ key: 'uptime', label: 'Uptime' },
			{ key: 'incident', label: 'Incident' }
		],
		defaultFields: ['up', 'down', 'uptime'],
		async fetch({ config, fetch }) {
			const base = normalizeBaseUrl(config.url);
			const slug = encodeURIComponent(String(config.slug || '').trim());
			if (!slug) throw new WidgetError('Status page slug is required');
			const auth = extraHeaders(config);
			const [status, heartbeat] = await Promise.all([
				request(fetch, joinUrl(base, `/api/status-page/${slug}`), { headers: auth }),
				request(fetch, joinUrl(base, `/api/status-page/heartbeat/${slug}`), { headers: auth })
			]);
			let up = 0;
			let down = 0;
			for (const list of Object.values(heartbeat?.heartbeatList || {})) {
				const last = Array.isArray(list) ? list[list.length - 1] : null;
				if (last?.status === 1) up++;
				else down++;
			}
			const values = Object.values(heartbeat?.uptimeList || {});
			const avg = values.length ? values.reduce((a, b) => a + num(b), 0) / values.length : 0;
			let incident = '—';
			if (status?.incident?.createdDate) {
				const hours = Math.abs(Date.now() - new Date(status.incident.createdDate).getTime()) / 3600000;
				incident = `${Math.round(hours)}h`;
			}
			return { values: { up: json(up), down: json(down), uptime: percent(avg * 100), incident } };
		}
	},

	portainer: {
		id: 'portainer',
		name: 'Portainer',
		description: 'Container states or Kubernetes resource counts from Portainer.',
		fields: [
			URL_FIELD,
			{ ...KEY_FIELD, required: true },
			{ key: 'env', label: 'Environment ID', type: 'text', default: '1', required: true },
			{ key: 'kubernetes', label: 'Kubernetes environment', type: 'boolean', default: false }
		],
		metrics: [
			{ key: 'running', label: 'Running' },
			{ key: 'stopped', label: 'Stopped' },
			{ key: 'total', label: 'Total' },
			{ key: 'applications', label: 'Apps' },
			{ key: 'services', label: 'Services' },
			{ key: 'namespaces', label: 'Namespaces' }
		],
		defaultFields: ['running', 'stopped', 'total'],
		async fetch({ config, fetch }) {
			const base = normalizeBaseUrl(config.url);
			const auth = headers(config, { 'X-API-Key': config.key });
			const env = encodeURIComponent(String(config.env || '1'));
			if (config.kubernetes) {
				const [apps, services, namespaces] = await Promise.all([
					request(fetch, joinUrl(base, `/api/kubernetes/${env}/applications/count`), { headers: auth }),
					request(fetch, joinUrl(base, `/api/kubernetes/${env}/services/count`), { headers: auth }),
					request(fetch, joinUrl(base, `/api/kubernetes/${env}/namespaces/count`), { headers: auth })
				]);
				const countOf = (v) => (typeof v === 'object' ? v?.count ?? v?.total : v);
				return {
					values: {
						applications: json(countOf(apps)),
						services: json(countOf(services)),
						namespaces: json(countOf(namespaces))
					}
				};
			}
			const containers = await request(fetch, withQuery(joinUrl(base, `/api/endpoints/${env}/docker/containers/json`), { all: 1 }), {
				headers: auth
			});
			const list = Array.isArray(containers) ? containers : [];
			return {
				values: {
					running: json(list.filter((c) => c.State === 'running').length),
					stopped: json(list.filter((c) => c.State === 'exited').length),
					total: json(list.length)
				}
			};
		}
	},

	caddy: {
		id: 'caddy',
		name: 'Caddy',
		description: 'Reverse proxy upstreams, requests and failures from Caddy admin API.',
		fields: [URL_FIELD],
		metrics: [
			{ key: 'upstreams', label: 'Upstreams' },
			{ key: 'requests', label: 'Requests' },
			{ key: 'failed', label: 'Failed' }
		],
		defaultFields: ['upstreams', 'requests', 'failed'],
		async fetch({ config, fetch }) {
			const base = normalizeBaseUrl(config.url);
			const data = await request(fetch, joinUrl(base, '/reverse_proxy/upstreams'), { headers: extraHeaders(config) });
			const list = Array.isArray(data) ? data : [];
			return {
				values: {
					upstreams: json(list.length),
					requests: json(list.reduce((sum, item) => sum + num(item?.num_requests), 0)),
					failed: json(list.reduce((sum, item) => sum + num(item?.fails), 0))
				}
			};
		}
	},

	backrest: {
		id: 'backrest',
		name: 'Backrest',
		description: 'Backup plans, recent failures and bytes added from Backrest.',
		fields: [URL_FIELD, USERNAME_FIELD, PASSWORD_FIELD],
		metrics: [
			{ key: 'plans', label: 'Plans' },
			{ key: 'successLatest', label: 'Success' },
			{ key: 'failureLatest', label: 'Failed' },
			{ key: 'success30', label: 'Success 30d' },
			{ key: 'failure30', label: 'Failed 30d' },
			{ key: 'added30', label: 'Added 30d' }
		],
		defaultFields: ['successLatest', 'failureLatest', 'failure30', 'added30'],
		async fetch({ config, fetch }) {
			const base = normalizeBaseUrl(config.url);
			const data = await request(fetch, joinUrl(base, '/v1.Backrest/GetSummaryDashboard'), {
				method: 'POST',
				headers: headers(config, {
					'content-type': 'application/json',
					...(config.username || config.password
						? { Authorization: basicAuth(config.username, config.password) }
						: {})
				}),
				body: '{}'
			});
			const plans = Array.isArray(data?.planSummaries) ? data.planSummaries : Array.isArray(data?.plans) ? data.plans : [];
			const sum = (key) => plans.reduce((total, plan) => total + num(plan?.[key]), 0);
			let latestSuccess = 0;
			let latestFailure = 0;
			for (const plan of plans) {
				const statuses = plan?.recentBackups?.status;
				if (!Array.isArray(statuses) || !statuses.length) continue;
				if (statuses[0] === 'STATUS_SUCCESS') latestSuccess++;
				else if (statuses[0] === 'STATUS_ERROR') latestFailure++;
			}
			return {
				values: {
					plans: json(plans.length),
					successLatest: json(latestSuccess),
					failureLatest: json(latestFailure),
					success30: json(sum('backupsSuccessLast30days')),
					failure30: json(sum('backupsFailed30days')),
					added30: formatBytes(sum('bytesAddedLast30days'))
				}
			};
		}
	},

	jellyfin: {
		id: 'jellyfin',
		name: 'Jellyfin',
		description: 'Library counts and active playback sessions from Jellyfin.',
		fields: [URL_FIELD, { ...KEY_FIELD, required: true }, { ...VERSION_V1_V2, label: 'Server API path' }],
		metrics: [
			{ key: 'movies', label: 'Movies' },
			{ key: 'series', label: 'Series' },
			{ key: 'episodes', label: 'Episodes' },
			{ key: 'songs', label: 'Songs' },
			{ key: 'albums', label: 'Albums' },
			{ key: 'playing', label: 'Playing' }
		],
		defaultFields: ['movies', 'series', 'episodes', 'songs'],
		async fetch({ config, fetch }) {
			const base = normalizeBaseUrl(config.url);
			const version = Number(config.version || 1);
			const prefix = version === 2 ? '' : '/emby';
			const auth = headers(config, { Authorization: `MediaBrowser Token="${config.key || ''}"` });
			const [counts, sessions] = await Promise.all([
				request(fetch, withQuery(joinUrl(base, `${prefix}/Items/Counts`), { api_key: config.key }), { headers: auth }),
				request(fetch, withQuery(joinUrl(base, `${prefix}/Sessions`), { api_key: config.key }), { headers: auth }).catch(() => [])
			]);
			const list = Array.isArray(sessions) ? sessions : [];
			return {
				values: {
					movies: json(counts?.MovieCount),
					series: json(counts?.SeriesCount),
					episodes: json(counts?.EpisodeCount),
					songs: json(counts?.SongCount),
					albums: json(counts?.AlbumCount),
					playing: json(list.filter((s) => s?.NowPlayingItem).length)
				}
			};
		}
	},

	seerr: {
		id: 'seerr',
		name: 'Jellyseerr / Seerr',
		description: 'Request counts and open issues from Seerr or Jellyseerr.',
		fields: [URL_FIELD, { ...KEY_FIELD, required: true }],
		metrics: [
			{ key: 'pending', label: 'Pending' },
			{ key: 'approved', label: 'Approved' },
			{ key: 'processing', label: 'Processing' },
			{ key: 'available', label: 'Available' },
			{ key: 'completed', label: 'Completed' },
			{ key: 'issues', label: 'Issues' }
		],
		defaultFields: ['pending', 'approved', 'completed'],
		async fetch({ config, fetch }) {
			const base = normalizeBaseUrl(config.url);
			const auth = headers(config, { 'X-API-Key': config.key });
			const [requests, issues] = await Promise.all([
				request(fetch, joinUrl(base, '/api/v1/request/count'), { headers: auth }),
				request(fetch, joinUrl(base, '/api/v1/issue/count'), { headers: auth }).catch(() => null)
			]);
			return {
				values: {
					pending: json(requests?.pending),
					approved: json(requests?.approved),
					processing: json(requests?.processing),
					available: json(requests?.available),
					completed: json(requests?.completed ?? requests?.available),
					issues: issues ? `${json(issues.open)} / ${json(issues.total)}` : '—'
				}
			};
		}
	},

	audiobookshelf: {
		id: 'audiobookshelf',
		name: 'Audiobookshelf',
		description: 'Audiobook and podcast library counts from Audiobookshelf.',
		fields: [URL_FIELD, { ...KEY_FIELD, required: true }],
		metrics: [
			{ key: 'podcasts', label: 'Podcasts' },
			{ key: 'podcastDuration', label: 'Podcast time' },
			{ key: 'books', label: 'Books' },
			{ key: 'bookDuration', label: 'Book time' }
		],
		defaultFields: ['podcasts', 'books'],
		async fetch({ config, fetch }) {
			const base = normalizeBaseUrl(config.url);
			const auth = headers(config, { Authorization: bearer(config.key) });
			const libraries = await request(fetch, joinUrl(base, '/api/libraries'), { headers: auth });
			const list = Array.isArray(libraries) ? libraries : [];
			const stats = list.map((library) => ({
				mediaType: library?.mediaType,
				totalItems: num(library?.stats?.totalItems),
				totalDuration: num(library?.stats?.totalDuration)
			}));
			const podcasts = stats.filter((s) => s.mediaType === 'podcast');
			const books = stats.filter((s) => s.mediaType === 'book');
			const sum = (list, key) => list.reduce((total, item) => total + num(item[key]), 0);
			return {
				values: {
					podcasts: json(sum(podcasts, 'totalItems')),
					podcastDuration: formatDuration(sum(podcasts, 'totalDuration')),
					books: json(sum(books, 'totalItems')),
					bookDuration: formatDuration(sum(books, 'totalDuration'))
				}
			};
		}
	},

	bookorbit: {
		id: 'bookorbit',
		name: 'BookOrbit',
		description: 'Library, reading and finished-book counts from BookOrbit.',
		fields: [URL_FIELD, { ...KEY_FIELD, help: 'Use an API key, or a username and password.' }, USERNAME_FIELD, PASSWORD_FIELD],
		metrics: [
			{ key: 'books', label: 'Books' },
			{ key: 'authors', label: 'Authors' },
			{ key: 'series', label: 'Series' },
			{ key: 'storage', label: 'Storage' },
			{ key: 'reading', label: 'Reading' },
			{ key: 'finished', label: 'Finished' }
		],
		defaultFields: ['books', 'authors', 'reading', 'finished'],
		async fetch({ config, fetch }) {
			const base = normalizeBaseUrl(config.url);
			let authorization = {};
			let accessToken = null;
			if (config.key) {
				authorization = { 'X-API-Key': config.key };
			} else {
				if (!config.username || !config.password) throw new WidgetError('BookOrbit needs an API key or a username and password');
				const login = await request(fetch, joinUrl(base, '/api/v1/auth/login'), {
					method: 'POST',
					headers: { 'Content-Type': 'application/json', accept: 'application/json' },
					body: JSON.stringify({
						username: config.username,
						password: config.password,
						clientKind: 'native',
						deviceLabel: 'Holm'
					})
				});
				accessToken = login?.accessToken;
				if (!accessToken) throw new WidgetError('BookOrbit did not return an access token');
				authorization = { Authorization: bearer(accessToken) };
			}
			const auth = headers(config, { accept: 'application/json', ...authorization });
			const [library, reading] = await Promise.all([
				request(fetch, joinUrl(base, '/api/v1/statistics/summary'), { headers: auth }),
				request(fetch, joinUrl(base, '/api/v1/user-statistics/summary'), { headers: auth })
			]);
			return {
				values: {
					books: json(library?.totalBooks),
					authors: json(library?.totalAuthors),
					series: json(library?.totalSeries),
					storage: formatBytes(library?.totalStorageBytes),
					reading: json(reading?.inProgressBooks),
					finished: json(reading?.completedBooks)
				}
			};
		}
	},

	homeassistant: {
		id: 'homeassistant',
		name: 'Home Assistant',
		description: 'People home, lights and switches from Home Assistant states or templates.',
		fields: [
			URL_FIELD,
			{ ...KEY_FIELD, required: true, label: 'Long-lived access token' },
			{
				key: 'custom',
				label: 'Custom queries (JSON)',
				type: 'textarea',
				secret: true,
				placeholder: 'Leave empty for People, Lights and Switches',
				help: 'Optional array of up to four { "state": "person.alex", "label": "Alex", "value": "{state}" } or { "template": "{{ ... }}", "label": "..." } objects.'
			}
		],
		metrics: [
			{ key: 'people_home', label: 'People home' },
			{ key: 'lights_on', label: 'Lights on' },
			{ key: 'switches_on', label: 'Switches on' },
			{ key: 'custom_1', label: 'Custom 1' },
			{ key: 'custom_2', label: 'Custom 2' },
			{ key: 'custom_3', label: 'Custom 3' },
			{ key: 'custom_4', label: 'Custom 4' }
		],
		defaultFields: ['people_home', 'lights_on', 'switches_on'],
		async fetch({ config, fetch }) {
			const base = normalizeBaseUrl(config.url);
			const auth = headers(config, { Authorization: bearer(config.key) });
			const defaults = [
				{ template: "{{ states.person|selectattr('state','equalto','home')|list|length }} / {{ states.person|list|length }}" },
				{ template: "{{ states.light|selectattr('state','equalto','on')|list|length }} / {{ states.light|list|length }}" },
				{ template: "{{ states.switch|selectattr('state','equalto','on')|list|length }} / {{ states.switch|list|length }}" }
			];
			let queries = defaults;
			if (config.custom) {
				try {
					const custom = typeof config.custom === 'string' ? JSON.parse(config.custom) : config.custom;
					if (Array.isArray(custom) && custom.length) queries = custom.slice(0, 4);
				} catch {
					throw new WidgetError('Custom Home Assistant queries are not valid JSON');
				}
			}
			const results = await Promise.all(
				queries.map(async (query, index) => {
					if (query.state) {
						const state = await request(fetch, joinUrl(base, `/api/states/${encodeURIComponent(query.state)}`), { headers: auth });
						return {
							key: haMetricKey(query.key, index),
							label: formatTemplate(query.label || '{attributes.friendly_name}', state),
							value: formatTemplate(query.value || '{state} {attributes.unit_of_measurement}', state)
						};
					}
					const output = await request(fetch, joinUrl(base, '/api/template'), {
						method: 'POST',
						expect: 'text',
						headers: headers(config, { Authorization: bearer(config.key), 'Content-Type': 'application/json' }),
						body: JSON.stringify({ template: query.template })
					});
					return {
						key: haMetricKey(query.key, index),
						label: query.label || ['People home', 'Lights on', 'Switches on'][index] || `Custom ${index + 1}`,
						value: String(output ?? '').trim()
					};
				})
			);
			const values = {};
			const labels = {};
			for (let i = 0; i < results.length; i++) {
				const result = results[i];
				values[result.key] = result.value;
				labels[result.key] = result.label;
			}
			return { values, labels };
		}
	}
};

// Home Assistant queries may carry any key. Map unknown keys onto the card's
// fixed slots so the selected metric still renders, while labels stay custom.
function haMetricKey(key, index) {
	const standard = ['people_home', 'lights_on', 'switches_on'];
	if (standard.includes(key) || /^custom_[1-4]$/.test(key || '')) return key;
	return index < 3 ? standard[index] : `custom_${index + 1}`;
}

function formatTemplate(output, data) {
	return String(output || '').replace(/\{.*?\}/g, (match) =>
		match
			.replace(/[{}]/g, '')
			.split('.')
			.reduce((value, part) => (value == null ? '' : value[part]), data) ?? ''
	);
}

export default definitions;
