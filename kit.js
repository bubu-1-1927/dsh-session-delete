/**
 * @local/dsh-plugin-kit - small, dependency-free helpers for plain-JavaScript
 * DeepSeek Harness plugins.
 *
 * DSH's Host/Client Remote bridge normally needs generated Typert metadata.
 * These helpers build the same wire shape at runtime for ordinary JS plugins:
 * the Host exposes decorated-style markers (which the Gateway's SRC fallback
 * accepts), and the Client mounts a strict contribution for ctx.remote.
 */

/** Marker property read by the Host Gateway's source-mode fallback. */
export const REMOTE_METHODS_MARKER = '@deepseek-ai/dsh-typert-protocol/remote-methods'

/** Version of the kit's public helper surface. */
export const PLUGIN_KIT_VERSION = '1.1.0'

const passThrough = Object.freeze({
  parse(value) {
    return value
  },
})

/**
 * Build a strict-looking codec for a value that needs no Client-side parsing.
 * The Host validates the JSON envelope; the Client only needs a strict codec
 * descriptor so the Remote contribution can be mounted.
 * @param {string} typeSymbol - documentation label for the codec.
 * @returns {{mode: 'strict', typeSymbol: string, create: () => {parse: (value: unknown) => unknown}}}
 */
export function passthroughCodec(typeSymbol) {
  return {
    mode: 'strict',
    typeSymbol,
    create: () => passThrough,
  }
}

/**
 * Build a Client-mountable Typert Remote contribution for simple JSON methods.
 * @param {string} packageName - package that owns the methods.
 * @param {Record<string, {
 *   service?: string,
 *   description?: string,
 *   parameters?: Array<{name: string, wire?: string, description?: string, optional?: boolean}>,
 *   result?: string,
 * }>} methods - endpoint (`namespace/method`) to method definition.
 * @returns {{package: string, descriptors: object[]}}
 */
export function remoteContribution(packageName, methods) {
  const descriptors = Object.entries(methods).map(([endpoint, definition]) => {
    const slash = endpoint.indexOf('/')
    if (slash <= 0 || slash === endpoint.length - 1) {
      throw new Error(`remote endpoint must be "namespace/method": ${endpoint}`)
    }
    const namespace = endpoint.slice(0, slash)
    const method = endpoint.slice(slash + 1)
    const parameters = (definition.parameters ?? []).map((parameter) => {
      const wire = parameter.wire ?? parameter.name
      return {
        name: parameter.name,
        wire,
        source: 'json',
        ...(parameter.description === undefined ? {} : { description: parameter.description }),
        ...(parameter.optional === true ? { acceptsUndefined: true } : {}),
        codec: passthroughCodec(`${packageName}#${endpoint}:${wire}`),
      }
    })
    return {
      id: `${packageName}#${endpoint}`,
      service: definition.service ?? namespace,
      namespace,
      method,
      invocation: { kind: 'direct' },
      parameters,
      ...(definition.description === undefined ? {} : { description: definition.description }),
      result: passthroughCodec(definition.result ?? `${packageName}#${endpoint}:result`),
    }
  })
  return { package: packageName, descriptors }
}

/**
 * Create a Cordis Service-compatible plain object plus its Client remote
 * contribution. Install it with `bridge.install(ctx)`; the service is owned by
 * the plugin fiber and removed automatically when the plugin unloads.
 *
 * @param {{
 *   packageName: string,
 *   serviceKey: string,
 *   namespace?: string,
 *   methods: Array<{
 *     name: string,
 *     handler: Function,
 *     parameters: Array<string | {name: string, wire?: string, description?: string, optional?: boolean}>,
 *     description?: string,
 *     result?: string,
 *   }>,
 * }} definition
 * @returns {{service: object, contribution: object, install: (ctx: any) => () => void}}
 */
