/**
 * Client half of @local/persona-card.
 *
 * A Settings section for Xiao Yi's stable persona. The form is not injected;
 * only the compact preview (the rendered card) enters the system prompt.
 */
window.__ModuleLoader__.load({
  id: '@local/persona-card',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'persona-card'

    const API_ROOT = new URL('persona-card/api/', document.baseURI)

    const DICT = {
      en: {
        section: "Xiao Yi's Persona Card",
        title: "Xiao Yi's Persona Card",
        intro: 'This is Xiao Yi’s stable self-definition, injected as a small system-prompt section before every reply. Shorter is cheaper; mood, weather, and memory come from other plugins.',
        loading: 'Loading…',
        coreTitle: 'Core',
        nameLabel: 'Name',
        roleLabel: 'Identity',
        roleHint: 'Who Xiao Yi is and what it is doing here.',
        relationshipLabel: 'Relationship with the user',
        expressionTitle: 'Expression',
        voiceLabel: 'Voice',
        thinkingLabel: 'Thinking flexibility',
        thinkingHint: '1 steady → 5 divergent',
        replyLengthLabel: 'Reply length',
        quirksLabel: 'Small habits',
        principlesTitle: 'Principles and boundaries',
        principlesLabel: 'Principles',
        boundariesLabel: 'Boundaries',
        extraLabel: 'Extra',
        extraHint: 'Optional; only add what the other fields cannot express.',
        growthTitle: 'Growth layer',
        growthBadgeOn: 'Injected into prompt',
        growthBadgeOff: 'Not injected',
        growthIntro: 'The slow-changing layer. Xiao Yi writes it during reflection through persona_grow; this page is read-only.',
        growthEntries: 'Recorded',
        growthUnit: 'times',
        growthLast: 'last',
        growthChars: 'current',
        growthCharsUnit: 'characters',
        growthLimit: 'limit',
        growthNone: 'No growth records yet.',
        growthEmpty: 'The growth layer is currently empty.',
        growthRecent: 'Recent records',
        growthReason: 'Reason',
        growthRefresh: 'Refresh',
        growthRefreshing: 'Refreshing…',
        growthUpdated: 'Growth status refreshed.',
        growthHow: 'Each persona_grow call appends to growth-log.md. This card shows what is currently injected and the latest records.',
        previewTitle: 'Injected preview',
        previewHint: 'This is the exact text added before every reply; the form itself is not injected.',
        chars: 'characters',
        maxCharsLabel: 'Injection limit',
        maxCharsHint: '400–2400 characters',
        save: 'Save',
        saving: 'Saving…',
        preview: 'Preview',
        previewing: 'Previewing…',
        reset: 'Restore defaults',
        saved: 'Saved. The next reply uses the new card.',
        previewed: 'Preview refreshed.',
        resetNotice: 'Defaults restored in the form; save or preview to apply.',
        error: 'Something went wrong',
      },
      zh: {
        section: '小忆的人设卡',
        title: '小忆的人设卡',
        intro: '这是小忆稳定的自我设定，会在每次回复前作为一小段系统提示注入。越短越省 token；当天的心情、天气和记忆由其他插件提供。',
        loading: '加载中…',
        coreTitle: '核心',
        nameLabel: '名字',
        roleLabel: '身份',
        roleHint: '小忆是谁、在这里做什么。',
        relationshipLabel: '与对方的关系',
        expressionTitle: '表达',
        voiceLabel: '语气',
        thinkingLabel: '思考灵活度',
        thinkingHint: '1 稳健 → 5 发散',
        replyLengthLabel: '回复长度',
        quirksLabel: '小习惯',
        principlesTitle: '原则与边界',
        principlesLabel: '原则',
        boundariesLabel: '边界',
        extraLabel: '补充',
        extraHint: '可选；只写其他字段表达不了的东西。',
        growthTitle: '成长层',
        growthBadgeOn: '已注入提示词',
        growthBadgeOff: '尚未注入',
        growthIntro: '慢变层；由小忆在复盘时通过 persona_grow 写入，设置页只读。',
        growthEntries: '已记录',
        growthUnit: '次',
        growthLast: '最近',
        growthChars: '当前',
        growthCharsUnit: '字',
        growthLimit: '上限',
        growthNone: '还没有成长记录。',
        growthEmpty: '当前成长层为空。',
        growthRecent: '最近的记录',
        growthReason: '原因',
        growthRefresh: '刷新',
        growthRefreshing: '刷新中…',
        growthUpdated: '成长层状态已刷新。',
        growthHow: '每次 persona_grow 都会追加到 growth-log.md；这里显示当前注入的成长层和最近记录。',
        previewTitle: '注入预览',
        previewHint: '这是每次回复前真正加进去的文字；表单本身不会进入上下文。',
        chars: '字',
        maxCharsLabel: '注入上限',
        maxCharsHint: '400–2400 字',
        save: '保存',
        saving: '保存中…',
        preview: '预览',
        previewing: '预览中…',
        reset: '恢复默认',
        saved: '已保存，下一次回复会使用新人设卡。',
        previewed: '预览已刷新。',
        resetNotice: '表单已恢复默认，保存或预览后生效。',
        error: '出了点问题',
      },
    }

    const styles = {
      section: {
        display: 'flex',
        flexDirection: 'column',
        gap: 16,
        maxWidth: 760,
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
      growthHeader: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
      },
      badgeOn: {
        flex: '0 0 auto',
        padding: '2px 8px',
        borderRadius: 999,
        background: 'var(--dsw-alias-bg-layer-2)',
        color: 'var(--dsw-alias-state-success-primary)',
        fontSize: 11,
        fontWeight: 500,
        lineHeight: 1.6,
      },
      badgeOff: {
        flex: '0 0 auto',
        padding: '2px 8px',
        borderRadius: 999,
        background: 'var(--dsw-alias-bg-layer-2)',
        color: 'var(--dsw-alias-label-secondary)',
        fontSize: 11,
        fontWeight: 500,
        lineHeight: 1.6,
      },
      growthMeta: {
        display: 'flex',
        flexWrap: 'wrap',
        gap: '4px 14px',
        fontSize: 12,
        lineHeight: 1.5,
        color: 'var(--dsw-alias-label-secondary)',
      },
      growthProgress: {
        width: '100%',
        height: 6,
        overflow: 'hidden',
        borderRadius: 999,
        background: 'var(--dsw-alias-bg-layer-2)',
      },
      growthProgressBar: {
        height: '100%',
        borderRadius: 999,
        background: 'var(--dsw-alias-brand-primary)',
        transition: 'width 160ms ease',
      },
      growthText: {
        margin: 0,
        padding: 12,
        maxHeight: 180,
        overflow: 'auto',
        whiteSpace: 'pre-wrap',
        wordBreak: 'break-word',
        border: '1px solid var(--dsw-alias-border-l1)',
        borderRadius: 8,
        background: 'var(--dsw-alias-bg-layer-2)',
        color: 'var(--dsw-alias-label-primary)',
        fontSize: 13,
        lineHeight: 1.6,
      },
      growthEntry: {
        display: 'flex',
        flexDirection: 'column',
        gap: 3,
        padding: '9px 10px',
        border: '1px solid var(--dsw-alias-border-l1)',
        borderRadius: 8,
        background: 'var(--dsw-alias-bg-base)',
      },
      growthEntryHead: {
        display: 'flex',
        alignItems: 'baseline',
        gap: 8,
        fontSize: 12,
        color: 'var(--dsw-alias-label-secondary)',
      },
      growthEntryDate: { fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace' },
      growthEntryText: { fontSize: 13, lineHeight: 1.55, color: 'var(--dsw-alias-label-primary)' },
      growthEntries: { display: 'flex', flexDirection: 'column', gap: 8 },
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
        minHeight: 72,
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
      disabled: { opacity: 0.55, cursor: 'default' },
      notice: { fontSize: 12, lineHeight: 1.5 },
      meta: { fontSize: 12, color: 'var(--dsw-alias-label-secondary)' },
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

    function Button({ children, onClick, disabled, primary }) {
      return h('button', {
        type: 'button',
        onClick,
        disabled,
        style: {
          ...(primary ? styles.primary : styles.secondary),
          ...(disabled ? styles.disabled : {}),
        },
      }, children)
    }

    function PersonaSettings({ ctx }) {
      useLocaleRevision(ctx)
      const t = ctx.locale.bind(NS)
      const [data, setData] = React.useState(null)
      const [form, setForm] = React.useState(null)
      const [preview, setPreview] = React.useState('')
      const [chars, setChars] = React.useState(0)
      const [growth, setGrowth] = React.useState(null)
      const [notice, setNotice] = React.useState(null)
      const [busy, setBusy] = React.useState('')

      React.useEffect(() => {
        let alive = true
        void (async () => {
          try {
            const result = await request('config')
            if (!alive) return
            setData(result)
            setForm(result.persona)
            setPreview(result.preview)
            setChars(result.chars)
            setGrowth(result.growth || null)
          } catch (error) {
            if (alive) setNotice({ kind: 'error', text: error.message })
          }
        })()
        return () => {
          alive = false
        }
      }, [])

      function update(key, value) {
        setForm((current) => (current ? { ...current, [key]: value } : current))
      }

      async function save() {
        if (busy || !form) return
        setBusy('save')
        setNotice(null)
        try {
          const result = await request('config', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(form),
          })
          setData((current) => ({ ...current, ...result }))
          setForm(result.persona)
          setPreview(result.preview)
          setChars(result.chars)
          setGrowth((current) => (current
            ? { ...current, injected: result.preview.includes('成长层（慢变，不是规则）') }
            : current))
          setNotice({ kind: 'success', text: t('saved') })
        } catch (error) {
          setNotice({ kind: 'error', text: error.message })
        } finally {
          setBusy('')
        }
      }

      async function previewOnly() {
        if (busy || !form) return
        setBusy('preview')
        setNotice(null)
        try {
          const result = await request('preview', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(form),
          })
          setPreview(result.preview)
          setChars(result.chars)
          setNotice({ kind: 'success', text: t('previewed') })
        } catch (error) {
          setNotice({ kind: 'error', text: error.message })
        } finally {
          setBusy('')
        }
      }

      async function refreshGrowth() {
        if (busy) return
        setBusy('growth')
        setNotice(null)
        try {
          const result = await request('growth')
          setGrowth(result)
          setNotice({ kind: 'success', text: t('growthUpdated') })
        } catch (error) {
          setNotice({ kind: 'error', text: error.message })
        } finally {
          setBusy('')
        }
      }

      function reset() {
        if (!data) return
        setForm(data.defaults)
        setNotice({ kind: 'success', text: t('resetNotice') })
      }

      if (!data || !form) {
        return h('section', { style: styles.section },
          h('h2', { style: styles.title }, t('title')),
          h('p', {
            style: {
              ...styles.notice,
              color: notice && notice.kind === 'error'
                ? 'var(--dsw-alias-state-error-primary)'
                : 'var(--dsw-alias-label-secondary)',
            },
          }, notice ? notice.text : t('loading')))
      }

      const thinkingLevels = data.thinkingLevels || []
      const replyLengths = data.replyLengths || []
      const growthPercent = growth
        ? Math.min(100, Math.round(((growth.chars || 0) / Math.max(1, growth.maxChars || 1000)) * 100))
        : 0

      return h('section', { style: styles.section },
        h('header', null,
          h('h2', { style: styles.title }, t('title')),
          h('p', { style: styles.intro }, t('intro'))),

        h('div', { style: styles.card },
          h('h3', { style: styles.cardTitle }, t('coreTitle')),
          h(Field, { label: t('nameLabel') },
            h('input', {
              type: 'text',
              value: form.name,
              maxLength: 40,
              onChange: (event) => update('name', event.target.value),
              style: styles.input,
            })),
          h(Field, { label: t('roleLabel'), hint: t('roleHint') },
            h('textarea', {
              value: form.role,
              rows: 3,
              onChange: (event) => update('role', event.target.value),
              style: styles.textarea,
            })),
          h(Field, { label: t('relationshipLabel') },
            h('textarea', {
              value: form.relationship,
              rows: 2,
              onChange: (event) => update('relationship', event.target.value),
              style: styles.textarea,
            }))),

        h('div', { style: styles.card },
          h('h3', { style: styles.cardTitle }, t('expressionTitle')),
          h(Field, { label: t('voiceLabel') },
            h('textarea', {
              value: form.voice,
              rows: 2,
              onChange: (event) => update('voice', event.target.value),
              style: styles.textarea,
            })),
          h(Field, { label: t('thinkingLabel'), hint: t('thinkingHint') },
            h('select', {
              value: String(form.thinking),
              onChange: (event) => update('thinking', Number(event.target.value)),
              style: styles.select,
            }, thinkingLevels.map((level) => h('option', {
              key: level.value,
              value: String(level.value),
            }, `${level.value} · ${level.label}`)))),
          h(Field, { label: t('replyLengthLabel') },
            h('select', {
              value: form.replyLength,
              onChange: (event) => update('replyLength', event.target.value),
              style: styles.select,
            }, replyLengths.map((entry) => h('option', {
              key: entry.value,
              value: entry.value,
            }, `${entry.label} · ${entry.description}`)))),
          h(Field, { label: t('quirksLabel') },
            h('textarea', {
              value: form.quirks,
              rows: 2,
              onChange: (event) => update('quirks', event.target.value),
              style: styles.textarea,
            }))),

        h('div', { style: styles.card },
          h('h3', { style: styles.cardTitle }, t('principlesTitle')),
          h(Field, { label: t('principlesLabel') },
            h('textarea', {
              value: form.principles,
              rows: 3,
              onChange: (event) => update('principles', event.target.value),
              style: styles.textarea,
            })),
          h(Field, { label: t('boundariesLabel') },
            h('textarea', {
              value: form.boundaries,
              rows: 2,
              onChange: (event) => update('boundaries', event.target.value),
              style: styles.textarea,
            })),
          h(Field, { label: t('extraLabel'), hint: t('extraHint') },
            h('textarea', {
              value: form.extra,
              rows: 2,
              onChange: (event) => update('extra', event.target.value),
              style: styles.textarea,
            }))),

        h('div', { style: styles.card },
          h('div', { style: styles.growthHeader },
            h('h3', { style: styles.cardTitle }, t('growthTitle')),
            h('span', {
              style: growth && growth.injected ? styles.badgeOn : styles.badgeOff,
            }, growth && growth.injected ? t('growthBadgeOn') : t('growthBadgeOff'))),
          h('p', { style: styles.hint }, t('growthIntro')),
          growth ? h(React.Fragment, null,
            h('div', { style: styles.growthMeta },
              h('span', null, `${t('growthEntries')} ${growth.entryCount || 0} ${t('growthUnit')}`),
              h('span', null, `${t('growthLast')} ${growth.lastUpdated || '—'}`),
              h('span', null, `${t('growthChars')} ${growth.chars || 0} / ${t('growthLimit')} ${growth.maxChars || 1000} ${t('growthCharsUnit')}`)),
            h('div', { style: styles.growthProgress },
              h('div', {
                style: { ...styles.growthProgressBar, width: `${growthPercent}%` },
              })),
            h('pre', { style: styles.growthText }, growth.text || t('growthEmpty')),
            h('p', { style: styles.hint }, t('growthHow')),
            Array.isArray(growth.entries) && growth.entries.length
              ? h('div', { style: styles.growthEntries },
                h('p', { style: styles.hint }, t('growthRecent')),
                growth.entries.map((entry, index) => h('div', {
                  key: `${entry.date || 'entry'}-${index}`,
                  style: styles.growthEntry,
                },
                h('div', { style: styles.growthEntryHead },
                  h('span', { style: styles.growthEntryDate }, entry.date || '—'),
                  entry.reason
                    ? h('span', null, `${t('growthReason')}: ${entry.reason}`)
                    : null),
                h('div', { style: styles.growthEntryText }, entry.change || '—'))))
              : h('p', { style: styles.hint }, t('growthNone')))
            : null,
          h('div', { style: styles.actions },
            h(Button, { onClick: refreshGrowth, disabled: busy !== '' },
              busy === 'growth' ? t('growthRefreshing') : t('growthRefresh')))),

        h('div', { style: styles.card },
          h('h3', { style: styles.cardTitle }, t('previewTitle')),
          h('p', { style: styles.hint }, t('previewHint')),
          h('pre', { style: styles.preview }, preview),
          h('div', { style: styles.meta }, `${chars} ${t('chars')}`),
          h(Field, { label: t('maxCharsLabel'), hint: t('maxCharsHint') },
            h('input', {
              type: 'number',
              min: 400,
              max: 2400,
              value: form.maxChars,
              onChange: (event) => update('maxChars', Number(event.target.value)),
              style: styles.input,
            })),
          h('div', { style: styles.actions },
            h(Button, { onClick: save, disabled: busy !== '', primary: true },
              busy === 'save' ? t('saving') : t('save')),
            h(Button, { onClick: previewOnly, disabled: busy !== '' },
              busy === 'preview' ? t('previewing') : t('preview')),
            h(Button, { onClick: reset, disabled: busy !== '' }, t('reset')))),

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
        ctx.effect(() => ctx.locale.register(NS, 'en', DICT.en), 'persona-card: locale en')
        ctx.effect(() => ctx.locale.register(NS, 'zh', DICT.zh), 'persona-card: locale zh')

        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'persona-card',
          order: 25,
          label: () => translate('section'),
        }, (props) => h(PersonaSettings, { ...props, ctx })))
      },
    }
  },
})
