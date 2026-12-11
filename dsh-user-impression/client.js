/**
 * Client half of @local/user-impression.
 *
 * A Settings section for the impression store: current state, observation
 * entries, injection settings, and the exact preview. The Host injects only
 * the preview, never this form.
 */
window.__ModuleLoader__.load({
  id: '@local/user-impression',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'user-impression'

    const API_ROOT = new URL('user-impression/api/', document.baseURI)

    const DICT = {
      en: {
        section: 'Impression of You',
        titlePrefix: 'Impression of ',
        titleSuffix: '',
        intro: 'This is not your persona; it is what Xiao Yi gradually notices about you. Only a compact card is injected, to make replies warmer. You can edit or delete anything.',
        loading: 'Loading…',
        currentTitle: 'Recent state',
        currentHint: 'Mood, focus, and needs right now. Expires automatically, so stale states do not linger.',
        mood: 'Mood',
        focus: 'Focused on',
        needs: 'Needs',
        ttl: 'Keep for (hours)',
        saveState: 'Save state',
        savingState: 'Saving…',
        clearState: 'Clear state',
        stateSaved: 'Recent state saved.',
        stateCleared: 'Recent state cleared.',
        expired: 'Expired',
        until: 'Until',
        entriesTitle: 'Observations',
        entriesHint: 'Confidence below 0.5 is kept here but not injected. Boundary entries are never pruned first.',
        empty: 'No observations yet.',
        category: 'Category',
        confidence: 'Confidence',
        text: 'Observation',
        add: 'Add',
        adding: 'Adding…',
        delete: 'Delete',
        entryAdded: 'Observation added.',
        entryDeleted: 'Observation deleted.',
        settingsTitle: 'Injection',
        addressee: 'Call them',
        maxChars: 'Limit',
        maxCharsHint: '400–1600 characters',
        saveSettings: 'Save injection settings',
        settingsSaved: 'Injection settings saved.',
        previewTitle: 'Injected preview',
        previewHint: 'This is the exact context added before replies; the form is not injected.',
        emptyPreview: 'No stable impression is ready to inject yet.',
        chars: 'characters',
        error: 'Something went wrong',
      },
      zh: {
        section: '对用户的印象',
        titlePrefix: '对',
        titleSuffix: '的印象',
        intro: '这不是用户的人设，而是助手从对话里逐渐形成的观察。只注入一小段，用来让回应更有温度；你可以修改或删除。',
        loading: '加载中…',
        currentTitle: '最近',
        currentHint: '最近的情绪、在忙什么、需要什么。会自动过期，避免旧状态一直留在上下文里。',
        mood: '情绪',
        focus: '在忙',
        needs: '需要',
        ttl: '保留（小时）',
        saveState: '保存最近状态',
        savingState: '保存中…',
        clearState: '清除最近状态',
        stateSaved: '最近状态已保存。',
        stateCleared: '最近状态已清除。',
        expired: '已过期',
        until: '有效期至',
        entriesTitle: '印象条目',
        entriesHint: '置信度低于 0.5 的会保留在这里，但不注入；边界条目不会被优先裁掉。',
        empty: '还没有印象条目。',
        category: '分类',
        confidence: '置信度',
        text: '观察',
        add: '添加',
        adding: '添加中…',
        delete: '删除',
        entryAdded: '印象已添加。',
        entryDeleted: '印象已删除。',
        settingsTitle: '注入设置',
        addressee: '称呼',
        maxChars: '上限',
        maxCharsHint: '400–1600 字',
        saveSettings: '保存注入设置',
        settingsSaved: '注入设置已保存。',
        previewTitle: '注入预览',
        previewHint: '这是每次回复前真正加进去的那段文字；表单本身不会进入上下文。',
        emptyPreview: '还没有足够稳定的印象可以注入。',
        chars: '字',
        error: '出了点问题',
      },
    }

    const styles = {
      section: {
        display: 'flex',
        flexDirection: 'column',
        gap: 16,
        maxWidth: 800,
        padding: '4px 0 24px',
        color: 'var(--dsw-alias-label-primary)',
      },
      title: { margin: 0, fontSize: 18, fontWeight: 600, lineHeight: 1.4 },
      intro: {
        margin: '6px 0 0',
        fontSize: 13,
        lineHeight: 1.6,
        color: 'var(--dsw-alias-label-secondary)',
      },
      card: {
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
        padding: 16,
        border: '1px solid var(--dsw-alias-border-l1)',
        borderRadius: 12,
        background: 'var(--dsw-alias-bg-layer-1)',
      },
      cardTitle: { margin: 0, fontSize: 14, fontWeight: 600, lineHeight: 1.4 },
      subTitle: { margin: '6px 0 0', fontSize: 13, fontWeight: 600, lineHeight: 1.4 },
      field: { display: 'flex', flexDirection: 'column', gap: 6 },
      label: {
        fontSize: 12,
        fontWeight: 500,
        color: 'var(--dsw-alias-label-secondary)',
      },
      input: {
        boxSizing: 'border-box',
        width: '100%',
        padding: '8px 10px',
        borderRadius: 7,
        border: '1px solid var(--dsw-alias-border-l1)',
        background: 'var(--dsw-alias-bg-base)',
        color: 'var(--dsw-alias-label-primary)',
        fontSize: 13,
        lineHeight: 1.5,
        outline: 'none',
        fontFamily: 'inherit',
      },
      textarea: {
        boxSizing: 'border-box',
        width: '100%',
        minHeight: 64,
        padding: '8px 10px',
        borderRadius: 7,
        border: '1px solid var(--dsw-alias-border-l1)',
        background: 'var(--dsw-alias-bg-base)',
        color: 'var(--dsw-alias-label-primary)',
        fontSize: 13,
        lineHeight: 1.55,
        outline: 'none',
        resize: 'vertical',
        fontFamily: 'inherit',
      },
      select: {
        boxSizing: 'border-box',
        width: '100%',
        padding: '8px 10px',
        borderRadius: 7,
        border: '1px solid var(--dsw-alias-border-l1)',
        background: 'var(--dsw-alias-bg-base)',
        color: 'var(--dsw-alias-label-primary)',
        fontSize: 13,
        lineHeight: 1.5,
        outline: 'none',
      },
      hint: {
        fontSize: 12,
        lineHeight: 1.5,
        color: 'var(--dsw-alias-label-secondary)',
      },
      meta: { fontSize: 12, color: 'var(--dsw-alias-label-secondary)' },
      actions: { display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
      primary: {
        padding: '7px 14px',
        borderRadius: 7,
        border: '1px solid transparent',
        background: 'var(--dsw-alias-brand-primary)',
        color: '#fff',
        fontSize: 13,
        fontWeight: 500,
        cursor: 'pointer',
      },
      secondary: {
        padding: '7px 14px',
        borderRadius: 7,
        border: '1px solid var(--dsw-alias-border-l1)',
        background: 'transparent',
        color: 'var(--dsw-alias-label-primary)',
        fontSize: 13,
        fontWeight: 500,
        cursor: 'pointer',
      },
      danger: {
        padding: '2px 8px',
        borderRadius: 6,
        border: '1px solid var(--dsw-alias-border-l1)',
        background: 'transparent',
        color: 'var(--dsw-alias-state-error-primary)',
        fontSize: 12,
        cursor: 'pointer',
      },
      disabled: { opacity: 0.55, cursor: 'default' },
      notice: { fontSize: 12, lineHeight: 1.5 },
      list: { display: 'flex', flexDirection: 'column', gap: 8 },
      entry: {
        display: 'flex',
        flexDirection: 'column',
        gap: 4,
        padding: '10px 12px',
        border: '1px solid var(--dsw-alias-border-l1)',
        borderRadius: 8,
        background: 'var(--dsw-alias-bg-layer-2)',
      },
      entryHead: {
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: 8,
      },
      badge: {
        padding: '1px 6px',
        borderRadius: 999,
        background: 'var(--dsw-alias-bg-base)',
        border: '1px solid var(--dsw-alias-border-l1)',
        fontSize: 11,
        color: 'var(--dsw-alias-label-secondary)',
      },
      entryText: {
        fontSize: 13,
        lineHeight: 1.55,
        color: 'var(--dsw-alias-label-primary)',
      },
      preview: {
        margin: 0,
        padding: 12,
        maxHeight: 280,
        overflow: 'auto',
        whiteSpace: 'pre-wrap',
        wordBreak: 'break-word',
        border: '1px solid var(--dsw-alias-border-l1)',
        borderRadius: 8,
        background: 'var(--dsw-alias-bg-layer-2)',
        color: 'var(--dsw-alias-label-primary)',
        fontSize: 12,
        lineHeight: 1.6,
        fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace',
      },
    }

    async function request(path, options) {
      const response = await fetch(new URL(path, API_ROOT), {
        cache: 'no-store',
        ...options,
        headers: {
          accept: 'application/json',
          ...(options && options.headers ? options.headers : {}),
        },
      })
      let body = {}
      try {
        body = await response.json()
      } catch {
        body = {}
      }
      if (!response.ok || body.ok === false) {
        const error = new Error(body.error || `HTTP ${response.status}`)
        error.code = body.code
        throw error
      }
      return body
    }

    function useLocaleRevision(ctx) {
      const subscribe = React.useCallback(
        (onChange) => ctx.locale.subscribe(onChange),
        [ctx],
      )
      const getSnapshot = React.useCallback(
        () => ctx.locale.getSnapshot(),
        [ctx],
      )
      React.useSyncExternalStore(subscribe, getSnapshot)
    }

    function Field({ label, hint, children }) {
      return h('label', { style: styles.field },
        h('span', { style: styles.label }, label),
        children,
        hint ? h('span', { style: styles.hint }, hint) : null)
    }

    function Button({ children, onClick, disabled, primary, danger }) {
      return h('button', {
        type: 'button',
        onClick,
        disabled,
        style: {
          ...(danger ? styles.danger : primary ? styles.primary : styles.secondary),
          ...(disabled ? styles.disabled : {}),
        },
      }, children)
    }

    function ImpressionSettings({ ctx }) {
      useLocaleRevision(ctx)
      const t = ctx.locale.bind(NS)
      const [data, setData] = React.useState(null)
      const [stateForm, setStateForm] = React.useState({ mood: '', focus: '', needs: '', ttlHours: 72 })
      const [entryForm, setEntryForm] = React.useState({ category: 'style', text: '', confidence: 0.7 })
      const [settingsForm, setSettingsForm] = React.useState({ addressee: '用户', maxChars: 800 })
      const [notice, setNotice] = React.useState(null)
      const [busy, setBusy] = React.useState('')

      function applyResult(result) {
        setData(result)
        setSettingsForm({
          addressee: result.impression.addressee,
          maxChars: result.impression.maxChars,
        })
        const current = result.impression.current
        if (current) {
          setStateForm({
            mood: current.mood || '',
            focus: current.focus || '',
            needs: current.needs || '',
            ttlHours: 72,
          })
        } else {
          setStateForm({ mood: '', focus: '', needs: '', ttlHours: 72 })
        }
      }

      React.useEffect(() => {
        let alive = true
        void (async () => {
          try {
            const result = await request('config')
            if (alive) applyResult(result)
          } catch (error) {
            if (alive) setNotice({ kind: 'error', text: error.message })
          }
        })()
        return () => {
          alive = false
        }
      }, [])

      async function saveState() {
        if (busy) return
        setBusy('state')
        setNotice(null)
        try {
          const result = await request('state', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(stateForm),
          })
          applyResult(result)
          setNotice({ kind: 'success', text: t('stateSaved') })
        } catch (error) {
          setNotice({ kind: 'error', text: error.message })
        } finally {
          setBusy('')
        }
      }

      async function clearState() {
        if (busy) return
        setBusy('clear')
        setNotice(null)
        try {
          const result = await request('state', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ clear: true }),
          })
          applyResult(result)
          setNotice({ kind: 'success', text: t('stateCleared') })
        } catch (error) {
          setNotice({ kind: 'error', text: error.message })
        } finally {
          setBusy('')
        }
      }

      async function addEntry() {
        if (busy) return
        setBusy('add')
        setNotice(null)
        try {
          const result = await request('observe', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(entryForm),
          })
          applyResult(result)
          setEntryForm((current) => ({ ...current, text: '' }))
          setNotice({ kind: 'success', text: t('entryAdded') })
        } catch (error) {
          setNotice({ kind: 'error', text: error.message })
        } finally {
          setBusy('')
        }
      }

      async function deleteEntry(id) {
        if (busy) return
        setBusy('delete')
        setNotice(null)
        try {
          const result = await request('delete', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ id }),
          })
          applyResult(result)
          setNotice({ kind: 'success', text: t('entryDeleted') })
        } catch (error) {
          setNotice({ kind: 'error', text: error.message })
        } finally {
          setBusy('')
        }
      }

      async function saveSettings() {
        if (busy) return
        setBusy('settings')
        setNotice(null)
        try {
          const result = await request('settings', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(settingsForm),
          })
          applyResult(result)
          setNotice({ kind: 'success', text: t('settingsSaved') })
        } catch (error) {
          setNotice({ kind: 'error', text: error.message })
        } finally {
          setBusy('')
        }
      }

      if (!data) {
        return h('section', { style: styles.section },
          h('h2', { style: styles.title }, t('section')),
          h('p', {
            style: {
              ...styles.notice,
              color: notice && notice.kind === 'error'
                ? 'var(--dsw-alias-state-error-primary)'
                : 'var(--dsw-alias-label-secondary)',
            },
          }, notice ? notice.text : t('loading')))
      }

      const addressee = data.impression.addressee
      const entries = data.impression.entries || []
      const categoryLabel = (value) => (data.categories.find((entry) => entry.value === value) || { label: value }).label

      return h('section', { style: styles.section },
        h('header', null,
          h('h2', { style: styles.title }, `${t('titlePrefix')}${addressee}${t('titleSuffix')}`),
          h('p', { style: styles.intro }, t('intro'))),

        h('div', { style: styles.card },
          h('h3', { style: styles.cardTitle }, t('currentTitle')),
          h('p', { style: styles.hint }, t('currentHint')),
          h(Field, { label: t('mood') },
            h('input', {
              type: 'text',
              value: stateForm.mood,
              onChange: (event) => setStateForm((current) => ({ ...current, mood: event.target.value })),
              style: styles.input,
            })),
          h(Field, { label: t('focus') },
            h('input', {
              type: 'text',
              value: stateForm.focus,
              onChange: (event) => setStateForm((current) => ({ ...current, focus: event.target.value })),
              style: styles.input,
            })),
          h(Field, { label: t('needs') },
            h('input', {
              type: 'text',
              value: stateForm.needs,
              onChange: (event) => setStateForm((current) => ({ ...current, needs: event.target.value })),
              style: styles.input,
            })),
          h(Field, { label: t('ttl') },
            h('input', {
              type: 'number',
              min: 1,
              max: 168,
              value: stateForm.ttlHours,
              onChange: (event) => setStateForm((current) => ({ ...current, ttlHours: Number(event.target.value) })),
              style: styles.input,
            })),
          data.impression.current
            ? h('div', { style: styles.meta }, `${data.stateFresh ? t('until') : t('expired')} ${new Date(data.impression.current.expiresAt).toLocaleString()}`)
            : null,
          h('div', { style: styles.actions },
            h(Button, { onClick: saveState, disabled: busy !== '', primary: true },
              busy === 'state' ? t('savingState') : t('saveState')),
            h(Button, { onClick: clearState, disabled: busy !== '' }, t('clearState')))),

        h('div', { style: styles.card },
          h('h3', { style: styles.cardTitle }, t('entriesTitle')),
          h('p', { style: styles.hint }, t('entriesHint')),
          entries.length === 0
            ? h('p', { style: styles.hint }, t('empty'))
            : h('div', { style: styles.list }, entries.map((entry) => h('div', {
              key: entry.id,
              style: styles.entry,
            },
              h('div', { style: styles.entryHead },
                h('span', { style: styles.badge }, categoryLabel(entry.category)),
                h('span', { style: styles.meta }, `${t('confidence')} ${entry.confidence.toFixed(2)}`),
                h('span', { style: { flex: 1 } }),
                h(Button, { onClick: () => deleteEntry(entry.id), disabled: busy !== '', danger: true }, t('delete'))),
              h('div', { style: styles.entryText }, entry.text)))),

          h('h4', { style: styles.subTitle }, t('add')),
          h(Field, { label: t('category') },
            h('select', {
              value: entryForm.category,
              onChange: (event) => setEntryForm((current) => ({ ...current, category: event.target.value })),
              style: styles.select,
            }, data.categories.map((entry) => h('option', {
              key: entry.value,
              value: entry.value,
            }, entry.label)))),
          h(Field, { label: t('text') },
            h('textarea', {
              value: entryForm.text,
              rows: 2,
              onChange: (event) => setEntryForm((current) => ({ ...current, text: event.target.value })),
              style: styles.textarea,
            })),
          h(Field, { label: t('confidence') },
            h('input', {
              type: 'number',
              min: 0.1,
              max: 1,
              step: 0.05,
              value: entryForm.confidence,
              onChange: (event) => setEntryForm((current) => ({ ...current, confidence: Number(event.target.value) })),
              style: styles.input,
            })),
          h('div', { style: styles.actions },
            h(Button, { onClick: addEntry, disabled: busy !== '', primary: true },
              busy === 'add' ? t('adding') : t('add')))),

        h('div', { style: styles.card },
          h('h3', { style: styles.cardTitle }, t('settingsTitle')),
          h(Field, { label: t('addressee') },
            h('input', {
              type: 'text',
              value: settingsForm.addressee,
              onChange: (event) => setSettingsForm((current) => ({ ...current, addressee: event.target.value })),
              style: styles.input,
            })),
          h(Field, { label: t('maxChars'), hint: t('maxCharsHint') },
            h('input', {
              type: 'number',
              min: 400,
              max: 1600,
              value: settingsForm.maxChars,
              onChange: (event) => setSettingsForm((current) => ({ ...current, maxChars: Number(event.target.value) })),
              style: styles.input,
            })),
          h('div', { style: styles.actions },
            h(Button, { onClick: saveSettings, disabled: busy !== '', primary: true }, t('saveSettings')))),

        h('div', { style: styles.card },
          h('h3', { style: styles.cardTitle }, t('previewTitle')),
          h('p', { style: styles.hint }, t('previewHint')),
          h('pre', { style: styles.preview }, data.preview || t('emptyPreview')),
          h('div', { style: styles.meta }, `${data.chars} / ${data.maxChars} ${t('chars')}`)),

        notice ? h('div', {
          style: {
            ...styles.notice,
            color: notice.kind === 'error'
              ? 'var(--dsw-alias-state-error-primary)'
              : 'var(--dsw-alias-state-success-primary)',
          },
        }, notice.text) : null)
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        const translate = ctx.locale.bind(NS)
        ctx.effect(() => ctx.locale.register(NS, 'en', DICT.en), 'user-impression: locale en')
        ctx.effect(() => ctx.locale.register(NS, 'zh', DICT.zh), 'user-impression: locale zh')

        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'user-impression',
          order: 27,
          label: () => translate('section'),
        }, (props) => h(ImpressionSettings, { ...props, ctx })))
      },
    }
  },
})
