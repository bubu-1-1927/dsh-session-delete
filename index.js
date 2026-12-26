/**
 * Host half of Session delete.
 *
 * Deleting a session must remove every local DSH file that belongs to it and
 * must also stop DSH from writing those files back. A live Session keeps a
 * persistence write handle, an Agent, and projection-cache state in memory.
 * This plugin therefore:
 *   1. cancels and quiesces a live Agent, flushes it,
 *   2. closes the live SessionData write handle,
 *   3. records a tombstone so delayed projection-cache flushes cannot
 *      recreate the deleted cache document,
 *   4. detaches the Session from workspaces/archive/pin records,
 *   5. removes the session directory and cached projection, then
 *   6. notifies Clients through the existing `api-session/removed` event.
 * Tombstones are persisted and re-cleaned at startup, covering writes that
 * happen while DSH shuts down.
 */
import { readFileSync, promises as fsp } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { createDebugger, defineRemoteService } from './kit.js'

export const name = 'session-delete'
export const PLUGIN_VERSION = '1.3.0'

/** DSH uses both `session-…` ids and plain UUID ids; accept path-safe ids only. */
function isSessionId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,200}$/.test(value)
}

/** Find every conventional JSONL directory for one session id beneath the sessions root. */
async function findSessionDirectories(sessionsRoot, sessionId) {
  const found = []
  let projects
  try {
    projects = await fsp.readdir(sessionsRoot, { withFileTypes: true })
  } catch (error) {
    if (error?.code === 'ENOENT') return found
    throw error
  }
  for (const project of projects) {
    if (!project.isDirectory()) continue
    // Legacy/flat layout: sessions/<session-id>
    if (project.name === sessionId) {
      found.push(join(sessionsRoot, sessionId))
      continue
    }
    const candidate = join(sessionsRoot, project.name, sessionId)
    try {
      if ((await fsp.stat(candidate)).isDirectory()) found.push(candidate)
    } catch {}
  }
  return found
}

/** Resolve the Session's persist directory while keeping deletion inside DSH_HOME/sessions. */
async function resolveSessionDirectories(sessionPersistence, sessionsRoot, sessionId) {
  const directories = new Set(await findSessionDirectories(sessionsRoot, sessionId))
  try {
    const snapshots = await sessionPersistence.list()
    const snapshot = snapshots.find(candidate => candidate.header.id === sessionId)
    if (snapshot?.location?.path !== undefined) {
      const directory = dirname(resolve(snapshot.location.path))
      const rel = relative(sessionsRoot, directory)
      if (rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)) directories.add(directory)
    }
  } catch {}
  if (directories.size === 0) throw new Error('Session not found')
  return [...directories]
}

/** Remove empty project directories left behind, without ever removing the sessions root itself. */
async function removeEmptyParents(sessionsRoot, directories) {
  for (const directory of directories) {
    const parent = dirname(directory)
    const rel = relative(sessionsRoot, parent)
    if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) continue
    try { await fsp.rmdir(parent) } catch {}
  }
}

/** Wait for an Agent to quiesce without letting a stuck turn hang the delete dialog forever. */
async function stopAgent(agent) {
  if (agent === undefined) return false
  try {
    agent.cancel({ kind: 'disposed' }, { keepInbox: false })
  } catch {}
  const quiesce = typeof agent.whenIdle === 'function' ? agent.whenIdle() : Promise.resolve()
  await Promise.race([
    quiesce,
    new Promise((_, reject) => setTimeout(() => reject(new Error('The session is still busy; try again after it stops')), 20000)),
  ])
  return true
}

