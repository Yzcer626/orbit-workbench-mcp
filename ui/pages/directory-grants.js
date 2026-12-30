import { t, el, button, flex, hint, field, pill, select, controlGroup, explain } from '../shared.js';

const PRESET_MINUTES = [15, 30, 60, 120];

function formatRemaining(ms) {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  if (totalSec <= 0) return t('grantExpired');
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins >= 60) {
    const hrs = Math.floor(mins / 60);
    const remMins = mins % 60;
    return remMins ? `${hrs}h ${remMins}m` : `${hrs}h`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function directoryGrantsSection(ctx) {
  const grants = ctx.data.directoryGrants || [];
  const isolated = ctx.permissions.mode === 'sandbox' || ctx.permissions.mode === 'workspace';

  const rootInput = /** @type {HTMLInputElement} */ (el('input'));
  rootInput.id = 'grant-path';
  rootInput.autocomplete = 'off';
  rootInput.spellcheck = false;
  rootInput.placeholder = t('grantPathPlaceholder');

  const labelInput = /** @type {HTMLInputElement} */ (el('input'));
  labelInput.autocomplete = 'off';
  labelInput.placeholder = t('grantLabelPlaceholder');

  const scopeRead = /** @type {HTMLInputElement} */ (el('input'));
  scopeRead.type = 'checkbox';
  scopeRead.checked = true;
  const scopeWrite = /** @type {HTMLInputElement} */ (el('input'));
  scopeWrite.type = 'checkbox';
  const scopeExec = /** @type {HTMLInputElement} */ (el('input'));
  scopeExec.type = 'checkbox';

  const ttlSelect = select(
    [
      ...PRESET_MINUTES.map((m) => [String(m), t('grantMinutes', { count: m })]),
      ['custom', t('grantCustom')],
    ],
    '30',
    () => {
      customTtl.hidden = ttlSelect.value !== 'custom';
    },
  );
  ttlSelect.setAttribute('aria-label', t('grantDuration'));

  const customTtl = /** @type {HTMLInputElement} */ (el('input'));
  customTtl.type = 'number';
  customTtl.min = '1';
  customTtl.max = '1440';
  customTtl.value = '30';
  customTtl.hidden = true;
  customTtl.setAttribute('aria-label', t('grantDuration'));

  const statusText = el('small');
  statusText.role = 'status';

  const addBtn = button(
    t('grantAdd'),
    async () => {
      const root = rootInput.value.trim().replace(/^"(.*)"$/, '$1');
      const scopes = [
        scopeRead.checked && 'read',
        scopeWrite.checked && 'write',
        scopeExec.checked && 'exec',
      ].filter(Boolean);
      const rawTtl = ttlSelect.value === 'custom' ? Number(customTtl.value) : Number(ttlSelect.value);
      if (!root) {
        statusText.className = 'danger';
        statusText.textContent = t('error.absoluteWorkspace');
        return;
      }
      if (!scopes.length) {
        statusText.className = 'danger';
        statusText.textContent = t('grantNeedScope');
        return;
      }
      if (!Number.isInteger(rawTtl) || rawTtl < 1 || rawTtl > 1440) {
        statusText.className = 'danger';
        statusText.textContent = t('grantInvalidTtl');
        return;
      }
      addBtn.disabled = true;
      statusText.className = '';
      statusText.textContent = '';
      try {
        await ctx.api('directory-grants', {
          root,
          label: labelInput.value.trim() || undefined,
          scopes,
          ttlMinutes: rawTtl,
        });
        rootInput.value = '';
        labelInput.value = '';
        scopeRead.checked = true;
        scopeWrite.checked = false;
        scopeExec.checked = false;
        ttlSelect.value = '30';
        customTtl.hidden = true;
        ctx.toast(t('grantCreated'));
        await ctx.refresh(true);
      } catch (e) {
        statusText.className = 'danger';
        statusText.textContent = t.message(e instanceof Error ? e.message : String(e));
      } finally {
        addBtn.disabled = false;
      }
    },
    'primary',
  );

  const scopeCheck = (input, key) => el('label', 'flex', input, el('span', '', t(key)));

  const listNodes = grants.length
    ? grants.map((grant) => {
        const revokeBtn = button(
          t('grantRevoke'),
          async () => {
            revokeBtn.disabled = true;
            try {
              await ctx.api(`directory-grants/${encodeURIComponent(grant.id)}/revoke`, {});
              ctx.toast(t('grantRevoked'));
              await ctx.refresh(true);
            } catch (e) {
              ctx.error(e);
              revokeBtn.disabled = false;
            }
          },
          'outline danger',
        );
        return el(
          'div',
          'row',
          el(
            'div',
            'grow',
            el('strong', '', grant.label || grant.root),
            hint(grant.root),
            flex(
              ...grant.scopes.map((s) => pill(t(`grantScope.${s}`))),
              hint(t('grantRemaining', { time: formatRemaining(grant.remainingMs) })),
            ),
          ),
          revokeBtn,
        );
      })
    : [hint(t('grantEmpty'))];

  let pathControl = field(t('grantPath'), rootInput);
  if (ctx.platform?.browseFolder) {
    const browseBtn = button(
      t('browseFolder'),
      async () => {
        browseBtn.disabled = true;
        try {
          const picked = await ctx.platform.browseFolder(rootInput.value.trim());
          if (picked?.root) {
            rootInput.value = picked.root;
            statusText.className = '';
            statusText.textContent = '';
          }
        } catch (e) {
          if (e?.name !== 'AbortError') {
            statusText.className = 'danger';
            statusText.textContent = t.message(e instanceof Error ? e.message : String(e));
          }
        } finally {
          browseBtn.disabled = false;
        }
      },
      'outline',
      'folder',
    );
    const labelEl = el('label', '', t('grantPath'));
    labelEl.htmlFor = rootInput.id;
    pathControl = el('div', 'path-field', labelEl, el('div', 'path-picker', rootInput, browseBtn));
  }

  return controlGroup(
    'folder',
    t('directoryGrants'),
    null,
    isolated
      ? explain(t('grantSectionHint'), t('grantSandboxNote'))
      : el('span', 'explained', t('grantSectionHint')),
    pathControl,
    field(t('grantLabel'), labelInput),
    flex(
      scopeCheck(scopeRead, 'grantScope.read'),
      scopeCheck(scopeWrite, 'grantScope.write'),
      scopeCheck(scopeExec, 'grantScope.exec'),
      ttlSelect,
      customTtl,
      addBtn,
    ),
    statusText,
    ...listNodes,
  );
}
