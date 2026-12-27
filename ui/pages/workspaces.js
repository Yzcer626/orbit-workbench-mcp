import { modal, t, el, icon, button, stack, flex, field, hint, explain, label, modes } from '../shared.js';
function workspacePathInput({ api, close, platform }, active, confirmFolder) {
  const folder = el('input');
  folder.id = 'workspace-path';
  folder.autocomplete = 'off';
  folder.spellcheck = false;
  folder.placeholder = t('workspacePlaceholder');
  folder.autofocus = true;
  const status = el('small');
  status.id = 'workspace-status';
  status.role = 'status';
  folder.setAttribute('aria-describedby', status.id);
  const open = button(t('openWorkspace'), () => validate(true), 'primary');
  open.disabled = true;
  let timer, validation, browseAbort;
  const stopBrowse = () => {
    browseAbort?.abort();
    browseAbort = null;
  };
  modal.addEventListener('close', stopBrowse, { once: true });
  function feedback(message, state = '') {
    status.className = state;
    status.textContent = message;
    if (state === 'passed') status.prepend(icon('check'));
    folder.ariaInvalid = String(state === 'danger');
    open.disabled = state !== 'passed';
  }
  async function validate(advance = false) {
    clearTimeout(timer);
    timer = null;
    const value = folder.value.trim();
    if (!active() || !value) return;
    const path = value.replace(/^"(.*)"$/, '$1');
    // Never probe a network share as a side effect of typing in the local picker.
    if (/^[\\/]{2}/.test(path)) return feedback(t('error.localFolder'), 'danger');
    if (!validation) feedback(t('checking'));
    const request = (validation ??= api('workspaces/pick', { root: path }));
    let choice;
    try {
      choice = await request;
    } catch (e) {
      if (!active() || validation !== request) return;
      validation = null;
      return feedback(t.message(e.message), 'danger');
    }
    if (!active() || validation !== request) return;
    feedback(t('folderFound'), 'passed');
    if (advance) confirmFolder(choice);
  }
  folder.oninput = folder.oncompositionend = (e) => {
    clearTimeout(timer);
    validation = null;
    feedback('');
    timer = folder.value.trim() && !e.isComposing ? setTimeout(validate, 350) : null;
  };
  const browse = platform.browseFolder
    ? button(
        t('browseFolder'),
        async () => {
          stopBrowse();
          browse.disabled = true;
          browseAbort = new AbortController();
          try {
            const picked = await platform.browseFolder(folder.value.trim(), browseAbort.signal);
            if (!active() || !picked?.root) return;
            clearTimeout(timer);
            timer = null;
            validation = null;
            folder.value = picked.root;
            await validate(true);
          } catch (e) {
            if (e?.name === 'AbortError' || !active()) return;
            feedback(t.message(e.message), 'danger');
          } finally {
            browseAbort = null;
            browse.disabled = false;
          }
        },
        'outline',
        'folder',
      )
    : null;
  const cancel = button(t('cancel'), () => {
    clearTimeout(timer);
    timer = null;
    stopBrowse();
    close();
  });
  folder.onblur = (e) => {
    if (e.relatedTarget === cancel || (browse && e.relatedTarget === browse)) return;
    if (timer) validate();
  };
  folder.onkeydown = (e) => {
    if (e.key === 'Enter' && !e.isComposing) validate(true);
  };
  let pathControl;
  if (browse) {
    const labelEl = el('label', '', t('workspacePath'));
    labelEl.htmlFor = folder.id;
    pathControl = el('div', 'path-field', labelEl, el('div', 'path-picker', folder, browse));
  } else {
    pathControl = field(t('workspacePath'), folder);
  }
  return el('div', 'workspace-input', pathControl, status, flex(open, cancel));
}
export async function workspacePicker(ctx, suggested = undefined) {
  const { data: state, platform, confirm: confirmAction, dialog, api, error, close, refresh } = ctx;
  if (!state) return;
  const {
    projectId,
    root,
    permissions: { mode: expectedMode },
  } = state;
  const items = el('section', 'workspace-list');
  items.hidden = true;
  const active = () => items.isConnected && modal.open && ctx.data?.projectId === projectId;
  const name = (path) => path.split(/[\\/]/).at(-1);
  const confirmFolder = (choice) => {
    const { root: path, selection, projectId: target } = choice;
    const mode = choice.expectedMode || expectedMode;
    const tips = {
      review: 'reviewRequired',
      sandbox: 'sandboxHint',
      workspace: 'workspaceHint',
      turbo: 'turboHint',
    };
    const warning = t('openWorkspaceWarning', {
      mode: modes[mode],
      effect: t(tips[mode]),
      count: ctx.data.connection.authorized,
    });
    confirmAction(
      t(suggested ? 'followWorkspace' : 'openWorkspace'),
      choice.overlapsOrbit ? stack(el('small', 'danger', t('orbitFolderWarning')), hint(warning)) : warning,
      async () => {
        await platform.switchWorkspace({
          projectId: target,
          expectedMode: mode,
          source: projectId,
          ...(platform.embedded ? { selection } : { root: path }),
        });
        if (!platform.embedded) await refresh(true);
      },
      { subject: path, action: t('openWorkspace') },
    );
  };
  if (suggested) return confirmFolder(suggested);
  const pick = async () => {
    document.getElementById('problem')?.remove();
    const choice = await platform.pickFolder(active);
    if (choice && active()) confirmFolder(choice);
  };
  dialog(
    explain(t('switchWorkspace'), t('switchHint')),
    el(
      'details',
      'workspace-current',
      el(
        'summary',
        '',
        icon('folder'),
        el('span', 'grow', hint(t('workspace')), el('strong', '', name(root))),
        icon('chevron'),
      ),
      hint(root),
    ),
    platform.embedded
      ? flex(button(t('pickFolder'), pick, 'primary', 'folder'), button(t('cancel'), close))
      : workspacePathInput(ctx, active, confirmFolder),
    items,
  );
  try {
    const choices = await api('workspaces');
    if (!active() || !choices.length) return;
    items.hidden = false;
    items.append(
      el('h3', '', t('recentWorkspaces')),
      ...choices.map((item) =>
        button(label(name(item.root), item.root), () => confirmFolder(item), 'workspace-choice', 'folder'),
      ),
    );
  } catch (e) {
    if (active()) error(e);
  }
}
