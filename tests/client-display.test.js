import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'

// Minimal hooks runtime: enough to re-render the dock after its fetch resolves
// without a DOM. Effects run once per dependency change and are cleaned up by
// dispose(), just like React would on unmount.
function hookReact() {
  const slots = []
  let cursor = 0
  const React = {
    Fragment: 'Fragment',
    createElement(type, props, ...children) {
      return { type, props: { ...props, children } }
    },
    useState(initial) {
      const index = cursor++
      if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial
      return [
        slots[index],
        next => {
          slots[index] = typeof next === 'function' ? next(slots[index]) : next
        },
      ]
    },
    useEffect(effect, deps) {
      const index = cursor++
      const previous = slots[index]
      const nextDeps = Array.isArray(deps) ? deps : []
      const same = previous !== undefined
        && previous.deps.length === nextDeps.length
        && nextDeps.every((value, i) => Object.is(value, previous.deps[i]))
      if (same) return
      if (previous !== undefined && typeof previous.cleanup === 'function') previous.cleanup()
      slots[index] = { deps: nextDeps, cleanup: effect() }
    },
  }
  return {
    React,
    startRender() {
      cursor = 0
    },
    dispose() {
      for (const slot of slots) {
        if (slot !== undefined && slot !== null && typeof slot.cleanup === 'function') slot.cleanup()
      }
    },
  }
}

function textOf(node) {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (node !== null && typeof node === 'object' && node.props !== undefined) return textOf(node.props.children)
  return ''
}

function findNode(node, predicate) {
  if (node === null || typeof node !== 'object') return null
  if (predicate(node)) return node
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findNode(child, predicate)
      if (found !== null) return found
    }
    return null
  }
  const children = node.props !== undefined ? node.props.children : undefined
  return findNode(children, predicate)
}

async function mountDock(t, responses, { lang = 'zh', sessionProp = 'inject' } = {}) {
  let factory
  const listeners = { document: new Map(), window: new Map() }
  const documentStub = {
    body: {},
    addEventListener(type, listener) { listeners.document.set(type, listener) },
    removeEventListener(type) { listeners.document.delete(type) },
    getElementById() { return null },
    querySelector() { return null },
  }
  const windowStub = {
    __ModuleLoader__: { load(module) { factory = module.factory } },
    innerWidth: 1200,
    innerHeight: 800,
    addEventListener(type, listener) { listeners.window.set(type, listener) },
    removeEventListener(type) { listeners.window.delete(type) },
  }
  vm.runInNewContext(await readFile(new URL('../client.js', import.meta.url), 'utf8'), {
    window: windowStub,
    document: documentStub,
    fetch: (...args) => globalThis.fetch(...args),
    setTimeout: () => 1,
    clearTimeout() {},
    setImmediate,
  })

  const hooks = hookReact()
  const plugin = factory(name => {
    if (name === 'react') return hooks.React
    if (name === 'react-dom') return { createPortal: node => node }
    throw new Error(`unexpected client module: ${name}`)
  })

  let entry
  const ctx = {
    effect() {},
    locale: {
      getLocale: () => ({ active: lang }),
      subscribe: () => () => {},
      register: () => () => {},
    },
    slots: {
      inject(name, install) { install() },
      register(options, component) { entry = { options, component } },
    },
  }
  plugin.apply(ctx)

  const calls = []
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(String(url))
    const payload = responses[Math.min(calls.length - 1, responses.length - 1)]
    return {
      ok: payload.ok !== false,
      status: payload.status ?? 200,
      async json() {
        return payload.body ?? payload
      },
    }
  })

  t.after(() => hooks.dispose())
  const dock = entry.component(
    sessionProp === 'standard'
      ? { ctx, sessionId: 'session-A' }
      : entry.options.inject('session-A'),
  )
  const render = () => {
    hooks.startRender()
    return dock.type(dock.props)
  }

  const initial = render()
  await new Promise(resolve => setImmediate(resolve))
  await new Promise(resolve => setImmediate(resolve))
  const next = render()
  const button = next

  return {
    button,
    initialButton: initial,
    text: textOf(next),
    initialText: textOf(initial),
    calls,
    render,
    listeners,
    clickEvent: () => ({
      currentTarget: {
        getBoundingClientRect: () => ({ left: 100, top: 300 }),
      },
    }),
  }
}

