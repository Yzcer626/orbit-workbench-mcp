import { t, el, button, tool, stack, flex, hint, help, label, empty, pre, group } from '../shared.js';
import {
  chatInput,
  openSourcesDialog,
  openNativeDialog,
  openForkDialog,
  openConversationActionsDialog,
  openPreviewDialog,
} from './conversations-dialogs.js';

let opened = false,
  search = '',
  archived = false,
  compare = false,
  chatScope = 'workspace';
export function resetConversations() {
  opened = archived = compare = false;
  search = '';
  chatScope = 'workspace';
}
export async function conversations(ctx) {
  const { dialog, close, refresh } = ctx;
  const forkLabel = t('fork'),
    warning = t('historyOnly');
  const call = (action, p = {}) => ctx.api('conversations/' + action, { scope: chatScope, ...p });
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
  const params = (item, turn) => ({ id: item.id, turn, version: item.version, session: ctx.session });
  const helpers = {
    ctx,
    list,
    call,
    reload,
    open,
    params,
    onClear: () => {
      opened = false;
    },
    onRemove: () => {
      opened = false;
    },
  };
  const scopeBar = flex(
    button(
      t('workspaceChats'),
      () => {
        chatScope = 'workspace';
        opened = false;
        return refresh(true);
      },
      chatScope === 'workspace' ? 'selected' : 'outline',
    ),
    button(
      t('globalChats'),
      () => {
        chatScope = 'global';
        opened = false;
        return refresh(true);
      },
      chatScope === 'global' ? 'selected' : 'outline',
    ),
  );
  const sourceActions =
    chatScope === 'workspace'
      ? flex(
          button(t('sources'), () => openSourcesDialog(helpers), 'outline', 'connect'),
          help(t('sources'), t('sourcesHint')),
        )
      : flex();
  const problems = list.errors.map((e) => el('p', 'danger', t.message(e.error)));
  if (!list.items.length)
    return stack(
      scopeBar,
      ...problems,
      el(
        'div',
        'empty stack',
        t(
          chatScope === 'global'
            ? 'noGlobalChats'
            : list.sources.some((s) => s.activity)
              ? 'awaitActivity'
              : 'empty',
        ),
        chatScope === 'workspace' && sourceActions,
      ),
    );
  const query = chatInput(t('searchChat'), search);
  query.type = 'search';
  query.setAttribute('aria-label', t('searchChat'));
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
          tool('more', t('conversationActions'), async () =>
            openConversationActionsDialog(helpers, await call('get', { id: i.id })),
          ),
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
  const toggle = button(archived ? t('recent') : t('archived'), async () => {
    archived = !archived;
    await refresh(true);
  });
  if (archived || list.items.some((i) => i.archived)) sourceActions.append(toggle);
  const sidebar = stack(scopeBar, sourceActions, query, ...problems, items);
  if (!c) return sidebar;
  const preview = (turn) => openPreviewDialog(helpers, c, turn);
  function timeline(item, interactive) {
    return stack(
      ...item.turns.map((turn, i) => {
        const block = el(
          'div',
          'message',
          hint(`#${i + 1} · ${turn.complete ? t('complete') : t('incomplete')}`),
        );
        for (const m of turn.messages) {
          block.append(
            el('b', m.role, m.at ? `${t.value('role', m.role)} · ${m.at}` : t.value('role', m.role)),
          );
          if (m.role === 'tool' && Array.isArray(m.calls) && m.calls.length) {
            block.append(
              pre(
                m.calls
                  .map((tc) => [tc.name, tc.target, tc.status, tc.summary].filter(Boolean).join(' · '))
                  .join('\n'),
              ),
            );
          } else {
            block.append(el('p', '', t.transcript(m)));
          }
        }
        if (interactive && turn.complete)
          block.append(
            flex(
              button(t('retryFork'), () => openForkDialog(helpers, item, i + 1), '', 'fork'),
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
      tool('more', t('conversationActions'), () => openConversationActionsDialog(helpers, c)),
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
  if (c.nativeId) controls.append(button(t('resumeNative'), () => openNativeDialog(helpers, c), 'outline'));
  if (c.last)
    controls.append(
      button(
        `${t('continueGemini')} · #${c.selectedTurn || c.last}`,
        () => preview(c.selectedTurn || c.last),
        'outline',
      ),
      button(forkLabel, () => openForkDialog(helpers, c, c.last), 'outline', 'fork'),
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
