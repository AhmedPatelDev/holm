// Minimal Minecraft Server List Ping client. Homepage uses a dedicated TCP
// package for this widget, but the protocol is small enough to keep here so
// Holm does not need another runtime dependency. The request and response never
// leave the server.

import net from 'node:net';
import { WidgetError } from './http.js';

export function parseMinecraftAddress(raw) {
	const value = String(raw || '').trim();
	if (!value) throw new WidgetError('Server address is required');

	let host = '';
	let port = 25565;

	if (value.includes('://')) {
		let url;
		try {
			url = new URL(value);
		} catch {
			throw new WidgetError('Server address is not valid');
		}
		host = url.hostname;
		port = url.port ? Number(url.port) : 25565;
	} else if (value.startsWith('[')) {
		const end = value.indexOf(']');
		if (end < 0) throw new WidgetError('Server address is not valid');
		host = value.slice(1, end);
		const rest = value.slice(end + 1);
		if (rest.startsWith(':')) port = Number(rest.slice(1));
	} else {
		const colon = value.lastIndexOf(':');
		if (colon > 0 && value.indexOf(':') === colon) {
			host = value.slice(0, colon);
			port = Number(value.slice(colon + 1));
		} else {
			host = value;
		}
	}

	host = String(host || '').trim();
	if (!host) throw new WidgetError('Server address is not valid');
	if (!Number.isInteger(port) || port < 1 || port > 65535) {
		throw new WidgetError('Server port must be between 1 and 65535');
	}
	return { host, port };
}

function encodeVarInt(value) {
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

function encodeString(value) {
	const bytes = Buffer.from(String(value), 'utf8');
	return Buffer.concat([encodeVarInt(bytes.length), bytes]);
}

function readVarInt(buffer, offset = 0) {
	let value = 0;
	let shift = 0;
	let position = offset;
	while (position < buffer.length) {
		const byte = buffer[position++];
		value |= (byte & 0x7f) << shift;
		if ((byte & 0x80) === 0) return { value: value >>> 0, offset: position };
		shift += 7;
		if (shift > 35) throw new Error('VarInt is too long');
	}
	return null;
}

function packet(payload) {
	const body = Buffer.concat([encodeVarInt(0), payload]);
	return Buffer.concat([encodeVarInt(body.length), body]);
}

function pingError(message) {
	return new WidgetError(message);
}

export function pingMinecraft({ host, port = 25565, timeoutMs = 5000 } = {}) {
	return new Promise((resolve, reject) => {
		let settled = false;
		let response = Buffer.alloc(0);
		const started = Date.now();
		const socket = net.createConnection({ host, port });
		const timer = setTimeout(() => finish(pingError('Minecraft server did not respond')), timeoutMs);

		function finish(error, data) {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			socket.destroy();
			if (error) reject(error);
			else resolve(data);
		}

		socket.setNoDelay(true);
		socket.on('error', (error) => {
			finish(pingError(`Could not reach Minecraft server (${error.code || error.message})`));
		});
		socket.on('connect', () => {
			const portBytes = Buffer.alloc(2);
			portBytes.writeUInt16BE(port, 0);
			const handshake = packet(
				Buffer.concat([encodeVarInt(47), encodeString(host), portBytes, encodeVarInt(1)])
			);
			const status = packet(Buffer.alloc(0));
			socket.write(Buffer.concat([handshake, status]));
		});
		socket.on('data', (chunk) => {
			response = Buffer.concat([response, chunk]);
			try {
				const length = readVarInt(response, 0);
				if (!length) return;
				if (response.length < length.offset + length.value) return;
				const body = response.subarray(length.offset, length.offset + length.value);
				const id = readVarInt(body, 0);
				if (!id || id.value !== 0) {
					finish(pingError('Minecraft server sent an unexpected response'));
					return;
				}
				const textLength = readVarInt(body, id.offset);
				if (!textLength) {
					finish(pingError('Minecraft server sent an incomplete response'));
					return;
				}
				const text = body
					.subarray(textLength.offset, textLength.offset + textLength.value)
					.toString('utf8');
				const data = JSON.parse(text);
				finish(null, { ...data, latency: Date.now() - started });
			} catch {
				finish(pingError('Minecraft server sent an invalid response'));
			}
		});
		socket.on('close', () => {
			if (!settled) finish(pingError('Minecraft server closed the connection'));
		});
	});
}
