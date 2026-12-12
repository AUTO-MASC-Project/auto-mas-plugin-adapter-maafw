const adapter = new URL(import.meta.url).pathname.split('/').find(part => part.startsWith('builtin:field.'))
  ?.slice('builtin:field.'.length, -'-task-queue'.length)
const weekdays = ['日', '一', '二', '三', '四', '五', '六']
const own = (value, key) => value && Object.hasOwn(value, key) ? value[key] : undefined

function node(tag, content) {
  const element = document.createElement(tag)
  if (content !== undefined) element.textContent = content
  return element
}

function button(title, callback) {
  const element = node('button', title)
  element.type = 'button'
  element.className = 'el-button el-button--small'
  element.addEventListener('click', callback)
  return element
}

function label(title, control) {
  const element = node('label')
  control.setAttribute('aria-label', title)
  element.append(title, ' ', control)
  element.style.display = 'inline-flex'
  element.style.gap = '.25em'
  return element
}

function choices(items, selection, placeholder) {
  const control = node('select')
  if (placeholder) control.append(new Option(placeholder, ''))
  for (const { name, label: text } of items) control.append(new Option(text ?? name, name))
  if (selection && !items.some(item => item.name === selection)) control.append(new Option(selection, selection))
  control.value = selection ?? ''
  return control
}

