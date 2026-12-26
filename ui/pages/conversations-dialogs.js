import { t, el, button, stack, flex, hint, row, pre, select, group, section, field } from '../shared.js';

export const chatInput = (placeholder = '', value = '') => {
  const node = el('input');
  node.placeholder = placeholder;
  node.value = value;
  return node;
};
export const chatCheck = () => {
  const c = el('input');
  c.type = 'checkbox';
  return c;
};

export function openSourcesDialog({ ctx, list, call, reload, open, onClear }) {
  const { dialog, close, data } = ctx;
  const host = select(
    [
      ['app', t('host.app')],
      ['ide', t('host.ide')],
      ['cli', t('host.cli')],
    ],
    'app',
    (key) => {
      file.value = list.roots[key];
      updateScope();
    },
  );
  const file = chatInput('', list.roots.app),
    confirm = chatCheck(),
    scoped = chatCheck();
  scoped.checked = true;
  const scope = el('label', 'flex', scoped, t('activityOnly'));
  const consent = el('span');
  function updateScope() {
    scope.hidden = host.value !== 'app' || /[\\/]transcript\.jsonl$/i.test(file.value);
    consent.textContent = t(!scope.hidden && scoped.checked ? 'grantActivity' : 'grantSource');
    confirm.checked = false;
  }
  file.oninput = scoped.onchange = updateScope;
  updateScope();
  const name = chatInput(t('copyTitle')),
    body = el('textarea');
  dialog(
    t('sources'),
    hint(t('connectTranscript')),
    field(t('source'), host),
    field(t('sourcePath'), file),
    pre(data.root),
    scope,
    el('label', 'flex', confirm, consent),
    button(
      t('connectSource'),
      async () => {
        if (!confirm.checked) throw new Error(t('requireSource'));
        await call('connect', {
          path: file.value,
          host: host.value,
          projectId: data.projectId,
          activityOnly: !scope.hidden && scoped.checked,
        });
        await reload();
      },
      'primary',
    ),
    ...list.sources.map((s) =>
      row(
        t.value('host', s.host) + (s.activity ? ' · ' + t('activityOnly') : ''),
        s.path,
        button(
          t('disconnect'),
          async () => {
            await call('remove', { id: s.id });
            await reload();
          },
          'danger',
        ),
      ),
    ),
    button(
      t('clearIndex'),
      async () => {
        await call('clear');
        close();
        onClear();
        ctx.go('home');
      },
      'outline',
    ),
    group(t('importText'), [
      name,
      body,
      hint(t('importHint')),
      button(
        t('saveCopy'),
        async () => open((await call('import', { title: name.value, text: body.value })).id),
        'outline',
      ),
    ]),
  );
}

export function openNativeDialog({ ctx, list, call, open }, item, fork = false, turn = item.last) {
  const { dialog } = ctx;
  const forkLabel = t('fork');
  const id = item.nativeId;
  const instructions =
    item.host === 'cli'
      ? fork
        ? turn === item.last
          ? '/fork'
          : t('cliFork')
        : `agy --conversation ${id}`
      : item.host === 'app'
        ? fork
          ? `Ctrl+K → ${id} → #${turn} → ${forkLabel}`
          : `Ctrl+K → ${id}`
        : t('ideResume');
  dialog(
    fork ? t('forkNative') : t('resumeNative'),
    hint(t('nativeHint')),
    pre(instructions),
    hint(id),
    ctx.copy(id),
    ...(fork
      ? [
          group(t('recordFork'), [
            hint(t('recordForkHint')),
            ...list.items
              .filter((other) => other.host === item.host && other.nativeId && other.id !== item.id)
              .map((other) =>
                button(
                  other.title + ' · ' + other.nativeId,
                  async () => {
                    await call('link', { id: other.id, parent: item.id, turn });
                    await open(other.id);
                  },
                  'outline',
                ),
              ),
          ]),
        ]
      : []),
  );
}

