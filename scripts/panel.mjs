import { home } from '../src/startup/config.mjs';
import { preparePanel } from '../src/integrations/panel.mjs';
import { preferredLocale } from '../src/startup/preferences.mjs';
import { translator } from '../shared/i18n/index.js';

const t = translator(preferredLocale(home));
console.log(t('cli.plugin'), preparePanel(home, t).dir);
