import { chromium } from 'playwright-core';
import { clip, ensure, errorText, trimmedEnv } from '../common.mjs';

export function previewUrl(cfg, raw) {
  const url = new URL(raw);
  ensure(
    !url.username && !url.password && cfg.browserOrigins.includes(url.origin),
    'Only allowlisted local preview origins can be tested',
  );
  return url;
}
export async function launch(channel) {
  for (const candidate of channel === 'auto' ? ['msedge', 'chrome', 'chromium'] : [channel]) {
    try {
      return await chromium.launch({
        headless: true,
        ...(candidate !== 'chromium' ? { channel: candidate } : {}),
        env: trimmedEnv(),
        timeout: 12000,
        chromiumSandbox: true,
      });
    } catch {
      /* try next installed browser */
    }
  }
  throw new Error(
    'Cannot start sandboxed Chromium. Install Edge, Chrome or run npx playwright-core install chromium.',
  );
}
function cleanUrl(input) {
  try {
    const url = new URL(input);
    return url.origin + url.pathname;
  } catch {
    return '(invalid)';
  }
}
export async function browserTest(cfg, { url, steps = [], mobile = false }, signal) {
  previewUrl(cfg, url);
  const browser = await launch(cfg.browser);
  const close = () => browser.close().catch(() => {});
  if (signal?.aborted) {
    await close();
    throw new Error('Cancelled');
  }
  signal?.addEventListener('abort', close, { once: true });
  const timer = setTimeout(close, 50000);
  const network = [],
    consoleLog = [],
    trace = [];
  const log = (line) => {
    if (consoleLog.length < 60) consoleLog.push(clip(line, 500));
  };
  try {
    const context = await browser.newContext({
      viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 800 },
      isMobile: mobile,
      hasTouch: mobile,
      serviceWorkers: 'block',
      acceptDownloads: false,
      permissions: [],
    });
    await context.route('**/*', async (route) => {
      const req = route.request();
      if (req.url().startsWith('data:') || req.url().startsWith('blob:')) {
        await route.continue();
        return;
      }
      try {
        previewUrl(cfg, req.url());
        // Never follow an unchecked HTTP redirect in an otherwise allowed request.
        const response = await route.fetch({ maxRedirects: 0, timeout: 10000 });
        try {
          const location = response.headers().location;
          if (location && response.status() >= 300 && response.status() < 400) {
            log('Redirect blocked. Test the final preview URL directly.');
            await route.abort('blockedbyclient');
            return;
          }
          await route.fulfill({ response });
        } finally {
          await response.dispose();
        }
      } catch {
        log('Blocked or unreachable request');
        await route.abort('blockedbyclient').catch(() => {});
      }
    });
    await context.routeWebSocket('**/*', (socket) => socket.close());
    const page = await context.newPage();
    page.setDefaultTimeout(3500);
    context.on('page', (popup) => {
      if (popup !== page) popup.close().catch(() => {});
    });
    page.on('console', (msg) => log(`${msg.type()}: ${msg.text()}`));
    page.on('pageerror', (e) => log(`error: ${e.message}`));
    page.on('response', (r) => {
      if (network.length < 80)
        network.push({
          status: r.status(),
          method: r.request().method(),
          url: clip(cleanUrl(r.url()), 300),
        });
    });
    page.on('requestfailed', (r) => log(`failed: ${cleanUrl(r.url())}`));
    let failure;
    try {
      const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 12000 });
      ensure(response?.ok(), `HTTP ${response?.status() ?? 'error'}`);
      for (const step of steps) {
        previewUrl(cfg, page.url());
        const el = page.locator('css=' + step.selector);
        switch (step.action) {
          case 'click':
            await el.click();
            break;
          case 'fill':
            await el.fill(step.value);
            break;
          case 'select':
            await el.selectOption(step.value);
            break;
          case 'press':
            await el.press(step.key);
            break;
          case 'hover':
            await el.hover();
            break;
          case 'scroll':
            await el.scrollIntoViewIfNeeded();
            break;
          case 'visible':
            await el.waitFor({ state: 'visible' });
            break;
          case 'text':
            await el.filter({ hasText: step.value }).first().waitFor({ state: 'visible' });
            break;
          default:
            throw new Error('Unsupported step');
        }
        trace.push({ action: step.action, selector: step.selector });
      }
    } catch (e) {
      failure = errorText(e);
    }
    let allowed = true;
    try {
      previewUrl(cfg, page.url());
    } catch (e) {
      allowed = false;
      failure ??= errorText(e);
    }
    const snapshot = allowed
      ? await page
          .locator('body')
          .ariaSnapshot({ timeout: 2000 })
          .catch(() => '')
      : '';
    const data = allowed
      ? await page
          .screenshot({
            type: 'jpeg',
            quality: 76,
            animations: 'disabled',
            timeout: 5000,
          })
          .catch(() => null)
      : null;
    const title = allowed ? await page.title().catch(() => '') : '';
    return {
      passed: !failure,
      failure,
      trace,
      title: clip(title, 300),
      url: cleanUrl(page.url()),
      snapshot: clip(snapshot, 10000),
      network,
      console: consoleLog,
      ...(data ? { image: { type: 'image', mimeType: 'image/jpeg', data: data.toString('base64') } } : {}),
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', close);
    await close();
  }
}