test('shows only the real model; the tooltip hints at the details dialog', async t => {
  const { button, text } = await mountDock(t, [{
    kind: 'session',
    routes: [{ asked: 'group/daily', real: 'workbuddy-ai/hy4free', rule: 'session-affinity' }],
    lastRequestAt: 111,
    pending: 0,
  }])

  assert.equal(text, 'workbuddy-ai/hy4free')
  assert.equal(
    button.props.title,
    'magpie 真实路由 · group/daily → workbuddy-ai/hy4free [session-affinity]\n点击查看详情',
  )
  assert.equal(
    button.props['aria-label'],
    'magpie 真实路由 · group/daily → workbuddy-ai/hy4free [session-affinity] · 点击查看详情',
  )
  assert.equal(button.props['aria-haspopup'], 'dialog')
  assert.equal(button.props['aria-expanded'], false)
  assert.equal(button.props['aria-controls'], undefined)
  assert.notEqual(button.props.style.width, '100%', 'the dock entry should not stretch to fill its slot')
})

test('does not repeat the model when the requested name is already the real model', async t => {
  const { button, text } = await mountDock(t, [{
    kind: 'session',
    routes: [{ asked: 'api-local/local-deepseek-flash', real: 'api-local/local-deepseek-flash' }],
    lastRequestAt: 111,
    pending: 0,
  }])

  assert.equal(text, 'api-local/local-deepseek-flash')
  assert.equal(
    button.props.title,
    'magpie 真实路由 · api-local/local-deepseek-flash\n点击查看详情',
  )
  assert.equal(button.props['aria-label'], 'magpie 真实路由 · api-local/local-deepseek-flash · 点击查看详情')
})

test('an in-flight route stays visible only in the tooltip and details dialog', async t => {
  const { button, text } = await mountDock(t, [{
    kind: 'session',
    routes: [{ asked: 'group/daily', real: 'workbuddy-ai/hy4free' }],
    lastRequestAt: 111,
    pending: 1,
  }])

  assert.equal(text, 'workbuddy-ai/hy4free')
  assert.ok(button.props.title.startsWith('magpie 真实路由 · group/daily → workbuddy-ai/hy4free · 进行中'))
  assert.ok(!text.includes('进行中'))
})

test('empty and error states use short labels and keep their detail in the tooltip', async t => {
  const empty = await mountDock(t, [{ kind: 'session-empty', routes: [], lastRequestAt: 0 }])
  assert.equal(empty.text, '暂无路由')
  assert.equal(empty.button.props.title, 'magpie 真实路由 · 当前会话暂无请求路由\n点击查看详情')

  const failed = await mountDock(t, [{ ok: false, status: 502, body: { error: 'bad gateway' } }])
  assert.equal(failed.text, '网关不可用')
  assert.equal(
    failed.button.props.title,
    'magpie 真实路由 · 网关不可用\nbad gateway\n点击查看详情',
  )
  assert.equal(
    failed.button.props['aria-label'],
    'magpie 真实路由 · 网关不可用 · bad gateway · 点击查看详情',
  )
})

test('the initial loading state is just the short status', async t => {
  const { initialText, initialButton } = await mountDock(t, [{ kind: 'session-empty', routes: [], lastRequestAt: 0 }])
  assert.equal(initialText, '读取中…')
  assert.equal(
    initialButton.props.title,
    'magpie 真实路由 · 读取中…\n点击查看详情',
  )
  assert.equal(initialButton.props['aria-label'], 'magpie 真实路由 · 读取中… · 点击查看详情')
})

test('English copy stays compact and localised', async t => {
  const { button, text } = await mountDock(t, [{
    kind: 'session',
    routes: [{ asked: 'group/daily', real: 'workbuddy-ai/hy4free' }],
    lastRequestAt: 111,
    pending: 0,
  }], { lang: 'en' })

  assert.equal(text, 'workbuddy-ai/hy4free')
  assert.equal(
    button.props.title,
    'magpie real route · group/daily → workbuddy-ai/hy4free\nclick for details',
  )
  assert.equal(button.props['aria-label'], 'magpie real route · group/daily → workbuddy-ai/hy4free · click for details')
})

