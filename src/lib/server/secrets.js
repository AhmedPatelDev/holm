import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';
import { readFileSync, writeFileSync, chmodSync, existsSync, mkdirSync } from 'fs';
import { dirname, join, resolve } from 'path';
import { resolveDbPath } from './db.js';

// AES-256-GCM master key for encrypted-at-rest server credentials (currently
// admin-owned service widgets) and for deriving session signing keys.
//
// Resolution order:
//   1. process.env.HOLM_SECRET_KEY  — 32 bytes hex or base64. Production-grade.
//   2. .holm-key next to the SQLite DB (DATABASE_PATH / database.path,
//      default ./data/) — 32 random bytes auto-generated on first boot,
//      chmod 0600. Frictionless for dev.
//
// Threat model: with the auto-generated file fallback, the key sits next to
// the SQLite DB. An attacker who exfiltrates the whole ./data/ directory has
// both the key and the ciphertext. Operators running production deployments
// should set HOLM_SECRET_KEY in the environment to keep the key out of the
// data directory entirely.

// Old key locations, checked once so existing installs keep their keys.
const LEGACY_KEY_FILE_PATHS = ['./data/.integrations-key'];
const KEY_FILE_NAME = '.holm-key';
const PREVIOUS_KEY_FILE_NAME = '.integrations-key';
const KEY_LENGTH = 32; // 256 bits
const IV_LENGTH = 12;  // 96 bits — recommended for GCM
const TAG_LENGTH = 16; // 128 bits

let _masterKey = null;

function decodeEnvKey(raw) {
	if (!raw) return null;
	// Try hex first (64 chars), then base64
	if (/^[0-9a-fA-F]{64}$/.test(raw.trim())) {
		return Buffer.from(raw.trim(), 'hex');
	}
	try {
		const buf = Buffer.from(raw.trim(), 'base64');
		if (buf.length === KEY_LENGTH) return buf;
	} catch { /* fall through */ }
	return null;
}

function writeKeyFile(keyPath, buf) {
	mkdirSync(dirname(keyPath), { recursive: true });
	writeFileSync(keyPath, buf);
	try { chmodSync(keyPath, 0o600); } catch { /* best-effort on non-POSIX */ }
}

function loadOrGenerateKeyFile() {
	const dir = dirname(resolveDbPath());
	const keyPath = join(dir, KEY_FILE_NAME);
	if (existsSync(keyPath)) {
		const buf = readFileSync(keyPath);
		if (buf.length === KEY_LENGTH) return buf;
		console.warn(`[holm] ${keyPath} has unexpected length ${buf.length}, regenerating`);
	}

	// Migrate the pre-service-widget key names without changing the bytes, so
	// encrypted rows and sessions survive the rename.
	const candidates = [
		join(dir, PREVIOUS_KEY_FILE_NAME),
		...LEGACY_KEY_FILE_PATHS
	];
	for (const candidate of candidates) {
		if (resolve(candidate) === resolve(keyPath) || !existsSync(candidate)) continue;
		const buf = readFileSync(candidate);
		if (buf.length !== KEY_LENGTH) continue;
		writeKeyFile(keyPath, buf);
		console.log(`[holm] Migrated master key from ${candidate} to ${keyPath}`);
		return buf;
	}

	const fresh = randomBytes(KEY_LENGTH);
	writeKeyFile(keyPath, fresh);
	console.log(`[holm] Generated new master key at ${keyPath}`);
	return fresh;
}

export function getMasterKey() {
	if (_masterKey) return _masterKey;

	const envKey = decodeEnvKey(process.env.HOLM_SECRET_KEY);
	if (envKey) {
		_masterKey = envKey;
		console.log('[holm] Master key loaded from HOLM_SECRET_KEY env');
		return _masterKey;
	}

	// A set but unusable key is a mistake, not a request for the key file:
	// falling back would quietly encrypt with a key the operator never chose.
	if (process.env.HOLM_SECRET_KEY) {
		throw new Error('HOLM_SECRET_KEY is set but malformed: it must be 32 bytes as 64 hex characters or base64 (openssl rand -hex 32)');
	}

	_masterKey = loadOrGenerateKeyFile();
	return _masterKey;
}

/**
 * Encrypt a JSON-serializable object. AAD binds the ciphertext to a logical
 * record (for example `service-widget:<appId>`) so blobs can't be swapped.
 *
 * @param {string} purpose
 * @param {object} obj
 * @returns {string} base64(iv || authTag || ciphertext)
 */
export function encryptBlob(purpose, obj) {
	const key = getMasterKey();
	const iv = randomBytes(IV_LENGTH);
	const aad = Buffer.from(purpose, 'utf8');
	const cipher = createCipheriv('aes-256-gcm', key, iv);
	cipher.setAAD(aad);
	const plaintext = Buffer.from(JSON.stringify(obj), 'utf8');
	const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
	const authTag = cipher.getAuthTag();
	return Buffer.concat([iv, authTag, ciphertext]).toString('base64');
}

/**
 * Decrypt a blob produced by encryptBlob. Returns null on any failure
 * (wrong key, tampered ciphertext, AAD mismatch, malformed input).
 *
 * @param {string} purpose
 * @param {string} blob
 * @returns {object | null}
 */
export function decryptBlob(purpose, blob) {
	if (!blob) return null;
	try {
		const key = getMasterKey();
		const buf = Buffer.from(blob, 'base64');
		if (buf.length < IV_LENGTH + TAG_LENGTH) return null;
		const iv = buf.subarray(0, IV_LENGTH);
		const authTag = buf.subarray(IV_LENGTH, IV_LENGTH + TAG_LENGTH);
		const ciphertext = buf.subarray(IV_LENGTH + TAG_LENGTH);
		const aad = Buffer.from(purpose, 'utf8');
		const decipher = createDecipheriv('aes-256-gcm', key, iv);
		decipher.setAAD(aad);
		decipher.setAuthTag(authTag);
		const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
		return JSON.parse(plaintext.toString('utf8'));
	} catch (err) {
		console.warn(`[holm] decryptBlob failed for ${purpose}: ${err.message}`);
		return null;
	}
}
