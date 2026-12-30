import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { ensure, load, save, token, uid, removeIfExists } from '../common.mjs';
import { pickFolder, workspaceFolder } from '../workspace/workspaces.mjs';
import { sameSecret } from '../transport/oauth.mjs';

const expired = 'Folder selection expired. Choose the folder again.';
const local = (dir) =>
  typeof dir === 'string' &&
  path.isAbsolute(dir) &&
  (process.platform !== 'win32' || /^[a-z]:[\\/]/i.test(dir));
function unlinkOwned(file, key) {
  if (!key) return;
  try {
    if (load(file, {})?.key === key) removeIfExists(file);
  } catch {
    /* Ignore transient lock or concurrent removal during panel teardown. */
  }
}

// The local App bridge follows the service, not a tab. Its loopback key rotates
// on every folder change. Public tool summaries use a separate opt-in key.
export class PanelAccess {
  constructor(w, picker = pickFolder, service = uid(), launchId = token()) {
    this.pickFolder = picker;
    this.choices = new Map();
    this.w = w;
    this.service = service;
    this.launchId = launchId;
    this.bridge = path.join(w.cfg.storage, `panel-${w.cfg.adminPort}.json`);
    this.file = path.join(w.cfg.state, 'panel.json');
    this.selector = path.join(w.cfg.storage, 'panel.json');
    this.consent = path.join(w.cfg.state, 'panel-consent.json');
  }
  requestFollow() {
    this.launchId = token();
    return this.launchId;
  }
  publish() {
    const { projectId, adminPort: port } = this.w.cfg;
    this.bridgeKey = token();
    save(this.bridge, { service: this.service, projectId, port, key: this.bridgeKey, pid: process.pid });
  }
  close() {
    this.clearPicker();
    this.choices.clear();
    this.setSummary(null);
    const key = this.bridgeKey;
    this.bridgeKey = undefined;
    unlinkOwned(this.bridge, key);
  }
  authorized(req) {
    return (
      !!this.bridgeKey &&
      sameSecret(req.get('x-orbit-panel'), this.bridgeKey) &&
      req.get('x-orbit-project') === this.w.cfg.projectId &&
      /^[\w-]{43}$/.test(req.get('x-orbit-view') || '')
    );
  }
  remembered() {
    try {
      return load(this.consent, {}).enabled === true;
    } catch {
      return false;
    }
  }
  remember(enabled) {
    save(this.consent, { enabled });
  }
  selected() {
    try {
      return load(this.selector, {}).projectId === this.w.cfg.projectId;
    } catch {
      return false;
    }
  }
  setSummary(session) {
    const previous = this.summaryKey;
    this.session = session;
    this.summaryKey = null;
    unlinkOwned(this.file, previous);
    if (session) {
      const { projectId, adminPort: port } = this.w.cfg;
      this.summaryKey = token();
      save(this.file, { key: this.summaryKey, port, projectId });
      if (!this.selected()) save(this.selector, { projectId });
    }
  }
  prune() {
    if (this.session && !this.w.sessions.has(this.session)) this.setSummary(null);
    if (this.picker && this.picker.expires <= Date.now()) this.clearPicker();
    for (const [view, choice] of this.choices) if (choice.expires <= Date.now()) this.choices.delete(view);
  }
  activate() {
    save(path.join(this.w.cfg.storage, 'antigravity.json'), { service: this.service });
    this.prune();
    if (!this.session && this.remembered()) this.setSummary('console');
    if (this.session && !this.selected()) save(this.selector, { projectId: this.w.cfg.projectId });
    return { enabled: !!this.session };
  }
  clearPicker() {
    this.picker?.controller?.abort();
    this.picker = null;
  }
  choice(req, folder, expectedMode) {
    // A second view's automatic suggestion must not dismiss the first view's
    // confirmation or interrupt its native folder picker.
    const view = req.get('x-orbit-view');
    const selection = token();
    if (!this.choices.has(view) && this.choices.size >= 32)
      this.choices.delete(this.choices.keys().next().value);
    this.choices.set(view, {
      selection,
      folder: { ...folder, expectedMode },
      expires: Date.now() + 120000,
    });
    return { ...folder, expectedMode, selection };
  }
  // Only the local stdio bridge supplies the host's root. Recheck all safety
  // conditions under the workspace lock, just like a manual folder change.
  async follow(req, spaces) {
    const { root } = req.body;
    ensure(local(root) && fs.realpathSync.native(root) === root, 'Select a local folder');
    const folder = workspaceFolder(this.w.cfg, root);
    ensure(folder.root === root && folder.projectId === req.body.projectId, 'Workspace root changed');
    spaces.ensureIdle();
    const mode = this.w.permissions.evaluate().mode;
    spaces.auth.prune();
    const initial = spaces.initialFollow && this.w.cfg.projectId === spaces.auth.cfg.projectId;
    const needsReview = () =>
      [...this.w.reviews.values()].some((r) => r.status === 'pending') ||
      this.w.history.pending.size ||
      (spaces.auth.pairing?.expiresAt ?? 0) * 1000 > Date.now() ||
      spaces.auth.sessions.size ||
      spaces.auth.codes.size ||
      (!initial && (folder.overlapsOrbit || (mode !== 'review' && spaces.auth.status().authorized > 0)));
    if (needsReview()) return { choice: this.choice(req, folder, mode) };
    return spaces.open(folder, mode, () => {
      ensure(this.authorized(req) && !needsReview(), 'Workspace root changed');
    });
  }
  // Poll the same native dialog across transport timeouts. A selection is
  // single-use and belongs only to the view which started it.
  async chooseFolder(req) {
    const { pending } = req.body;
    const view = req.get('x-orbit-view');
    if (pending === undefined) {
      this.choices.delete(view);
      this.clearPicker();
      const controller = new AbortController();
      const result = this.pickFolder(req.orbitLocale, controller.signal);
      result.catch(() => {});
      this.picker = {
        view,
        controller,
        id: token(),
        expires: Date.now() + 300000,
        result,
      };
    }
    const picker = this.picker;
    ensure(
      picker?.result && picker.view === view && (pending === undefined || pending === picker.id),
      expired,
    );
    const waiting = { pending: picker.id };
    const chosen = await Promise.race([picker.result, delay(8000, waiting, { ref: false })]);
    ensure(this.authorized(req) && this.picker === picker, expired);
    if (chosen === waiting) return waiting;
    this.clearPicker();
    if (!chosen) return { cancelled: true };
    ensure(local(chosen), 'Select a local folder');
    const folder = workspaceFolder(this.w.cfg, chosen);
    ensure(local(folder.root), 'Select a local folder');
    return this.choice(req, folder, this.w.permissions.evaluate().mode);
  }
  async openFolder(req, spaces) {
    const { projectId, selection, expectedMode } = req.body;
    ensure(req.body.source === this.w.cfg.projectId, expired);
    let folder;
    if (selection !== undefined) {
      const view = req.get('x-orbit-view');
      const choice = this.choices.get(view);
      ensure(choice && choice.selection === selection, expired);
      this.choices.delete(view);
      folder = choice.folder;
      ensure(folder.projectId === projectId && folder.expectedMode === expectedMode, expired);
      return spaces.open(folder, expectedMode, () => {
        ensure(this.authorized(req) && Date.now() < choice.expires, expired);
      });
    }
    folder = spaces.list().find((item) => item.projectId === projectId);
    ensure(folder, expired);
    return spaces.open(folder, expectedMode, () => ensure(this.authorized(req), expired));
  }
  changeWorkspace(next) {
    const target = new PanelAccess(next, this.pickFolder, this.service, this.launchId);
    this.clearPicker();
    this.choices.clear();
    this.setSummary(null);
    if (this.bridgeKey) target.publish();
    this.bridgeKey = undefined;
    return target;
  }
}