export function apply(ctx) {
  const log = createDebugger(ctx, 'session-delete')
  const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh')
  const sessionsRoot = resolve(dshHome, 'sessions')
  const projectionCacheDir = resolve(dshHome, 'storages', 'session_projcache', 'sessions')
  const tombstonesFile = join(dshHome, 'session-delete-tombstones.json')
  let tombstones = new Set()
  try {
    const parsed = JSON.parse(readFileSync(tombstonesFile, 'utf8'))
    if (Array.isArray(parsed)) tombstones = new Set(parsed.filter(isSessionId))
  } catch {}
  let cacheService
  let originalCacheWrite

  async function saveTombstones() {
    try {
      await fsp.mkdir(dshHome, { recursive: true })
      await fsp.writeFile(tombstonesFile, JSON.stringify([...tombstones].slice(-200), null, 2), 'utf8')
    } catch (error) {
      log.warn('could not persist tombstones', error)
    }
  }

  function clearCacheDirtyState(cache, sessionId) {
    const dirty = cache?.dirty
    if (!(dirty instanceof Map)) return
    for (const [session, state] of [...dirty]) {
      if (session?.id !== sessionId) continue
      if (state?.timer !== undefined) clearTimeout(state.timer)
      dirty.delete(session)
    }
  }

  async function dropProjectionCache(sessionId, cache = cacheService ?? ctx.get('sessionProjectionCache')) {
    if (cache !== undefined) clearCacheDirtyState(cache, sessionId)
    const table = cache?.table
    if (table !== undefined && typeof table.delete === 'function') {
      try { await table.delete(sessionId) } catch (error) {
        log.warn('projection table delete failed', sessionId, error)
      }
    }
    try {
      await fsp.rm(join(projectionCacheDir, `${sessionId}.json`), { force: true })
    } catch (error) {
      log.warn('projection cache file delete failed', sessionId, error)
    }
  }

  /** Remove any physical leftovers recorded by an earlier delete (for example a cache flushed during shutdown). */
  async function cleanupTombstone(sessionId, cache = cacheService ?? ctx.get('sessionProjectionCache')) {
    const directories = await findSessionDirectories(sessionsRoot, sessionId)
    for (const directory of directories) {
      try { await fsp.rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }) } catch (error) {
        log.warn('tombstone cleanup failed for session directory', sessionId, error)
      }
    }
    await removeEmptyParents(sessionsRoot, directories)
    await dropProjectionCache(sessionId, cache)
  }

  async function cleanupTombstones() {
    for (const sessionId of [...tombstones]) {
      await cleanupTombstone(sessionId)
    }
  }

  /** Remove projection cache documents whose session no longer has a stored log. */
  async function cleanupOrphanProjectionCaches() {
    let names
    try {
      names = await fsp.readdir(projectionCacheDir)
    } catch {
      return
    }
    let knownIds = null
    try {
      const snapshots = await ctx.get('sessionPersistence')?.list?.()
      if (Array.isArray(snapshots)) knownIds = new Set(snapshots.map(snapshot => snapshot.header.id))
    } catch {}
    for (const name of names) {
      if (!name.endsWith('.json')) continue
      const sessionId = name.slice(0, -5)
      if (!isSessionId(sessionId) || tombstones.has(sessionId)) continue
      if (knownIds !== null && knownIds.has(sessionId)) continue
      const directories = await findSessionDirectories(sessionsRoot, sessionId)
      if (directories.length > 0) continue
      log.info('removing orphan projection cache', sessionId)
      await dropProjectionCache(sessionId)
    }
  }

  async function deleteSession(request) {
    const sessionId = typeof request === 'string' ? request : request?.sessionId
    log.info('delete requested', { sessionId })
    if (!isSessionId(sessionId)) return { ok: false, error: 'Invalid session id' }
    const persistence = ctx.get('sessionPersistence')
    if (persistence === undefined) return { ok: false, error: 'Session persistence is unavailable' }
    let directories
    try {
      directories = await resolveSessionDirectories(persistence, sessionsRoot, sessionId)
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }

    let stopped = false
    let liveSession = ctx.get('sessions')?.get?.(sessionId)
    try {
      const agent = ctx.get('agents')?.get?.(sessionId)
      if (agent !== undefined) {
        stopped = await stopAgent(agent)
        liveSession = agent.session ?? liveSession
        if (typeof ctx.get('sessions')?.flush === 'function') await ctx.get('sessions').flush(agent.session)
      } else if (liveSession !== undefined && typeof ctx.get('sessions')?.flush === 'function') {
        await ctx.get('sessions').flush(liveSession)
      }
    } catch (error) {
      log.warn('could not quiesce live session; refusing to delete', sessionId, error)
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }

    const workspaceRegistry = ctx.get('workspaceRegistry')
    try {
      if (workspaceRegistry !== undefined) {
        for (const workspace of workspaceRegistry.list()) {
          if (workspace.sessionIds.includes(sessionId)) await workspace.detachSession(sessionId)
        }
        await workspaceRegistry.unarchiveSession(sessionId)
        await workspaceRegistry.unpinSession(sessionId)
      }
    } catch (error) {
      log.warn('could not detach session from workspaces', sessionId, error)
      return { ok: false, error: `Could not detach the session from its workspace: ${error instanceof Error ? error.message : String(error)}` }
    }

    // From this point on, suppress delayed projection-cache writes for this
    // session and close any live persistence handle before deleting files.
    tombstones.add(sessionId)
    await saveTombstones()
    let handleClosed = false
    let failure = null
    try {
      if (liveSession?.data !== undefined && typeof liveSession.data.close === 'function') {
        await liveSession.data.close()
        handleClosed = true
      }
      await dropProjectionCache(sessionId)
      for (const directory of directories) {
        await fsp.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 })
      }
      await removeEmptyParents(sessionsRoot, directories)
    } catch (error) {
      failure = error
      log.error('failed to remove session files', sessionId, error)
    }

    if (failure !== null) {
      // The operation failed; do not keep suppressing cache writes for a
      // session that may still be usable. A closed persistence handle still
      // leaves the Session in memory, so report the real error instead of
      // pretending the delete succeeded.
      tombstones.delete(sessionId)
      await saveTombstones()
      return { ok: false, error: `Could not delete the session files: ${failure instanceof Error ? failure.message : String(failure)}` }
    }

    // Connected Clients use this event to mark the row removed immediately.
    try { ctx.emit('api-session/removed', sessionId) } catch {}
    log.info('deleted session', sessionId, { stopped, handleClosed, directories })
    return { ok: true, sessionId, stopped, handleClosed, removed: true, removedDirectories: directories }
  }

  // Once the projection cache exists, guard its write path against tombstones
  // and clean anything a previous process flushed during shutdown.
  ctx.inject(['sessionProjectionCache'], (cacheCtx) => {
    const cache = cacheCtx.sessionProjectionCache
    cacheService = cache
    if (cache !== undefined && typeof cache.write === 'function') {
      originalCacheWrite = cache.write
      cache.write = function guardedProjectionWrite(session) {
        if (session !== null && session !== undefined && tombstones.has(session.id)) {
          clearCacheDirtyState(cache, session.id)
          return Promise.resolve()
        }
        return originalCacheWrite.call(this, session)
      }
    }
    void cleanupTombstones()
      .then(() => cleanupOrphanProjectionCaches())
      .catch(error => log.warn('startup tombstone/orphan cleanup failed', error))
    return () => {
      if (cacheService === cache && originalCacheWrite !== undefined) cacheService.write = originalCacheWrite
      cacheService = undefined
      originalCacheWrite = undefined
    }
  })

  // Filesystem tombstones can be cleaned even before the cache service exists.
  void cleanupTombstones().catch(error => log.warn('filesystem tombstone cleanup failed', error))

  const bridge = defineRemoteService({
    packageName: '@local/dsh-session-delete',
    serviceKey: 'sessionDelete',
    namespace: 'sessionDelete',
    methods: [{
      name: 'deleteSession',
      parameters: ['request'],
      description: 'Permanently delete one session, close its live persistence handle and remove its workspace, archive, pin and projection-cache records.',
      async handler(request) {
        return deleteSession(request)
      },
    }, {
      name: 'diagnostics',
      parameters: [],
      description: 'Return the recent session-delete debug log, tombstones and resolved storage paths.',
      async handler() {
        let storedSessions = null
        let liveAgents = null
        try { storedSessions = (await ctx.get('sessionPersistence')?.list?.())?.length ?? null } catch (error) {
          log.warn('diagnostics: could not list stored sessions', error)
        }
        try { liveAgents = ctx.get('agents')?.list?.().length ?? null } catch {}
        return {
          ok: true,
          service: 'sessionDelete',
          version: PLUGIN_VERSION,
          dshHome,
          sessionsRoot,
          projectionCache: projectionCacheDir,
          tombstonesFile,
          tombstones: [...tombstones],
          storedSessions,
          liveAgents,
          cacheGuardInstalled: originalCacheWrite !== undefined,
          debug: log.snapshot(),
        }
      },
    }],
  })
  bridge.install(ctx)
}
