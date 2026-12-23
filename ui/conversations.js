import {
  t,
  el,
  button,
  tool,
  stack,
  flex,
  hint,
  help,
  label,
  row,
  pill,
  empty,
  pre,
  select,
  group,
  field,
} from './shared.js';

const input = (placeholder = '', value = '') => {
  const node = el('input');
  node.placeholder = placeholder;
  node.value = value;
  return node;
};
const check = () => {
  const c = el('input');
  c.type = 'checkbox';
  return c;
};
let opened = false,
  search = '',
  archived = false,
  compare = false;
export function resetConversations() {
  opened = archived = compare = false;
  search = '';
}
export async function conversations(ctx) {
  const { dialog, close, refresh, data } = ctx;
  const forkLabel = t('fork'),
    warning = t('historyOnly');
  const call = (action, p = {}) => ctx.api('conversations/' + action, p);
  const list = await call('refresh');
  async function reload() {
    close();
    await refresh(true);
  }
  async function open(id, turn) {
    await call('update', { id, select: true, turn });
    opened = true;
    compare = false;
    await reload();
  }
  function sources() {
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
    const file = input('', list.roots.app),
      confirm = check(),
      scoped = check();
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
    const name = input(t('copyTitle')),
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
          opened = false;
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
  const sourceActions = flex(
    button(t('sources'), sources, 'outline', 'connect'),
    help(t('sources'), t('sourcesHint')),
  );
  const problems = list.errors.map((e) => el('p', 'danger', t.message(e.error)));
  if (!list.items.length)
    return stack(
      ...problems,
      el(
        'div',
        'empty stack',
        t(list.sources.some((s) => s.activity) ? 'awaitActivity' : 'empty'),
        sourceActions,
      ),
    );
  const query = input(t('searchChat'), search);
  const items = stack();
  const current =
    list.items.find((i) => i.id === list.selected) || list.items.find((i) => !!i.archived === archived);
  const c = current ? await call('get', { id: current.id }) : null;
  function renderItems() {
    const matched = list.items.filter(
      (i) =>
        !!i.archived === archived &&
        [i.title, i.nativeId, i.host, t.value('host', i.host)]
          .join(' ')
          .toLowerCase()
          .includes(search.toLowerCase()),
    );
    items.replaceChildren(
      ...matched.map((i) => {
        const item = button(
          label(
            (i.pinned ? '★ ' : '') + i.title,
            `${t.value('host', i.host)} · ${i.last}/${i.count} · ${new Date(i.at).toLocaleDateString(t.locale)}`,
          ),
          () => open(i.id),
          'item ' + (i.id === c?.id ? 'selected' : ''),
        );
        return el(
          'div',
          'row',
          item,
          tool('more', t('conversationActions'), async () => actions(await call('get', { id: i.id }))),
        );
      }),
    );
    if (!matched.length) items.append(empty(t('noChats')));
  }
  query.oninput = () => {
    search = query.value;
    renderItems();
  };
  renderItems();
  const toggle = button(archived ? t('recent') : t('archived'), () => {
    archived = !archived;
    toggle.textContent = t(archived ? 'recent' : 'archived');
    renderItems();
  });
  if (archived || list.items.some((i) => i.archived)) sourceActions.append(toggle);
  const sidebar = stack(sourceActions, query, ...problems, items);
  const params = (item, turn) => ({ id: item.id, turn, version: item.version, session: ctx.session });
  if (!c) return sidebar;
  function native(item, fork = false, turn = item.last) {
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
  function fork(item, turn) {
    const expectedMode = ctx.permissions.mode;
    const p = params(item, turn),
      target = input(t('worktreePath')),
      admin = input(t('consolePort'), '4337'),
      mcp = input(t('mcpPort'), '4338');
    dialog(
      forkLabel + ' · #' + turn,
      hint(item.title),
      hint(warning),
      el('small', 'warn', t('forkHint')),
      item.nativeId && item.host !== 'ide' && (item.host !== 'cli' || turn === item.last)
        ? button(t('forkNative'), () => native(item, true, turn), 'outline')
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
                await refresh();
                ctx.go('reviews', r.id);
              },
              'outline',
            ),
          ]),
    );
  }
  function actions(item) {
    const name = input('', item.title);
    async function update(values) {
      await call('update', { id: item.id, ...values });
      await reload();
    }
    const list = stack();
    if (item.last) list.append(button(forkLabel, () => fork(item, item.last), 'outline', 'fork'));
    list.append(
      name,
      flex(
        button(t('rename'), () => update({ title: name.value }), 'outline'),
        button(item.pinned ? t('unpin') : t('pin'), () => update({ pinned: !item.pinned })),
        button(item.archived ? t('unarchive') : t('archive'), () => update({ archived: !item.archived })),
      ),
    );
    if (item.host === 'orbit') {
      const user = el('textarea'),
        assistant = el('textarea');
      list.append(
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
        button(
          t('removeBranch'),
          () =>
            ctx.confirm(
              t('confirmRemoveBranch'),
              t('removeBranchHint'),
              async () => {
                await call('remove', { id: item.id });
                opened = false;
                await reload();
              },
              { subject: item.title, action: t('remove'), danger: true },
            ),
          'danger',
        ),
      );
    }
    dialog(item.title, hint(t('conversationActionsHint')), list);
  }
  async function preview(turn, compact = false, context = false, notes = [], target = ctx.session) {
    await call('update', { id: c.id, turn });
    const snapshot = await call('preview', {
      ...params(c, turn),
      compact,
      context,
      notes,
      session: target,
    });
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
    const useContext = check();
    useContext.checked = context;
    const selected = data.artifacts.map((a) => {
      const box = check();
      box.checked = notes.includes(a.id);
      return { id: a.id, box, node: el('label', 'flex', box, t.value('kind', a.kind) + ' · ' + a.title) };
    });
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
          (id) => preview(turn, compact, context, notes, id),
        ),
      ),
      hint(`${t.session(session)} · ${new Date(snapshot.until).toLocaleTimeString(t.locale)} · #${turn}`),
      hint(t('shareWarning')),
      group(t('contextScope'), [
        el('label', 'flex', useContext, t('attachContext')),
        ...selected.map((s) => s.node),
        flex(
          ...[false, true].map((short) =>
            button(
              short ? t('compact') : t('throughTurn'),
              () =>
                preview(
                  turn,
                  short,
                  useContext.checked,
                  selected.filter((s) => s.box.checked).map((s) => s.id),
                  session,
                ),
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
  function timeline(item, interactive) {
    return stack(
      ...item.turns.map((turn, i) => {
        const block = el(
          'div',
          'message',
          hint(`#${i + 1} · ${turn.complete ? t('complete') : t('incomplete')}`),
        );
        for (const m of turn.messages)
          block.append(
            el('b', m.role, `${t.value('role', m.role)} · ${m.at || ''}`),
            el('p', '', t.transcript(m)),
          );
        if (interactive && turn.complete)
          block.append(
            flex(
              button(t('retryFork'), () => fork(item, i + 1), '', 'fork'),
              button(t('geminiWeb'), () => preview(i + 1)),
            ),
          );
        return block;
      }),
      ...item.evidence.map(({ diff, ...e }) =>
        group(t.value('kind', e.kind) + ' · #' + e.turn, [
          pre(t.details(e)),
          diff ? ctx.diff(diff) : hint('—'),
        ]),
      ),
    );
  }
  const parent = c.parent && list.items.find((i) => i.id === c.parent);
  const details = stack(
    el(
      'div',
      'sectionhead',
      el('h2', '', c.title),
      tool('more', t('conversationActions'), () => actions(c)),
    ),
    group(
      `${t.value('host', c.host)} · ${t(c.copy ? 'importedCopy' : c.verified ? 'workspaceMatches' : 'selectedLocally')}`,
      [
        hint(`${c.nativeId || c.id} · ${c.last}/${c.turns.length} · ${c.at}`),
        hint(c.file || c.parentWorkspace || c.workspace),
      ],
    ),
    c.skipped || c.partial || c.replaced
      ? el(
          'small',
          'warn',
          `${t('omittedUnknown')}: ${c.skipped || 0}${c.partial ? ' · ' + t('partialLine') : ''}${c.replaced ? ' · ' + t('sourceReplaced') : ''}`,
        )
      : null,
  );
  if (c.parent)
    details.append(
      flex(
        button(
          `${t('forkedFrom', { title: parent?.title || c.parentTitle })} · #${c.forkTurn}`,
          () => (parent ? open(parent.id) : ctx.toast(t('noParent'))),
          'link',
          'fork',
        ),
        parent &&
          button(
            t('compare'),
            async () => {
              compare = !compare;
              await refresh(true);
            },
            'outline',
          ),
      ),
      hint(warning),
      c.manualLink ? hint(t('manualLink')) : group(t('baseline'), pre(t.details(c.baseline))),
    );
  for (const child of list.items.filter((i) => i.parent === c.id))
    details.append(button(`↳ ${child.title}`, () => open(child.id), 'link'));
  const controls = flex();
  if (c.nativeId) controls.append(button(t('resumeNative'), () => native(c), 'outline'));
  if (c.last)
    controls.append(
      button(
        `${t('continueGemini')} · #${c.selectedTurn || c.last}`,
        () => preview(c.selectedTurn || c.last),
        'outline',
      ),
      button(forkLabel, () => fork(c, c.last), 'outline', 'fork'),
    );
  if (c.host === 'orbit')
    controls.append(
      button(t('returnParent'), () => {
        const note = el('textarea');
        note.value = `Orbit · ${c.title}\n${JSON.stringify(
          t.details(c.evidence.map(({ diff, ...e }) => e)),
          null,
          2,
        )}\n${t('nextStep')}`;
        dialog(
          t('sendManually'),
          note,
          ctx.copy(() => note.value),
        );
      }),
    );
  if (c.host === 'orbit') {
    const session = ctx.session;
    const active = ctx.data.sessions.find((s) => s.id === session)?.branch === c.id;
    controls.append(
      button(
        active ? t('unbind') : t('bind'),
        () => {
          ctx.confirm(
            t('changeBranch'),
            t('changeBranchHint'),
            async () => {
              await call('bind', { session, id: active ? null : c.id });
              await reload();
            },
            { subject: t.session(session) + ' → ' + (active ? '—' : c.title) },
          );
        },
        'outline',
      ),
    );
  }
  details.append(controls);
  if (compare && parent) {
    const other = await call('get', { id: parent.id });
    details.append(
      el(
        'div',
        'compare',
        stack(el('h3', '', other.title), timeline(other, false)),
        stack(el('h3', '', c.title), timeline(c, true)),
      ),
    );
  } else details.append(timeline(c, true));
  const view = ctx.split(sidebar, details, opened);
  view.querySelector('.back').onclick = () => {
    opened = false;
    view.classList.remove('show');
  };
  return view;
}