export function defineRemoteService(definition) {
  const { packageName, serviceKey, namespace = serviceKey, methods } = definition
  if (!packageName || !serviceKey || !Array.isArray(methods)) {
    throw new TypeError('defineRemoteService requires packageName, serviceKey, and methods[]')
  }
  class RemoteService {}
  const markerMethods = []
  const clientMethods = {}
  for (const method of methods) {
    if (typeof method.handler !== 'function') {
      throw new TypeError(`remote method ${method.name} needs a handler function`)
    }
    const parameters = (method.parameters ?? []).map((parameter) =>
      typeof parameter === 'string' ? { name: parameter } : parameter)
    Object.defineProperty(RemoteService.prototype, method.name, {
      configurable: true,
      writable: true,
      value: method.handler,
    })
    markerMethods.push({
      method: method.name,
      invocation: { kind: 'direct' },
    })
    clientMethods[`${namespace}/${method.name}`] = {
      service: serviceKey,
      description: method.description,
      parameters,
      result: method.result,
    }
  }
  Object.defineProperty(RemoteService.prototype, REMOTE_METHODS_MARKER, {
    configurable: true,
    value: { version: 1, methods: markerMethods },
  })
  const service = new RemoteService()
  service.typertRemote = Object.freeze({ service, serviceKey, namespace })
  const contribution = remoteContribution(packageName, clientMethods)
  return {
    service,
    contribution,
    install(ctx) {
      return ctx.provide(serviceKey, service)
    },
  }
}

/**
 * Return a snapshot source for a Client plugin. React's useSyncExternalStore
 * can subscribe directly to the returned `subscribe`/`getSnapshot` pair.
 * @template T
 * @param {T} initial
 */
export function createStore(initial) {
  let value = initial
  const listeners = new Set()
  return {
    getSnapshot: () => value,
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    set(next) {
      if (Object.is(next, value)) return
      value = next
      for (const listener of [...listeners]) listener()
    },
    update(updater) {
      this.set(updater(value))
    },
  }
}

/**
 * Create a safe, namespaced logger that never throws during plugin unload.
 * @param {any} ctx - Cordis context.
 * @param {string} scope - log prefix.
 */
export function createLogger(ctx, scope) {
  const prefix = `[${scope}]`
  return {
    info: (...args) => { try { ctx.logger?.info?.(prefix, ...args) } catch {} },
    warn: (...args) => { try { ctx.logger?.warn?.(prefix, ...args) } catch {} },
    error: (...args) => { try { ctx.logger?.error?.(prefix, ...args) } catch {} },
  }
}

/** Render one log argument without letting an exotic value break logging. */
function formatArgument(value) {
  if (typeof value === 'string') return value
  if (value instanceof Error) return value.stack || value.message
  try {
    if (value !== null && typeof value === 'object') return JSON.stringify(value)
  } catch {}
  return String(value)
}

/**
 * Create a logger with an in-memory ring buffer for diagnostics.
 *
 * Unlike `createLogger`, this records the most recent messages so a plugin's
 * `diagnostics` Remote method (or a debug panel) can show why an operation
 * failed without requiring access to the Host process logs.
 *
 * @param {any} ctx - Cordis context.
 * @param {string} scope - log scope and diagnostic label.
 * @param {{ maxEntries?: number }} [options]
 */
export function createDebugger(ctx, scope, options = {}) {
  const maxEntries = Number.isInteger(options.maxEntries) && options.maxEntries > 0 ? options.maxEntries : 80
  const entries = []
  let sequence = 0
  const record = (level, args) => {
    const entry = {
      seq: ++sequence,
      time: new Date().toISOString(),
      level,
      message: args.map(formatArgument).join(' '),
    }
    entries.push(entry)
    if (entries.length > maxEntries) entries.splice(0, entries.length - maxEntries)
    try {
      ctx.logger?.[level]?.(`[${scope}]`, ...args)
    } catch {}
    return entry
  }
  return {
    scope,
    info: (...args) => record('info', args),
    warn: (...args) => record('warn', args),
    error: (...args) => record('error', args),
    debug: (...args) => record('info', args),
    entries: () => entries.map(entry => ({ ...entry })),
    snapshot: () => ({
      scope,
      kitVersion: PLUGIN_KIT_VERSION,
      maxEntries,
      entries: entries.map(entry => ({ ...entry })),
    }),
    clear() { entries.length = 0 },
  }
}

/**
 * Normalize an operation into `{ ok, value }` or `{ ok, error, message }`.
 * Host handlers can return this shape consistently instead of throwing.
 * @template T
 * @param {() => T | Promise<T>} operation
 * @param {(error: unknown) => string} [formatError]
 * @returns {Promise<{ok: true, value: T} | {ok: false, error: string, message: string}>}
 */
export async function settle(operation, formatError = error => error instanceof Error ? error.message : String(error)) {
  try {
    return { ok: true, value: await operation() }
  } catch (error) {
    const message = formatError(error)
    return { ok: false, error: message, message }
  }
}

/** Localized text helper shared by simple pluralized messages. */
export function pickText(locale, zh, en) {
  return String(locale ?? '').toLowerCase().startsWith('zh') ? zh : en
}
