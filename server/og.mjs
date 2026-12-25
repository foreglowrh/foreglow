// Share cards, 1200x630 PNG, drawn from the same record as the page.
import { Resvg } from '@resvg/resvg-js';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const font = fileURLToPath(new URL('./fonts/HostGrotesk-Regular.ttf', import.meta.url));
const MARK = `data:image/png;base64,${readFileSync(new URL('./fonts/mark-3d.png', import.meta.url)).toString('base64')}`;
const esc = (s) => String(s ?? '').replace(/[^\x20-\x7e\u2026\u2019']/g, '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function wrap(text, max) { const out = ['']; for (const w of String(text ?? '').split(' ')) { if ((out.at(-1) + ' ' + w).trim().length > max) out.push(w); else out[out.length - 1] = (out.at(-1) + ' ' + w).trim(); } return out.slice(0, 3); }
const png = (svg) => Buffer.from(new Resvg(svg, { font: { fontFiles: [font], loadSystemFonts: false, defaultFontFamily: 'Host Grotesk' } }).render().asPng());
/** The home card: the 3D mark and the count. */
export function homeCard({ listed, total }) {
  return png(`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="1200" height="630"><defs><radialGradient id="g" cx="905" cy="310" r="520" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#8a4a1c"/><stop offset=".4" stop-color="#4a2510"/><stop offset="1" stop-color="#0E0907"/></radialGradient></defs><rect width="1200" height="630" fill="#0E0907"/><rect width="1200" height="630" fill="url(#g)"/><image x="480" y="-95" width="820" height="820" xlink:href="${MARK}"/>
    <g font-family="Host Grotesk" fill="#F3E9DC"><text x="50" y="300" font-size="138" letter-spacing="-10">Foreglow</text><text x="58" y="372" font-size="32" letter-spacing="-.8">Public records that show up</text><text x="58" y="412" font-size="32" letter-spacing="-.8">before a Robinhood listing.</text><text x="58" y="560" font-size="26" fill="#D9C6B2" letter-spacing="-.5">${listed} of ${total} registry tokens got listed.</text></g></svg>`);
}
export function card({ big, line, steps = [] }) {
  const word = String(big).slice(0, 14), size = Math.min(250, 1980 / Math.max(word.length, 1) );
  const done = steps.filter((s) => s.done).length;
  const dots = steps.map((s, i) => `<circle cx="${70 + i * 58}" cy="560" r="17" fill="${s.done ? '#FF9A3C' : 'none'}" stroke="${s.done ? '#FF9A3C' : '#A8927F'}" stroke-width="2"/>`).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630"><defs>
    <radialGradient id="g" cx="1040" cy="60" r="720" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#C4621C" stop-opacity=".85"/><stop offset=".45" stop-color="#6A3010" stop-opacity=".55"/><stop offset="1" stop-color="#0E0907" stop-opacity="0"/></radialGradient>
    <radialGradient id="c" cx=".42" cy=".36" r=".7"><stop offset="0" stop-color="#FFFDF8"/><stop offset=".75" stop-color="#F6E4C8"/><stop offset="1" stop-color="#E7B77C"/></radialGradient></defs>
    <rect width="1200" height="630" fill="#0E0907"/><rect width="1200" height="630" fill="url(#g)"/><circle cx="1040" cy="52" r="142" fill="url(#c)"/>
    <g font-family="Host Grotesk" fill="#F3E9DC"><g transform="translate(52 48) scale(1.7)"><path d="M4 22V9.6A7.6 7.6 0 0 1 11.6 2H20V6H11.6A3.6 3.6 0 0 0 8 9.6V22Z" fill="#F3E9DC"/><circle cx="15.2" cy="12.9" r="4" fill="#FF9A3C"/></g><text x="100" y="82" font-size="32" letter-spacing="-1.2">Foreglow</text>
    <text x="${56 - size * 0.05}" y="386" font-size="${size}" letter-spacing="${-size * 0.065}">${esc(word)}</text>
    ${wrap(line, 62).map((l, i) => `<text x="56" y="${446 + i * 38}" font-size="30" letter-spacing="-.6">${esc(l)}</text>`).join('')}
    ${steps.length ? `<text x="${70 + steps.length * 58}" y="570" font-size="26" fill="#D9C6B2">${done} of ${steps.length} public signs</text>` : ''}</g>${dots}</svg>`;
  return Buffer.from(new Resvg(svg, { font: { fontFiles: [font], loadSystemFonts: false, defaultFontFamily: 'Host Grotesk' } }).render().asPng());
}
