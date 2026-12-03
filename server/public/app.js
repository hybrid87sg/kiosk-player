// Portal4U web interface.
//
// One page, no build step: it asks the server's API (the same one the phone
// app uses) for data, and draws the screens with plain DOM calls. Text from
// the server is always added with textContent (never as HTML), so names of
// files or players can't inject anything into the page.
//
// Sections: Screens (live overview), Library, Playlists, Users, Settings.
// Addresses are relative ("api/...") so the page also works inside Home
// Assistant's sidebar, where it lives under a longer address.

const TOKEN_KEY = 'kiosk-token';
const app = document.getElementById('app');
let me = null; // { email, role, via_home_assistant }
let config = {}; // { web_code_sign_in, version, ... }
let pageTimer = null; // refresh timer of the current page

// ---------- Small helpers ----------

/** Creates an element: el('button', { class: 'btn', onclick: fn }, 'Text', child, ...) */
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key === 'class') node.className = value;
    else if (key === 'style') node.setAttribute('style', value);
    else if (key in node && key !== 'list') node[key] = value;
    else node.setAttribute(key, value === true ? '' : value);
  }
  node.append(...nodes(children));
  return node;
}

/** Turns nested lists of children (skipping empty ones) into DOM nodes. */
function nodes(children) {
  return children.flat(Infinity)
    .filter((c) => c !== null && c !== undefined && c !== false)
    .map((c) => (c instanceof Node ? c : document.createTextNode(String(c))));
}

/** Replaces everything inside node with the given children (lists allowed). */
function fill(node, ...children) {
  node.replaceChildren(...nodes(children));
}

const ICONS = {
  screens: '<rect x="2" y="4" width="20" height="13" rx="2"/><path d="M8 21h8M12 17v4"/>',
  library: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  playlists: '<path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  trash: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/>',
  up: '<path d="M18 15l-6-6-6 6"/>',
  down: '<path d="M6 9l6 6 6-6"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8M21 3v5h-5"/>',
  play: '<path d="M8 5v14l11-7z" fill="currentColor" stroke="none"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/>',
  calendar: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
  locations: '<path d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  collapse: '<path d="M15 18l-6-6 6-6"/>',
  expand: '<path d="M9 18l6-6-6-6"/>',
  bell: '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0"/>',
  copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/>',
  relay: '<circle cx="5" cy="12" r="2"/><circle cx="19" cy="5" r="2"/><circle cx="19" cy="19" r="2"/><path d="M7 11l10-5M7 13l10 5"/>',
  volume: '<path d="M11 5 6 9H2v6h4l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14"/>',
  'volume-off': '<path d="M11 5 6 9H2v6h4l5 4z"/><path d="m22 9-6 6M16 9l6 6"/>',
  download: '<path d="M12 3v12M7 10l5 5 5-5M5 21h14"/>',
  resync: '<path d="M3 12a9 9 0 0 1 15-6.7L21 8M21 3v5h-5M21 12a9 9 0 0 1-15 6.7L3 16M3 21v-5h5"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>',
  lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  camera: '<path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13.5" r="3.5"/>',
  power: '<path d="M12 3v9M6.3 6.3a8 8 0 1 0 11.4 0"/>',
};

/** An icon from the fixed set above (our own markup, never server text). */
function icon(name, size = 20) {
  const span = el('span', { 'aria-hidden': 'true', style: 'display:inline-flex' });
  span.innerHTML = `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</svg>`;
  return span;
}

function token() {
  try { return localStorage.getItem(TOKEN_KEY); } catch { return null; }
}
function setToken(value) {
  try { value ? localStorage.setItem(TOKEN_KEY, value) : localStorage.removeItem(TOKEN_KEY); } catch { /* private mode */ }
}

// ---------- The Portal4U logo (0.14.0) ----------
// The symbol is drawn from its geometry; the lettering is traced from the original artwork
// (branding/). The symbol is always terracotta (--brand); the lettering takes the text colour,
// so the same logo is right in light and dark.
const LOGO_MARK = 'M0 0H276V276H75V238H238V38H38V276H0Z M75 75H202V203H113V238H75Z M96 139a42.5 42.5 0 1 0 85 0a42.5 42.5 0 1 0 -85 0Z';
const LOGO_WORD = 'M220.8 209.4C204.3 207.0 189.9 199.7 180.4 189.2C178.9 187.6 177.2 185.7 176.6 185.0C175.4 183.7 172.4 178.8 170.6 175.2C169.7 173.5 169.3 172.5 167.5 168.2C164.5 161.2 163.0 152.0 163.0 140.2C163.0 131.3 163.4 127.7 164.9 121.2C168.2 108.0 173.4 98.5 182.4 89.5C191.3 80.6 199.3 76.1 212.2 72.6C215.8 71.6 219.1 71.1 225.9 70.4C234.4 69.6 242.7 70.3 251.2 72.6C260.2 75.0 268.0 78.6 273.5 82.9C287.0 93.6 294.8 107.1 298.3 126.0C299.4 131.7 299.4 147.5 298.3 154.0C294.7 176.0 282.7 193.4 264.9 202.5C254.4 207.9 244.6 210.0 231.5 209.9C227.2 209.9 222.4 209.7 220.8 209.4ZM548.2 209.5C538.6 208.3 534.2 207.2 528.0 204.3C515.3 198.4 508.2 189.2 505.7 175.5C503.5 163.6 507.0 150.5 514.3 142.5C521.2 135.1 529.2 130.7 541.2 128.0C548.2 126.4 555.2 126.0 577.5 126.0C590.1 126.0 600.4 125.9 600.5 125.8C601.0 125.4 600.1 113.6 599.4 111.5C597.5 105.1 593.0 99.5 587.2 96.3C581.9 93.3 572.6 91.9 563.6 92.6C556.5 93.2 553.5 94.0 547.6 96.9C541.9 99.7 538.5 103.5 535.9 110.0L534.6 113.2L522.2 113.4C515.4 113.5 509.6 113.3 509.4 113.1C509.1 112.8 509.6 109.8 510.9 104.5C511.1 103.5 512.0 101.3 512.8 99.5C517.5 88.8 526.8 80.3 539.0 75.5C548.7 71.7 554.7 70.7 569.2 70.8C581.0 70.8 582.3 70.9 591.2 73.2C608.6 77.7 621.3 91.1 624.4 108.2C625.9 115.9 626.0 120.8 626.0 163.0L626.0 207.0L613.5 207.0L601.0 207.0L600.9 201.4C600.9 198.3 600.9 194.5 601.0 192.9C601.1 191.1 600.9 190.0 600.6 190.0C600.3 190.0 599.1 191.3 598.0 193.0C594.7 197.9 587.4 203.2 580.5 205.8C571.4 209.3 558.8 210.7 548.2 209.5ZM932.8 209.4C925.9 208.6 921.8 207.7 915.0 205.8C911.7 204.8 911.7 204.8 904.3 201.2C888.4 193.5 877.1 180.7 871.6 163.8C867.9 152.7 868.0 154.3 868.0 81.9L868.0 18.0L881.6 18.1L895.2 18.2L895.4 79.0C895.5 139.9 895.6 145.8 897.3 152.5C899.1 159.6 904.0 168.1 909.1 172.8C913.7 177.1 921.8 181.6 927.5 183.1C934.7 184.9 937.1 185.1 945.8 185.1C955.0 185.1 957.0 184.8 963.4 182.9C976.2 179.1 986.6 168.9 990.8 156.2C993.5 148.0 993.5 149.5 993.6 73.8L993.8 18.2L1007.3 18.2L1020.8 18.2L1020.9 80.5C1021.0 144.6 1021.0 146.9 1019.0 157.2C1018.4 160.8 1016.2 167.1 1014.0 171.8C1008.1 184.5 996.3 196.6 984.0 202.4C976.2 206.1 969.4 207.8 956.9 209.5C952.3 210.1 937.8 210.1 932.8 209.4ZM15.1 112.6L15.2 18.2L58.2 18.1C100.0 17.9 107.9 18.1 112.8 19.5C113.6 19.7 115.3 20.2 116.5 20.5C121.8 21.9 129.8 25.5 134.5 28.7C137.7 30.8 143.6 36.7 146.5 40.5C154.9 51.6 158.9 67.2 157.5 83.0C156.4 95.4 154.0 102.9 148.4 111.3C146.6 114.1 143.6 117.9 141.8 119.7C138.5 123.0 131.4 128.1 127.9 129.7C123.7 131.5 122.6 132.0 120.2 132.8C111.4 135.8 108.5 136.0 73.1 136.0L41.5 136.0L41.5 171.5L41.5 207.0L28.2 207.0L15.0 207.0L15.1 112.6ZM318.7 206.3C318.6 205.9 318.5 184.8 318.7 159.4C318.9 111.3 318.8 112.8 320.9 105.0C324.7 90.8 336.8 78.9 351.6 75.1C358.4 73.3 363.1 72.9 378.8 73.1L393.8 73.2L393.8 84.2L393.8 95.2L379.0 95.5C369.0 95.7 363.9 96.0 363.2 96.4C362.6 96.7 361.7 97.0 361.3 97.0C359.5 97.0 354.6 99.9 352.0 102.5C347.9 106.6 345.9 110.9 345.0 118.0C344.7 119.8 344.5 140.5 344.5 164.1L344.5 207.0L331.7 207.0C321.2 207.0 318.9 206.9 318.7 206.3ZM460.8 206.2C450.9 204.1 442.9 199.3 437.2 192.2C433.8 188.1 431.6 183.5 429.9 176.8C429.5 175.5 429.2 160.6 429.0 135.2L428.8 95.8L417.5 95.5L406.2 95.2L406.1 84.1L406.0 73.0L417.4 72.9L428.8 72.8L428.9 53.4L429.0 34.0L441.9 34.1L454.8 34.2L454.9 53.6L455.0 73.0L473.6 73.1L492.2 73.2L492.2 84.2L492.2 95.2L473.6 95.4L455.0 95.5L455.0 131.9C455.0 167.4 455.0 168.4 456.0 171.5C458.3 178.3 461.8 181.7 468.9 183.9C471.2 184.6 473.6 184.8 482.0 184.8L492.2 184.8L492.4 195.9L492.5 207.0L478.1 206.9C468.2 206.9 462.8 206.7 460.8 206.2ZM651.0 112.5L651.0 18.0L664.0 18.0L677.0 18.0L677.0 112.5L677.0 207.0L664.0 207.0L651.0 207.0L651.0 112.5ZM795.0 184.8L795.0 162.5L746.8 162.5C715.5 162.5 698.5 162.3 698.4 162.0C698.3 161.7 698.4 155.8 698.5 148.9L698.8 136.2L701.5 132.8C703.0 130.8 706.4 126.5 709.0 123.2C711.6 119.9 716.0 114.3 718.8 110.8C724.0 104.1 729.0 97.7 732.8 92.8C734.0 91.3 736.5 88.1 738.2 85.8C739.9 83.5 744.3 77.9 748.0 73.2C751.8 68.6 756.4 62.8 758.3 60.3C760.2 57.9 764.9 51.9 768.8 47.0C772.6 42.2 777.5 35.9 779.8 33.1C782.0 30.2 785.4 25.9 787.4 23.3C789.4 20.8 791.0 18.6 791.0 18.4C791.0 18.2 797.9 18.0 806.3 18.0C819.0 18.0 821.6 18.1 821.3 18.7C820.9 19.7 815.6 26.7 806.2 38.5C801.5 44.4 794.9 52.9 791.4 57.2C782.0 69.4 774.6 78.8 767.8 87.3C764.5 91.5 759.5 97.8 756.8 101.3C754.0 104.8 750.0 109.9 747.8 112.7C745.5 115.4 743.1 118.6 742.3 119.7C741.5 120.8 738.7 124.5 736.0 127.8C728.4 137.3 726.9 139.5 727.6 139.8C728.0 139.9 743.2 140.0 761.5 139.9L794.8 139.8L794.9 114.1L795.0 88.5L808.1 88.6L821.2 88.8L821.5 114.2L821.8 139.8L835.4 139.9L849.0 140.0L849.0 151.3L849.0 162.5L835.2 162.6L821.4 162.8L821.3 184.8L821.2 206.8L808.1 206.9L795.0 207.0L795.0 184.8ZM570.6 187.5C573.6 186.9 576.8 186.1 578.2 185.5C578.8 185.3 580.0 184.8 581.0 184.5C584.0 183.4 589.3 179.6 592.1 176.6C596.3 172.0 599.6 164.9 600.2 159.0C600.7 154.6 600.7 147.1 600.3 146.6C599.3 145.7 553.4 146.6 548.8 147.7C543.0 149.0 540.0 150.5 536.7 153.8C532.3 158.2 530.3 164.8 531.4 170.6C533.2 179.5 539.3 185.1 549.8 187.3C553.5 188.0 567.0 188.2 570.6 187.5ZM242.5 186.0C252.8 183.4 260.7 177.6 266.5 168.2C272.1 159.5 274.8 145.1 273.3 133.0C272.6 127.6 272.3 126.1 271.1 121.4C270.8 120.4 269.6 117.4 268.3 114.8C261.9 101.9 251.4 94.6 236.8 92.9C228.6 92.0 220.3 93.3 212.8 96.7C202.9 101.2 195.1 110.3 191.3 121.7C188.0 131.4 188.0 145.4 191.3 157.8C193.9 167.8 202.3 178.1 211.8 182.9C217.6 185.8 222.6 186.9 231.0 186.9C236.9 187.0 239.1 186.8 242.5 186.0ZM103.5 111.3C110.1 110.0 113.1 108.9 117.6 105.9C122.7 102.5 127.7 95.7 129.1 90.1C131.0 82.6 131.4 76.6 130.3 70.0C128.2 57.2 122.5 49.8 111.0 44.8C105.1 42.3 99.5 41.9 68.2 42.1L41.8 42.2L41.6 76.5C41.5 95.3 41.6 111.0 41.7 111.4C42.1 112.4 98.4 112.3 103.5 111.3Z';

/** The logo: 'full' (symbol and name), 'mark' (symbol) or 'word' (name). Our own markup only. */
function logo(kind = 'full', height = 40) {
  const box = { full: '0 0 1343 278', mark: '0 0 276 276', word: '15 18 1005 191' }[kind];
  const mark = kind !== 'word' ? `<path fill="var(--brand)" fill-rule="evenodd" d="${LOGO_MARK}"/>` : '';
  const word = kind !== 'mark' ? `<path fill="currentColor" fill-rule="evenodd"${kind === 'full' ? ' transform="translate(323 30)"' : ''} d="${LOGO_WORD}"/>` : '';
  const span = el('span', { class: `logo logo-${kind}` });
  span.innerHTML = `<svg viewBox="${box}" height="${height}" role="img" aria-label="Portal4U">${mark}${word}</svg>`;
  return span;
}

/** Calls the server. Throws an Error with the server's message on failure. */
async function api(method, url, body) {
  const headers = {};
  const t = token();
  if (t) headers.Authorization = `Bearer ${t}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res;
  try {
    res = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new Error("Can't reach the server");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `The server answered with error ${res.status}`);
    err.status = res.status;
    if (res.status === 401 && me) { setToken(null); me = null; renderSignIn(); }
    throw err;
  }
  return data;
}

let toastTimer;
function toast(message) {
  const box = document.getElementById('toast');
  box.textContent = message;
  box.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => box.classList.remove('show'), 3500);
}

/** Runs an action and shows its error, if any, as a message. */
async function attempt(action) {
  try { return await action(); } catch (e) { toast(e.message); return undefined; }
}

function formatBytes(n) {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)} MB`;
  if (n >= 1e3) return `${Math.round(n / 1e3)} KB`;
  return `${n} B`;
}

