// Server-side single-Caddyfile management and reload pipeline:
//   1. Extract Base section directly from the single Caddyfile on disk
//      (everything above `# --- MANAGED APP ROUTES (DO NOT EDIT BELOW THIS LINE) ---`).
//   2. Compile strictly from scratch: Base section + enabled App/Service raw blocks
//      (or Base section alone when zero apps have active routes).
//   3. Validate via POST /adapt (Content-Type: text/caddyfile) before writing.
//   4. Write a .bak backup and overwrite the single Caddyfile on disk.
//   5. Live reload via POST /load (Content-Type: text/caddyfile, Cache-Control: must-revalidate)
//      with automatic disk rollback if /load fails.

import {
	accessSync,
	constants,
	existsSync,
	mkdirSync,
	readFileSync,
	statSync,
	unlinkSync,
	writeFileSync
} from 'fs';
import { dirname, join, resolve } from 'path';
import {
	DEFAULT_CADDYFILE_PATH,
	compileCaddyfile,
	stripManagedRoutesSection
} from '../../caddy.js';
import { caddyAdapt, caddyLoad, caddyTestConnection } from './client.js';

let deployLock = Promise.resolve();
function withCaddyLock(fn) {
	const run = deployLock.then(() => fn());
	deployLock = run.catch(() => {});
	return run;
}

const defaultClient = {
	adapt: caddyAdapt,
	load: caddyLoad,
	testConnection: caddyTestConnection
};

function canWritePath(targetPath) {
	try {
		if (existsSync(targetPath)) {
			accessSync(targetPath, constants.W_OK);
			return true;
		}
		accessSync(dirname(targetPath), constants.W_OK);
		return true;
	} catch {
		return false;
	}
}

export function resolveFallbackBackupPath(dbPath = process.env.DATABASE_PATH || './data/holm.db') {
	return join(dirname(resolve(dbPath)), 'Caddyfile.bak');
}

function statFile(filePath) {
	try {
		const info = statSync(filePath);
		return {
			path: filePath,
			exists: true,
			bytes: info.size,
			modified: info.mtime.toISOString()
		};
	} catch {
		return { path: filePath, exists: false };
	}
}

/** Report existence, writability, and backup metadata for the single Caddyfile on disk. */
export function inspectCaddyfilePath(caddyfilePath = DEFAULT_CADDYFILE_PATH) {
	const resolved = resolve(String(caddyfilePath || DEFAULT_CADDYFILE_PATH).trim());
	const exists = existsSync(resolved);
	const siblingBackup = statFile(`${resolved}.bak`);
	const fallbackBackup = statFile(resolveFallbackBackupPath());
	const backup = siblingBackup.exists
		? siblingBackup
		: fallbackBackup.exists
			? fallbackBackup
			: siblingBackup;

	return {
		path: resolved,
		exists,
		writable: canWritePath(resolved),
		backup
	};
}

function normalizeBaseText(content) {
	const cleaned = stripManagedRoutesSection(String(content ?? '')).replace(/\r\n/g, '\n');
	return cleaned.trim() ? `${cleaned.trimEnd()}\n` : '';
}

/**
 * Read the single configured Caddyfile from disk and extract its Base section
 * (everything above `# --- MANAGED APP ROUTES (DO NOT EDIT BELOW THIS LINE) ---`).
 */
export function readBaseFromCaddyfile(caddyfilePath = DEFAULT_CADDYFILE_PATH) {
	const targetPath = resolve(String(caddyfilePath || DEFAULT_CADDYFILE_PATH).trim());

	if (!existsSync(targetPath)) {
		return {
			ok: true,
			path: targetPath,
			content: '',
			exists: false,
			writable: canWritePath(targetPath)
		};
	}

	try {
		const raw = readFileSync(targetPath, 'utf8');
		const content = normalizeBaseText(raw);
		return {
			ok: true,
			path: targetPath,
			content,
			exists: true,
			writable: canWritePath(targetPath)
		};
	} catch (err) {
		return {
			ok: false,
			status: err?.code === 'EACCES' ? 403 : 500,
			path: targetPath,
			content: '',
			exists: true,
			error: `Could not read Caddyfile at ${targetPath} (${err?.code || err?.message || 'read failed'}).`
		};
	}
}

