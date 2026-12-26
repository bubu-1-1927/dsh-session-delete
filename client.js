/* Client half of Session delete. Loaded as a self-contained DSH Client module. */
window.__ModuleLoader__.load({
  id: '@local/dsh-session-delete',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { Fragment, useCallback, useEffect, useRef, useState, useSyncExternalStore } = React

    const PKG = '@local/dsh-session-delete'
    const pass = { parse: (value) => value }
    const codec = (label) => ({ mode: 'strict', typeSymbol: label, create: () => pass })
    const contribution = {
      package: PKG,
      descriptors: [{
        id: PKG + '#sessionDelete/deleteSession',
        service: 'sessionDelete',
        namespace: 'sessionDelete',
        method: 'deleteSession',
        invocation: { kind: 'direct' },
        description: 'Permanently delete one stored session.',
        parameters: [{ name: 'request', wire: 'request', source: 'json', codec: codec(PKG + '#delete:request') }],
        result: codec(PKG + '#delete:result'),
      }, {
        id: PKG + '#sessionDelete/diagnostics',
        service: 'sessionDelete',
        namespace: 'sessionDelete',
        method: 'diagnostics',
        invocation: { kind: 'direct' },
        description: 'Read the recent debug log and storage paths.',
        parameters: [],
        result: codec(PKG + '#diagnostics:result'),
      }],
    }

    function createStore(initial) {
      let value = initial
      const listeners = new Set()
      return {
        getSnapshot: () => value,
        subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
        set(next) {
          if (Object.is(value, next)) return
          value = next
          for (const listener of [...listeners]) listener()
        },
      }
    }

    const CSS = `
.dsh-sd-backdrop {
  position: fixed; inset: 0; z-index: 1000; display: flex; align-items: center;
  justify-content: center; padding: 24px; background: rgba(0, 0, 0, 0.36);
  pointer-events: auto;
}
.dsh-sd-dialog {
  box-sizing: border-box; width: min(430px, 100%); padding: 20px;
  border-radius: var(--dsw-radius-lg); background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary); box-shadow: var(--dsw-shadow-lv3);
  font-size: 13px; line-height: 20px;
}
.dsh-sd-title { margin: 0 0 8px; font-size: 15px; font-weight: 500; line-height: 22px; }
.dsh-sd-desc { margin: 0 0 8px; }
.dsh-sd-warn { margin: 0 0 16px; color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere; }
.dsh-sd-error { margin: 0 0 12px; color: var(--dsw-alias-state-error-primary); overflow-wrap: anywhere; }
.dsh-sd-status { margin: 0 0 12px; color: var(--dsw-alias-label-secondary); }
.dsh-sd-actions { display: flex; justify-content: flex-end; gap: 8px; }
.dsh-sd-btn {
  padding: 5px 12px; border: 1px solid var(--dsw-alias-border-l1);
  border-radius: var(--dsw-radius-xs); background: transparent;
  color: var(--dsw-alias-label-primary); font: inherit; line-height: 18px; cursor: pointer;
}
.dsh-sd-btn:disabled { opacity: 0.5; cursor: default; }
.dsh-sd-btn:focus-visible {
  outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 2px;
}
.dsh-sd-btn.dsh-sd-danger { color: var(--dsw-alias-state-error-primary); border-color: var(--dsw-alias-state-error-primary); }
`

    return {
      inject: ['remote', 'slots', 'contextMenus'],
      async apply(ctx) {
        const unmount = await ctx.remote.$mount(contribution)
        // `remote.<namespace>` is a Cordis service installed by $mount above.
        // It must be injected before it can be read from ctx; reading it from
        // the outer context throws "cannot get property … without inject".
        let deleteApi
        let resolveDeleteApi
        const deleteApiReady = new Promise((resolve) => { resolveDeleteApi = resolve })
        const remoteFiber = ctx.inject(['remote.sessionDelete'], (uiCtx) => {
          deleteApi = uiCtx.remote.sessionDelete
          resolveDeleteApi(deleteApi)
          return () => { deleteApi = undefined }
        })
        const pending = createStore(null)
        const zh = String(navigator.language || '').toLowerCase().startsWith('zh')
        const T = zh ? {
          menuDelete: '删除会话…',
          title: '永久删除会话？',
          desc: (title) => `确定要永久删除“${title}”吗？此操作无法撤销。`,
          warn: '该会话正在运行的工作会先被停止；本地会话日志、归档/置顶记录和投影缓存都会被删除。',
          cancel: '取消',
          confirm: '删除',
          deleting: '正在删除…',
          deleted: '已永久删除会话',
          failed: '删除失败',
          untitled: '未命名会话',
        } : {
          menuDelete: 'Delete session…',
          title: 'Delete this session permanently?',
          desc: (title) => `Permanently delete “${title}”? This cannot be undone.`,
          warn: 'Running work for this session is stopped first; its local session log, archive/pin records and projection cache are removed.',
          cancel: 'Cancel',
          confirm: 'Delete',
          deleting: 'Deleting…',
          deleted: 'Session permanently deleted',
          failed: 'Delete failed',
          untitled: 'Untitled session',
        }
        const openConfirm = (sessionId, displayTitle) => {
          pending.set({ sessionId, displayTitle, nonce: Date.now() })
        }

        function DeleteOverlay() {
          const request = useSyncExternalStore(pending.subscribe, pending.getSnapshot)
          const [busy, setBusy] = useState(false)
          const [error, setError] = useState(null)
          const confirmRef = useRef(null)

          useEffect(() => {
            if (request === null) return
            setBusy(false)
            setError(null)
            const timer = setTimeout(() => { confirmRef.current?.focus() }, 0)
            return () => { clearTimeout(timer) }
          }, [request?.sessionId, request?.nonce])

          useEffect(() => {
            if (request === null) return
            const onKeyDown = (event) => {
              if (event.key === 'Escape' && !busy) pending.set(null)
            }
            window.addEventListener('keydown', onKeyDown)
            return () => { window.removeEventListener('keydown', onKeyDown) }
          }, [request, busy])

          const close = useCallback(() => {
            if (!busy) pending.set(null)
          }, [busy])

          const confirm = useCallback(async () => {
            if (request === null || busy) return
            setBusy(true)
            setError(null)
            try {
              const api = deleteApi ?? await deleteApiReady
              const result = await api.deleteSession({ sessionId: request.sessionId })
              if (result.ok && result.value && result.value.ok) {
                pending.set(null)
                try { ctx.contextMenus.notify(T.deleted, true) } catch {}
              } else {
                const message = result.ok
                  ? (result.value?.error || 'Unknown error')
                  : result.error.message
                setError(T.failed + ': ' + message)
                setBusy(false)
              }
            } catch (reason) {
              setError(T.failed + ': ' + (reason instanceof Error ? reason.message : String(reason)))
              setBusy(false)
            }
          }, [request, busy])

          if (request === null) return h(Fragment, null, h('style', null, CSS))
          const title = request.displayTitle || T.untitled
          return h(Fragment, null,
            h('style', null, CSS),
            h('div', {
              className: 'dsh-sd-backdrop',
              onMouseDown: (event) => { if (event.target === event.currentTarget) close() },
            },
            h('div', {
              className: 'dsh-sd-dialog',
              role: 'dialog',
              'aria-modal': 'true',
              'aria-labelledby': 'dsh-sd-title',
              'aria-describedby': 'dsh-sd-warn',
            },
            h('h2', { id: 'dsh-sd-title', className: 'dsh-sd-title' }, T.title),
            h('p', { className: 'dsh-sd-desc' }, T.desc(title)),
            h('p', { id: 'dsh-sd-warn', className: 'dsh-sd-warn' }, T.warn),
            busy && h('p', { className: 'dsh-sd-status', role: 'status' }, T.deleting),
            error !== null && h('p', { className: 'dsh-sd-error', role: 'alert' }, error),
            h('div', { className: 'dsh-sd-actions' },
              h('button', { type: 'button', className: 'dsh-sd-btn', disabled: busy, onClick: close }, T.cancel),
              h('button', {
                ref: confirmRef,
                type: 'button',
                className: 'dsh-sd-btn dsh-sd-danger',
                disabled: busy,
                onClick: confirm,
              }, busy ? T.deleting : T.confirm),
            ))))
        }

        const disposeDialog = ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay', id: 'session-delete.dialog',
        }, DeleteOverlay))
        const disposeMenu = ctx.contextMenus.register({
          id: 'session.delete',
          target: 'session',
          order: 650,
          observe: () => [pending],
          resolve: (target) => [{
            id: 'delete',
            label: T.menuDelete,
            danger: true,
            separatorBefore: true,
            afterContent: true,
            failureLabel: T.failed,
            run: () => { openConfirm(target.sessionId, target.displayTitle) },
          }],
        })
        return async () => {
          disposeMenu()
          disposeDialog()
          await remoteFiber.dispose()
          await unmount()
        }
      },
    }
  },
})
