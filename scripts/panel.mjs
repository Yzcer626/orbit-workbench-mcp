import { home } from '../src/config.mjs';
import { preparePanel } from '../src/panel.mjs';
import { preferredLocale } from '../src/preferences.mjs';
import { translator } from '../ui/i18n.js';

const t = translator(preferredLocale(home));
console.log(t('cli.plugin'), preparePanel(home, t).dir);