function writeBackupFile(targetPath, previousContent) {
	const siblingBackup = `${targetPath}.bak`;
	try {
		writeFileSync(siblingBackup, previousContent, 'utf8');
		return siblingBackup;
	} catch {
		const fallbackBackup = resolveFallbackBackupPath();
		mkdirSync(dirname(fallbackBackup), { recursive: true });
		writeFileSync(fallbackBackup, previousContent, 'utf8');
		return fallbackBackup;
	}
}

/**
 * Full server-side Extract Base → Compile → Validate (/adapt) → Backup (.bak) →
 * Write single Caddyfile → Reload (/load) pipeline.
 *
 * When `baseCaddyfile` is omitted, reads the Base section fresh from the live
 * `Caddyfile` on disk (everything above the managed routes marker).
 */
export async function compileAndDeployCaddyfile({
	baseCaddyfile = undefined,
	routes = [],
	adminUrl,
	caddyfilePath = DEFAULT_CADDYFILE_PATH,
	appOrder = null,
	client = defaultClient
}) {
	return withCaddyLock(async () => {
		const targetPath = resolve(String(caddyfilePath || DEFAULT_CADDYFILE_PATH).trim());

		let baseText;
		if (typeof baseCaddyfile === 'string') {
			baseText = normalizeBaseText(baseCaddyfile);
		} else {
			const loaded = readBaseFromCaddyfile(targetPath);
			if (!loaded.ok) {
				return {
					ok: false,
					status: loaded.status || 500,
					stage: 'read',
					error: loaded.error,
					errors: [{ message: loaded.error }],
					warnings: []
				};
			}
			baseText = loaded.content;
		}

		const compiled = compileCaddyfile(baseText, routes, { appOrder });

		// Step 1: Validate via POST /adapt before touching the live Caddyfile on disk.
		let adaptWarnings = [];
		try {
			const adaptResult = await client.adapt(compiled, adminUrl);
			adaptWarnings = Array.isArray(adaptResult?.warnings) ? adaptResult.warnings : [];
		} catch (err) {
			return {
				ok: false,
				status: err?.status || 422,
				stage: 'adapt',
				error: err?.message || 'Caddyfile validation failed.',
				errors:
					Array.isArray(err?.errors) && err.errors.length
						? err.errors
						: [{ message: err?.message || 'Caddyfile validation failed.' }],
				warnings: Array.isArray(err?.warnings) ? err.warnings : [],
				compiled
			};
		}

		// Step 2: Backup previous valid Caddyfile (.bak) and write the new single Caddyfile.
		const targetExisted = existsSync(targetPath);
		let previousTarget = null;
		let backupPath = null;

		try {
			if (targetExisted) {
				previousTarget = readFileSync(targetPath, 'utf8');
				backupPath = writeBackupFile(targetPath, previousTarget);
			} else {
				mkdirSync(dirname(targetPath), { recursive: true });
			}
			writeFileSync(targetPath, compiled, 'utf8');
		} catch (err) {
			const writeMsg = `Could not write Caddyfile at ${targetPath} (${err?.code || err?.message || 'write failed'}).`;
			return {
				ok: false,
				status: err?.code === 'EACCES' || err?.code === 'EROFS' ? 403 : 500,
				stage: 'write',
				error: writeMsg,
				errors: [{ message: writeMsg }],
				warnings: adaptWarnings,
				compiled
			};
		}

		// Step 3: Trigger live reload via POST /load (replaces Caddy's entire active config).
		try {
			await client.load(compiled, adminUrl);
		} catch (err) {
			let rolledBack = false;
			try {
				if (targetExisted && previousTarget !== null) {
					writeFileSync(targetPath, previousTarget, 'utf8');
				} else if (!targetExisted && existsSync(targetPath)) {
					unlinkSync(targetPath);
				}
				rolledBack = true;
			} catch {
				rolledBack = false;
			}

			return {
				ok: false,
				status: err?.status || 502,
				stage: 'load',
				rolledBack,
				error: err?.message || 'Caddy reload failed.',
				errors:
					Array.isArray(err?.errors) && err.errors.length
						? err.errors
						: [{ message: err?.message || 'Caddy reload failed.' }],
				warnings: [
					...adaptWarnings,
					...(Array.isArray(err?.warnings) ? err.warnings : [])
				],
				compiled
			};
		}

		return {
			ok: true,
			compiled,
			baseCaddyfile: baseText,
			backupPath,
			warnings: adaptWarnings,
			file: inspectCaddyfilePath(targetPath)
		};
	});
}
