// Parsing for the admin-only `health_check` app field. Kept free of server
// imports so the Config editor can validate a draft and the server can repeat
// the same check before saving config.yml.
//
// Accepted values:
//   10.0.0.4              an ICMP ping (with a TCP fallback)
//   10.0.0.4:8080         a TCP connect check
//   https://app/ping      an HTTP HEAD/GET check
//   docker://fail2ban     a local Docker container inspect
//
// An empty string means "no check", which is how the editor stores a blank
// Health Check Target field.

const INVALID = 'must be an IP address, host:port, http(s) URL, or docker://container';
const DOCKER_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;

const isHttpUrl = (value) => {
	try {
		const url = new URL(value);
		return ['http:', 'https:'].includes(url.protocol) && !!url.hostname;
	} catch {
		return false;
	}
};

// A bare value with colons must be an IPv6 literal, not "host:port:extra".
const isIpv6 = (value) => {
	try {
		new URL(`http://[${value}]/`);
		return true;
	} catch {
		return false;
	}
};

/**
 * What a `health_check` value means, or null when it is blank or invalid.
 * `{ kind: 'http', url }`, `{ kind: 'tcp', host, port }`,
 * `{ kind: 'icmp', host }` or `{ kind: 'docker', name }`.
 */
export function parseHealthCheck(value) {
	if (typeof value !== 'string') return null;
	const raw = value.trim();
	if (!raw) return null;

	if (/^https?:\/\//i.test(raw)) {
		return isHttpUrl(raw) ? { kind: 'http', url: raw } : null;
	}

	if (/^docker:\/\//i.test(raw)) {
		const name = raw.slice('docker://'.length);
		return DOCKER_NAME.test(name) ? { kind: 'docker', name } : null;
	}

	let host;
	let port = null;

	if (raw.startsWith('[')) {
		const match = raw.match(/^\[([^\]]+)\](?::(\d+))?$/);
		if (!match) return null;
		host = match[1];
		if (match[2] !== undefined) port = Number(match[2]);
	} else {
		const firstColon = raw.indexOf(':');
		const lastColon = raw.lastIndexOf(':');
		// Exactly one colon is host:port. More than one is a bare IPv6 host.
		if (firstColon !== -1 && firstColon === lastColon) {
			host = raw.slice(0, firstColon);
			port = Number(raw.slice(firstColon + 1));
		} else {
			host = raw;
		}
	}

	host = String(host ?? '').trim();
	// A leading dash would look like a ping option; slashes, whitespace and
	// URL punctuation are not host characters here.
	if (!host || host.startsWith('-') || /[\s/?#]/.test(host)) return null;
	// More than one colon is only valid as an IPv6 literal.
	if (host.includes(':') && !isIpv6(host)) return null;

	if (port !== null) {
		if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
		return { kind: 'tcp', host, port };
	}
	return { kind: 'icmp', host };
}

/** Why a `health_check` value can't be used, or null. Blank means disabled. */
export function healthCheckError(value) {
	if (value === undefined || value === null) return null;
	if (typeof value !== 'string') return INVALID;
	if (!value.trim()) return null;
	return parseHealthCheck(value) ? null : INVALID;
}

/** The first app with a bad `health_check`, named for the config error. */
export function healthCheckAppsError(apps) {
	for (const app of Array.isArray(apps) ? apps : []) {
		const err = healthCheckError(app?.health_check);
		if (err) return `apps "${app?.id ?? app?.name ?? '?'}": health_check ${err}`;
	}
	return null;
}