export function openForkDialog(helpers, item, turn) {
  const { ctx, call, open, params } = helpers;
  const { dialog, refresh } = ctx;
  const expectedMode = ctx.permissions.mode;
  const p = params(item, turn),
    target = chatInput(t('worktreePath')),
    admin = chatInput(t('consolePort'), '4337'),
    mcp = chatInput(t('mcpPort'), '4338');
  target.setAttribute('aria-label', t('worktreePath'));
  for (const port of [admin, mcp]) {
    port.type = 'number';
    port.min = '1024';
    port.max = '65535';
  }
  dialog(
    t('fork') + ' · #' + turn,
    hint(item.title),
    hint(t('historyOnly')),
    el('small', 'warn', t('forkHint')),
    item.nativeId && item.host !== 'ide' && (item.host !== 'cli' || turn === item.last)
      ? button(t('forkNative'), () => openNativeDialog(helpers, item, true, turn), 'outline')
      : hint(t('noNativeFork')),
    button(t('forkHere'), async () => open((await call('fork', p)).id), 'primary', 'fork'),
    expectedMode === 'sandbox'
      ? hint(t('error.external'))
      : group(t('forkWorktree'), [
          hint(t('worktreeHint')),
          target,
          flex(field(t('consolePort'), admin), field(t('mcpPort'), mcp)),
          button(
            t(expectedMode === 'review' ? 'requestWorktree' : 'createWorktree'),
            async () => {
              const r = await call('worktree', {
                ...p,
                expectedMode,
                target: target.value,
                adminPort: Number(admin.value),
                mcpPort: Number(mcp.value),
              });
              ctx.close();
              await refresh();
              ctx.go('reviews', r.id);
            },
            'outline',
          ),
        ]),
  );
}

export function openConversationActionsDialog(helpers, item) {
  const { ctx, call, reload, open, onRemove } = helpers;
  const { dialog } = ctx;
  const name = chatInput('', item.title);
  name.setAttribute('aria-label', t('rename'));
  async function update(values) {
    await call('update', { id: item.id, ...values });
    await reload();
  }
  const rename = button(t('rename'), () => update({ title: name.value }), 'outline');
  name.onkeydown = (e) => {
    if (e.key === 'Enter' && !e.isComposing && name.value.trim()) rename.click();
  };
  const body = stack();
  if (item.last)
    body.append(button(t('fork'), () => openForkDialog(helpers, item, item.last), 'outline', 'fork'));
  body.append(
    name,
    flex(
      rename,
      button(item.pinned ? t('unpin') : t('pin'), () => update({ pinned: !item.pinned })),
      button(item.archived ? t('unarchive') : t('archive'), () => update({ archived: !item.archived })),
    ),
  );
  if (item.host === 'orbit' || item.host === 'ai') {
    if (item.host === 'orbit') {
      const user = el('textarea'),
        assistant = el('textarea');
      body.append(
        group(t('appendMessages'), [
          field(t('role.user'), user),
          field(t('geminiWeb'), assistant),
          button(
            t('saveBranch'),
            async () => {
              await call('append', { id: item.id, user: user.value, assistant: assistant.value });
              await open(item.id);
            },
            'outline',
          ),
        ]),
      );
    }
    body.append(
      button(
        t('removeBranch'),
        () =>
          ctx.confirm(
            t('confirmRemoveBranch'),
            t('removeBranchHint'),
            async () => {
              await call('remove', { id: item.id });
              onRemove();
              await reload();
            },
            { subject: item.title, action: t('remove'), danger: true },
          ),
        'danger',
      ),
    );
  }
  dialog(item.title, hint(t('conversationActionsHint')), body);
}

let previewSerial = 0;

