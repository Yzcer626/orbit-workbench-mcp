import fs from 'node:fs';
import { base } from '../startup/config.mjs';
import path from 'node:path';

// The consent page and embedded panel cannot load external stylesheets.
// Expand the same ordered imports as the web console, without a build step.
const readStyle = (file) => fs.readFileSync(path.join(base, 'ui', file), 'utf8');
export function inlineStyles() {
  return readStyle('style.css').replace(/@import ['"](\.\/styles\/[a-z-]+\.css)['"];/g, (_, file) =>
    readStyle(file),
  );
}
