import fs from 'node:fs';
import { base } from '../startup/config.mjs';
import path from 'node:path';

// The consent page and embedded panel cannot load external stylesheets.
// Expand the same ordered imports as the web console, without a build step.
const readStyle = (file) => fs.readFileSync(path.join(base, 'ui', file), 'utf8');
let cachedStyles;
let cachedBrandParts;

export function inlineStyles() {
  return (cachedStyles ??= readStyle('style.css').replace(
    /@import ['"](\.\/styles\/[a-z-]+\.css)['"];/g,
    (_, file) => readStyle(file),
  ));
}
export function orbitBrandHtml(cls = 'brand-lockup') {
  if (!cachedBrandParts) {
    const mark = readStyle('assets/orbit.svg').replace(
      '<svg ',
      '<svg class="brand-mark" aria-hidden="true" ',
    );
    const word = readStyle('index.html')
      .match(/<svg viewBox="0 0 90 32"[\s\S]*?<\/svg>/)?.[0]
      ?.replace('<svg ', '<svg class="brand-word" ');
    cachedBrandParts = { mark, word: word || '' };
  }
  return `<div class="${cls}" role="img" aria-label="Orbit">${cachedBrandParts.mark}${cachedBrandParts.word}</div>`;
}
