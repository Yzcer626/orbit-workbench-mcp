import fs from 'node:fs';
import path from 'node:path';
import { randomInt } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { ensure, load, save, token, uid } from '../common.mjs';
import { scopeView } from './panel.mjs';
import { pickFolder, workspaceFolder } from '../workspace/workspaces.mjs';
import { sameSecret } from '../transport/oauth.mjs';

const expired = 'Folder selection expired. Choose the folder again.';
const validView = (view) => typeof view === 'string' && /^[A-Za-z0-9_-]{43}$/.test(view);

// Summary consent and interactive control are independent. Only the former
// can survive a restart. A hook may select a project, never grant a view.
export class PanelAccess {
  constructor(w, picker = pickFolder) {
    this.pickFolder = picker;
    this.w = w;
    this.file = path.join(w.cfg.state, 'panel.json');
    this.selector = path.join(w.cfg.storage, 'panel.json');
    this.consent = path.join(w.cfg.state, 'panel-consent.json');
    this.pending = new Map();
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
    return load(this.selector, {}).projectId === this.w.cfg.projectId;
  }
  publish(key = this.key ?? token()) {
    const { projectId, adminPort } = this.w.cfg;
    if (!this.key) {
      save(this.file, { key, port: adminPort, projectId });
      this.key = key;
    }
    if (!this.selected()) save(this.selector, { projectId });
  }
  set(session) {
    this.clearPicker();
    this.pending.clear();
    this.until = 0;
    this.control = null;
    this.session = session;
    const old = this.key;
    this.key = null;
    if (old && load(this.file, {})?.key === old) fs.unlinkSync(this.file);
    if (session) this.publish();
  }
  cancel() {
    this.pending.clear();
    this.until = 0;
    if (!this.control && !this.session) this.set(null);
  }
  prune() {
    if (this.session && !this.w.sessions.has(this.session)) this.set(null);
    if (this.until && Date.now() >= this.until) this.cancel();
    if (this.picker && (!this.selected() || this.picker.expires <= Date.now())) this.clearPicker();
  }
  activate() {
    this.prune();
    if (!this.session && !this.control && this.remembered()) this.set('console');
    if (this.session || this.control) this.publish();
    else save(this.selector, {});
    return {
      enabled: !!this.session,
      ...(this.control && { linked: true }),
      ...(this.control?.newView && { needsCode: true }),
    };
  }
  // Only the local browser or interactive launcher can start or confirm pairing.
  offer() {
    this.prune();
    this.pending.clear();
    this.publish();
    this.until = Date.now() + 300000;
    return { until: this.until };
  }
  identify(req) {
    this.prune();
    const view = req.get('x-orbit-view');
    if (
      !this.key ||
      !sameSecret(req.get('x-orbit-panel'), this.key) ||
      !this.selected() ||
      !validView(view)
    )
      return;
    return view;
  }
  link(req) {
    const view = this.identify(req);
    if (!view) return;
    const result = { projectId: this.w.cfg.projectId, summary: !!this.session };
    // The host can reuse a tab title even after recreating its iframe. The
    // next launcher must offer pairing again if the new view isn't linked.
    if (this.control) {
      this.control.newView = !sameSecret(view, this.control.view);
      if (!this.control.newView) return { ...result, binding: this.control.binding };
    }
    if (!this.until) return result;
    if (!this.pending.has(view)) {
      if (this.pending.size >= 12) return result;
      let code;
      do code = String(randomInt(10000000, 100000000));
      while ([...this.pending.values()].includes(code));
      this.pending.set(view, code);
    }
    return { ...result, code: this.pending.get(view) };
  }
  approve(code) {
    this.prune();
    const view = [...this.pending].find(([, value]) => value === code)?.[0];
    if (!view || !this.selected()) return { linked: false };
    this.clearPicker();
    this.control = { view, binding: uid() };
    this.cancel();
    return { linked: true };
  }
  clearPicker() {
    this.picker?.controller?.abort();
    this.picker = null;
  }
  // The host can time out long MCP calls. Poll the same native dialog without
  // making the user finish within one transport request or opening it twice.
  async chooseFolder(req) {
    const { pending } = req.body;
    if (pending === undefined) {
      this.clearPicker();
      const controller = new AbortController();
      this.picker = {
        controller,
        id: token(),
        expires: Date.now() + 300000,
        result: this.pickFolder(req.orbitLocale, controller.signal),
      };
    }
    const picker = this.picker;
    ensure(picker?.result && (pending === undefined || pending === picker.id), expired);
    const waiting = { pending: picker.id };
    const chosen = await Promise.race([picker.result, delay(8000, waiting, { ref: false })]);
    ensure(this.authorized(req) && this.picker === picker, expired);
    if (chosen === waiting) return waiting;
    this.clearPicker();
    if (!chosen) return { cancelled: true };
    const local = (dir) => process.platform !== 'win32' || /^[a-z]:[\\/]/i.test(dir);
    ensure(local(chosen), 'Select a local folder');
    const folder = workspaceFolder(this.w.cfg, chosen);
    ensure(local(folder.root), 'Select a local folder');
    const expectedMode = this.w.permissions.evaluate().mode;
    const selection = token();
    this.picker = { selection, folder: { ...folder, expectedMode }, expires: Date.now() + 120000 };
    return { ...folder, expectedMode, selection };
  }
  async openFolder(req, spaces) {
    const { projectId, selection, expectedMode, seed } = req.body;
    ensure(req.body.source === this.w.cfg.projectId && validView(seed), expired);
    let folder;
    if (selection !== undefined) {
      const choice = this.picker;
      ensure(choice?.selection && choice.selection === selection, expired);
      this.clearPicker();
      folder = choice.folder;
      ensure(folder.projectId === projectId && folder.expectedMode === expectedMode, expired);
      return spaces.open(
        folder,
        expectedMode,
        () => {
          ensure(this.authorized(req) && Date.now() < choice.expires, expired);
        },
        seed,
      );
    }
    // A paired tab can revisit only folders it explicitly authorized in this service.
    folder = spaces.list(true).find((item) => item.projectId === projectId);
    ensure(folder, expired);
    return spaces.open(folder, expectedMode, () => ensure(this.authorized(req), expired), seed);
  }
  changeWorkspace(next, seed) {
    const target = new PanelAccess(next, this.pickFolder);
    if (seed) {
      const folders = new Set(this.control.folders);
      folders.add(this.w.cfg.projectId);
      target.publish();
      target.control = { view: scopeView(seed, target.key), binding: uid(), folders };
    }
    // Never transfer read-only summary consent or a browser's panel grant.
    this.set(null);
    return target;
  }
  authorized(req) {
    const view = this.identify(req);
    if (
      !view ||
      !sameSecret(view, this.control?.view) ||
      req.get('x-orbit-binding') !== this.control.binding
    )
      return false;
    this.control.newView = false;
    return true;
  }
}