export async function openPreviewDialog(
  helpers,
  c,
  turn,
  compact = false,
  context = false,
  notes = [],
  target = helpers.ctx.session,
) {
  const req = ++previewSerial;
  const { ctx, call, params } = helpers;
  const { dialog, close, refresh, data } = ctx;
  await call('update', { id: c.id, turn });
  if (req !== previewSerial) return;
  const snapshot = await call('preview', {
    ...params(c, turn),
    compact,
    context,
    notes,
    session: target,
  });
  if (req !== previewSerial) return;
  const { id: previewId, session, digest, body, range } = snapshot;
  const actions = stack();
  actions.id = 'handoff-actions';
  const sync = () => {
    if (session === 'console') {
      actions.replaceChildren(hint(t('exportHint')));
      return;
    }
    const live = ctx.handoffs.find((r) => r.session === session);
    if (actions.dataset.request === (live?.id || 'none')) return;
    actions.dataset.request = live?.id || 'none';
    const grant = async (allow) => {
      await call('grant', { id: live.id, session, preview: previewId, digest, allow });
      close();
      ctx.toast(allow ? t('delivered') : t('denied'));
      await refresh(true);
    };
    actions.replaceChildren(
      ...(live
        ? [
            hint(`${live.id} · ${new Date(live.until).toLocaleTimeString(t.locale)}`),
            flex(
              button(t('shareOnce'), () => grant(true), 'primary'),
              button(t('deny'), () => grant(false), 'danger'),
            ),
          ]
        : [hint(t('handoffHint'))]),
    );
  };
  actions.addEventListener('sync', sync);
  sync();
  const useContext = chatCheck();
  useContext.checked = context;
  const selected = [...(data.workspaceNotes || []), ...(data.globalNotes || [])]
    .filter((a) => a.status !== 'archived')
    .map((a) => {
      const box = chatCheck();
      box.checked = notes.includes(a.id);
      return { id: a.id, box, node: el('label', 'flex', box, a.title) };
    });
  const boxes = [useContext, ...selected.map((s) => s.box)];
  const refreshPreview = async (short = compact) => {
    for (const box of boxes) box.disabled = true;
    try {
      await openPreviewDialog(
        helpers,
        c,
        turn,
        short,
        useContext.checked,
        selected.filter((s) => s.box.checked).map((s) => s.id),
        session,
      );
    } catch (e) {
      for (const box of boxes) box.disabled = false;
      ctx.error(e);
    }
  };
  useContext.onchange = () => void refreshPreview();
  for (const s of selected) s.box.onchange = () => void refreshPreview();
  const download = () => {
    const url = URL.createObjectURL(new Blob([body], { type: 'text/markdown' }));
    const a = el('a');
    a.href = url;
    a.download = `orbit-${turn}.md`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  dialog(
    t('continueGemini'),
    field(
      t('targetGrant'),
      select(
        ctx.data.sessions.map((s) => [
          s.id,
          s.id === 'console' ? t('exportOnly') : t.sessionLabel(s) + ' · ' + s.id.slice(0, 8),
        ]),
        session,
        (id) => openPreviewDialog(helpers, c, turn, compact, context, notes, id),
      ),
    ),
    hint(`${t.session(session)} · ${new Date(snapshot.until).toLocaleTimeString(t.locale)} · #${turn}`),
    hint(t('shareWarning')),
    section('preview-scope', t('contextScope'), [
      el('label', 'flex', useContext, t('attachContext')),
      ...selected.map((s) => s.node),
      flex(
        ...[false, true].map((short) =>
          button(
            short ? t('compact') : t('throughTurn'),
            () => refreshPreview(short),
            short === compact ? 'selected' : 'outline',
          ),
        ),
      ),
    ]),
    hint(`${t('included')}: ${range.included.join(', ')}`),
    el(
      'p',
      'warn',
      range.omitted.length || range.clipped.length
        ? `${t('omitted')} · ${range.omitted.join(', ')} / ${t('clipped')} · ${range.clipped.join(', ')}`
        : t('noTrimming'),
    ),
    pre(body),
    flex(ctx.copy(body), !ctx.platform.embedded && button('Markdown ↓', download, 'outline')),
    actions,
  );
}
