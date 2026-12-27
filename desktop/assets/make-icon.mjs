// Puts oc.png on the icon and writes the files both apps use. Run in desktop/: node assets/make-icon.mjs
import { chromium } from '@playwright/test';
import { readFileSync } from 'node:fs';

const here = new URL('.', import.meta.url).pathname.replaceAll('%20', ' ');
const res = here + '../../android/app/src/main/res/';
const oc = 'data:image/png;base64,' + readFileSync(here + 'oc.png').toString('base64');

// The drawing is 1000 wide. The head pops out of the phone; from the wings down only the part on its screen shows.
const size = 0.8, left = 256 - 462 * size, top = 48 - 57 * size, wings = top + 424 * size - 10, chin = top + 446 * size;
const mark = `
  <defs>
    <clipPath id="show"><path d="M0,-200H512V${wings}H382V${chin}H130V${wings}H0Z"/><rect x="146" y="100" width="220" height="356" rx="22"/></clipPath>
    <filter id="outline" color-interpolation-filters="sRGB">
      <feMorphology in="SourceAlpha" operator="dilate" radius="${8 / size}" result="big"/><feFlood flood-color="#fff"/>
      <feComposite in2="big" operator="in" result="edge"/><feMerge><feMergeNode in="edge"/><feMergeNode in="SourceGraphic"/></feMerge>
    </filter>
  </defs>
  <path fill="#52B6D0" d="M114,150H88A24,24 0 0 0 64,174V376A24,24 0 0 0 88,400H114Z M398,150H424A24,24 0 0 1 448,174V376A24,24 0 0 1 424,400H398Z"/>
  <rect x="130" y="84" width="252" height="392" rx="38" fill="#fff"/>
  <rect x="146" y="100" width="220" height="356" rx="22" fill="#BFE3EC"/>
  <g clip-path="url(#show)"><image href="${oc}" width="1000" height="1000" transform="translate(${left},${top}) scale(${size})" filter="url(#outline)"/></g>`;

const browser = await chromium.launch({ channel: 'chrome' });
async function write(path, pixels, viewBox, body) {
  const page = await browser.newPage({ viewport: { width: pixels, height: pixels } });
  await page.setContent(`<body style="margin:0"><svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" width="${pixels}" height="${pixels}" style="display:block">${body}</svg>`);
  await page.waitForTimeout(300);
  await page.screenshot({ path, omitBackground: true });
  await page.close();
}
await write(here + 'icon.png', 512, '0 0 512 512', `<rect width="512" height="512" rx="112" fill="#155E75"/>${mark}`);
// Android cuts its own shape out of the middle two thirds, so the mark gets a wide empty edge.
await write(res + 'drawable-xxxhdpi/ic_launcher_oc.png', 432, '-154 -148 820 820', mark);
await browser.close();