function timeAgo(ms) {
  if (!ms) return 'never';
  const minutes = Math.floor((Date.now() - ms) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)} h ago`;
  return `${Math.floor(minutes / 1440)} days ago`;
}

const SHAPES = { landscape: 'Landscape', portrait: 'Portrait' };
const MOUNTINGS = {
  landscape: { label: 'Landscape', shape: 'landscape' },
  portrait_right: { label: 'Portrait, turned right', shape: 'portrait' },
  portrait_left: { label: 'Portrait, turned left', shape: 'portrait' },
  landscape_flipped: { label: 'Landscape, upside down', shape: 'landscape' },
  portrait_upright: { label: 'Portrait, already upright', shape: 'portrait', hint: 'Tall signage displays, e.g. Rockchip' },
  // 0.12.1: Android turns the screen (its rotation sensor or its own setting); the playlist follows its shape.
  follow: { label: 'Automatic: follow this screen', shape: 'landscape' },
};
// The server keeps "upside down" and "already upright" as flags beside the orientation, so older apps still work.
const mountingOf = (d) => {
  if (d && d.follow_device) return 'follow';
  if (d && d.upright && d.orientation !== 'landscape') return 'portrait_upright';
  return d && d.flipped && d.orientation === 'landscape' ? 'landscape_flipped' : (d && d.orientation) || 'landscape';
};
const mountingBody = (key) => {
  if (key === 'follow') return { orientation: 'landscape', flipped: false, upright: false, follow_device: true };
  if (key === 'landscape_flipped') return { orientation: 'landscape', flipped: true, upright: false, follow_device: false };
  if (key === 'portrait_upright') return { orientation: 'portrait_right', flipped: false, upright: true, follow_device: false };
  return { orientation: key, flipped: false, upright: false, follow_device: false };
};
/** How a screen is mounted, in words: "Automatic: follow this screen (now Portrait)" for a screen that follows itself. */
const mountLabel = (d) => {
  const key = mountingOf(d);
  return key === 'follow' ? `Automatic (now ${SHAPES[d.screen_shape] || 'unknown'})` : (MOUNTINGS[key] || MOUNTINGS.landscape).label;
};
const playlistLabel = (p) => (p.auto ? `${p.name} (automatic)` : p.name);
// Where "back" goes from a playlist: people who manage screens see playlists under Locations.
const playlistsHome = () => (me && me.role === 'content_uploader' ? '#/playlists' : '#/locations');
const ROLES = {
  superadmin: { label: 'Spongebob', desc: 'Everything, including people and settings' },
  system_manager: { label: 'Patrick', desc: 'Screens and content' },
  content_uploader: { label: 'Squidward', desc: 'Files and playlists only' },
};

/** A small screen with a mark on the edge where the top of the picture is. */
function mountIcon(key, size = 24) {
  const portrait = MOUNTINGS[key].shape === 'portrait';
  const w = portrait ? Math.round(size * 0.62) : size;
  const h = portrait ? size : Math.round(size * 0.62);
  const edge = { landscape: 'top', landscape_flipped: 'bottom', portrait_right: 'right', portrait_left: 'left', portrait_upright: 'top', follow: 'top' }[key];
  return el('span', {
    class: 'mount-icon', 'aria-hidden': 'true',
    style: `width:${w}px;height:${h}px;border-${edge}-width:5px`,
  });
}

/** A small outlined rectangle in landscape or portrait shape. */
function shapeIcon(shape, size = 18) {
  const long = size;
  const short = Math.round(size * 0.62);
  return el('span', {
    class: 'shape', 'aria-hidden': 'true',
    style: `width:${shape === 'portrait' ? short : long}px;height:${shape === 'portrait' ? long : short}px`,
  });
}

/** A coloured tile in the file's shape, with a play or picture icon (or a number). */
function thumb(type, shape, label) {
  const long = 48;
  const short = 34;
  const [w, h] = shape === 'portrait' ? [short, long] : [long, short];
  const tile = el('span', { class: type === 'video' ? 'video' : 'image', style: `width:${w}px;height:${h}px` },
    label !== undefined ? String(label) : icon(type === 'video' ? 'play' : 'image', 18));
  return el('span', { class: 'thumb' }, tile);
}

function mediaMeta(m) {
  return `${m.type === 'video' ? 'Video' : 'Picture'} · ${m.orientation ? SHAPES[m.orientation] : 'Checking shape…'} · ${formatBytes(m.size)}`;
}

// ---------- Expiry dates ----------
// People pick the last day a file shows. It expires at the start of the next
// day, in this browser's time zone (like playlist dates).

const DAY_MS = 24 * 60 * 60 * 1000;

/** "2026-12-24" for a date input, from an expiry time (the day before it). */
function lastDayValue(expiresAt) {
  if (expiresAt == null) return '';
  const d = new Date(expiresAt - 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** The expiry time for a chosen last day: midnight at the end of it. */
function expiryFromLastDay(value) {
  if (!value) return null;
  const d = new Date(`${value}T00:00:00`);
  d.setDate(d.getDate() + 1);
  return d.getTime();
}

function shortDate(ms) {
  return new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: new Date(ms).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
}

/** "Shows until 24 Dec", warning-coloured when 3 days or less are left. */
/** "2026-12-01" for a date input, from a start time. */
function firstDayValue(startsAt) {
  return startsAt == null ? '' : lastDayValue(startsAt + 1);
}

/** The start time for a chosen first day: midnight at its beginning. */
function startOfDay(value) {
  return value ? new Date(`${value}T00:00:00`).getTime() : null;
}

/** "Starts 1 Dec" (before its start) and "Shows until 24 Dec" chips for a file. */
function scheduleChips(m) {
  const chips = [];
  if (m.starts_at != null && m.starts_at > Date.now()) {
    chips.push(el('span', { class: 'chip primary', title: 'It goes on screens from this day. TVs download it a day ahead.' }, `Starts ${shortDate(m.starts_at)}`));
  }
  if (m.expires_at != null) {
    const soon = m.expires_at - Date.now() <= 3 * DAY_MS;
    chips.push(el('span', { class: `chip ${soon ? 'attention' : 'primary'}`, title: 'After this day it leaves Portal4U and every screen. Google Drive keeps it.' },
      `Shows until ${shortDate(m.expires_at - 1)}`));
  }
  return chips;
}

/** Choose a file's first and last day (both optional). onSave(startsAt, expiresAt) does the saving. */
function scheduleDialog({ title, text, startsAt = null, expiresAt = null, saveLabel = 'Save', onSave }) {
  openDialog((dialog) => {
    const from = el('input', { type: 'date', class: 'date-input', value: firstDayValue(startsAt) });
    const until = el('input', { type: 'date', class: 'date-input', value: lastDayValue(expiresAt), min: lastDayValue(Date.now() + 1) });
    from.addEventListener('change', () => { until.min = from.value || lastDayValue(Date.now() + 1); });
    const save = async (start, end) => {
      if (start != null && end != null && start >= end) return toast('The last day must be on or after the first day');
      const ok = await attempt(() => onSave(start, end));
      if (ok !== undefined) dialog.close();
    };
    const form = el('form', {
      method: 'dialog',
      onsubmit: (e) => {
        e.preventDefault();
        save(startOfDay(from.value), expiryFromLastDay(until.value));
      },
    },
    el('h2', {}, title),
    el('p', { class: 'sub' }, text),
    el('div', { class: 'row', style: 'gap:16px;align-items:flex-end' },
      el('label', { class: 'field' }, 'Show from (optional)', from),
      el('label', { class: 'field' }, 'Show until (optional)', until)),
    el('p', { class: 'meta', style: 'margin:0' }, 'Before the first day it waits in the library; after the last day it leaves Portal4U and every screen. Google Drive keeps it either way.'),
    el('div', { class: 'dialog-actions' },
      el('button', { type: 'button', class: 'btn text', onclick: () => dialog.close() }, 'Cancel'),
      el('button', { type: 'button', class: 'btn', onclick: () => save(null, null) }, 'No dates'),
      el('button', { class: 'btn primary' }, saveLabel)));
    setTimeout(() => from.focus());
    return form;
  });
}

/** Opens a dialog. build(dialog) returns its content; it closes with dialog.close(). */
function openDialog(build) {
  const dialog = el('dialog');
  dialog.append(build(dialog));
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}

function confirmDialog(title, text, okLabel, onOk) {
  openDialog((dialog) => el('div', { class: 'dialog-body' },
    el('h2', {}, title),
    el('p', { class: 'sub' }, text),
    el('div', { class: 'dialog-actions' },
      el('button', { class: 'btn text', onclick: () => dialog.close() }, 'Cancel'),
      el('button', { class: 'btn danger solid', onclick: () => { dialog.close(); onOk(); } }, okLabel)),
  ));
}

// ---------- Start, sign-in and the menu ----------

async function boot() {
  config = (await attempt(() => api('GET', 'api/config'))) || {};
  try {
    me = await api('GET', 'api/me');
    renderShell();
  } catch {
    renderSignIn();
  }
}

// The public address (the add-on's Tailscale Funnel) signs in with Google only. Google's own
// button comes from accounts.google.com and hands back a signed token, which the server checks.
function loadGoogleButton() {
  if (window.google && window.google.accounts) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const script = el('script', { src: 'https://accounts.google.com/gsi/client', async: true });
    script.onload = resolve;
    script.onerror = () => reject(new Error('Couldn’t load Google’s sign-in button. Check the internet connection and try again.'));
    document.head.append(script);
  });
}

function renderGoogleSignIn() {
  clearInterval(pageTimer);
  const problem = el('div', { class: 'error', role: 'alert' });
  const holder = el('div', { style: 'display:flex;justify-content:center;min-height:44px' });
  fill(app, el('div', { class: 'signin' },
    el('h1', { class: 'signin-logo' }, logo('full', 56)),
    el('p', { class: 'sub' }, 'Manage what plays on your screens.'),
    el('div', { class: 'card', style: 'display:flex;flex-direction:column;gap:14px;text-align:left' },
      config.web_google_client_id
        ? [holder, problem,
          el('p', { class: 'meta', style: 'margin:0' }, 'Use the Google account that whoever runs Portal4U linked to your user. Passwords work only at home or over Tailscale.')]
        : el('p', { class: 'note', style: 'margin:0' }, 'Google sign-in isn’t set up yet. Whoever runs Portal4U can set it up under Settings → Public dashboard.'))));
  if (!config.web_google_client_id) return;
  loadGoogleButton().then(() => {
    window.google.accounts.id.initialize({
      client_id: config.web_google_client_id,
      callback: async ({ credential }) => {
        problem.textContent = '';
        try {
          const result = await api('POST', 'api/auth/google', { credential });
          setToken(result.token);
          me = { username: result.username, email: result.username, role: result.role };
          renderShell();
        } catch (err) { problem.textContent = err.message; }
      },
    });
    window.google.accounts.id.renderButton(holder, { theme: 'outline', size: 'large', text: 'signin_with', shape: 'pill' });
  }).catch((err) => { problem.textContent = err.message; });
}

function renderSignIn() {
  if (config.public) return renderGoogleSignIn();
  clearInterval(pageTimer);
  const username = el('input', { type: 'text', id: 'signin-username', autocomplete: 'username', autocapitalize: 'none', spellcheck: false, required: true });
  const password = el('input', { type: 'password', id: 'signin-password', autocomplete: 'current-password', required: true });
  const problem = el('div', { class: 'error', role: 'alert' });
  const button = el('button', { class: 'btn primary', style: 'justify-content:center' }, 'Sign in');
  const form = el('form', {
    class: 'card', style: 'display:flex;flex-direction:column;gap:14px;text-align:left',
    onsubmit: async (e) => {
      e.preventDefault();
      problem.textContent = '';
      button.disabled = true;
      try {
        const result = await api('POST', 'api/auth/login', { username: username.value.trim(), password: password.value });
        setToken(result.token);
        me = { username: result.username, email: result.username, role: result.role };
        renderShell();
      } catch (err) {
        problem.textContent = err.message;
        password.value = '';
        password.focus();
      } finally {
        button.disabled = false;
      }
    },
  },
  el('label', { class: 'field', for: 'signin-username' }, 'Username', username),
  el('label', { class: 'field', for: 'signin-password' }, 'Password', password),
  problem, button,
  el('p', { class: 'meta', style: 'margin:0' }, 'Don’t have a username? Whoever runs Portal4U makes one for you on the Users page.'));
  fill(app, el('div', { class: 'signin' },
    el('h1', { class: 'signin-logo' }, logo('full', 56)),
    el('p', { class: 'sub' }, 'Manage what plays on your screens.'),
    form));
  username.focus();
}

function tabsFor(role) {
  const tabs = [];
  if (role !== 'content_uploader') tabs.push(['screens', 'Screens'], ['locations', 'Locations']);
  tabs.push(['library', 'Library']);
  if (role === 'content_uploader') tabs.push(['playlists', 'Playlists']); // others find playlists under Locations
  if (role === 'superadmin') tabs.push(['users', 'Users'], ['settings', 'Settings']);
  return tabs;
}

// The side menu can be folded down to icons; remembered in this browser.
const NAV_KEY = 'kiosk-nav-collapsed';
function navCollapsed() {
  try { return localStorage.getItem(NAV_KEY) === '1'; } catch { return false; }
}

function renderShell() {
  const collapsed = navCollapsed();
  const toggle = el('button', {
    class: 'btn icon nav-toggle', type: 'button',
    'aria-label': collapsed ? 'Expand the menu' : 'Collapse the menu', title: collapsed ? 'Expand the menu' : 'Collapse the menu',
    'aria-expanded': String(!collapsed),
    onclick: () => {
      try { localStorage.setItem(NAV_KEY, navCollapsed() ? '0' : '1'); } catch { /* private mode */ }
      renderShell();
    },
  }, icon(collapsed ? 'expand' : 'collapse', 18));
  const nav = el('nav', { class: `nav${collapsed ? ' collapsed' : ''}`, 'aria-label': 'Main' },
    el('div', { class: 'brand' }, logo('mark', 30), el('span', { class: 'label' }, logo('word', 19)), toggle),
    tabsFor(me.role).map(([key, label]) => [
      el('a', { href: `#/${key}`, 'data-tab': key, title: label }, icon(key), el('span', { class: 'label' }, label)),
      key === 'locations' ? el('div', { class: 'nav-sub', id: 'nav-locations' }) : null,
    ]),
    el('div', { class: 'spacer' }),
    el('div', { class: 'who' }, el('strong', {}, me.email), el('span', { class: 'label' }, ROLES[me.role].label,
      me.via_home_assistant ? ' · via Home Assistant' : ''),
    me.via_home_assistant ? null : el('div', { class: 'row', style: 'gap:14px;margin-top:6px' },
      el('button', { class: 'btn text small', style: 'padding:0', onclick: changeMyPasswordDialog }, 'Password'),
      el('button', { class: 'btn text small', style: 'padding:0', onclick: signOut }, 'Sign out')),
    themeSwitch()),
  );
  fill(app, el('div', { class: 'shell' }, nav, el('main', { id: 'page' })));
  refreshNavLocations();
  route();
}

/** Light, dark, or the computer's own setting; remembered in this browser (theme.js). */
function themeSwitch() {
  const choices = [['light', 'Light'], ['dark', 'Dark'], ['auto', 'Automatic']];
  const current = window.kioskTheme ? window.kioskTheme.get() : 'auto';
  const box = el('div', { class: 'theme-switch', role: 'group', 'aria-label': 'Theme' },
    choices.map(([key, label]) => el('button', {
      type: 'button', 'aria-pressed': String(key === current),
      onclick: () => {
        if (window.kioskTheme) window.kioskTheme.set(key);
        for (const b of box.children) b.setAttribute('aria-pressed', String(b.dataset.key === key));
      },
      'data-key': key,
    }, label)));
  return box;
}

/** Fills the Locations part of the menu: one link per location. */
async function refreshNavLocations() {
  const box = document.getElementById('nav-locations');
  if (!box) return;
  const data = await api('GET', 'api/locations').catch(() => null);
  if (!data) return;
  fill(box, data.locations.map((l) => el('a', { href: `#/locations/${l.id}`, 'data-loc': String(l.id), title: l.name },
    el('span', { class: 'label' }, l.name), el('span', { class: 'count' }, String(l.screens.length)))));
  markCurrentNav();
}

