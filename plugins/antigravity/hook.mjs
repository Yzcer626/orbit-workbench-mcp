import { home } from '../../src/startup/config.mjs';
import { pluginHook } from '../../src/conversations/hooks.mjs';
await pluginHook(home);
