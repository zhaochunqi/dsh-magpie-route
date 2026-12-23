/**
 * Client dock: one ambient line below the composer that shows the real upstream
 * model behind the configured magpie routing group. It polls the package's
 * Host half over a same-origin route (the gateway itself sends no CORS headers).
 * Clicking the line opens a details dialog with the full route; it does not
 * trigger a manual refresh.
 *
 * The refresh is event-driven: an idle query is held open by the Host until the
 * next magpie request starts, and while a request is being routed the line polls
 * once a second, so a new route shows up within about a second instead of on the
 * next fixed tick.
 *
 * The label follows the DSH UI language (Chinese / English). Only the `react`
 * and `react-dom` (for the portaled dialog) modules are required; all styling
 * is inline so the factory does not depend on any other client builtin.
 */
window.__ModuleLoader__.load({
  id: 'dsh-magpie-route',
  factory(require) {
    const React = require('react')
    const { createPortal } = require('react-dom')
    const h = React.createElement
    const ROUTE = '/plugins/magpie-route/route'
    const FAST_MS = 1000
    const GRACE_MS = 5000
    const FAST_WINDOW_MS = 300000
    const RETRY_MS = 5000
    const IDLE_MIN_MS = 1000
    const PANEL_ID = 'magpie-route-details'
    const DOCK_ATTR = 'data-magpie-route-dock'
    const PANEL_ATTR = 'data-magpie-route-details'
    const NS = 'magpieRoute'

    const DICT = {
      zh: {
        label: 'magpie 真实路由',
        loading: '读取中…',
        unreachable: '网关不可用',
        none: '暂无路由',
        noneDetail: '当前会话暂无请求路由',
        noRouteHint: '发起一次 magpie 请求后，这里会显示本会话当前或最近的路由。',
        inFlight: '进行中',
        inFlightPrefix: '另有 ',
        inFlightSuffix: ' 条进行中',
        settled: '已完成',
        clickDetails: '点击查看详情',
        closeDetails: '点击收起详情',
        realModel: '真实模型',
        requested: '请求别名',
        rule: '命中规则',
        status: '状态',
        updated: '最近更新',
        source: '数据源',
        error: '错误信息',
      },
      en: {
        label: 'magpie real route',
        loading: 'loading…',
        unreachable: 'gateway unreachable',
        none: 'no route yet',
        noneDetail: 'no request route for this session yet',
        noRouteHint: "Make a magpie request and this session's current or last route will appear here.",
        inFlight: 'in flight',
        inFlightPrefix: '',
        inFlightSuffix: ' in flight',
        settled: 'settled',
        clickDetails: 'click for details',
        closeDetails: 'click to hide details',
        realModel: 'real model',
        requested: 'requested alias',
        rule: 'matched rule',
        status: 'status',
        updated: 'last updated',
        source: 'source',
        error: 'error',
      },
    }

    const baseStyle = {
      display: 'flex',
      alignItems: 'center',
      gap: 6,
      width: 'auto',
      minWidth: 0,
      margin: 0,
      padding: '1px 8px',
      border: 0,
      background: 'transparent',
      color: 'var(--dsw-alias-label-secondary)',
      font: 'inherit',
      fontSize: 'calc(var(--dsh-content-font-size-secondary, 13px) - 1px)',
      lineHeight: 'calc(20px + var(--dsh-content-font-delta-secondary, 0px))',
      textAlign: 'left',
      cursor: 'pointer',
      borderRadius: 6,
      transition: 'background-color 120ms ease',
    }
    const textStyle = {
      minWidth: 0,
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap',
    }
    const panelBaseStyle = {
      position: 'fixed',
      zIndex: 1100,
      boxSizing: 'border-box',
      padding: 16,
      border: 0,
      borderRadius: 'var(--dsw-radius-lg)',
      background: 'var(--dsw-specific-menu)',
      backdropFilter: 'var(--dsw-menu-backdrop-filter)',
      '--dsw-elevation-stroke-color': 'var(--dsw-alias-border-l1)',
      boxShadow: 'var(--dsw-elevation-prominent)',
      color: 'var(--dsw-alias-label-secondary)',
      fontSize: 12,
      lineHeight: '18px',
      cursor: 'default',
      overflowX: 'hidden',
      overflowY: 'auto',
      textAlign: 'left',
    }
    const detailsListStyle = {
      display: 'grid',
      gridTemplateColumns: 'minmax(70px, auto) minmax(0, 1fr)',
      gap: '6px 16px',
      margin: 0,
    }
    const detailsLabelStyle = {
      margin: 0,
      color: 'var(--dsw-alias-label-tertiary)',
      whiteSpace: 'nowrap',
    }
    const detailsValueStyle = {
      margin: 0,
      minWidth: 0,
      color: 'var(--dsw-alias-label-secondary)',
      textAlign: 'right',
      overflowWrap: 'anywhere',
      fontVariantNumeric: 'tabular-nums',
    }

    function currentLang(ctx) {
      try {
        const snapshot = ctx.locale.getLocale()
        const id = snapshot && (snapshot.active || snapshot.id)
        return String(id || 'zh').slice(0, 2) === 'en' ? 'en' : 'zh'
      } catch {
        return 'zh'
      }
    }

    function MagpieRouteDock(props) {
      const ctx = props.ctx
      // `sessionId` is the slot's standard session-scoped prop; the injected
      // alias is kept for the existing registration and older hosts.
      const session = props.routeSessionId ?? props.sessionId
      const [state, setState] = React.useState({ phase: 'loading' })
      const [lang, setLang] = React.useState(() => currentLang(ctx))
      const [hovered, setHovered] = React.useState(false)
      const [focused, setFocused] = React.useState(false)
      const [open, setOpen] = React.useState(false)
      const [placement, setPlacement] = React.useState(null)

      React.useEffect(() => {
        let unsubscribe = null
        try {
          unsubscribe = ctx.locale.subscribe(() => setLang(currentLang(ctx)))
        } catch {
          /* locale is optional for rendering */
        }
        return () => {
          if (typeof unsubscribe === 'function') unsubscribe()
        }
      }, [ctx])

      React.useEffect(() => {
        let alive = true
        let timer = null
        let controller = null
        let since = 0
        let painted = false
        let fastUntil = 0
        let fastSince = 0

        /** Poll fast for a while: a route is being resolved or just appeared. */
        const active = () => {
          const now = Date.now()
          if (fastSince === 0) fastSince = now
          if (now - fastSince < FAST_WINDOW_MS) fastUntil = now + GRACE_MS
        }

        const schedule = delay => {
          if (alive) timer = setTimeout(run, delay)
        }

        const run = async () => {
          const fast = Date.now() < fastUntil
          if (!fast) fastSince = 0
          // Only a drawn dock parks a query; the first paint answers at once.
          const hold = !fast && painted
          const query = []
          if (session) query.push(`session=${encodeURIComponent(session)}`)
          if (hold) {
            query.push(`since=${since}`, 'wait=1')
          } else if (since > 0) {
            query.push(`since=${since}`)
          }
          const started = Date.now()
          controller = typeof AbortController === 'function' ? new AbortController() : null
          try {
            const response = await fetch(query.length === 0 ? ROUTE : `${ROUTE}?${query.join('&')}`, {
              headers: { accept: 'application/json' },
              ...(controller === null ? {} : { signal: controller.signal }),
            })
            // A refused or failed read can answer with a body that is empty or
            // not JSON (the web server sends a bare 400/401/403/503). Treat that
            // as a readable HTTP failure instead of an opaque SyntaxError, and
            // keep polling so the line recovers by itself.
            let body = null
            try {
              body = await response.json()
            } catch {
              body = null
            }
            if (!alive) return
            painted = true
            if (!response.ok || body === null || body.error) {
              fastUntil = 0
              setState({
                phase: 'error',
                message: (body && body.error) || `HTTP ${response.status} from ${ROUTE}`,
              })
              schedule(RETRY_MS)
              return
            }
            const observed = Number(body.lastRequestAt)
            if (Number.isFinite(observed) && observed > since) {
              since = observed
              active()
            }
            if (body.pending > 0) active()
            setState({
              phase: 'ok',
              kind: body.kind || 'session-empty',
              route: (body.routes || [])[0] || null,
              pending: body.pending || 0,
            })
            // A held answer means a request just started: go again at once.
            const held = Date.now() - started > 250
            schedule(Date.now() < fastUntil ? FAST_MS : (held ? 0 : IDLE_MIN_MS))
          } catch (error) {
            if (!alive) return
            fastUntil = 0
            setState({ phase: 'error', message: String((error && error.message) || error) })
            schedule(RETRY_MS)
          }
        }
        void run()
        return () => {
          alive = false
          if (timer) clearTimeout(timer)
          if (controller) controller.abort()
        }
      }, [session])

      React.useEffect(() => {
        if (!open || typeof document === 'undefined') return
        const onKeyDown = event => {
          if (event.key !== 'Escape') return
          setOpen(false)
          const trigger = document.querySelector(`[${DOCK_ATTR}]`)
          if (trigger !== null && typeof trigger.focus === 'function') trigger.focus()
        }
        const onPointerDown = event => {
          const target = event.target
          if (
            target
            && typeof target.closest === 'function'
            && (target.closest(`[${DOCK_ATTR}]`) !== null || target.closest(`[${PANEL_ATTR}]`) !== null)
          ) return
          setOpen(false)
        }
        const onResize = () => setOpen(false)
        document.addEventListener('keydown', onKeyDown)
        document.addEventListener('pointerdown', onPointerDown, true)
        window.addEventListener('resize', onResize)
        const panel = document.getElementById(PANEL_ID)
        if (panel !== null) {
          if (typeof panel.getBoundingClientRect === 'function') {
            const box = panel.getBoundingClientRect()
            if (box.left + box.width > window.innerWidth - 12) {
              setPlacement(current => current === null
                ? current
                : { ...current, left: Math.max(12, window.innerWidth - 12 - box.width) })
            }
          }
          if (typeof panel.focus === 'function') panel.focus({ preventScroll: true })
        }
        return () => {
          document.removeEventListener('keydown', onKeyDown)
          document.removeEventListener('pointerdown', onPointerDown, true)
          window.removeEventListener('resize', onResize)
        }
      }, [open])

      const t = DICT[lang] || DICT.zh
      let dot = 'var(--dsw-alias-state-idle-primary)'
      let text = t.loading
      let detail = `${t.label} · ${t.loading}`
      let message = ''
      let panelRows = []
      let panelNote = ''
      if (state.phase === 'error') {
        dot = 'var(--dsw-alias-state-error-primary)'
        text = t.unreachable
        detail = `${t.label} · ${t.unreachable}`
        message = state.message || ''
        panelRows = [
          { label: t.status, value: t.unreachable },
          { label: t.error, value: message || t.unreachable },
        ]
      } else if (state.phase === 'ok') {
        const route = state.route
        if (!route) {
          text = t.none
          detail = `${t.label} · ${t.noneDetail}`
          panelRows = [{ label: t.status, value: t.noneDetail }]
          panelNote = t.noRouteHint
        } else {
          dot = 'var(--dsw-alias-state-success-primary)'
          const asked = route.asked && route.asked !== route.real ? `${route.asked} → ` : ''
          const rule = route.rule ? ` [${route.rule}]` : ''
          const pendingText = state.pending > 0
            ? (state.kind === 'session'
              ? t.inFlight
              : `${t.inFlightPrefix}${state.pending}${t.inFlightSuffix}`.trim())
            : ''
          const pending = pendingText ? ` · ${pendingText}` : ''
          text = route.real
          detail = `${t.label} · ${asked}${route.real}${rule}${pending}`
          panelRows = [
            ...(route.asked && route.asked !== route.real
              ? [{ label: t.requested, value: route.asked }]
              : []),
            { label: t.realModel, value: route.real },
            ...(route.rule ? [{ label: t.rule, value: route.rule }] : []),
            { label: t.status, value: pendingText || t.settled },
            ...(route.time ? [{ label: t.updated, value: route.time }] : []),
          ]
        }
      } else {
        panelRows = [{ label: t.status, value: t.loading }]
      }
      panelRows.push({ label: t.source, value: ROUTE })

      const hint = open ? t.closeDetails : t.clickDetails
      const title = `${detail}${message ? `\n${message}` : ''}\n${hint}`
      const ariaLabel = `${detail}${message ? ` · ${message}` : ''} · ${hint}`
      const style = focused
        ? {
            ...baseStyle,
            background: 'var(--dsw-alias-interactive-bg-hover)',
            outline: '2px solid var(--dsw-alias-link)',
            outlineOffset: 1,
          }
        : hovered
          ? { ...baseStyle, background: 'var(--dsw-alias-interactive-bg-hover)' }
          : baseStyle
      const dotStyle = {
        flex: '0 0 auto',
        width: 6,
        height: 6,
        borderRadius: '50%',
        background: dot,
      }

      const openDetails = event => {
        if (open) {
          setOpen(false)
          return
        }
        const rect = event.currentTarget.getBoundingClientRect()
        const viewportWidth = window.innerWidth
        setPlacement({
          left: Math.max(12, rect.left),
          bottom: Math.max(12, window.innerHeight - rect.top + 8),
          maxWidth: Math.min(440, Math.max(200, viewportWidth - 24)),
          maxHeight: Math.max(120, Math.min(480, rect.top - 20)),
        })
        setOpen(true)
      }

      const button = h('button', {
        type: 'button',
        style,
        title,
        'aria-label': ariaLabel,
        'aria-haspopup': 'dialog',
        'aria-expanded': open,
        'aria-controls': open ? PANEL_ID : undefined,
        [DOCK_ATTR]: '',
        onMouseEnter: () => setHovered(true),
        onMouseLeave: () => setHovered(false),
        onFocus: event => {
          try {
            setFocused(event.currentTarget.matches(':focus-visible'))
          } catch {
            setFocused(true)
          }
        },
        onBlur: () => setFocused(false),
        onClick: openDetails,
      },
      h('span', { style: dotStyle }),
      h('span', { style: textStyle }, text))

      if (!open || placement === null || typeof document === 'undefined') return button

      const panel = h('div', {
        id: PANEL_ID,
        [PANEL_ATTR]: '',
        role: 'dialog',
        'aria-label': t.label,
        tabIndex: -1,
        style: {
          ...panelBaseStyle,
          left: placement.left,
          bottom: placement.bottom,
          width: 'max-content',
          maxWidth: placement.maxWidth,
          maxHeight: placement.maxHeight,
        },
      },
      h('div', {
        style: {
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          marginBottom: 8,
          color: 'var(--dsw-alias-label-primary)',
          fontWeight: 500,
        },
      }, h('span', { style: dotStyle }), h('span', null, t.label)),
      h('div', {
        style: {
          borderTop: '0.5px solid var(--dsw-alias-border-l2)',
          marginBottom: 10,
        },
      }),
      h('dl', { style: detailsListStyle },
        panelRows.flatMap((row, index) => [
          h('dt', { key: `label-${index}`, style: detailsLabelStyle }, row.label),
          h('dd', { key: `value-${index}`, style: detailsValueStyle }, row.value),
        ])),
      panelNote
        ? h('p', { style: { margin: '10px 0 0', color: 'var(--dsw-alias-label-tertiary)' } }, panelNote)
        : null)

      return h(React.Fragment, null, button, createPortal(panel, document.body))
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => {
          const disposers = []
          for (const locale of Object.keys(DICT)) {
            try {
              disposers.push(ctx.locale.register(NS, locale, DICT[locale]))
            } catch {
              /* locale registration is best-effort */
            }
          }
          return () => {
            for (const dispose of disposers) {
              try {
                dispose()
              } catch {
                /* ignore */
              }
            }
          }
        }, 'dsh-magpie-route: dictionaries')

        ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock',
          id: 'magpie-route-dock',
          order: 40,
          inject: sessionId => ({ routeSessionId: sessionId }),
        }, props => h(MagpieRouteDock, { ...props, ctx })))
      },
    }
  },
})