export function mount(host, context) {
  let queue = []
  let serialized
  let lastInput
  let request
  let error = ''
  let catalog
  function save(redraw = true) {
    serialized = queue.length ? JSON.stringify(queue) : ''
    context.onChange(serialized)
    if (redraw) render()
  }

  function renderOptions(entry, task) {
    const parent = node('div')
    parent.style.display = 'grid'
    parent.style.gap = '.35em'
    const drawn = new Set()
    const setOption = (key, value, redraw = true) => {
      entry.options = { ...entry.options, [key]: value }
      if (value === undefined) delete entry.options[key]
      if (!Object.keys(entry.options).length) delete entry.options
      save(redraw)
    }
    const append = key => {
      if (drawn.has(key)) return
      drawn.add(key)
      const option = catalog.options.find(item => item.name === key)
      if (!option) return
      const current = own(entry.options, key)
      if (option.type === 'input') {
        for (const field of option.inputs) {
          const control = node('input')
          const existing = own(current, field.name)
          control.value = field.password && String(existing ?? '').startsWith('mas-secret:') ? '' : existing ?? ''
          if (field.password) control.type = 'password'
          control.placeholder = field.password && existing !== undefined ? '已保存，留空保持不变' : field.default ?? '继承'
          control.title = field.verifyError ?? ''
          const inherited = node('input')
          inherited.type = 'checkbox'
          inherited.checked = existing === undefined
          control.disabled = inherited.checked
          const update = () => {
            const values = { ...own(entry.options, key) }
            // A saved password stays as it is until a new one is typed.
            if (!inherited.checked && !(field.password && !control.value && existing !== undefined)) values[field.name] = control.value
            else if (!inherited.checked && field.password) values[field.name] = existing
            else delete values[field.name]
            setOption(key, Object.keys(values).length ? values : undefined, false)
          }
          control.addEventListener('input', update)
          inherited.addEventListener('change', () => {
            control.disabled = inherited.checked
            update()
          })
          const row = node('div')
          row.append(label(`${option.label} · ${field.label}`, control), ' ', label('继承', inherited))
          parent.append(row)
        }
      } else if (option.type === 'hotkey') {
        for (const hotkey of option.hotkeys ?? []) {
          const control = node('input')
          const existing = own(current, hotkey.name)
          control.value = existing ?? ''
          control.placeholder = hotkey.default ?? 'Ctrl+Alt+A'
          control.addEventListener('input', () => {
            const values = { ...own(entry.options, key) }
            if (control.value) values[hotkey.name] = control.value
            else delete values[hotkey.name]
            setOption(key, Object.keys(values).length ? values : undefined, false)
          })
          parent.append(label(`${option.label} · ${hotkey.label}`, control))
        }
      } else if (option.type === 'select' || option.type === 'switch' || option.type === 'scan_select') {
        const control = choices(option.cases, current, '继承')
        control.addEventListener('change', () => setOption(key, control.value || undefined))
        parent.append(label(option.label, control))
        const selected = current ?? option.defaultCase ?? option.cases[0]?.name
        option.cases.find(item => item.name === selected)?.options?.forEach(append)
      } else if (option.type === 'checkbox') {
        const toggles = node('div')
        const useDefaults = node('input')
        useDefaults.type = 'checkbox'
        useDefaults.checked = current === undefined
        const selected = Array.isArray(current) ? current : option.defaultCase ?? []
        useDefaults.addEventListener('change', () => setOption(key, useDefaults.checked ? undefined : selected))
        toggles.append(label(`${option.label} · 继承`, useDefaults))
        for (const item of option.cases) {
          const control = node('input')
          control.type = 'checkbox'
          control.disabled = useDefaults.checked
          control.checked = selected.includes(item.name)
          control.addEventListener('change', () => {
            setOption(key, control.checked ? [...selected, item.name] : selected.filter(name => name !== item.name))
          })
          toggles.append(label(item.label, control), ' ')
        }
        parent.append(toggles)
        for (const item of option.cases) if (selected.includes(item.name)) item.options?.forEach(append)
      }
    }
    task?.options?.forEach(append)
    for (const key of Object.keys(entry.options ?? {})) {
      if (!drawn.has(key)) parent.append(button(`删除当前不可用选项：${key}`, () => setOption(key, undefined)))
    }
    return parent
  }

  function render() {
    host.replaceChildren()
    if (!catalog) {
      const note = node('p', error || (lastInput ? '正在读取任务目录…' : '选择项目目录后可配置任务实例。'))
      note.setAttribute('role', 'status')
      host.append(note)
      return
    }
    const tasks = catalog.tasks
    const list = node('ol')
    for (const [index, entry] of queue.entries()) {
      const task = tasks.find(item => item.name === entry.name)
      const item = node('li')
      const details = node('details')
      const title = () => entry.label || task?.label || entry.name
      const summary = node('summary', task ? title() : `${entry.name}（当前选择不可用）`)
      if (entry.enabled === false) summary.append('（停用）')
      details.append(summary)
      const enabled = node('input')
      enabled.type = 'checkbox'
      enabled.checked = entry.enabled !== false
      enabled.addEventListener('change', () => {
        entry.enabled = enabled.checked
        save(false)
        summary.textContent = title()
        if (!enabled.checked) summary.append('（停用）')
      })
      const rename = node('input')
      rename.maxLength = 40
      rename.value = entry.label ?? ''
      rename.placeholder = task?.label ?? entry.name
      rename.addEventListener('input', () => {
        if (rename.value.trim()) entry.label = rename.value.trim()
        else delete entry.label
        save(false)
        summary.textContent = title()
        if (entry.enabled === false) summary.append('（停用）')
      })
      const days = node('div', '运行星期（不选或全选即每天） ')
      for (const [day, title] of weekdays.entries()) {
        const control = node('input')
        control.type = 'checkbox'
        control.checked = entry.weekdays?.includes(day) ?? false
        control.addEventListener('change', () => {
          const values = new Set(entry.weekdays)
          if (control.checked) values.add(day)
          else values.delete(day)
          entry.weekdays = [...values].sort()
          if (entry.weekdays.length === 7) delete entry.weekdays
          save(false)
        })
        days.append(label(title, control), ' ')
      }
      const move = step => {
        const target = index + step
        const item = queue.splice(index, 1)[0]
        queue.splice(target, 0, item)
        save()
      }
      const up = button('上移', () => move(-1))
      up.disabled = index === 0
      const down = button('下移', () => move(1))
      down.disabled = index === queue.length - 1
      const copy = button('复制', () => {
        queue.splice(index + 1, 0, structuredClone(entry))
        save()
      })
      copy.disabled = queue.length >= 250
      const remove = button('移除', () => {
        queue.splice(index, 1)
        save()
      })
      details.append(label('启用', enabled), ' ', label('显示名', rename), ' ', up, ' ', down, ' ', copy, ' ', remove, days, renderOptions(entry, task))
      details.addEventListener('toggle', () => details.open ? opened.add(index) : opened.delete(index))
      details.open = opened.has(index)
      item.append(details)
      list.append(item)
    }
    const select = choices(tasks, undefined, '选择要添加的任务')
    select.setAttribute('aria-label', '选择要添加的任务')
    const add = button('添加任务', () => {
      const task = tasks.find(item => item.name === select.value)
      if (!task) return
      const count = Math.min(250 - queue.length, task.repeatCount)
      for (let index = 0; index < count; index++) queue.push({ name: task.name })
      opened.add(queue.length - count)
      save()
    })
    add.disabled = true
    select.addEventListener('change', () => { add.disabled = !select.value || queue.length >= 250 })
    host.append(list, select, ' ', add)
    if (!queue.length) {
      const preset = catalog.presets.find(item => item.name === catalog.preset)
      const defaults = preset?.tasks ?? tasks.filter(task => task.defaultCheck).map(task => ({ name: task.name }))
      const available = defaults.filter(item => tasks.some(task => task.name === item.name))
      if (available.length) host.append(' ', button(preset ? '填入所选预设' : '填入默认任务', () => {
        queue = available.slice(0, 250).map(({ name, enabled }) => ({ name, enabled }))
        save()
      }))
    }
  }

  const opened = new Set()
  function update(next) {
    context = next
    const inputs = next.inputs ?? (next.scriptId ? { scriptId: next.scriptId } : {})
    const input = inputs.scriptId || inputs.projectPath ? JSON.stringify(inputs) : ''
    if (next.modelValue !== serialized) {
      serialized = next.modelValue
      try {
        const data = serialized ? JSON.parse(serialized) : []
        queue = Array.isArray(data) ? data : []
      } catch { queue = [] }
      render()
    }
    if (input === lastInput) return
    lastInput = input
    request?.abort()
    catalog = undefined
    error = ''
    render()
    if (!input) return
    const controller = new AbortController()
    request = controller
    const id = `${adapter}.${inputs.scriptId ? 'account.' : ''}task-queue.catalog`
    fetch('/api/ui/v1/query', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, input: inputs }),
      signal: controller.signal,
    }).then(async response => {
      const result = await response.json()
      if (!response.ok || !result.data) throw new Error(result.error ?? '无法读取任务目录')
      if (!controller.signal.aborted) catalog = result.data
    }).catch(cause => {
      if (!controller.signal.aborted) error = cause.message
    }).finally(() => { if (!controller.signal.aborted) render() })
  }
  update(context)
  return { update, dispose() { request?.abort(); host.replaceChildren() } }
}