function markCurrentNav() {
  const [, section, id] = (location.hash || '').split('/');
  document.querySelectorAll('.nav a[data-loc]').forEach((a) => {
    if (section === 'locations' && a.dataset.loc === id) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
}

async function signOut() {
  await attempt(() => api('POST', 'api/auth/logout'));
  setToken(null);
  me = null;
  renderSignIn();
}

function route() {
  if (!me) return;
  clearInterval(pageTimer);
  const [, section, id] = (location.hash || '').split('/');
  const allowed = [...tabsFor(me.role).map(([key]) => key), 'playlists', ...(me.role === 'superadmin' ? ['relays'] : [])];
  const current = allowed.includes(section) ? section : allowed[0];
  // A playlist is opened from Locations, so that stays lit in the menu while it is open.
  const lit = current === 'playlists' && me.role !== 'content_uploader' ? 'locations' : current === 'relays' ? 'settings' : current;
  document.querySelectorAll('.nav a[data-tab]').forEach((a) => {
    if (a.dataset.tab === lit && !(current === 'locations' && id)) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  markCurrentNav();
  const page = document.getElementById('page');
  if (!page) return;
  fill(page, el('p', { class: 'loading' }, 'Loading…'));
  const pages = { screens: pageScreens, locations: pageLocations, library: pageLibrary, playlists: pagePlaylists, users: pageUsers, settings: pageSettings, relays: pageRelays };
  if (current === 'playlists' && id) pagePlaylist(page, Number(id));
  else if (current === 'locations' && id) pageLocation(page, Number(id));
  else pages[current](page);
}
window.addEventListener('hashchange', route);

// ---------- Screens: live overview of every TV ----------

async function pageScreens(page) {
  async function draw() {
    const [devices, playlists, waiting] = await Promise.all([
      api('GET', 'api/devices'), api('GET', 'api/playlists'), api('GET', 'api/devices/waiting'),
    ]);
    const online = devices.filter((d) => d.online).length;
    // Screens Spongebob can update from here right now.
    const updatable = isSpongebob() ? devices.filter((d) => d.app && d.app.update_available && d.app.can_install_apps !== false && !jobRunning(d.app.update)) : [];
    // With TVs at more than one site, group by site first, then location.
    const sites = new Set([...devices, ...waiting].map((d) => d.site || ''));
    const manySites = sites.size > 1;
    const groups = new Map();
    for (const d of devices) {
      const loc = d.location || 'No location yet · choose one so these screens have a playlist';
      const key = loc; // locations are one list, whichever site a screen connects through
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(d);
    }
    // The header of a location's group: its working hours, and a link to the location.
    const groupHead = (group, list) => {
      const first = list[0];
      return el('div', { class: 'section-label row group-head' }, `${group} · ${list.length}`,
        first.location_id ? el('a', { class: 'hours-link', href: `#/locations/${first.location_id}` }, icon('clock', 14), first.hours_summary) : null);
    };
    fill(page,
      el('div', { class: 'page-head' },
        el('div', {}, el('h1', {}, 'Screens'),
          el('p', { class: 'sub' }, `${devices.length} screen${devices.length === 1 ? '' : 's'} · ${online} online · updates every 10 seconds`)),
        el('div', { class: 'row' },
          updatable.length ? el('button', {
            class: 'btn',
            onclick: () => confirmDialog(`Update ${updatable.length} screen${updatable.length === 1 ? '' : 's'}?`,
              `They get Portal4U Player ${updatable[0].app.latest.version} at their next check-in. Each closes for a few seconds while it installs.`, 'Update',
              () => attempt(async () => {
                const { started } = await api('POST', 'api/devices/update-all');
                toast(`${started} screen${started === 1 ? '' : 's'} updating`);
                draw();
              })),
          }, icon('download', 18), `Update all screens (${updatable.length})`) : null,
          el('button', { class: 'btn primary', onclick: () => addScreenDialog(playlists, devices, draw) }, '+ Add by code'))),
      waiting.length ? waitingCard(waiting, manySites, playlists, devices, draw) : null,
      devices.length === 0
        ? el('div', { class: 'empty' }, 'No screens yet. Open Portal4U Player on a TV and choose “Find my server automatically”; it then appears here under “New screens waiting”.')
        : [...groups.entries()].map(([group, list]) => [
          groupHead(group, list),
          el('div', { class: 'grid' }, list.map((d) => screenCard(d, playlists, devices, draw))),
        ]),
    );
  }
  await attempt(draw);
  pageTimer = setInterval(() => attempt(draw), 10000);
}

/** TVs showing a pairing code right now: add one with a click instead of typing its code. */
function waitingCard(waiting, manySites, playlists, devices, redraw) {
  const pretty = (code) => `${code.slice(0, 3)}-${code.slice(3)}`;
  return el('div', { class: 'waiting' },
    el('div', { class: 'section-label' }, `New screens waiting · ${waiting.length}`),
    el('div', { class: 'list' }, waiting.map((w) =>
      el('div', { class: 'list-row' },
        el('div', { class: 'grow' },
          el('div', { class: 'name' }, w.kind === 'browser' ? `Windows kiosk${w.model ? ` · ${w.model}` : ''}` : (w.model || 'Android TV')),
          el('div', { class: 'meta' }, manySites && w.site ? `${w.site} · ` : '', 'Showing code ',
            el('strong', {}, pretty(w.pairing_code)), ' on its screen')),
        el('button', {
          class: 'btn primary small',
          onclick: () => screenForm({ code: w.pairing_code, kind: w.kind, site: w.site, mounting: w.mounting, canWeb: w.can_web_kiosk, canFollow: w.can_follow_device, reported: w.reported_shape, playlists, devices, onDone: redraw }),
        }, 'Add')))),
  );
}

// A screen Portal4U Player turns itself: Android doesn't know, so its on-screen keyboard comes up sideways (0.12.1).
const TURNED_BY_APP = ['portrait_right', 'portrait_left', 'landscape_flipped'];
const TURNED_KEYBOARD_NOTE = 'Portal4U Player turns this screen’s picture, but Android’s on-screen keyboard can’t be turned and will appear sideways. For typing on the web page, turn the screen in Android’s own display settings (Settings → Display → rotation) and set How the screen is mounted to Portrait, already upright (or Landscape).';

/** What an Android screen said about itself, when it matters for a Web Kiosk (0.12.0). */
function webKioskWarning(d, { turned = true } = {}) {
  const problems = [];
  if (d.touchscreen === false) problems.push('No touchscreen found on this screen: customers can’t open the web page.');
  if (turned && d.kind !== 'browser' && TURNED_BY_APP.includes(mountingOf(d))) problems.push(TURNED_KEYBOARD_NOTE);
  if (d.webview_version === '') problems.push('This screen has no web viewer (Android System WebView). Install or update it from the Play Store.');
  else if (d.webview_version && Number(d.webview_version.split('.')[0]) < 90) problems.push(`Its web viewer is old (${d.webview_version}): many websites need a newer one. Update Android System WebView.`);
  return problems.length ? el('div', { class: 'warn' }, problems.join(' ')) : null;
}

function screenCard(d, playlists, devices, redraw) {
  const mount = { label: mountLabel(d), shape: d.screen_shape || (MOUNTINGS[mountingOf(d)] || MOUNTINGS.landscape).shape };
  return el('div', { class: 'card', style: 'display:flex;flex-direction:column;gap:8px' },
    el('div', { class: 'row', style: 'justify-content:space-between' },
      el('strong', { style: 'font-size:17px' }, d.name || 'Unnamed'),
      d.open_now === false
        ? el('span', { class: 'chip offline', title: d.hours_summary }, icon('clock', 12), d.after_hours === 'standby' ? 'After hours · standby' : 'After hours · black screen')
        : el('span', { class: `chip ${d.online ? 'online' : 'offline'}` }, el('span', { class: 'dot' }),
          d.online ? 'Online' : `Offline · ${timeAgo(d.last_seen)}`)),
    el('div', { class: 'row meta' }, shapeIcon(mount.shape), `${mount.label} · ${d.playlist_name ? `${d.playlist_name}${d.playlist_auto ? ' (automatic)' : ''}` : 'No playlist'}`),
    el('div', {}, d.current_filename ? `Now playing: ${d.current_filename}` : 'Waiting for content'),
    d.screen_mode === 'web' ? el('div', { class: d.browser?.url ? 'meta' : 'warn' },
      d.browser?.url ? `Web Kiosk · ${d.browser.url}` : 'Web Kiosk · no web address yet: Edit to set one') : null,
    d.screen_mode === 'web' && d.kind !== 'browser' ? webKioskWarning(d) : null,
    d.playback_error ? el('div', { class: 'error' }, d.playback_error) : null,
    d.last_restart ? el('div', { class: 'warn', title: new Date(d.last_restart.at).toLocaleString() },
      `Closed by itself ${timeAgo(d.last_restart.at)} and reopened: ${d.last_restart.reason}`) : null,
    d.decoders && d.decoders.display_width ? el('div', { class: 'meta' },
      `Screen ${d.decoders.display_width}×${d.decoders.display_height}`
      + (d.decoders.h264_level ? ` · H.264 level ${d.decoders.h264_level === 9 ? '1b' : (d.decoders.h264_level / 10).toFixed(1)}` : '')
      + (d.decoders.hevc ? ' · HEVC' : '')) : null,
    d.download ? el('div', {},
      el('div', { class: 'warn' }, `Downloading ${Math.min(d.download.done + 1, d.download.total)} of ${d.download.total} new files`),
      el('div', { class: 'progress', style: 'margin-top:6px' }, el('div', { style: `width:${Math.round((d.download.done / d.download.total) * 100)}%` }))) : null,
    el('div', { class: 'meta' }, [
      d.free_bytes ? `Storage: ${formatBytes(d.free_bytes)} free` : null,
      d.app_version ? `App ${d.app_version}` : null,
      d.app && d.app.android_sdk ? androidName(d.app.android_sdk) : null,
    ].filter(Boolean).join(' · ')),
    isSpongebob() ? appUpdateHint(d) : null,
    jobBox('Reset sync', d.resync, resyncText),
    jobBox(`App update${d.app && d.app.latest ? ` to ${d.app.latest.version}` : ''}`, d.app && d.app.update, (job) => updateText(job, d)),
    jobBox(d.restart && d.restart.kind === 'device' ? (d.kind === 'browser' ? 'Restart PC' : 'Restart device') : 'Restart app', d.restart, (job) => restartText(job, d)),
    el('div', { class: 'row' },
      el('button', { class: 'btn text small', onclick: () => screenForm({ device: d, site: d.site, playlists, devices, onDone: redraw }) }, 'Edit'),
      el('button', {
        class: 'btn text small',
        title: d.can_screenshot ? 'See what this screen shows right now' : `Needs ${d.kind === 'browser' ? 'Portal4U Kiosk' : 'Portal4U Player'} 0.13.0 or newer`,
        disabled: !d.can_screenshot,
        onclick: () => screenshotDialog(d),
      }, icon('camera', 16), 'See screen'),
      el('button', {
        class: 'btn text small',
        title: d.can_restart ? '' : `Needs ${d.kind === 'browser' ? 'Portal4U Kiosk' : 'Portal4U Player'} 0.13.0 or newer`,
        disabled: !d.can_restart || jobRunning(d.restart),
        onclick: () => restartDialog(d, redraw),
      }, icon('power', 16), 'Restart'),
      isSpongebob() && d.kind !== 'browser' ? el('button', {
        class: 'btn text small',
        disabled: jobRunning(d.resync),
        onclick: () => resyncDialog(d, redraw),
      }, icon('resync', 16), 'Reset sync') : null,
      isSpongebob() && d.app && d.app.update_available ? el('button', {
        class: 'btn text small',
        // A Windows PC waiting to update tonight can be told to do it now.
        disabled: (jobRunning(d.app.update) && !(d.app.update_when === 'closed' && ['waiting', 'waiting_for_install'].includes(d.app.update.step)))
          || d.app.can_install_apps === false,
        onclick: () => attempt(async () => {
          await api('POST', `api/devices/${d.id}/update`);
          toast(`${d.name} gets the new app at its next check-in`);
          redraw();
        }),
      }, icon('download', 16), 'Update app') : null,
      el('button', {
        class: 'btn danger small',
        onclick: () => confirmDialog(`Remove ${d.name}?`, 'The TV stops getting updates and shows a new pairing code, so it can be added again later.', 'Remove',
          () => attempt(async () => { await api('DELETE', `api/devices/${d.id}`); toast(`${d.name} removed`); redraw(); })),
      }, 'Remove')),
  );
}

// ---------- Reset sync and app updates (0.11.0, Spongebob only) ----------

const isSpongebob = () => Boolean(me && me.role === 'superadmin');
const jobRunning = (job) => Boolean(job && job.step !== 'done' && job.step !== 'failed');
const ANDROID_NAMES = { 26: '8', 27: '8.1', 28: '9', 29: '10', 30: '11', 31: '12', 32: '12L', 33: '13', 34: '14', 35: '15', 36: '16' };
const androidName = (sdk) => `Android ${ANDROID_NAMES[sdk] || `(API ${sdk})`}`;

/** A Reset sync or app update in progress, or how it ended. */
function jobBox(title, job, describe) {
  if (!job) return null;
  const failed = job.step === 'failed';
  const progress = job.step === 'downloading' && job.total ? job.done / job.total : null;
  return el('div', { role: 'status', class: 'job-box' },
    el('div', { class: failed ? 'error' : 'warn' }, title),
    el('div', {}, describe(job)),
    progress !== null ? el('div', { class: 'progress' }, el('div', { style: `width:${Math.round(progress * 100)}%` })) : null,
    job.note ? el('div', { class: 'meta' }, job.note) : null);
}

function resyncText(job) {
  switch (job.step) {
    case 'waiting': return 'Waiting for the screen. It checks in about once a minute.';
    case 'downloading': return job.total
      ? `Downloading a fresh copy: ${Math.min(job.done + 1, job.total)} of ${job.total} files. Still playing the current files.`
      : 'Downloading a fresh copy. Still playing the current files.';
    case 'switching': return 'All files are in. Switching to the fresh copy and deleting the old files…';
    case 'done': return 'Done: playing the fresh copy. Old files deleted.';
    default: return job.error || 'It didn’t work.';
  }
}

function updateText(job, d) {
  const version = d.app && d.app.latest ? d.app.latest.version : 'the new app';
  if (d.kind === 'browser') {
    const tonight = d.app.update_when === 'closed';
    switch (job.step) {
      case 'waiting': return tonight
        ? 'Updates by itself outside working hours (overnight). Press Update app to do it now.'
        : 'Waiting for the PC. It checks in about once a minute.';
      case 'downloading': return `Downloading Portal4U Kiosk ${version}…`;
      case 'waiting_for_install': return tonight
        ? 'Downloaded. Installs by itself outside working hours (overnight). Press Update app to do it now.'
        : 'Downloaded. Installs as soon as nobody is using the kiosk.';
      case 'installing': return 'Installing. The kiosk closes for about a minute and reopens by itself.';
      case 'done': return `Updated to ${job.version || version}.`;
      default: return job.error || 'The update didn’t work.';
    }
  }
  switch (job.step) {
    case 'waiting': return 'Waiting for the screen. It checks in about once a minute.';
    case 'downloading': return `Downloading Portal4U Player ${version}…`;
    case 'waiting_for_install': return `Waiting for someone to press Install on the TV.${d.app.android_sdk && d.app.android_sdk < 31 ? ` This TV runs ${androidName(d.app.android_sdk)}, which asks every time.` : ''}`;
    case 'installing': return 'Installing. The player closes for a few seconds and reopens by itself.';
    case 'done': return `Updated to ${job.version || version}.`;
    default: return job.error || 'The update didn’t work.';
  }
}

/** Whether this screen's app can be updated from here, and how. */
function appUpdateHint(d) {
  const app = d.app;
  if (d.kind === 'browser') {
    // Windows PCs (0.13.0): older ones are updated by hand once, newer ones by themselves.
    if (d.app_version && !versionAtLeast(d.app_version, '0.13.0')) {
      return el('div', { class: 'meta' }, 'Install Portal4U Kiosk 0.13.0 or newer on this PC by hand once (uninstall the old one first); after that it updates itself overnight.');
    }
    if (!app || !app.latest || !app.update_available || jobRunning(app.update)) return null;
    return el('div', { class: 'meta' }, `Update available: ${d.app_version} → ${app.latest.version} (installs by itself overnight)`);
  }
  if (!app || !app.latest || jobRunning(app.update)) return null;
  if (app.version_code == null) {
    return d.app_version ? el('div', { class: 'meta' }, `Install Portal4U Player ${app.latest.version} on this TV by hand once; after that, updates come from here.`) : null;
  }
  if (!app.update_available) return null;
  if (app.can_install_apps === false) {
    return el('div', { class: 'warn' }, 'Can’t update from here yet: on the TV, allow Portal4U Player under Settings → Apps → Special app access → Install unknown apps.');
  }
  return el('div', { class: 'meta' }, `Update available: ${d.app_version || 'this app'} → ${app.latest.version}`,
    app.android_sdk >= 31 ? ' (installs by itself on Android 12 and newer, after the first time)' : ' (someone presses Install on the TV)');
}

function resyncDialog(d, onDone) {
  confirmDialog(`Reset sync on ${d.name}?`,
    'The TV downloads every file in its playlist again, from scratch. It keeps playing what it has meanwhile, then switches to the fresh copy and deletes the old files. If the TV hasn’t enough space for both, it deletes first and shows “Getting content ready” until the files are back.',
    'Reset sync',
    () => attempt(async () => {
      await api('POST', `api/devices/${d.id}/resync`);
      toast(`${d.name} starts at its next check-in`);
      onDone();
    }));
}

// ---------- Restart and See screen (0.13.0) ----------

const versionAtLeast = (version, wanted) => {
  const parts = (v) => String(v || '').split('.').map((n) => parseInt(n, 10) || 0);
  const [a, b] = [parts(version), parts(wanted)];
  for (let i = 0; i < 3; i++) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  return true;
};

function restartText(job, d) {
  const what = d.kind === 'browser' ? 'PC' : 'screen';
  switch (job.step) {
    case 'waiting': return `Waiting for the ${what}. It checks in about once a minute.`;
    case 'restarting': return job.kind === 'device'
      ? `Restarting the whole ${d.kind === 'browser' ? 'PC' : 'device'}. It takes a minute or two to come back.`
      : 'Restarting the app. It’s back in a few seconds.';
    case 'done': return `Back up ${timeAgo(job.at)}.`;
    default: return job.error || 'It didn’t restart.';
  }
}

function restartDialog(d, onDone) {
  const isPc = d.kind === 'browser';
  const start = (kind) => attempt(async () => {
    await api('POST', `api/devices/${d.id}/restart`, { kind });
    toast(`${d.name} restarts at its next check-in (within a minute)`);
    onDone();
  });
  openDialog((dialog) => el('div', { class: 'dialog-body' },
    el('h2', {}, `Restart ${d.name}?`),
    el('p', { class: 'sub' }, `The ${isPc ? 'PC' : 'screen'} gets the request at its next check-in, within about a minute. Anyone using it is interrupted.`),
    el('div', { class: 'list' },
      el('div', { class: 'list-row' },
        el('div', {}, el('strong', {}, 'Restart app'),
          el('div', { class: 'meta' }, `Closes ${isPc ? 'Portal4U Kiosk' : 'Portal4U Player'} and opens it again. Fixes most frozen or stuck screens. Back in a few seconds.`)),
        el('button', { class: 'btn primary small', style: 'white-space:nowrap', onclick: () => { dialog.close(); start('app'); } }, 'Restart app')),
      el('div', { class: 'list-row' },
        el('div', {}, el('strong', {}, isPc ? 'Restart PC' : 'Restart device'),
          el('div', { class: 'meta' }, d.can_restart_device
            ? `Restarts the whole ${isPc ? 'PC' : 'device'}, like switching it off and on. Takes a minute or two.`
            : isPc
              ? 'Not available: Windows didn’t allow Portal4U Kiosk to restart this PC.'
              : 'Not available on this screen: Android only lets apps restart the whole device on some boxes. Unplug it instead.')),
        el('button', { class: 'btn text small', style: 'white-space:nowrap', disabled: !d.can_restart_device, onclick: () => { dialog.close(); start('device'); } },
          isPc ? 'Restart PC' : 'Restart device'))),
    el('div', { class: 'dialog-actions' }, el('button', { class: 'btn text', onclick: () => dialog.close() }, 'Cancel'))));
}

/** The screen's latest picture, as a blob URL (the picture needs sign-in, so it's fetched, not linked). */
async function screenshotUrl(d) {
  const res = await fetch(`api/devices/${d.id}/screenshot.jpg?t=${Date.now()}`, { headers: { Authorization: `Bearer ${token()}` } });
  if (!res.ok) return null;
  return URL.createObjectURL(await res.blob());
}

/** Asks the screen for a fresh picture and shows it when it arrives (the last one meanwhile). */
function screenshotDialog(d) {
  let stopped = false;
  let shown = null;
  const img = el('img', { alt: `What ${d.name} shows`, style: 'display:none;width:100%;max-height:70vh;object-fit:contain;background:#000;border-radius:8px' });
  const status = el('div', { class: 'meta', role: 'status' }, 'Asking the screen for a picture…');
  const retake = el('button', { class: 'btn text', disabled: true, onclick: () => ask() }, icon('camera', 16), 'Take another');
  const show = async (label) => {
    const url = await screenshotUrl(d);
    if (!url || stopped) return;
    if (shown) URL.revokeObjectURL(shown);
    shown = url;
    img.src = url;
    img.style.display = 'block';
    if (label) status.textContent = label;
  };
  async function ask() {
    retake.disabled = true;
    const started = await attempt(() => api('POST', `api/devices/${d.id}/screenshot`));
    if (!started) { retake.disabled = false; status.textContent = 'Couldn’t ask the screen.'; return; }
    status.textContent = img.style.display === 'block'
      ? 'This is the earlier picture. Asking the screen for a new one; it checks in about once a minute…'
      : 'Asking the screen for a picture. It checks in about once a minute…';
    img.style.opacity = '0.45';
    while (!stopped) {
      await new Promise((r) => setTimeout(r, 3000));
      if (stopped) return;
      const fresh = (await attempt(() => api('GET', 'api/devices'))) || [];
      const now = fresh.find((x) => x.id === d.id);
      const job = now && now.screenshot && now.screenshot.job;
      if (!job || job.step === 'done') {
        img.style.opacity = '1';
        await show(`Taken ${new Date(now.screenshot.taken_at).toLocaleTimeString()}`);
        break;
      }
      if (job.step === 'failed') {
        img.style.opacity = '1';
        status.textContent = job.error || 'The screen couldn’t take a picture.';
        break;
      }
    }
    retake.disabled = false;
  }
  const dialog = openDialog((dlg) => el('div', { class: 'dialog-body' },
    el('h2', {}, d.name),
    img,
    status,
    el('div', { class: 'dialog-actions' }, retake, el('button', { class: 'btn primary', onclick: () => dlg.close() }, 'Close'))));
  dialog.classList.add('wide');
  dialog.addEventListener('close', () => { stopped = true; if (shown) URL.revokeObjectURL(shown); });
  // The last picture while the new one comes, marked as earlier.
  if (d.screenshot && d.screenshot.taken_at) show(null);
  ask();
}

function addScreenDialog(playlists, devices, onDone) {
  openDialog((dialog) => {
    const input = el('input', { type: 'text', placeholder: 'K7P-29Q', autocomplete: 'off', style: 'font-size:24px;letter-spacing:0.15em;text-transform:uppercase;font-weight:700' });
    const form = el('form', {
      method: 'dialog',
      onsubmit: (e) => {
        e.preventDefault();
        const code = input.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
        if (code.length !== 6) return toast('Type the 6 letters and numbers shown on the TV');
        dialog.close();
        screenForm({ code, playlists, devices, onDone });
      },
    },
    el('h2', {}, 'Add a screen'),
    el('p', { class: 'sub' }, 'Open Portal4U Player on the TV. Type the code it shows under the QR code.'),
    el('label', { class: 'field' }, 'Code on the TV', input),
    el('div', { class: 'dialog-actions' },
      el('button', { type: 'button', class: 'btn text', onclick: () => dialog.close() }, 'Cancel'),
      el('button', { class: 'btn primary' }, 'Next')));
    setTimeout(() => input.focus());
    return form;
  });
}

/** Name, location, how the screen is mounted and its playlist. New (code) or existing (device). */
async function screenForm({ code, device, kind = device?.kind, site = null, mounting: asked = null, canWeb = device ? device.can_web_kiosk !== false : true,
  canFollow = device ? Boolean(device.can_follow_device) : false, reported = device ? device.reported_shape : null, playlists, devices, onDone }) {
  // Every location, to choose from (or add a new one). A screen has to be in one:
  // that is where its playlist and its working hours come from.
  const data = await attempt(() => api('GET', 'api/locations'));
  if (!data) return;
  const choices = data.locations.map((l) => l.name);
  if (device?.location && !choices.includes(device.location)) choices.push(device.location);
  openDialog((dialog) => {
    const name = el('input', { type: 'text', value: device?.name || '', placeholder: 'e.g. Front window', required: true });
    const location = el('select', { required: true },
      el('option', { value: '', disabled: true, selected: !device?.location }, 'Choose a location…'),
      choices.map((l) => el('option', { value: l, selected: device?.location === l }, l)),
      el('option', { value: '__new' }, '+ New location…'));
    const newLocation = el('input', { type: 'text', placeholder: 'Name of the new location, e.g. Main lobby', hidden: true });
    location.addEventListener('change', () => {
      newLocation.hidden = location.value !== '__new';
      if (!newLocation.hidden) newLocation.focus();
      updateWarning();
    });
    // A new TV says how staff turned its picture (Turn picture on the TV).
    let mounting = device ? mountingOf(device) : (MOUNTINGS[asked] ? asked : 'landscape');
    // null means Automatic: the screen follows its site's Landscape or Portrait playlist.
    let playlistId = device?.playlist_id ?? null;
    // The chosen location's name ("" until one is chosen, or while a new one is being typed).
    const chosenLocation = () => (location.value && location.value !== '__new' ? location.value : '');
    const warning = el('div', { class: 'note', hidden: true });
    const updateWarning = () => {
      const chosen = playlists.find((p) => p.id === playlistId);
      const screenShape = mounting === 'follow' ? (reported || device?.screen_shape || 'landscape') : MOUNTINGS[mounting].shape;
      warning.hidden = !chosen || chosen.orientation === screenShape;
      if (chosen) warning.textContent = `${chosen.name} is made for ${chosen.orientation} screens, but this screen is ${screenShape}. Its files will play with black bars.`;
      const where = chosenLocation();
      autoMeta.textContent = where
        ? `Plays ${where}’s ${SHAPES[screenShape]} playlist. If you turn the screen or move it, it switches by itself.`
        : `Plays its location’s ${SHAPES[screenShape]} playlist.`;
      drawExtras();
    };
    let redrawMode = () => {}; // set below, once the Web Kiosk part exists
    // Turning the picture upside down needs Portal4U Player 0.5.0 or newer on the TV.
    const cantFlip = Boolean(device) && device.can_flip === false;
    // Following the screen needs Portal4U Player 0.12.1 or newer that has reported its screen (0.12.1).
    const followNote = () => {
      if (kind === 'browser') return 'Windows screens are turned in Windows itself (Settings → System → Display).';
      if (!canFollow) return 'Needs Portal4U Player 0.12.1 or newer on this screen, and the screen to have checked in.';
      const sensor = device?.rotation_sensor === true ? 'has a rotation sensor, so turning it switches the playlist'
        : device?.rotation_sensor === false ? 'no rotation sensor: follows Android’s own display setting' : 'follows Android’s rotation';
      return `Now ${SHAPES[reported] || 'unknown'} · ${sensor}. Portal4U Player turns nothing itself.`;
    };
    const mountChoices = el('div', { class: 'choices' }, Object.entries(MOUNTINGS).map(([key, m]) => {
      const off = (key === 'landscape_flipped' && cantFlip && mounting !== key) || (key === 'follow' && !canFollow && mounting !== key);
      const hint = key === 'follow' ? followNote() : (m.hint && kind !== 'browser' ? m.hint : null);
      return el('label', { class: `choice${off ? ' disabled' : ''}` },
        el('input', { type: 'radio', name: 'mounting', value: key, checked: mounting === key, disabled: off, onchange: () => { mounting = key; updateWarning(); redrawMode(); } }),
        el('span', {}, mountIcon(key, 26), ' ', m.label,
          hint ? [el('br'), el('span', { class: 'meta' }, hint)] : null,
          off && key === 'landscape_flipped' ? [el('br'), el('span', { class: 'meta' }, `Needs Portal4U Player 0.5.0 or newer; this TV has ${device.app_version || 'an older version'}.`)] : null));
    }));
    const autoMeta = el('span', { class: 'meta' });
    // Automatic first. Then any playlist can be chosen for just this screen (an override): the
    // chosen location's own (its Landscape and Portrait ones too), then every other location's.
    const autoInput = el('input', { type: 'radio', name: 'playlist', value: '', checked: playlistId === null, onchange: () => { playlistId = null; updateWarning(); } });
    const extraBox = el('div', { class: 'choices', style: 'display:contents' });
    const extraHint = el('span', { class: 'meta' });
    let showOthers = false;
    function drawExtras() {
      const where = chosenLocation();
      const here = (p) => !p.unassigned && p.location === where;
      const option = (p) => el('label', { class: 'choice' },
        el('input', { type: 'radio', name: 'playlist', value: p.id, checked: playlistId === p.id, onchange: () => { playlistId = p.id; autoInput.checked = false; updateWarning(); } }),
        el('span', {}, el('strong', {}, p.name),
          p.auto ? el('span', { class: 'meta' }, ' (automatic)') : null,
          el('br'),
          el('span', { class: 'meta' }, `${SHAPES[p.orientation]} · ${p.item_count} item${p.item_count === 1 ? '' : 's'}${here(p) ? '' : ` · ${p.unassigned ? 'no location' : p.location}`}`)));
      const mine = playlists.filter(here);
      const others = playlists.filter((p) => !here(p));
      // The one in use is always shown, even if it belongs to another location.
      const open = showOthers || others.some((p) => p.id === playlistId);
      fill(extraBox,
        mine.length ? el('span', { class: 'meta', style: 'grid-column:1/-1;margin-top:6px' }, `Or always play one of ${where}’s playlists:`) : null,
        mine.map(option),
        others.length && open ? [el('span', { class: 'meta', style: 'grid-column:1/-1;margin-top:6px' }, 'Other locations’ playlists:'), others.map(option)] : null,
        others.length && !open ? el('button', {
          type: 'button', class: 'btn text', style: 'grid-column:1/-1;justify-self:start',
          onclick: () => { showOthers = true; drawExtras(); },
        }, `Show playlists from other locations (${others.length})`) : null);
      extraHint.textContent = where ? '' : 'Choose a location to see its playlists.';
    }
    const playlistChoices = el('div', { class: 'choices' },
      el('label', { class: 'choice' }, autoInput, el('span', {}, el('strong', {}, 'Automatic'), el('br'), autoMeta)),
      extraBox);
    updateWarning();
    // A Windows Portal4U Kiosk: the page customers use, and its rules.
    // Video Kiosk or Web Kiosk (0.12.0). A Windows PC starts as a Web Kiosk, an Android screen as a Video Kiosk.
    const isBrowser = kind === 'browser';
    let screenMode = device?.screen_mode || (isBrowser ? 'web' : 'video');
    const b = device?.browser || {};
    const kioskUrl = el('input', { type: 'url', value: b.url || '', placeholder: 'https://shop.example.com/start', spellcheck: false });
    const kioskIdle = el('input', { type: 'number', min: 15, max: 3600, step: 5, value: b.idle_seconds || 90, style: 'max-width:120px' });
    const kioskHosts = el('textarea', { rows: 2, placeholder: 'e.g. pay.example.com (one per line)', spellcheck: false }, (b.allowed_hosts || []).join('\n'));
    const kioskPin = el('input', { type: 'password', inputmode: 'numeric', autocomplete: 'new-password', maxlength: 8, placeholder: b.has_pin ? 'Unchanged (type a new one to change)' : '4 to 8 digits', style: 'max-width:260px' });
    const kioskNoPin = el('input', { type: 'checkbox' });
    const browserBody = () => {
      const out = { screen_mode: screenMode };
      if (screenMode === 'web') {
        out.kiosk_url = kioskUrl.value.trim() || null;
        out.kiosk_idle_seconds = Number(kioskIdle.value) || 90;
        out.kiosk_allowed_hosts = kioskHosts.value.split(/[\s,]+/).map((h) => h.trim()).filter(Boolean);
      }
      if (kioskNoPin.checked) out.kiosk_pin = null;
      else if (kioskPin.value) out.kiosk_pin = kioskPin.value;
      return out;
    };
    const MODES = {
      video: { label: 'Video Kiosk', hint: 'Plays its playlist. Touches do nothing.' },
      web: { label: 'Web Kiosk', hint: 'Plays its playlist. A touch opens your web page; after the time below untouched, it’s wiped and back to the playlist.' },
    };
    const webOnly = el('div', { style: 'display:flex;flex-direction:column;gap:10px' },
      el('label', { class: 'field' }, 'Web address', kioskUrl),
      el('label', { class: 'field' }, 'Back to the playlist after (seconds untouched)', kioskIdle),
      el('label', { class: 'field' }, 'Other websites customers may open', kioskHosts,
        el('span', { class: 'meta' }, 'Pages on the web address’s own site always work. Links to any other site are blocked unless listed here.')),
      device && !isBrowser ? webKioskWarning(device, { turned: false }) : null); // the keyboard note follows the choice below
    const turnedNote = el('div', { class: 'warn' }, TURNED_KEYBOARD_NOTE);
    const pinHint = el('span', { class: 'meta' });
    const drawMode = () => {
      webOnly.style.display = screenMode === 'web' ? 'flex' : 'none'; // (an inline display beats the hidden attribute)
      turnedNote.hidden = !(screenMode === 'web' && !isBrowser && TURNED_BY_APP.includes(mounting));
      pinHint.textContent = screenMode === 'web'
        ? 'Staff: tap the top-left corner 5 times quickly, then type the PIN, to leave the kiosk.'
        : `Staff: tap the top-left corner 5 times quickly, then type the PIN, to open ${isBrowser ? 'the staff menu' : 'Portal4U Player’s settings'} on a touch screen. Without a PIN, touches do nothing.`;
    };
    const modeChoices = el('div', { class: 'choices' }, Object.entries(MODES).map(([key, m]) => {
      const off = key === 'web' && !canWeb && screenMode !== 'web';
      return el('label', { class: `choice${off ? ' disabled' : ''}` },
        el('input', { type: 'radio', name: 'screen-mode', value: key, checked: screenMode === key, disabled: off, onchange: () => { screenMode = key; drawMode(); } }),
        el('span', {}, el('strong', {}, m.label), el('br'), el('span', { class: 'meta' }, m.hint),
          off ? [el('br'), el('span', { class: 'meta' }, `Needs Portal4U Player 0.12.0 or newer; this screen has ${device?.app_version || 'an older version'}. Update it first.`)] : null));
    }));
    const browserFields = el('div', { class: 'field', style: 'display:flex;flex-direction:column;gap:10px' },
      el('strong', {}, 'What this screen does'), modeChoices, webOnly, turnedNote,
      el('label', { class: 'field' }, 'Staff PIN', kioskPin, pinHint),
      b.has_pin ? el('label', { class: 'row', style: 'gap:8px' }, kioskNoPin, 'Remove the staff PIN') : null);
    drawMode();
    redrawMode = drawMode;
    const form = el('form', {
      method: 'dialog',
      onsubmit: async (e) => {
        e.preventDefault();
        const body = { name: name.value.trim(), location: location.value || null, ...mountingBody(mounting), playlist_id: playlistId, ...browserBody() };
        if (screenMode === 'web' && !body.kiosk_url) return toast('Type the web address customers should see');
        if (!body.name) return toast('Give the screen a name');
        if (!body.location) return toast('Choose a location for this screen');
        if (body.location === '__new' && !newLocation.value.trim()) return toast('Type the new location’s name');
        if (body.location === '__new') {
          const created = await attempt(() => api('POST', 'api/locations', { name: newLocation.value.trim() }));
          if (!created) return;
          body.location = created.name;
          refreshNavLocations();
        }
        const ok = await attempt(() => (device
          ? api('PATCH', `api/devices/${device.id}`, body)
          : api('POST', 'api/devices/claim', { ...body, code })));
        if (!ok) return;
        dialog.close();
        toast(device ? `${body.name} updated` : `${body.name} added. It starts playing once its files are downloaded.`);
        onDone();
      },
    },
    el('h2', {}, device ? 'Edit screen' : `Set up ${isBrowser ? 'Windows kiosk' : 'screen'} ${code.slice(0, 3)}-${code.slice(3)}`),
    el('label', { class: 'field' }, 'Name', name),
    el('label', { class: 'field' }, 'Location', location, newLocation),
    el('div', { class: 'field' }, el('strong', {}, 'How the screen is mounted'), mountChoices,
      el('span', { class: 'meta' }, kind === 'browser'
        ? 'This picks its Landscape or Portrait playlist. Turn a Windows screen in Windows itself: Settings → System → Display → Display orientation.'
        : 'Pick the way the top of the picture should point. Portal4U Player turns the picture to match, because most TV boxes send a landscape picture. If the display already shows its own menus upright on a tall screen, pick Portrait, already upright: nothing is turned.')),
    el('div', { class: 'field' }, el('strong', {}, 'Playlist'), playlistChoices, extraHint),
    warning,
    browserFields,
    el('div', { class: 'dialog-actions' },
      el('button', { type: 'button', class: 'btn text', onclick: () => dialog.close() }, 'Cancel'),
      el('button', { class: 'btn primary' }, device ? 'Save' : 'Add screen')));
    return form;
  });
}

// ---------- Locations: where screens are, and their working hours ----------

const DAYS = [['mon', 'Monday'], ['tue', 'Tuesday'], ['wed', 'Wednesday'], ['thu', 'Thursday'], ['fri', 'Friday'], ['sat', 'Saturday'], ['sun', 'Sunday']];

async function pageLocations(page) {
  async function draw() {
    const [data, playlists, devices] = await Promise.all([api('GET', 'api/locations'), api('GET', 'api/playlists'), api('GET', 'api/devices')]);
    fill(page,
      el('div', { class: 'page-head' },
        el('div', {}, el('h1', {}, 'Locations'),
          el('p', { class: 'sub' }, 'Each location has its own Landscape and Portrait playlist, its working hours and its screens.')),
        el('button', { class: 'btn primary', onclick: () => addLocationDialog(data, () => draw()) }, '+ Add location')),
      data.locations.length === 0
        ? el('div', { class: 'empty' }, 'No locations yet. Add one, e.g. “Main lobby”. It gets a Landscape and a Portrait playlist, and you can put screens in it.')
        : data.locations.map((loc) => {
          const here = devices.filter((d) => d.location_id === loc.id);
          return el('section', { class: 'site-block' },
            el('div', { class: 'loc-head' },
              el('h2', {}, el('a', { href: `#/locations/${loc.id}` }, loc.name)),
              el('div', { class: 'row' },
                el('span', { class: 'meta row nowrap', style: 'gap:6px' }, icon('clock', 14), el('span', {}, loc.hours_summary)),
                el('span', { class: 'chip primary' }, `${here.length} screen${here.length === 1 ? '' : 's'}`),
                el('button', { class: 'btn text small', onclick: () => hoursDialog(loc, draw) }, 'Edit hours'),
                el('a', { class: 'btn text small', href: `#/locations/${loc.id}` }, 'Manage'))),
            locationPlaylists(loc, playlists),
            el('div', { class: 'section-label' }, 'Screens'),
            here.length === 0
              ? el('div', { class: 'empty' }, 'No screens here yet. Choose this location when adding a screen, or move one here.')
              : el('div', { class: 'list' }, here.map((d) => screenRow(d, playlists, devices, draw))));
        }),
      olderPlaylists(playlists),
    );
    refreshNavLocations(); // the counts in the menu follow what was just added or moved
  }
  await attempt(draw);
  pageTimer = setInterval(() => { if (!document.querySelector('dialog[open]')) attempt(draw); }, 15000);
}

/** One screen as a row on the Locations page: its name, how it is mounted, what it plays, and whether it is on. */
function screenRow(d, playlists, devices, redraw) {
  const mount = { label: mountLabel(d) };
  return el('div', { class: 'list-row' },
    el('div', { class: 'grow' }, el('div', { class: 'name' }, d.name || 'Unnamed'),
      el('div', { class: 'meta' }, `${mount.label} · plays ${d.playlist_name || 'nothing yet'}`)),
    d.open_now === false
      ? el('span', { class: 'chip offline' }, icon('clock', 12), 'After hours')
      : el('span', { class: `chip ${d.online ? 'online' : 'offline'}` }, el('span', { class: 'dot' }), d.online ? 'Online' : `Offline · ${timeAgo(d.last_seen)}`),
    el('button', { class: 'btn text small', onclick: () => screenForm({ device: d, site: d.site, playlists, devices, onDone: redraw }) }, 'Edit'));
}

/** One playlist as a card that opens it. */
function playlistCard(p) {
  return el('a', {
    class: 'card', href: `#/playlists/${p.id}`, style: 'text-decoration:none;color:inherit;display:flex;gap:14px;align-items:center',
  },
  el('span', { style: 'color:var(--primary);width:36px;display:grid;place-items:center' }, shapeIcon(p.orientation, 30)),
  el('div', { class: 'grow' },
    el('div', { class: 'name', style: 'font-size:17px' }, p.name, p.auto ? el('span', { class: 'chip', style: 'margin-left:8px' }, 'Automatic') : null),
    el('div', { class: 'meta' }, `${SHAPES[p.orientation]} · ${p.item_count} item${p.item_count === 1 ? '' : 's'}`),
    el('div', { class: 'meta' }, p.devices.length ? `Plays on ${p.devices.map((d) => d.name).join(', ')}` : 'Not playing on any screen yet')));
}

/** A location's playlists: its automatic Landscape and Portrait, then any extras, and a button to add one. */
function locationPlaylists(loc, playlists) {
  const mine = playlists.filter((p) => p.location_id === loc.id);
  return [
    el('div', { class: 'section-label row group-head' }, 'Playlists',
      el('button', {
        class: 'btn text small', type: 'button',
        onclick: () => playlistForm({ location: loc, onSaved: (p) => { location.hash = `#/playlists/${p.id}`; } }),
      }, '+ Extra playlist')),
    el('div', { class: 'grid' }, mine.map(playlistCard)),
  ];
}

/** Playlists that belong to no location (from older versions, or left by a deleted location). */
function olderPlaylists(playlists) {
  const old = playlists.filter((p) => p.unassigned);
  if (!old.length) return null;
  return el('section', { class: 'site-block' },
    el('div', { class: 'loc-head' }, el('h2', {}, 'Playlists without a location')),
    el('p', { class: 'meta', style: 'margin:8px 4px 10px' }, 'No screen plays these. Open one to move it to a location or delete it.'),
    el('div', { class: 'grid' }, old.map(playlistCard)));
}

function addLocationDialog(data, onAdded) {
  openDialog((dialog) => {
    const name = el('input', { type: 'text', placeholder: 'e.g. Main lobby', maxLength: 60 });
    const form = el('form', {
      method: 'dialog',
      onsubmit: async (e) => {
        e.preventDefault();
        const added = await attempt(() => api('POST', 'api/locations', { name: name.value.trim() }));
        if (!added) return;
        dialog.close();
        toast(`${added.name} added`);
        refreshNavLocations();
        onAdded(added);
      },
    },
    el('h2', {}, 'Add a location'),
    el('label', { class: 'field' }, 'Name', name),
    el('p', { class: 'meta', style: 'margin:0' }, 'It gets a Landscape and a Portrait playlist of its own.'),
    el('div', { class: 'dialog-actions' },
      el('button', { type: 'button', class: 'btn text', onclick: () => dialog.close() }, 'Cancel'),
      el('button', { class: 'btn primary' }, 'Add location')));
    setTimeout(() => name.focus());
    return form;
  });
}

async function pageLocation(page, id) {
  async function draw() {
    const [loc, devices, playlists] = await Promise.all([api('GET', `api/locations/${id}`), api('GET', 'api/devices'), api('GET', 'api/playlists')]);
    const here = devices.filter((d) => d.location_id === loc.id);
    // Screens in other locations (or in none yet) can be moved here.
    const others = devices.filter((d) => d.location_id !== loc.id);
    fill(page,
      el('div', { class: 'page-head' },
        el('div', {},
          el('a', { href: '#/locations', class: 'meta' }, '← Locations'),
          el('h1', {}, loc.name),
          el('p', { class: 'sub row', style: 'gap:6px' }, icon('clock', 16), loc.hours_summary)),
        el('div', { class: 'row' },
          el('button', { class: 'btn tonal', onclick: () => hoursDialog(loc, draw) }, icon('clock', 18), 'Working hours'),
          el('button', { class: 'btn', onclick: () => renameLocationDialog(loc, draw) }, 'Rename'),
          el('button', { class: 'btn danger', onclick: () => deleteLocationDialog(loc, here) }, 'Delete location'))),
      locationPlaylists(loc, playlists),
      el('div', { class: 'row', style: 'justify-content:space-between;margin-top:24px' },
        el('div', { class: 'section-label', style: 'margin:0 4px' }, `Screens here · ${here.length}`),
        others.length ? el('button', { class: 'btn small', onclick: () => moveScreensDialog(loc, others, draw) }, '+ Move a screen here') : null),
      here.length === 0
        ? el('div', { class: 'empty', style: 'margin-top:10px' }, 'No screens here yet. Move one here, or choose this location when adding a screen.')
        : el('div', { class: 'grid', style: 'margin-top:10px' }, here.map((d) => screenCard(d, playlists, devices, draw))),
    );
  }
  await attempt(draw);
  pageTimer = setInterval(() => attempt(draw), 10000);
}

/** Opening times for each day, or "Always on". */
function hoursDialog(loc, onSaved) {
  openDialog((dialog) => {
    const rows = DAYS.map(([key, label]) => {
      const entry = loc.hours ? loc.hours[key] : { open: '08:00', close: '18:00' };
      const open = el('input', { type: 'checkbox', checked: Boolean(entry), 'aria-label': `Open on ${label}` });
      const from = el('input', { type: 'time', class: 'date-input', value: entry?.open || '08:00', 'aria-label': `${label} opening time` });
      const to = el('input', { type: 'time', class: 'date-input', value: entry?.close || '18:00', 'aria-label': `${label} closing time` });
      // Copy to all days: this day's times on every day, every day open (0.13.1).
      const copy = el('button', {
        type: 'button', class: 'btn text small copy-all', 'aria-label': `Copy ${label}’s hours to all days`,
        onclick: () => copyToAll(key),
        title: `Copy ${label}’s hours to all days`,
      }, icon('copy', 15), el('span', { class: 'label' }, 'Copy to all'));
      const sync = () => { from.disabled = !open.checked; to.disabled = !open.checked; copy.disabled = !open.checked; };
      open.addEventListener('change', sync);
      sync();
      return { key, label, open, from, to, row: el('div', { class: 'hours-row' }, el('label', { class: 'row', style: 'gap:8px;font-weight:600;flex-wrap:nowrap;white-space:nowrap' }, open, label), from, el('span', { class: 'meta to' }, 'to'), to, copy) };
    });
    // What the rows held before the last copy, for Undo.
    const note = el('div', { class: 'note hours-note', role: 'status', hidden: true });
    let before = null;
    const snapshot = () => rows.map((r) => ({ open: r.open.checked, from: r.from.value, to: r.to.value }));
    const restore = (saved) => rows.forEach((r, i) => {
      r.open.checked = saved[i].open;
      r.from.value = saved[i].from;
      r.to.value = saved[i].to;
      r.open.dispatchEvent(new Event('change'));
    });
    const hideNote = () => { note.hidden = true; before = null; };
    function copyToAll(key) {
      const source = rows.find((r) => r.key === key);
      if (!source.open.checked) return;
      before = snapshot();
      rows.forEach((r) => {
        r.open.checked = true;
        r.from.value = source.from.value;
        r.to.value = source.to.value;
        r.open.dispatchEvent(new Event('change'));
      });
      fill(note,
        el('span', {}, `${source.label}’s hours (${source.from.value}–${source.to.value}) copied to every day. Untick any day the store is closed.`),
        el('button', { type: 'button', class: 'btn text small', onclick: () => { if (before) restore(before); hideNote(); } }, 'Undo'));
      note.hidden = false;
    }
    // Changing anything by hand after a copy: the Undo no longer applies.
    for (const r of rows) for (const input of [r.open, r.from, r.to]) input.addEventListener('input', hideNote);
    const preset = (days, from, to) => { hideNote(); rows.forEach((r) => {
      r.open.checked = days.includes(r.key);
      r.from.value = from;
      r.to.value = to;
      r.open.dispatchEvent(new Event('change'));
    }); };
    const save = async (hours) => {
      const saved = await attempt(() => api('PATCH', `api/locations/${loc.id}`, { hours }));
      if (!saved) return;
      dialog.close();
      toast(`${loc.name}: ${saved.hours_summary}`);
      onSaved();
    };
    return el('form', {
      method: 'dialog',
      onsubmit: (e) => {
        e.preventDefault();
        save(Object.fromEntries(rows.map((r) => [r.key, r.open.checked ? { open: r.from.value, close: r.to.value } : null])));
      },
    },
    el('h2', {}, `Working hours · ${loc.name}`),
    el('p', { class: 'sub' }, 'Outside these hours the screens here go dark (and into standby where the TV allows it). Times are each TV’s local time. A closing time earlier than the opening time runs past midnight.'),
    el('div', { class: 'row' },
      el('button', { type: 'button', class: 'btn small', onclick: () => preset(['mon', 'tue', 'wed', 'thu', 'fri'], '09:00', '18:00') }, 'Mon–Fri 9–6'),
      el('button', { type: 'button', class: 'btn small', onclick: () => preset(DAYS.map(([k]) => k), '10:00', '22:00') }, 'Every day 10–10')),
    el('div', { class: 'hours-grid' }, rows.map((r) => r.row)),
    note,
    el('div', { class: 'dialog-actions' },
      el('button', { type: 'button', class: 'btn text', onclick: () => dialog.close() }, 'Cancel'),
      el('button', { type: 'button', class: 'btn', onclick: () => save(null) }, 'Always on'),
      el('button', { class: 'btn primary' }, 'Save hours')));
  });
}

function renameLocationDialog(loc, onDone) {
  openDialog((dialog) => {
    const name = el('input', { type: 'text', value: loc.name, maxLength: 60 });
    return el('form', {
      method: 'dialog',
      onsubmit: async (e) => {
        e.preventDefault();
        const saved = await attempt(() => api('PATCH', `api/locations/${loc.id}`, { name: name.value.trim() }));
        if (!saved) return;
        dialog.close();
        refreshNavLocations();
        onDone();
      },
    },
    el('h2', {}, 'Rename location'),
    el('label', { class: 'field' }, 'Name', name),
    el('p', { class: 'meta' }, 'Its screens move along with it.'),
    el('div', { class: 'dialog-actions' },
      el('button', { type: 'button', class: 'btn text', onclick: () => dialog.close() }, 'Cancel'),
      el('button', { class: 'btn primary' }, 'Save')));
  });
}

/** Deleting asks for the location's name to be typed, and only works once it's empty. */
function deleteLocationDialog(loc, screens) {
  openDialog((dialog) => {
    if (screens.length) {
      return el('div', { class: 'dialog-body' },
        el('h2', {}, `${loc.name} still has screens`),
        el('p', { class: 'sub' }, 'Move these screens to another location first (Edit on each screen), then delete it:'),
        el('ul', {}, screens.map((d) => el('li', {}, d.name))),
        el('div', { class: 'dialog-actions' }, el('button', { class: 'btn primary', onclick: () => dialog.close() }, 'OK')));
    }
    const typed = el('input', { type: 'text', autocomplete: 'off', placeholder: loc.name, 'aria-label': `Type ${loc.name} to confirm` });
    const go = el('button', { class: 'btn danger solid', disabled: true }, 'Delete location');
    typed.addEventListener('input', () => { go.disabled = typed.value !== loc.name; });
    const form = el('form', {
      method: 'dialog',
      onsubmit: async (e) => {
        e.preventDefault();
        if (typed.value !== loc.name) return;
        const ok = await attempt(() => api('DELETE', `api/locations/${loc.id}`, { confirm_name: typed.value }));
        if (!ok) return;
        dialog.close();
        toast(`${loc.name} deleted`);
        refreshNavLocations();
        location.hash = '#/locations';
      },
    },
    el('h2', {}, `Delete ${loc.name}?`),
    el('p', { class: 'sub' }, 'Its working hours are deleted too. This can’t be undone.'),
    el('label', { class: 'field' }, el('span', {}, 'Type ', el('strong', {}, loc.name), ' to confirm'), typed),
    el('div', { class: 'dialog-actions' },
      el('button', { type: 'button', class: 'btn text', onclick: () => dialog.close() }, 'Cancel'),
      go));
    setTimeout(() => typed.focus());
    return form;
  });
}

function moveScreensDialog(loc, others, onDone) {
  openDialog((dialog) => el('div', { class: 'dialog-body' },
    el('h2', {}, `Move a screen to ${loc.name}`),
    el('p', { class: 'sub' }, 'It then plays this location’s Landscape or Portrait playlist, and follows its working hours. A screen pinned to an extra playlist keeps that.'),
    el('div', { class: 'list', style: 'max-height:50vh;overflow:auto' }, others.map((d) => el('div', { class: 'list-row' },
      el('div', { class: 'grow' }, el('div', { class: 'name' }, d.name), el('div', { class: 'meta' }, d.location ? `Now in ${d.location}` : 'No location yet')),
      el('button', {
        class: 'btn tonal small',
        onclick: (e) => attempt(async () => {
          await api('PATCH', `api/devices/${d.id}`, { location: loc.name });
          e.target.closest('.list-row').remove();
          toast(`${d.name} moved to ${loc.name}`);
          refreshNavLocations();
          onDone();
        }),
      }, 'Move here')))),
    el('div', { class: 'dialog-actions' }, el('button', { class: 'btn primary', onclick: () => dialog.close() }, 'Done'))));
}

// ---------- Library ----------

async function pageLibrary(page) {
  const listArea = el('div');
  const status = el('span', { class: 'meta' });
  let library = null;
  let showRemoved = false;

  function draw() {
    const items = library.items;
    const removed = library.removed || [];
    status.textContent = library.sync_error || `Google Drive · synced ${timeAgo(library.synced_at)}`;
    status.className = library.sync_error ? 'warn' : 'meta';
    const groups = [
      ['Checking shape', items.filter((m) => !m.orientation)],
      ['Landscape files', items.filter((m) => m.orientation === 'landscape')],
      ['Portrait files', items.filter((m) => m.orientation === 'portrait')],
    ].filter(([, list]) => list.length);
    fill(listArea,
      groups.length === 0 ? el('div', { class: 'empty', style: 'margin-top:20px' }, 'No files yet. Add them to the Signage folder in Google Drive, then press Sync with Drive.') : null,
      groups.map(([title, list]) => [
        el('div', { class: 'section-label' }, `${title} · ${list.length}`),
        el('div', { class: 'list' }, list.map((m) => el('div', { class: 'list-row' },
          thumb(m.type, m.orientation),
          el('div', { class: 'grow' }, el('div', { class: 'name' }, m.filename),
            el('div', { class: 'meta row', style: 'gap:8px' }, mediaMeta(m), scheduleChips(m)),
            m.playback_warning ? el('div', { class: 'error' }, m.playback_warning) : null),
          el('button', {
            class: 'btn icon', 'aria-label': `Set when ${m.filename} shows`, title: 'Show from / until',
            onclick: () => scheduleDialog({
              title: `When should ${m.filename} show?`,
              text: 'Choose the first and last day it plays on screens. Leave either empty for no limit.',
              startsAt: m.starts_at,
              expiresAt: m.expires_at,
              onSave: async (startsAt, expiresAt) => {
                await api('PATCH', `api/media/${m.id}`, { starts_at: startsAt, expires_at: expiresAt });
                toast(startsAt || expiresAt ? `${m.filename}: dates saved` : `${m.filename} shows with no date limits`);
                await load();
                return true;
              },
            }),
          }, icon('calendar')),
          el('button', {
            class: 'btn icon', 'aria-label': `Remove ${m.filename} from Portal4U`, title: 'Remove from Portal4U',
            onclick: () => confirmDialog(`Remove ${m.filename} from Portal4U?`, 'It leaves the library, every playlist and every screen. It stays in Google Drive, and you can restore it from “Expired and removed”.', 'Remove',
              () => attempt(async () => { await api('DELETE', `api/media/${m.id}`); toast(`${m.filename} removed from Portal4U. Google Drive still has it.`); await load(); })),
          }, icon('trash'))))),
      ]),
      removed.length ? el('div', { class: 'removed' },
        el('button', {
          class: 'btn text small', 'aria-expanded': String(showRemoved),
          onclick: () => { showRemoved = !showRemoved; draw(); },
        }, `${showRemoved ? '▾' : '▸'} Expired and removed · ${removed.length}`),
        showRemoved ? [
          el('p', { class: 'meta', style: 'margin:4px 4px 8px' }, 'These are still in Google Drive, but not in Portal4U. Restore one to use it again.'),
          el('div', { class: 'list' }, removed.map((m) => el('div', { class: 'list-row' },
            thumb(m.type, m.orientation),
            el('div', { class: 'grow' }, el('div', { class: 'name' }, m.filename),
              el('div', { class: 'meta' }, `${m.removed_reason === 'expired' ? 'Expired' : 'Removed'} ${shortDate(m.removed_at)} · ${mediaMeta(m)}`)),
            el('button', {
              class: 'btn tonal small',
              onclick: () => scheduleDialog({
                title: `Restore ${m.filename}`,
                text: 'It comes back to the library. Add it to playlists again to show it on screens.',
                saveLabel: 'Restore',
                onSave: async (startsAt, expiresAt) => {
                  await api('POST', `api/media/${m.id}/restore`, { starts_at: startsAt, expires_at: expiresAt });
                  toast(`${m.filename} is back in the library`);
                  await load();
                  return true;
                },
              }),
            }, 'Restore')))),
        ] : null) : null,
    );
  }

  async function load(sync = false) {
    library = await api(sync ? 'POST' : 'GET', sync ? 'api/media/sync' : 'api/media');
    draw();
  }

  // Files come from Google Drive only: this card says where to put them.
  const howTo = el('div', { class: 'card' },
    el('strong', {}, 'Add files in Google Drive'),
    el('div', { class: 'meta' }, 'Put .mp4 videos (up to 4K) and .jpg, .png, .webp pictures in the Signage folder in Google Drive, then press Sync with Drive. Portal4U also checks the folder by itself every 5 minutes.'));

  fill(page,
    el('div', { class: 'page-head' },
      el('div', {}, el('h1', {}, 'Library'), el('p', { class: 'sub' }, status)),
      el('button', { class: 'btn', onclick: () => attempt(async () => { await load(true); toast('Library is up to date'); }) }, icon('refresh', 18), 'Sync with Drive')),
    howTo, listArea,
  );
  await attempt(() => load());
  // While a file's shape is still being checked, look again every few seconds.
  pageTimer = setInterval(() => { if (library?.items.some((m) => !m.orientation)) attempt(() => load()); }, 5000);
}

// ---------- Playlists ----------

async function pagePlaylists(page) {
  async function draw() {
    const playlists = await api('GET', 'api/playlists');
    // Every location has its automatic two, so the list of playlists names every location.
    const locations = [];
    for (const p of playlists) if (p.location_id && !locations.some((l) => l.id === p.location_id)) locations.push({ id: p.location_id, name: p.location });
    fill(page,
      el('div', { class: 'page-head' },
        el('div', {}, el('h1', {}, 'Playlists'), el('p', { class: 'sub' }, 'Each location has a Landscape and a Portrait playlist that its screens play by themselves.'))),
      locations.length === 0 ? el('div', { class: 'empty' }, 'No locations yet. Someone who manages screens adds them; each one then gets its playlists.') : null,
      locations.map((loc) => el('section', { class: 'site-block' },
        el('div', { class: 'loc-head' }, el('h2', {}, loc.name)),
        locationPlaylists(loc, playlists))),
      olderPlaylists(playlists),
    );
  }
  await attempt(draw);
}

/** New playlist, or name/shape/delete for an existing one. */
async function playlistForm({ playlist, location: forLocation = null, onSaved, onDeleted }) {
  // A playlist without a location can be moved to one here. The list of playlists names every location.
  let places = null;
  if (playlist?.unassigned) {
    const all = await attempt(() => api('GET', 'api/playlists'));
    if (!all) return;
    places = [];
    for (const p of all) if (p.location_id && !places.some((l) => l.id === p.location_id)) places.push({ id: p.location_id, name: p.location });
  }
  openDialog((dialog) => {
    const moveTo = places
      ? el('select', {}, el('option', { value: '' }, 'Leave it without a location'),
        places.map((l) => el('option', { value: String(l.id) }, l.name)))
      : null;
    const name = el('input', { type: 'text', value: playlist?.name || '', placeholder: 'e.g. Menu boards' });
    let shape = playlist?.orientation || 'landscape';
    const problem = el('div', { class: 'error' });
    return el('form', {
      method: 'dialog',
      onsubmit: async (e) => {
        e.preventDefault();
        if (!name.value.trim()) return toast('Give the playlist a name');
        const body = { name: name.value.trim(), orientation: shape };
        if (!playlist) body.location_id = forLocation.id;
        if (moveTo && moveTo.value) body.location_id = Number(moveTo.value);
        const saved = await attempt(() => (playlist ? api('PATCH', `api/playlists/${playlist.id}`, body) : api('POST', 'api/playlists', body)));
        if (!saved) return;
        dialog.close();
        toast(playlist ? 'Playlist updated' : `${saved.name} created. Add files, then save.`);
        onSaved?.(saved);
      },
    },
    el('h2', {}, playlist ? 'Playlist settings' : `Extra playlist for ${forLocation.name}`),
    playlist ? null : el('p', { class: 'meta', style: 'margin:0' }, 'Screens don’t play an extra playlist by themselves. After making it, edit a screen and choose it there.'),
    el('label', { class: 'field' }, 'Playlist name', name),
    moveTo ? el('label', { class: 'field' }, 'Location', moveTo) : null,
    el('div', { class: 'field' }, el('strong', {}, 'Made for'),
      el('div', { class: 'choices' }, Object.entries(SHAPES).map(([key, label]) => el('label', { class: 'choice' },
        el('input', { type: 'radio', name: 'shape', checked: shape === key, onchange: () => { shape = key; } }),
        el('span', {}, shapeIcon(key, 26), ' ', label, el('br'), el('span', { class: 'meta' }, key === 'landscape' ? 'Wide screens' : 'Screens on their side')))))),
    playlist ? el('div', {},
      el('button', {
        type: 'button', class: 'btn danger small', style: 'padding:0',
        onclick: async () => {
          try {
            await api('DELETE', `api/playlists/${playlist.id}`);
            dialog.close();
            toast('Playlist deleted');
            onDeleted?.();
          } catch (err) { problem.textContent = err.message; }
        },
      }, 'Delete this playlist'), problem) : null,
    el('div', { class: 'dialog-actions' },
      el('button', { type: 'button', class: 'btn text', onclick: () => dialog.close() }, 'Cancel'),
      el('button', { class: 'btn primary' }, playlist ? 'Save' : 'Create')));
  });
}

async function pagePlaylist(page, id) {
  let detail;
  let library;
  let items = [];
  let dragFrom = null;

  const sameAsSaved = () => JSON.stringify(items.map((i) => [i.media_id, i.image_seconds, i.start_at, i.end_at, i.schedule_enabled])) ===
    JSON.stringify(detail.items.map((i) => [i.media_id, i.image_seconds, i.start_at, i.end_at, i.start_at != null || i.end_at != null]));
  const validSchedules = () => items.every((i) =>
    !i.schedule_enabled || (i.start_at != null && i.end_at != null && i.start_at < i.end_at)
  );
  const dateValue = (timestamp) => {
    if (timestamp == null) return '';
    const date = new Date(timestamp);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  };
  const startTimestamp = (value) => value ? new Date(`${value}T00:00:00`).getTime() : null;
  const endTimestamp = (value) => {
    if (!value) return null;
    const date = new Date(`${value}T00:00:00`);
    date.setDate(date.getDate() + 1);
    return date.getTime();
  };

  function move(from, to) {
    if (to < 0 || to >= items.length || from === to) return;
    const [row] = items.splice(from, 1);
    items.splice(to, 0, row);
    draw();
  }

  function draw() {
    const mismatch = (it) => it.orientation && it.orientation !== detail.orientation;
    fill(page, 
      el('div', { class: 'page-head' },
        el('div', {},
          el('a', { href: playlistsHome(), class: 'meta' }, me.role === 'content_uploader' ? '← Playlists' : '← Locations'),
          el('h1', {}, detail.unassigned ? detail.name : `${detail.location} · ${detail.name}`),
          el('p', { class: 'sub row' },
            el('span', { class: 'chip primary' }, shapeIcon(detail.orientation, 14), `${SHAPES[detail.orientation]} screens`),
            detail.auto ? el('span', { class: 'chip' }, 'Automatic') : null,
            `${items.length} item${items.length === 1 ? '' : 's'} · loops forever · `,
            detail.devices.length ? `Plays on ${detail.devices.map((d) => d.name).join(', ')}` : 'Not playing on any screen yet')),
        el('div', { class: 'row' },
          el('button', { class: 'btn', onclick: addFromLibrary }, '+ Add from library'),
          // The automatic two have nothing to set: their name and shape are fixed, and they can't be deleted.
          detail.auto ? null : el('button', { class: 'btn text', onclick: () => playlistForm({ playlist: detail, onSaved: () => load(), onDeleted: () => { location.hash = playlistsHome(); } }) }, 'Playlist settings'))),
      items.length === 0
        ? el('div', { class: 'empty' }, 'This playlist is empty. Its screens show “Waiting for content” until you add something and save.')
        : el('div', { class: 'list' }, items.map((it, i) => {
          const row = el('div', {
            class: 'list-row pl-row', draggable: 'true',
            ondragstart: (e) => { dragFrom = i; row.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; },
            ondragend: () => { dragFrom = null; draw(); },
            ondragover: (e) => { e.preventDefault(); row.classList.add('drop-before'); },
            ondragleave: () => row.classList.remove('drop-before'),
            // Dropping on a row puts the dragged row in that row's place.
            ondrop: (e) => { e.preventDefault(); if (dragFrom !== null) move(dragFrom, i); },
          },
          el('span', { class: 'grip', title: 'Drag to reorder', 'aria-hidden': 'true' }, '⋮⋮'),
          thumb(it.type, it.orientation, i + 1),
          el('div', { class: 'grow' },
            el('div', { class: 'name' }, it.filename),
            it.starts_at != null || it.expires_at != null ? el('div', { class: 'row', style: 'gap:6px' }, scheduleChips(it)) : null,
            mismatch(it) ? el('div', { class: 'warn' }, `${SHAPES[it.orientation]} file · plays with black bars here`) : null,
            it.type === 'video'
              ? el('div', { class: 'meta' }, 'Video · plays to the end')
              : el('label', { class: 'meta row' }, 'Show for',
                el('input', {
                  class: 'secs', type: 'number', min: 1, max: 120, value: it.image_seconds,
                  onchange: (e) => { it.image_seconds = Math.max(1, Math.min(120, Number(e.target.value) || 10)); draw(); },
                }), 'seconds'),
            el('label', { class: 'meta row' },
              el('input', {
                type: 'checkbox',
                checked: it.schedule_enabled,
                onchange: (e) => {
                  it.schedule_enabled = e.target.checked;
                  if (!it.schedule_enabled) { it.start_at = null; it.end_at = null; }
                  draw();
                },
              }),
              ' Schedule play dates'),
            it.schedule_enabled
              ? el('div', { class: 'meta row' },
                'From ',
                el('input', {
                  class: 'date-input', type: 'date', value: dateValue(it.start_at),
                  onchange: (e) => { it.start_at = startTimestamp(e.target.value); draw(); },
                }),
                ' through ',
                el('input', {
                  class: 'date-input', type: 'date', value: dateValue(it.end_at == null ? null : it.end_at - 1),
                  onchange: (e) => { it.end_at = endTimestamp(e.target.value); draw(); },
                }),
                ' · Dates use this device’s local timezone; the end date is included.')
              : null),
          el('button', { class: 'btn icon', 'aria-label': `Move ${it.filename} up`, disabled: i === 0, onclick: () => move(i, i - 1) }, icon('up')),
          el('button', { class: 'btn icon', 'aria-label': `Move ${it.filename} down`, disabled: i === items.length - 1, onclick: () => move(i, i + 1) }, icon('down')),
          el('button', { class: 'btn icon', 'aria-label': `Remove ${it.filename} from the playlist`, onclick: () => { items.splice(i, 1); draw(); } }, icon('trash')));
          return row;
        })),
      items.length > 1 ? el('p', { class: 'meta' }, 'Drag rows to reorder them, or use the arrow buttons.') : null,
      items.some((i) => i.schedule_enabled && (i.start_at == null || i.end_at == null))
        ? el('p', { class: 'warn' }, 'Choose both a start date and an end date for each scheduled file.')
        : items.some((i) => i.start_at != null && i.end_at != null && i.start_at >= i.end_at)
          ? el('p', { class: 'warn' }, 'A scheduled file’s end date must be on or after its start date.')
          : null,
      sameAsSaved() ? null : el('div', { class: 'save-bar' },
        el('span', { class: 'warn' }, '● Unsaved changes'),
        el('div', { class: 'row' },
          el('button', { class: 'btn text', onclick: () => { items = detail.items.map((x) => ({ ...x, schedule_enabled: x.start_at != null || x.end_at != null })); draw(); } }, 'Undo'),
          el('button', { class: 'btn primary', disabled: !validSchedules(), onclick: save }, 'Save playlist'))),
    );
  }

  async function save() {
    const saved = await attempt(() => api('PUT', `api/playlists/${id}/items`, {
      items: items.map((i) => ({ media_id: i.media_id, image_seconds: i.image_seconds, start_at: i.start_at, end_at: i.end_at })),
    }));
    if (!saved) return;
    detail = saved;
    items = detail.items.map((x) => ({ ...x, schedule_enabled: x.start_at != null || x.end_at != null }));
    draw();
    const n = detail.devices.length;
    toast(n ? `Saved. ${n} screen${n === 1 ? '' : 's'} update within a minute.` : 'Saved. No screens use this playlist yet.');
  }

  function addFromLibrary() {
    const inList = new Set(items.map((i) => i.media_id));
    const addable = library.items.filter((m) => !inList.has(m.id))
      .sort((a, b) => (a.orientation === detail.orientation ? 0 : 1) - (b.orientation === detail.orientation ? 0 : 1));
    openDialog((dialog) => el('div', { class: 'dialog-body' },
      el('h2', {}, `Add to ${detail.name}`),
      el('p', { class: 'sub' }, `${SHAPES[detail.orientation]} files are listed first.`),
      addable.length === 0 ? el('p', { class: 'meta' }, 'Everything in the library is already in this playlist.') : null,
      el('div', { class: 'list', style: 'max-height:50vh;overflow:auto' }, addable.map((m) => el('div', { class: 'list-row' },
        thumb(m.type, m.orientation),
        el('div', { class: 'grow' }, el('div', { class: 'name' }, m.filename), el('div', { class: 'meta row', style: 'gap:8px' }, mediaMeta(m), scheduleChips(m)),
          m.orientation && m.orientation !== detail.orientation ? el('div', { class: 'warn' }, `${SHAPES[m.orientation]} file · plays with black bars here`) : null),
        el('button', {
          class: 'btn tonal small',
          onclick: (e) => {
            items.push({ media_id: m.id, filename: m.filename, type: m.type, orientation: m.orientation, starts_at: m.starts_at, expires_at: m.expires_at, image_seconds: 10, start_at: null, end_at: null, schedule_enabled: false });
            e.target.closest('.list-row').remove();
            draw();
          },
        }, 'Add')))),
      el('div', { class: 'dialog-actions' }, el('button', { class: 'btn primary', onclick: () => dialog.close() }, 'Done'))));
  }

  async function load() {
    [detail, library] = await Promise.all([api('GET', `api/playlists/${id}`), api('GET', 'api/media')]);
    items = detail.items.map((x) => ({ ...x, schedule_enabled: x.start_at != null || x.end_at != null }));
    draw();
  }
  await attempt(load);
}

// ---------- Users ----------

/** A password field with a "Show" switch, so a new password can be checked before saving. */
function passwordField(id, label, autocomplete = 'new-password') {
  const input = el('input', { type: 'password', id, autocomplete, minlength: 8, required: true });
  const show = el('button', {
    type: 'button', class: 'btn text small', 'aria-pressed': 'false',
    onclick: () => {
      const hidden = input.type === 'password';
      input.type = hidden ? 'text' : 'password';
      show.textContent = hidden ? 'Hide' : 'Show';
      show.setAttribute('aria-pressed', String(hidden));
    },
  }, 'Show');
  return { input, field: el('label', { class: 'field', for: id }, el('span', { class: 'row', style: 'justify-content:space-between' }, label, show), input) };
}

/** Give someone a new password (Spongebob), signing them out everywhere. */
function resetPasswordDialog(user, onDone) {
  openDialog((dialog) => {
    const pw = passwordField('reset-password', 'New password');
    const problem = el('div', { class: 'error', role: 'alert' });
    return el('form', {
      method: 'dialog',
      onsubmit: async (e) => {
        e.preventDefault();
        try {
          await api('PATCH', `api/users/${user.id}`, { password: pw.input.value });
          dialog.close();
          toast(`${user.username} has a new password and was signed out everywhere`);
          onDone?.();
        } catch (err) { problem.textContent = err.message; }
      },
    },
    el('h2', {}, `New password for ${user.username}`),
    el('p', { class: 'meta', style: 'margin:0' }, 'At least 8 characters. Tell them the new password yourself; Portal4U doesn’t send it anywhere.'),
    pw.field, problem,
    el('div', { class: 'dialog-actions' },
      el('button', { type: 'button', class: 'btn text', onclick: () => dialog.close() }, 'Cancel'),
      el('button', { class: 'btn primary' }, 'Set password')));
  });
}

/** Link (or unlink) the Google account that may sign in as this user on the public dashboard. */
function googleAccountDialog(user, onDone) {
  openDialog((dialog) => {
    const email = el('input', { type: 'email', id: 'google-email', value: user.google_email || '', placeholder: 'e.g. patrick@gmail.com', autocomplete: 'off', spellcheck: false });
    const problem = el('div', { class: 'error', role: 'alert' });
    const save = async (value) => {
      try {
        await api('PATCH', `api/users/${user.id}`, { google_email: value });
        dialog.close();
        toast(value ? `${user.username} can sign in with Google as ${value.toLowerCase()}` : `${user.username}’s Google account is unlinked`);
        onDone?.();
      } catch (err) { problem.textContent = err.message; }
    };
    return el('form', { method: 'dialog', onsubmit: (e) => { e.preventDefault(); save(email.value.trim() || null); } },
      el('h2', {}, `Google account for ${user.username}`),
      el('p', { class: 'meta', style: 'margin:0' }, user.has_password
        ? 'On the public dashboard address, people sign in with Google only. Signing in with this Google account gives this user’s role. Their username and password keep working at home and in the phone app.'
        : 'Signing in with this Google account gives this user’s role. They have no password, so Google is their only way in: unlinking needs a password first.'),
      el('label', { class: 'field', for: 'google-email' }, 'Google account (email)', email),
      problem,
      el('div', { class: 'dialog-actions' },
        user.google_email ? el('button', { type: 'button', class: 'btn text danger', onclick: () => save(null) }, 'Unlink') : null,
        user.google_email && !user.has_password ? el('button', { type: 'button', class: 'btn text', onclick: () => { dialog.close(); resetPasswordDialog(user, onDone); } }, 'Set a password…') : null,
        el('button', { type: 'button', class: 'btn text', onclick: () => dialog.close() }, 'Cancel'),
        el('button', { class: 'btn primary' }, 'Save')));
  });
}

/** Change your own password. */
function changeMyPasswordDialog() {
  openDialog((dialog) => {
    const current = el('input', { type: 'password', id: 'my-current-password', autocomplete: 'current-password', required: true });
    const pw = passwordField('my-new-password', 'New password');
    const problem = el('div', { class: 'error', role: 'alert' });
    return el('form', {
      method: 'dialog',
      onsubmit: async (e) => {
        e.preventDefault();
        try {
          await api('POST', 'api/auth/password', { current_password: current.value, new_password: pw.input.value });
          dialog.close();
          toast('Password changed. Your other devices were signed out.');
        } catch (err) { problem.textContent = err.message; }
      },
    },
    el('h2', {}, 'Change your password'),
    el('label', { class: 'field', for: 'my-current-password' }, 'Current password', current),
    pw.field, problem,
    el('div', { class: 'dialog-actions' },
      el('button', { type: 'button', class: 'btn text', onclick: () => dialog.close() }, 'Cancel'),
      el('button', { class: 'btn primary' }, 'Change password')));
  });
}

async function pageUsers(page) {
  // Google account first once Google sign-in is set up; until then, username and password.
  const googleReady = Boolean(config && config.web_google_client_id);
  let method = googleReady ? 'google' : 'password';
  async function draw() {
    const users = await api('GET', 'api/users');
    const role = el('select', { id: 'new-user-role' }, Object.entries(ROLES).map(([key, r]) => el('option', { value: key, selected: key === 'content_uploader' }, r.label)));
    const problem = el('div', { class: 'error', role: 'alert' });

    // Google account
    const email = el('input', { type: 'email', id: 'new-user-google', placeholder: 'e.g. sandy.cheeks@gmail.com', autocomplete: 'off', spellcheck: false });
    const googleHint = el('span', { class: 'meta' });
    const hint = () => {
      const value = email.value.trim().toLowerCase();
      googleHint.textContent = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
        ? `They’ll sign in with “Sign in with Google” on the dashboard. Portal4U makes their username from the address (usually the address itself). No password needed; you can give them one later for the phone app.`
        : 'No password needed: they sign in with “Sign in with Google” on the dashboard. Portal4U makes their username from the address. You can give them a password later for the phone app.';
    };
    email.addEventListener('input', hint);
    hint();

    // Username and password
    const username = el('input', { type: 'text', id: 'new-username', placeholder: 'e.g. patrick', autocomplete: 'off', autocapitalize: 'none', spellcheck: false });
    const pw = passwordField('new-user-password', 'Password');

    const tab = (key, label, iconName) => el('button', {
      type: 'button', class: `btn small ${method === key ? 'primary' : ''}`, 'aria-pressed': String(method === key),
      onclick: () => { method = key; draw(); },
    }, icon(iconName, 16), label);

    fill(page,
      el('div', { class: 'page-head' }, el('div', {}, el('h1', {}, 'Users'),
        el('p', { class: 'sub' }, 'Who may use this web page and the Portal4U Admin phone app. Add someone by their Google account, or give them a username and password.'))),
      method === 'google' && !googleReady ? el('div', { class: 'card note-card', role: 'status' },
        'Google sign-in isn’t set up yet, so people added by Google account can’t sign in until it is. ',
        el('a', { href: '#/settings' }, 'Set it up in Settings → Public dashboard'), '.') : null,
      el('form', {
        class: 'card', style: 'display:flex;flex-direction:column;gap:12px',
        onsubmit: async (e) => {
          e.preventDefault();
          problem.textContent = '';
          try {
            if (method === 'google') {
              const made = await api('POST', 'api/users', { google_email: email.value.trim(), role: role.value });
              toast(`${made.google_email} can sign in with Google now, as ${ROLES[made.role].label}. Send them the dashboard address.`);
            } else {
              const made = await api('POST', 'api/users', { username: username.value.trim(), role: role.value, password: pw.input.value });
              toast(`${made.username} can sign in now. Tell them their username and password.`);
            }
            draw();
          } catch (err) { problem.textContent = err.message; }
        },
      },
      el('h2', {}, 'Add someone'),
      el('div', { role: 'group', 'aria-label': 'How will they sign in?', class: 'row', style: 'gap:6px;flex-wrap:wrap' },
        el('span', { class: 'meta', style: 'margin-right:6px' }, 'How will they sign in?'),
        tab('google', 'Google account', 'mail'),
        tab('password', 'Username and password', 'lock')),
      method === 'google'
        ? [
          el('div', { class: 'user-form' },
            el('label', { class: 'field', for: 'new-user-google' }, 'Their Google account (email)', email),
            el('label', { class: 'field', for: 'new-user-role' }, 'Role', role)),
          googleHint,
        ]
        : [
          el('div', { class: 'user-form' },
            el('label', { class: 'field', for: 'new-username' }, 'Username', username),
            pw.field,
            el('label', { class: 'field', for: 'new-user-role' }, 'Role', role)),
          el('span', { class: 'meta' }, 'The password needs at least 8 characters. Portal4U keeps it scrambled and can’t show it again, so note it down for them. Add a Google account later for the public dashboard.'),
        ],
      problem,
      el('div', {}, el('button', { class: 'btn primary' }, 'Add user'))),
      el('div', { class: 'section-label' }, `${users.length} ${users.length === 1 ? 'person' : 'people'}`),
      users.length === 0
        ? el('div', { class: 'empty' }, 'Nobody yet. Add the first person above.')
        : el('div', { class: 'list' }, users.map((u) => {
          const isMe = !me.via_home_assistant && u.username === me.username;
          return el('div', { class: 'list-row', style: 'flex-wrap:wrap' },
            el('div', { class: 'grow' }, el('div', { class: 'name' }, u.username),
              el('div', { class: 'row', style: 'gap:6px;margin-top:4px;flex-wrap:wrap' },
                isMe ? el('span', { class: 'meta' }, `You · ${ROLES[u.role].label}`) : null,
                u.google_email ? el('span', { class: 'chip primary' }, icon('mail', 12), `Google · ${u.google_email}`) : null,
                u.has_password ? el('span', { class: 'chip primary' }, icon('lock', 12), 'Password') : null,
                !u.google_email && !u.has_password ? el('span', { class: 'warn' }, 'No way to sign in yet: set a password or link Google') : null)),
            isMe ? null : el('select', {
              'aria-label': `Role for ${u.username}`,
              onchange: (e) => attempt(async () => { await api('PATCH', `api/users/${u.id}`, { role: e.target.value }); toast(`${u.username} is now ${ROLES[e.target.value].label}`); }),
            }, Object.entries(ROLES).map(([key, r]) => el('option', { value: key, selected: key === u.role }, r.label))),
            el('button', { class: 'btn text small', onclick: () => (isMe ? changeMyPasswordDialog() : resetPasswordDialog(u, draw)) },
              isMe ? 'Change password' : (u.has_password ? 'New password' : 'Set password')),
            el('button', { class: 'btn text small', onclick: () => googleAccountDialog(u, draw) }, u.google_email ? 'Google…' : 'Link Google'),
            isMe ? null : el('button', {
              class: 'btn icon', 'aria-label': `Remove ${u.username}`,
              onclick: () => confirmDialog(`Remove ${u.username}?`, 'They are signed out and can no longer sign in.', 'Remove',
                () => attempt(async () => { await api('DELETE', `api/users/${u.id}`); toast(`${u.username} can no longer sign in`); draw(); })),
            }, icon('trash')));
        })),
      el('div', { class: 'card', style: 'margin-top:20px' },
        el('h2', {}, 'What each role can do'),
        Object.values(ROLES).map((r) => el('div', {}, el('strong', {}, r.label), ` · ${r.desc}`))),
    );
  }
  await attempt(draw);
}

// ---------- Settings → Sound (0.11.0) ----------

/** One switch for every screen: videos play with or without sound. Playback copies follow it. */
function soundCard(s, redraw) {
  const sound = s.sound || { on: false, copies: { done: 0, total: 0 } };
  const copies = sound.copies || { done: 0, total: 0 };
  const remaking = s.transcode && s.transcode.active && copies.total > 0 && copies.done < copies.total;
  return el('div', { class: 'card', style: 'display:flex;flex-direction:column;gap:12px;margin-top:16px' },
    el('h2', { class: 'row', style: 'gap:8px' }, icon(sound.on ? 'volume' : 'volume-off', 20), 'Sound'),
    el('p', { class: 'meta', style: 'margin:0' }, 'For every screen. With sound off, screens play videos silently whatever their TV’s volume is, and the playback copies are made without sound, so they’re a little smaller. Your files in Google Drive keep their sound.'),
    el('label', { class: 'row', style: 'font-weight:600;min-height:44px' },
      el('input', {
        type: 'checkbox', checked: sound.on, style: 'width:20px;height:20px;accent-color:var(--primary)',
        onchange: (e) => attempt(async () => {
          await api('PATCH', 'api/settings', { play_sound: e.target.checked });
          toast(e.target.checked ? 'Sound on for all screens' : 'Sound off for all screens');
          redraw();
        }),
      }),
      'Play videos with sound'),
    el('div', { class: 'row meta', role: 'status' },
      el('span', { class: 'dot', style: `width:10px;height:10px;border-radius:5px;background:${sound.on ? 'var(--accent)' : 'var(--success)'}` }),
      sound.on ? 'Screens play videos with sound, at their TV’s volume. Screens change within a minute.'
        : 'Every screen plays videos silently. Screens change within a minute.'),
    remaking ? el('div', { class: 'meta' }, sound.on
      ? `Remaking playback copies with sound: ${copies.done} of ${copies.total} done. Until a video’s new copy is ready, screens keep playing its silent one.`
      : `Taking the sound out of playback copies: ${copies.done} of ${copies.total} done. Screens are already silent meanwhile.`) : null);
}

// ---------- Settings → Public dashboard (0.8.0) ----------

const PUBLIC_STATES = {
  off: { chip: 'offline', label: 'Off', text: 'Switch on “Public dashboard” in the Portal4U add-on’s Configuration tab (in Home Assistant), with a Tailscale auth key, then restart the add-on.' },
  unavailable: { chip: 'offline', label: 'Not available', text: 'Available when Portal4U runs as the Home Assistant add-on.' },
  starting: { chip: 'attention', label: 'Starting', text: 'Tailscale is starting inside the add-on. This takes up to a minute.' },
  needs_key: { chip: 'attention', label: 'Needs a key', text: null },
  login_failed: { chip: 'offline', label: 'Key refused', text: null },
  https_not_enabled: { chip: 'attention', label: 'Needs HTTPS', text: null },
  funnel_not_allowed: { chip: 'attention', label: 'Needs Funnel', text: null },
  error: { chip: 'offline', label: 'Problem', text: null },
  on: { chip: 'online', label: 'On', text: null },
};

function publicDashboardCard(s, redraw) {
  const p = s.public_dashboard || { state: 'unavailable' };
  const st = PUBLIC_STATES[p.state] || PUBLIC_STATES.error;
  const clientId = el('input', { type: 'text', id: 'google-client-id', value: p.google_web_client_id || '', placeholder: '1234567890-abc123.apps.googleusercontent.com', style: 'font-family:monospace', spellcheck: false });
  return el('div', { class: 'card', style: 'display:flex;flex-direction:column;gap:12px;margin-top:16px' },
    el('div', { class: 'row', style: 'justify-content:space-between;align-items:flex-start' },
      el('h2', { style: 'margin:0' }, 'Public dashboard'),
      el('span', { class: `chip ${st.chip}` }, st.label)),
    el('p', { class: 'meta', style: 'margin:0' }, 'This web page on the internet at its own https address, for people away from home and Tailscale. There, people sign in with a Google account you link to their user; passwords work only at home.'),
    p.state === 'on' && p.url
      ? el('p', { style: 'margin:0' }, 'Address: ', el('a', { href: p.url, target: '_blank', rel: 'noopener' }, p.url))
      : el('p', { class: 'note', style: 'margin:0' }, p.message || st.text || ''),
    p.link ? el('a', { class: 'btn', href: p.link, target: '_blank', rel: 'noopener', style: 'align-self:flex-start' }, 'Open Tailscale to allow it') : null,
    el('label', { class: 'field', for: 'google-client-id' }, 'Google web client ID', clientId),
    el('div', { class: 'row', style: 'gap:8px;flex-wrap:wrap' },
      el('button', {
        class: 'btn primary',
        onclick: () => attempt(async () => {
          await api('PATCH', 'api/settings', { google_web_client_id: clientId.value.trim() || null });
          toast(clientId.value.trim() ? 'Google sign-in is set up' : 'Google sign-in is off');
          redraw();
        }),
      }, 'Save'),
      el('a', { class: 'btn text', href: '#/users' }, `Linked Google accounts: ${p.linked_users || 0}`)),
    el('p', { class: 'meta', style: 'margin:0' }, 'Step by step (Google client, Tailscale key and Funnel): see “Public dashboard” in the README on GitHub.'));
}

// ---------- Settings → Home Assistant Relays ----------

const RELAY_STATUS = {
  pending: { label: 'Waiting to pair', chip: 'attention' },
  active: { label: 'Paired', chip: 'online' },
  disabled: { label: 'Disabled', chip: 'offline' },
};

/** "in 9 min", for a pairing code's expiry. */
function minutesLeft(at) {
  const m = Math.max(0, Math.ceil((at - Date.now()) / 60000));
  return m <= 1 ? 'in under a minute' : `in ${m} min`;
}

async function pageRelays(page) {
  async function draw() {
    const [data, devices] = await Promise.all([api('GET', 'api/relays'), api('GET', 'api/devices')]);
    const unpaired = data.relays.filter((r) => r.status !== 'disabled' && !r.paired.proxy);
    fill(page,
      el('div', { class: 'page-head' },
        el('div', {},
          el('a', { href: '#/settings', class: 'meta' }, '← Settings'),
          el('h1', {}, 'Home Assistant Relays'),
          el('p', { class: 'sub' }, 'A relay is the Home Assistant at one of your other sites. Its TVs reach this main server through it. Each relay controls only the screens assigned to it.')),
        el('button', { class: 'btn primary', onclick: () => addRelayDialog(draw) }, '+ Add relay')),

      el('div', { class: 'card', style: 'display:flex;flex-direction:column;gap:10px' },
        el('label', { class: 'row', style: 'font-weight:600;gap:10px' },
          el('input', {
            type: 'checkbox', checked: data.require_credentials, style: 'width:20px;height:20px;accent-color:var(--primary)',
            onchange: (e) => attempt(async () => {
              await api('PATCH', 'api/settings', { relays_require_credentials: e.target.checked });
              toast(e.target.checked ? 'Only paired relays are accepted now' : 'Unpaired relays are accepted again');
              draw();
            }),
          }),
          'Only accept relays that have paired'),
        el('p', { class: 'meta', style: 'margin:0' }, 'A paired relay proves who it is with its own credential. Relays set up before version 0.7.0 only give their site’s name, which anything on your network could copy. Switch this on once every relay is paired.'),
        unpaired.length && !data.require_credentials
          ? el('p', { class: 'note', style: 'margin:0' }, `Not paired yet: ${unpaired.map((r) => r.name).join(', ')}. Their screens would stop updating if you switched this on now.`)
          : null),

      data.relays.length === 0
        ? el('div', { class: 'empty' }, 'No relays yet. Add one for each Home Assistant at another site.')
        : el('div', { class: 'grid', style: 'margin-top:16px' }, data.relays.map((r) => relayCard(r, data.relays, devices, draw))),
    );
  }
  await attempt(draw);
  pageTimer = setInterval(() => { if (!document.querySelector('dialog[open]')) attempt(draw); }, 15000);
}

function relayCard(r, relays, devices, redraw) {
  const st = RELAY_STATUS[r.status] || RELAY_STATUS.pending;
  const piece = (paired, label) => el('div', { class: 'row', style: 'gap:6px' },
    el('span', { 'aria-hidden': 'true' }, paired ? '✓' : '○'), el('span', {}, `${label}: `), el('strong', {}, paired ? 'paired' : 'not paired'));
  return el('div', { class: 'card', style: 'display:flex;flex-direction:column;gap:10px' },
    el('div', { class: 'row', style: 'justify-content:space-between;align-items:flex-start' },
      el('div', {},
        el('strong', { style: 'font-size:18px' }, r.name),
        r.site === r.name ? null : el('div', { class: 'meta' }, `Site: ${r.site}`),
        r.description ? el('div', { class: 'meta' }, r.description) : null),
      el('span', { class: `chip ${st.chip}` }, st.label)),
    el('div', { style: 'display:flex;flex-direction:column;gap:4px' },
      piece(r.paired.control, 'Home Assistant integration'),
      piece(r.paired.proxy, 'Portal4U add-on')),
    el('div', { class: 'meta' }, r.connected ? `Home Assistant connected now${r.last_version ? ` · version ${r.last_version}` : ''}`
      : r.last_seen_at ? `Last heard from ${timeAgo(r.last_seen_at)}${r.last_version ? ` · version ${r.last_version}` : ''}` : 'Never connected'),
    r.pairing ? el('div', { class: 'note', style: 'margin:0' },
      `A pairing code is waiting (it ends ${minutesLeft(r.pairing.expires_at)}). Used by: ${[r.pairing.control_done ? 'integration' : null, r.pairing.proxy_done ? 'add-on' : null].filter(Boolean).join(' and ') || 'nothing yet'}.`) : null,
    el('div', {},
      el('div', { class: 'section-label', style: 'margin:4px 0 6px' }, `Screens it controls · ${r.players.length}`),
      r.players.length
        ? el('div', { class: 'meta' }, r.players.map((p) => p.name || 'Unnamed').join(', '))
        : el('div', { class: 'meta' }, 'None yet. TVs that come in through this relay are added to it by themselves.')),
    el('div', { class: 'row', style: 'gap:6px' },
      r.status === 'disabled' ? null : el('button', { class: 'btn small primary', onclick: () => attempt(async () => {
        const made = await api('POST', `api/relays/${r.id}/pairing-code`);
        pairingCodeDialog(made.relay, made.pairing_code, made.expires_at, redraw);
      }) }, r.status === 'pending' ? 'Pairing code' : 'New pairing code'),
      el('button', { class: 'btn small', onclick: () => moveScreensToRelayDialog(r, relays, devices, redraw) }, 'Screens…'),
      el('button', { class: 'btn small', onclick: () => relayHistoryDialog(r) }, 'History'),
      el('button', { class: 'btn small', onclick: () => editRelayDialog(r, redraw) }, 'Edit'),
      r.status === 'disabled'
        ? el('button', { class: 'btn small', onclick: () => attempt(async () => { await api('PATCH', `api/relays/${r.id}`, { status: 'active' }); toast(`${r.name} enabled`); redraw(); }) }, 'Enable')
        : el('button', {
          class: 'btn small danger',
          onclick: () => confirmDialog(`Disable ${r.name}?`, 'Its Home Assistant and its add-on are refused straight away. Its TVs keep playing what they have, but get no updates until it’s enabled again.', 'Disable',
            () => attempt(async () => { await api('PATCH', `api/relays/${r.id}`, { status: 'disabled' }); toast(`${r.name} disabled`); redraw(); })),
        }, 'Disable'),
      r.connected ? el('button', {
        class: 'btn small',
        title: 'Give its Home Assistant integration a new credential over its live connection. The old one stops working once the new one is used.',
        onclick: () => confirmDialog(`New credential for ${r.name}?`, 'Its Home Assistant integration is handed a new credential over its live connection, and the old one stops working once the new one is in use. Nothing else changes.', 'Send new credential',
          () => attempt(async () => { await api('POST', `api/relays/${r.id}/rotate`, { kind: 'control' }); toast(`New credential sent to ${r.name}`); redraw(); })),
      }, 'New credential') : null,
      r.credentials.length ? el('button', { class: 'btn small danger', onclick: () => revokeDialog(r, redraw) }, 'Revoke…') : null,
      r.players.length ? null : el('button', { class: 'btn small danger', onclick: () => deleteRelayDialog(r, redraw) }, 'Delete')),
  );
}

function addRelayDialog(onDone) {
  openDialog((dialog) => {
    const name = el('input', { type: 'text', id: 'relay-name', placeholder: 'e.g. Qoltured', maxLength: 60, required: true });
    const site = el('input', { type: 'text', id: 'relay-site', placeholder: 'Same as the name', maxLength: 80 });
    const description = el('input', { type: 'text', id: 'relay-description', placeholder: 'e.g. Cafe, level 2', maxLength: 200 });
    const problem = el('div', { class: 'error', role: 'alert' });
    return el('form', {
      method: 'dialog',
      onsubmit: async (e) => {
        e.preventDefault();
        try {
          const made = await api('POST', 'api/relays', { name: name.value.trim(), site: site.value.trim() || undefined, description: description.value.trim() });
          dialog.close();
          pairingCodeDialog(made.relay, made.pairing_code, made.expires_at, onDone);
          onDone();
        } catch (err) { problem.textContent = err.message; }
      },
    },
    el('h2', {}, 'Add a relay'),
    el('label', { class: 'field', for: 'relay-name' }, 'Name', name),
    el('label', { class: 'field', for: 'relay-site' }, 'Site name (optional)', site),
    el('p', { class: 'meta', style: 'margin:0' }, 'If this relay was already running before, use the Site name from its add-on’s Configuration tab, so its screens stay with it.'),
    el('label', { class: 'field', for: 'relay-description' }, 'Description (optional)', description),
    problem,
    el('div', { class: 'dialog-actions' },
      el('button', { type: 'button', class: 'btn text', onclick: () => dialog.close() }, 'Cancel'),
      el('button', { class: 'btn primary' }, 'Add and get pairing code')));
  });
}

/** Shows a pairing code once. It can't be shown again; a new one can be made. */
function pairingCodeDialog(relay, code, expiresAt, onDone) {
  openDialog((dialog) => {
    const left = el('span', {}, minutesLeft(expiresAt));
    const timer = setInterval(() => { left.textContent = minutesLeft(expiresAt); if (Date.now() > expiresAt) left.textContent = 'now. Make a new one'; }, 15000);
    dialog.addEventListener('close', () => { clearInterval(timer); onDone?.(); });
    return el('div', { class: 'dialog-body' },
      el('h2', {}, `Pair ${relay.name}`),
      el('p', { class: 'sub' }, 'Type this code on the relay’s Home Assistant, in both places below. It works once in each, and stops working ', left, '.'),
      el('div', { class: 'code', 'aria-label': `Pairing code ${code.split('').join(' ')}` }, code),
      el('button', { class: 'btn small', onclick: () => navigator.clipboard?.writeText(code).then(() => toast('Code copied')) }, 'Copy code'),
      el('ol', { style: 'margin:4px 0 0;padding-left:20px;display:flex;flex-direction:column;gap:6px' },
        el('li', {}, el('strong', {}, 'Portal4U Player integration: '), 'install it from HACS (custom repository hybrid87sg/kiosk-player-ha), then Settings → Devices & services → Add integration → Portal4U Player. Enter this main server’s address and the code.'),
        el('li', {}, el('strong', {}, 'Portal4U add-on (relay mode): '), 'its Configuration tab → Pairing code. Save and restart the add-on.')),
      el('p', { class: 'meta', style: 'margin:0' }, 'The code isn’t shown again; you can always make a new one.'),
      el('div', { class: 'dialog-actions' }, el('button', { class: 'btn primary', onclick: () => dialog.close() }, 'Done')));
  });
}

function editRelayDialog(r, onDone) {
  openDialog((dialog) => {
    const name = el('input', { type: 'text', id: 'relay-edit-name', value: r.name, maxLength: 60, required: true });
    const description = el('input', { type: 'text', id: 'relay-edit-description', value: r.description || '', maxLength: 200 });
    const problem = el('div', { class: 'error', role: 'alert' });
    return el('form', {
      method: 'dialog',
      onsubmit: async (e) => {
        e.preventDefault();
        try {
          await api('PATCH', `api/relays/${r.id}`, { name: name.value.trim(), description: description.value.trim() });
          dialog.close();
          toast('Relay updated');
          onDone();
        } catch (err) { problem.textContent = err.message; }
      },
    },
    el('h2', {}, `Edit ${r.name}`),
    el('label', { class: 'field', for: 'relay-edit-name' }, 'Name', name),
    el('label', { class: 'field', for: 'relay-edit-description' }, 'Description', description),
    el('p', { class: 'meta', style: 'margin:0' }, `Site name: ${r.site}. It can’t be changed, because its screens are recorded under it.`),
    problem,
    el('div', { class: 'dialog-actions' },
      el('button', { type: 'button', class: 'btn text', onclick: () => dialog.close() }, 'Cancel'),
      el('button', { class: 'btn primary' }, 'Save')));
  });
}

function revokeDialog(r, onDone) {
  const labels = { control: 'Home Assistant integration', proxy: 'Portal4U add-on' };
  openDialog((dialog) => el('div', { class: 'dialog-body' },
    el('h2', {}, `Revoke a credential of ${r.name}`),
    el('p', { class: 'sub' }, 'A revoked credential stops working straight away. That piece of the relay then needs a new pairing code.'),
    el('div', { class: 'list' }, r.credentials.map((c) => el('div', { class: 'list-row' },
      el('div', { class: 'grow' }, el('div', { class: 'name' }, labels[c.kind] || c.kind),
        el('div', { class: 'meta' }, `${c.id} · made ${timeAgo(c.created_at)}${c.last_used_at ? ` · last used ${timeAgo(c.last_used_at)}` : ''}`)),
      el('button', {
        class: 'btn small danger',
        onclick: () => attempt(async () => {
          await api('POST', `api/relays/${r.id}/credentials/${c.id}/revoke`);
          dialog.close();
          toast(`${labels[c.kind]} of ${r.name} revoked`);
          onDone();
        }),
      }, 'Revoke')))),
    el('div', { class: 'dialog-actions' }, el('button', { class: 'btn text', onclick: () => dialog.close() }, 'Close'))));
}

function deleteRelayDialog(r, onDone) {
  openDialog((dialog) => {
    const typed = el('input', { type: 'text', id: 'relay-delete-name', autocomplete: 'off' });
    const go = el('button', { class: 'btn danger solid', disabled: true }, 'Delete relay');
    typed.addEventListener('input', () => { go.disabled = typed.value !== r.name; });
    const problem = el('div', { class: 'error', role: 'alert' });
    return el('form', {
      method: 'dialog',
      onsubmit: async (e) => {
        e.preventDefault();
        try {
          await api('DELETE', `api/relays/${r.id}`, { confirm_name: typed.value });
          dialog.close();
          toast(`${r.name} deleted`);
          onDone();
        } catch (err) { problem.textContent = err.message; }
      },
    },
    el('h2', {}, `Delete ${r.name}?`),
    el('p', { class: 'sub' }, 'Its credentials stop working and its history is kept. Type its name to delete it.'),
    el('label', { class: 'field', for: 'relay-delete-name' }, `Type ${r.name}`, typed),
    problem,
    el('div', { class: 'dialog-actions' }, el('button', { type: 'button', class: 'btn text', onclick: () => dialog.close() }, 'Cancel'), go));
  });
}

/** Choose which relay controls each screen. */
function moveScreensToRelayDialog(r, relays, devices, onDone) {
  openDialog((dialog) => el('div', { class: 'dialog-body' },
    el('h2', {}, 'Which relay controls each screen'),
    el('p', { class: 'sub' }, 'A relay can only see and control its own screens. A screen with no relay is controlled from this main server only.'),
    el('div', { class: 'list', style: 'max-height:55vh;overflow:auto' }, devices.map((d) => el('div', { class: 'list-row' },
      el('div', { class: 'grow' }, el('div', { class: 'name' }, d.name || 'Unnamed'), el('div', { class: 'meta' }, d.location || 'No location yet')),
      el('select', {
        'aria-label': `Relay for ${d.name}`,
        onchange: (e) => attempt(async () => {
          await api('PUT', `api/devices/${d.id}/relay`, { relay_id: e.target.value || null });
          toast(`${d.name}: ${e.target.selectedOptions[0].textContent}`);
        }),
      },
      el('option', { value: '', selected: !d.relay }, 'Main server only'),
      relays.map((x) => el('option', { value: x.id, selected: d.relay?.id === x.id }, x.name)))))),
    el('div', { class: 'dialog-actions' }, el('button', { class: 'btn primary', onclick: () => { dialog.close(); onDone(); } }, 'Done'))));
}

const RELAY_EVENT_TEXT = {
  created: 'Relay added',
  edited: 'Name or description changed',
  pairing_code_created: 'Pairing code made',
  paired: 'Paired',
  credential_revoked: 'Credential revoked',
  credential_rotated: 'Credential renewed by the relay',
  disabled: 'Disabled',
  enabled: 'Enabled',
  player_assigned: 'Screen assigned',
  player_unassigned: 'Screen moved away',
  player_seen_elsewhere: 'Screen showed up through another relay',
};

async function relayHistoryDialog(r) {
  const events = await attempt(() => api('GET', `api/relays/${r.id}/events?limit=100`));
  if (!events) return;
  const pieces = { control: 'integration', proxy: 'add-on' };
  const describe = (e) => {
    const d = e.detail || {};
    if (e.kind === 'paired') return `${pieces[d.kind] || d.kind}${d.client && d.client.version ? `, version ${d.client.version}` : ''}`;
    if (e.kind === 'credential_revoked') return d.reason || '';
    if (e.kind === 'player_seen_elsewhere') return d.via_name ? `via ${d.via_name}` : '';
    return '';
  };
  openDialog((dialog) => el('div', { class: 'dialog-body' },
    el('h2', {}, `${r.name}: history`),
    events.length === 0 ? el('p', { class: 'meta' }, 'Nothing yet.') : el('div', { class: 'list', style: 'max-height:60vh;overflow:auto' }, events.map((e) => el('div', { class: 'list-row' },
      el('div', { class: 'grow' },
        el('div', { class: 'name' }, RELAY_EVENT_TEXT[e.kind] || e.kind, e.device_name ? `: ${e.device_name}` : ''),
        el('div', { class: 'meta' }, [describe(e), e.actor && e.actor.startsWith('user:') ? 'by an admin' : e.actor && e.actor.startsWith('relay:') ? 'by the relay' : ''].filter(Boolean).join(' · '))),
      el('span', { class: 'meta', title: new Date(e.created_at).toLocaleString() }, timeAgo(e.created_at))))),
    el('div', { class: 'dialog-actions' }, el('button', { class: 'btn primary', onclick: () => dialog.close() }, 'Close'))));
}

// ---------- Settings ----------

// Settings → Google key. The key is the service account's .json file. It can be
// uploaded as a file or pasted as text; a switch picks which. The page only ever
// learns which service account the saved key belongs to, never the key itself.
function googleKeyCard(s, redraw) {
  const k = s.google_key || { present: false, email: null, can_change: false, added_here: false };
  const result = el('span', { class: 'meta', role: 'status' });
  const save = async (text) => {
    result.textContent = 'Saving…';
    result.className = 'meta';
    try {
      const saved = await api('PUT', 'api/settings/google-key', { key: text });
      toast(`Google key saved for ${saved.google_key.email}`);
      redraw();
    } catch (e) {
      result.textContent = e.message;
      result.className = 'error';
    }
  };

  const file = el('input', { type: 'file', accept: '.json,application/json', id: 'google-key-file' });
  const uploadPane = el('div', { class: 'key-pane' },
    el('label', { class: 'field', for: 'google-key-file' }, 'Key file (.json)', file),
    el('div', { class: 'row' },
      el('button', {
        class: 'btn primary',
        onclick: async () => {
          const chosen = file.files && file.files[0];
          if (!chosen) { result.textContent = 'Choose the .json key file first.'; result.className = 'error'; return; }
          if (chosen.size > 20000) { result.textContent = 'That file is too big to be a key file.'; result.className = 'error'; return; }
          await save(await chosen.text());
        },
      }, 'Upload key')));

  const pasted = el('textarea', {
    id: 'google-key-text', rows: 6, spellcheck: false, autocomplete: 'off',
    placeholder: '{ "type": "service_account", … }', style: 'font-family:monospace;font-size:12px',
  });
  const pastePane = el('div', { class: 'key-pane', hidden: true },
    el('label', { class: 'field', for: 'google-key-text' }, 'Everything in the key file', pasted),
    el('div', { class: 'row' },
      el('button', {
        class: 'btn primary',
        onclick: async () => {
          if (!pasted.value.trim()) { result.textContent = 'Paste the whole key file first.'; result.className = 'error'; return; }
          await save(pasted.value);
        },
      }, 'Save key')));

  let mode = 'upload';
  try { mode = localStorage.getItem('kiosk-key-mode') === 'paste' ? 'paste' : 'upload'; } catch { /* keeps the default */ }
  const tabs = {
    upload: el('button', { class: 'seg', type: 'button', role: 'tab', onclick: () => pick('upload') }, 'Upload the file'),
    paste: el('button', { class: 'seg', type: 'button', role: 'tab', onclick: () => pick('paste') }, 'Paste the text'),
  };
  function pick(next) {
    mode = next;
    try { localStorage.setItem('kiosk-key-mode', next); } catch { /* just not remembered */ }
    uploadPane.hidden = next !== 'upload';
    pastePane.hidden = next !== 'paste';
    for (const [name, tab] of Object.entries(tabs)) tab.setAttribute('aria-selected', String(name === next));
    result.textContent = '';
  }
  pick(mode);

  return el('div', { class: 'card', style: 'display:flex;flex-direction:column;gap:12px' },
    el('h2', {}, 'Google key'),
    el('p', { class: 'meta', style: 'margin:0' }, 'The service account’s key file from Google Cloud Console. The server uses it to read your Drive folder. It works like a password: it stays on this server and is never shown again.'),
    k.present
      ? el('p', { style: 'margin:0' }, '✓ Key in use for ', el('strong', { style: 'word-break:break-all' }, k.email), '. Share your Drive folder with this address as Editor (Content manager on a shared drive).')
      : el('p', { class: 'warn', style: 'margin:0' }, 'No key yet. The library stays empty until you add one.'),
    k.can_change
      ? [
        el('div', { class: 'segmented', role: 'tablist', 'aria-label': 'How to add the key' }, tabs.upload, tabs.paste),
        uploadPane, pastePane, result,
        k.added_here ? el('span', { class: 'meta' }, 'Added on this page; this is used instead of a key file in the add-on’s config folder.') : null,
      ]
      : el('span', { class: 'meta' }, 'On this server the key comes from its settings and can’t be changed here.'));
}

async function pageSettings(page) {
  async function draw() {
    const s = await api('GET', 'api/settings');
    const folder = el('input', { type: 'text', value: s.drive_folder_id || '', style: 'font-family:monospace' });
    const testResult = el('span', { class: 'meta' });
    // Home Assistant's notify services (phones with the Home Assistant app, the sidebar bell…).
    const notify = s.notifications.available
      ? await api('GET', 'api/settings/notify-targets').catch((e) => ({ error: e.message, targets: [] }))
      : null;
    const notifyResult = el('span', { class: 'meta' });
    const chosen = new Set(s.notifications.targets);
    fill(page,
      el('div', { class: 'page-head' }, el('div', {}, el('h1', {}, 'Settings'), el('p', { class: 'sub' }, `Portal4U server ${s.version}`))),

      el('div', { class: 'card', style: 'display:flex;flex-direction:column;gap:12px;margin-bottom:16px' },
        el('h2', { class: 'row', style: 'gap:8px' }, icon('bell', 20), 'Notifications'),
        el('p', { class: 'meta', style: 'margin:0' }, 'Home Assistant tells the devices you tick when a screen has been offline for 5 minutes during its location’s working hours, and again when it’s back.'),
        !notify
          ? el('p', { class: 'note' }, 'Available when Portal4U runs as a Home Assistant add-on.')
          : notify.error
            ? el('p', { class: 'error' }, notify.error)
            : [
              notify.targets.length === 0
                ? el('p', { class: 'note' }, 'Home Assistant has no notify services yet. Install the Home Assistant app on your phone and sign in; it then appears here.')
                : el('div', { class: 'choices' }, notify.targets.map((t) => el('label', { class: 'choice' },
                  el('input', {
                    type: 'checkbox', checked: chosen.has(t.id),
                    onchange: (e) => attempt(async () => {
                      if (e.target.checked) chosen.add(t.id); else chosen.delete(t.id);
                      await api('PATCH', 'api/settings', { notify_targets: [...chosen] });
                      toast(chosen.size ? `Notifications go to ${chosen.size} device${chosen.size === 1 ? '' : 's'}` : 'Notifications are off');
                    }),
                  }),
                  el('span', {}, el('strong', {}, t.name), el('br'), el('span', { class: 'meta' }, `notify.${t.id}`))))),
              el('div', { class: 'row' },
                el('button', {
                  class: 'btn',
                  onclick: async () => {
                    notifyResult.textContent = 'Sending…';
                    try {
                      await api('POST', 'api/settings/test-notification');
                      notifyResult.textContent = '✓ Sent. Check your device.';
                      notifyResult.className = 'meta';
                    } catch (e) { notifyResult.textContent = e.message; notifyResult.className = 'error'; }
                  },
                }, 'Send a test notification'),
                notifyResult),
            ]),

      googleKeyCard(s, draw),

      el('div', { class: 'card', style: 'display:flex;flex-direction:column;gap:12px;margin-top:16px' },
        el('h2', {}, 'Google Drive folder'),
        el('p', { class: 'meta', style: 'margin:0' }, 'The shared drive (or folder) your videos and pictures come from. It’s the last part of its web address: drive.google.com/drive/folders/…'),
        el('label', { class: 'field' }, 'Drive folder ID', folder),
        s.drive_folder_changed_on_web ? el('span', { class: 'meta' }, 'Changed on this page; this overrides the add-on’s Configuration tab.') : null,
        el('div', { class: 'row' },
          el('button', {
            class: 'btn primary',
            onclick: () => confirmDialog('Use this Drive folder?', 'The library will show this folder’s files instead. Playlists lose files that aren’t in the new folder.', 'Use this folder',
              () => attempt(async () => { await api('PATCH', 'api/settings', { drive_folder_id: folder.value.trim() }); toast('Drive folder saved'); draw(); })),
          }, 'Save'),
          el('button', {
            class: 'btn',
            onclick: async () => {
              testResult.textContent = 'Checking…';
              try {
                const r = await api('POST', 'api/settings/test-drive');
                testResult.textContent = `✓ Connected · ${r.files} file${r.files === 1 ? '' : 's'} in the folder`;
                testResult.className = 'meta';
              } catch (e) { testResult.textContent = e.message; testResult.className = 'error'; }
            },
          }, 'Test connection'),
          testResult)),

      el('div', { class: 'card', style: 'display:flex;flex-direction:column;gap:12px;margin-top:16px' },
        el('h2', {}, 'Local copy of each file'),
        s.cache.available
          ? [
            el('label', { class: 'row', style: 'font-weight:600' },
              el('input', {
                type: 'checkbox', checked: s.cache.enabled, style: 'width:20px;height:20px;accent-color:var(--primary)',
                onchange: (e) => attempt(async () => { await api('PATCH', 'api/settings', { cache_media: e.target.checked }); toast(e.target.checked ? 'Local copies on' : 'Local copies off'); draw(); }),
              }),
              'Keep a local copy of each file on this server'),
            el('p', { class: 'meta', style: 'margin:0' }, 'Each file is downloaded from Google Drive once, then sent to every screen from here. Faster, and saves internet data.'),
            el('div', { class: 'row' }, el('span', {}, `${s.cache.files} file${s.cache.files === 1 ? '' : 's'} · ${formatBytes(s.cache.bytes)} used`),
              el('button', {
                class: 'btn small',
                onclick: () => confirmDialog('Clear local copies?', 'They are downloaded from Google Drive again as screens ask for them.', 'Clear',
                  () => attempt(async () => { await api('POST', 'api/settings/clear-cache'); toast('Local copies cleared'); draw(); })),
              }, 'Clear')),
          ]
          : el('p', { class: 'meta' }, 'Not available on this server.')),

      soundCard(s, draw),

      el('div', { class: 'card', style: 'display:flex;flex-direction:column;gap:12px;margin-top:16px' },
        el('h2', {}, 'Playback copies'),
        el('p', { class: 'meta', style: 'margin:0' }, 'Heavy 4K videos are hard for some TV boxes. The server can make a 1080p H.264 copy (and a smaller 720p one) after each video arrives. The original in Google Drive is left as it is. Copies follow the Sound setting above. Turn this off on a slow machine, such as a Raspberry Pi, if the add-on becomes unresponsive.'),
        el('label', { class: 'row', style: 'font-weight:600' },
          el('input', {
            type: 'checkbox', checked: s.transcode.enabled, style: 'width:20px;height:20px;accent-color:var(--primary)',
            onchange: (e) => attempt(async () => {
              await api('PATCH', 'api/settings', { transcode_videos: e.target.checked });
              toast(e.target.checked ? 'Playback copies on' : 'Playback copies off');
              draw();
            }),
          }),
          'Make a 1080p and a 720p copy of each video'),
        el('label', { class: 'row', style: 'font-weight:600' },
          el('input', {
            type: 'checkbox', checked: s.transcode.hevc_4k, disabled: !s.transcode.enabled, style: 'width:20px;height:20px;accent-color:var(--primary)',
            onchange: (e) => attempt(async () => {
              await api('PATCH', 'api/settings', { transcode_4k_hevc: e.target.checked });
              toast(e.target.checked ? '4K HEVC copies on' : '4K HEVC copies off');
              draw();
            }),
          }),
          'Also make a 4K HEVC copy for boxes that can play it'),
        s.transcode.ffmpeg ? null : el('p', { class: 'error', style: 'margin:0' }, 'ffmpeg is not installed on this server, so copies cannot be made.')),

      el('a', { class: 'card link-card', href: '#/relays', style: 'display:flex;gap:14px;align-items:center;margin-top:16px;text-decoration:none;color:inherit' },
        el('span', { style: 'color:var(--primary)' }, icon('relay', 26)),
        el('div', { class: 'grow' },
          el('h2', { style: 'margin:0' }, 'Home Assistant Relays'),
          el('div', { class: 'meta' }, s.relays_require_credentials
            ? 'The Home Assistants at your other sites. Only paired relays are accepted.'
            : 'The Home Assistants at your other sites: pair them, see if they’re connected, and choose which screens each one controls.')),
        el('span', { class: 'meta', 'aria-hidden': 'true' }, '›')),

      publicDashboardCard(s, draw),

      el('div', { class: 'card', style: 'display:flex;flex-direction:column;gap:8px;margin-top:16px' },
        el('h2', {}, 'Signing in'),
        el('div', {}, `${s.users} ${s.users === 1 ? 'person has' : 'people have'} a username and password. `,
          el('a', { href: '#/users' }, 'Manage users')),
        el('div', { class: 'meta' }, 'The phone app and this web address (at home or over Tailscale) both ask for them. Opened from Home Assistant’s sidebar, this page needs no sign-in. On the public dashboard address, people sign in with a linked Google account instead.'),
        el('div', {}, '✓ ', el('strong', {}, 'Home Assistant sidebar'), ' · Home Assistant admins')),

      el('div', { class: 'card', style: 'margin-top:16px' },
        el('h2', {}, 'Library'),
        el('div', {}, `${s.library.files} file${s.library.files === 1 ? '' : 's'} · ${formatBytes(s.library.bytes)} in Google Drive`)),
    );
  }
  await attempt(draw);
}

boot();
