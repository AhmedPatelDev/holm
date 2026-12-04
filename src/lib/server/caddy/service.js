// Server-side Caddyfile compile → validate (/adapt) → backup (.bak) → write → reload (/load) pipeline.
// All file writes and Admin API reloads are serialized through an async queue so
// concurrent edits cannot interleave writes or leave disk out of sync with Caddy.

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
	parseSnippets,
	stripManagedRoutesSection,
	validateRoutes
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

/** Report existence, writability and backup metadata for the configured Caddyfile output path. */
export function inspectCaddyfilePath(caddyfilePath = DEFAULT_CADDYFILE_PATH) {
	const resolved = resolve(String(caddyfilePath || DEFAULT_CADDYFILE_PATH).trim());
	const exists = existsSync(resolved);
	const siblingBackup = statFile(`${resolved}.bak`);
	const fallbackBackup = statFile(resolveFallbackBackupPath());
	const backup = siblingBackup.exists ? siblingBackup : fallbackBackup.exists ? fallbackBackup : siblingBackup;

	return {
		path: resolved,
		exists,
		writable: canWritePath(resolved),
		backup
	};
}

/**
 * Read an existing Caddyfile from disk to import as the Base Caddyfile.
 * Any previously compiled `# --- MANAGED APP ROUTES ---` trailer is stripped so
 * re-importing never duplicates managed route blocks.
 */
export function importExistingCaddyfile(caddyfilePath = DEFAULT_CADDYFILE_PATH) {
	const resolved = resolve(String(caddyfilePath || DEFAULT_CADDYFILE_PATH).trim());
	if (!existsSync(resolved)) {
		return {
			ok: false,
			status: 404,
			error: `No existing Caddyfile found at ${resolved}.`
		};
	}
	try {
		const raw = readFileSync(resolved, 'utf8');
		const content = stripManagedRoutesSection(raw);
		const snippets = parseSnippets(content);
		return {
			ok: true,
			path: resolved,
			content,
			snippets
		};
	} catch (err) {
		return {
			ok: false,
			status: 403,
			error: `Could not read Caddyfile at ${resolved} (${err?.code || err?.message || 'read failed'}).`
		};
	}
}

/** Write a `.bak` backup of the previous valid Caddyfile, falling back to the data volume if needed. */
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
 * Full server-side Compile → Validate (/adapt) → Backup (.bak) → Write → Reload (/load) pipeline.
 *
 * Accepts an optional `client` override for unit tests.
 */
export async function compileAndDeployCaddyfile({
	baseCaddyfile = '',
	routes = [],
	adminUrl,
	caddyfilePath = DEFAULT_CADDYFILE_PATH,
	appNamesById = {},
	client = defaultClient
}) {
	return withCaddyLock(async () => {
		const snippets = parseSnippets(baseCaddyfile);
		const routeErrors = validateRoutes(routes, snippets, { appNamesById });
		if (routeErrors.length) {
			return {
				ok: false,
				status: 422,
				stage: 'routes',
				error: routeErrors[0].message,
				errors: routeErrors.map((err) => ({ message: err.message, field: err.field, routeId: err.routeId })),
				warnings: []
			};
		}

		const compiled = compileCaddyfile(baseCaddyfile, routes, snippets);

		// Step 1: Validate via POST /adapt before touching disk or live Caddy.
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
				errors: Array.isArray(err?.errors) && err.errors.length
					? err.errors
					: [{ message: err?.message || 'Caddyfile validation failed.' }],
				warnings: Array.isArray(err?.warnings) ? err.warnings : [],
				compiled
			};
		}

		// Step 2: Backup previous valid file (.bak) and write compiled Caddyfile to disk.
		const targetPath = resolve(String(caddyfilePath || DEFAULT_CADDYFILE_PATH).trim());
		const existedBefore = existsSync(targetPath);
		let previousContent = null;
		let backupPath = null;

		try {
			if (existedBefore) {
				previousContent = readFileSync(targetPath, 'utf8');
				backupPath = writeBackupFile(targetPath, previousContent);
			} else {
				mkdirSync(dirname(targetPath), { recursive: true });
			}
			writeFileSync(targetPath, compiled, 'utf8');
		} catch (err) {
			return {
				ok: false,
				status: err?.code === 'EACCES' || err?.code === 'EROFS' ? 403 : 500,
				stage: 'write',
				error: `Could not write Caddyfile at ${targetPath} (${err?.code || err?.message || 'write failed'}).`,
				errors: [
					{
						message: `Could not write Caddyfile at ${targetPath} (${err?.code || err?.message || 'write failed'}).`
					}
				],
				warnings: adaptWarnings,
				compiled
			};
		}

		// Step 3: Trigger live reload via POST /load; rollback disk file if reload fails.
		try {
			await client.load(compiled, adminUrl);
		} catch (err) {
			let rolledBack = false;
			try {
				if (existedBefore && previousContent !== null) {
					writeFileSync(targetPath, previousContent, 'utf8');
				} else if (!existedBefore && existsSync(targetPath)) {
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
				errors: Array.isArray(err?.errors) && err.errors.length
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
			snippets,
			backupPath,
			warnings: adaptWarnings,
			file: inspectCaddyfilePath(targetPath)
		};
	});
}