test('clicking the dock opens a details dialog with the full route and closes again', async t => {
  const { button, render, clickEvent } = await mountDock(t, [{
    kind: 'session',
    routes: [{ asked: 'group/daily', real: 'workbuddy-ai/hy4free', rule: 'session-affinity', time: '12:34:56' }],
    lastRequestAt: 111,
    pending: 0,
  }])

  button.props.onClick(clickEvent())
  const opened = render()
  const openedButton = findNode(opened, node => node.type === 'button')
  const dialog = findNode(opened, node => node.props?.role === 'dialog')

  assert.ok(dialog, 'opens a dialog')
  assert.equal(dialog.props.id, 'magpie-route-details')
  assert.equal(dialog.props.style.position, 'fixed')
  assert.equal(dialog.props.style.left, 100)
  assert.equal(dialog.props.style.width, 'max-content')
  assert.equal(dialog.props.style.maxWidth, 440)
  assert.equal(openedButton.props['aria-expanded'], true)
  assert.equal(openedButton.props['aria-controls'], 'magpie-route-details')
  assert.match(openedButton.props.title, /点击收起详情$/)

  const content = textOf(dialog)
  for (const piece of [
    'magpie 真实路由',
    '请求别名', 'group/daily',
    '真实模型', 'workbuddy-ai/hy4free',
    '命中规则', 'session-affinity',
    '状态', '已完成',
    '最近更新', '12:34:56',
    '数据源', '/plugins/magpie-route/route',
  ]) {
    assert.ok(content.includes(piece), `details dialog includes ${piece}`)
  }
  assert.ok(!content.includes('点击外部或按 Esc 关闭'), 'the dialog has no close hint')

  openedButton.props.onClick(clickEvent())
  const closed = render()
  assert.equal(closed.type, 'button')
  assert.equal(closed.props['aria-expanded'], false)
  assert.equal(closed.props['aria-controls'], undefined)
})

test('the details dialog shows a same-name route only once and includes its rule', async t => {
  const { button, render, clickEvent } = await mountDock(t, [{
    kind: 'session',
    routes: [{ asked: 'api-local/local-deepseek-flash', real: 'api-local/local-deepseek-flash', rule: 'affinity' }],
    lastRequestAt: 111,
    pending: 0,
  }])

  button.props.onClick(clickEvent())
  const dialog = findNode(render(), node => node.props?.role === 'dialog')
  const content = textOf(dialog)

  assert.ok(content.includes('真实模型'))
  assert.ok(content.includes('命中规则'))
  assert.ok(content.includes('affinity'))
  assert.ok(!content.includes('请求别名'))
})

test('the details dialog explains an empty route and includes an error message', async t => {
  const empty = await mountDock(t, [{ kind: 'session-empty', routes: [], lastRequestAt: 0 }])
  empty.button.props.onClick(empty.clickEvent())
  const emptyContent = textOf(findNode(empty.render(), node => node.props?.role === 'dialog'))
  assert.ok(emptyContent.includes('当前会话暂无请求路由'))
  assert.ok(emptyContent.includes('发起一次 magpie 请求后'))
  assert.ok(emptyContent.includes('数据源'))

  const failed = await mountDock(t, [{ ok: false, status: 502, body: { error: 'bad gateway' } }])
  failed.button.props.onClick(failed.clickEvent())
  const failedContent = textOf(findNode(failed.render(), node => node.props?.role === 'dialog'))
  assert.ok(failedContent.includes('网关不可用'))
  assert.ok(failedContent.includes('错误信息'))
  assert.ok(failedContent.includes('bad gateway'))
})

test('Escape and an outside pointer close the details dialog', async t => {
  const { button, render, listeners, clickEvent } = await mountDock(t, [{
    kind: 'session',
    routes: [{ asked: 'group/daily', real: 'workbuddy-ai/hy4free' }],
    lastRequestAt: 111,
    pending: 0,
  }])

  button.props.onClick(clickEvent())
  render()
  assert.equal(typeof listeners.document.get('keydown'), 'function')
  listeners.document.get('keydown')({ key: 'Escape' })
  assert.equal(render().props['aria-expanded'], false)

  const reopened = (() => {
    button.props.onClick(clickEvent())
    return render()
  })()
  const reopenedButton = findNode(reopened, node => node.type === 'button')
  assert.equal(reopenedButton.props['aria-expanded'], true)
  const onPointerDown = listeners.document.get('pointerdown')
  assert.equal(typeof onPointerDown, 'function')
  onPointerDown({ target: { closest: () => null } })
  assert.equal(render().props['aria-expanded'], false)
})

test('reads the slot standard sessionId prop when no injected alias is present', async t => {
  const { calls, text } = await mountDock(t, [{
    kind: 'session',
    routes: [{ asked: 'group/daily', real: 'workbuddy-ai/hy4free' }],
    lastRequestAt: 111,
    pending: 0,
  }], { sessionProp: 'standard' })

  assert.equal(calls[0], '/plugins/magpie-route/route?session=session-A')
  assert.equal(text, 'workbuddy-ai/hy4free')
})

test('a same-name route still shows its rule and in-flight marker once', async t => {
  const { button, text } = await mountDock(t, [{
    kind: 'session',
    routes: [{ asked: 'api-local/local-deepseek-flash', real: 'api-local/local-deepseek-flash', rule: 'affinity' }],
    lastRequestAt: 111,
    pending: 1,
  }])

  assert.equal(text, 'api-local/local-deepseek-flash')
  assert.equal(
    button.props.title,
    'magpie 真实路由 · api-local/local-deepseek-flash [affinity] · 进行中\n点击查看详情',
  )
})
