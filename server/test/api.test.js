// End-to-end tests of the API. Each test starts a real server on a random
// port with a throwaway database and the pretend Google from fake-google.js,
// then acts like the admin app and a TV player.
// Run with: npm test

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createApp, createIngressServer } = require('../src/app');
const { createRelay } = require('../src/relay');
const { createFakeGoogle } = require('./fake-google');

const BOSS = 'boss@example.com';
const PASSWORD = 'correct-horse-9'; // every test user's password

// The id of the location "Lobby", made the first time it is asked for. Tests that just
// need "a playlist" or "a screen" put it there.
async function lobbyId(call, token) {
  const made = await call('POST', '/api/locations', { token, json: { name: 'Lobby' } });
  if (made.status === 201) return (await made.json()).id;
  const all = await (await call('GET', '/api/locations', { token })).json();
  return all.locations.find((l) => l.name === 'Lobby').id;
}

// A downloaded file's local copy is saved just after its last byte goes out,
// so a test that checks for the copy waits a moment for it.
async function untilCopied(dir, count = 1) {
  for (let i = 0; i < 200; i++) {
    if (fs.readdirSync(dir).filter((name) => !name.includes('.part-')).length >= count) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail(`No local copy appeared in ${dir}`);
}

async function startServer(t, extra = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-test-'));
  const google = createFakeGoogle();
  const app = createApp({
    dataDir, google, firstAdmin: { username: BOSS, password: PASSWORD }, maxUploadBytes: 1024 * 1024, syncIntervalMs: 0, log: () => {}, ...extra,
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    app.locals.db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  function call(method, url, { token, json, body, headers = {} } = {}) {
    if (token) headers.authorization = `Bearer ${token}`;
    if (json !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(json);
    }
    return fetch(base + url, { method, headers, body });
  }

  async function signIn(email) {
    const res = await call('POST', '/api/auth/login', { json: { username: email, password: PASSWORD } });
    assert.equal(res.status, 200, `sign-in for ${email}`);
    return (await res.json()).token;
  }

  function upload(token, name, data, contentType = 'application/octet-stream') {
    return call('POST', '/api/media', {
      token, body: data, headers: { 'content-type': contentType, 'x-filename': encodeURIComponent(name) },
    });
  }

  return { call, signIn, upload, google, app, base };
}

test('sign-in: a username and password made on the Users page', async (t) => {
  const { call, signIn } = await startServer(t);
  const login = (username, password) => call('POST', '/api/auth/login', { json: { username, password } });

  // The apps learn how to sign in, and can tell this is a Portal4U server.
  const config = await (await call('GET', '/api/config')).json();
  assert.match(config.server_id, /^[0-9a-f-]{36}$/);
  assert.deepEqual(config, {
    sign_in: 'password', public: false, web_google_client_id: null, google_web_client_id: null, web_code_sign_in: false, version: require('../package.json').version,
    kind: 'kiosk-signage', role: 'main', server_id: config.server_id, site_name: null,
  });

  // A wrong password and an unknown username get the same answer.
  const wrong = await login(BOSS, 'not-the-password');
  assert.equal(wrong.status, 401);
  const unknown = await login('stranger', PASSWORD);
  assert.equal(unknown.status, 401);
  assert.deepEqual(await wrong.json(), await unknown.json());
  assert.equal((await login('', '')).status, 400);
  // Phone apps from before 0.6.0 signed in with Google ({ id_token }); that never gets them in.
  // (/api/auth/google is now the web dashboard's own Google sign-in, tested in google-signin.test.js.)
  const oldApp = await call('POST', '/api/auth/google', { json: { id_token: 'valid:boss@example.com' } });
  assert.equal(oldApp.status, 400);
  assert.equal((await oldApp.json()).token, undefined);
  assert.equal((await call('POST', '/api/auth/device/start')).status, 404);

  // The first admin gets in, typed in any letter case.
  const boss = await signIn('Boss@Example.com');
  assert.deepEqual(await (await call('GET', '/api/me', { token: boss })).json(), { username: BOSS, email: BOSS, role: 'superadmin', via_home_assistant: false });

  // Signing out kills the token.
  await call('POST', '/api/auth/logout', { token: boss });
  assert.equal((await call('GET', '/api/me', { token: boss })).status, 401);
});

test('users: made with a password, which is never stored or sent back', async (t) => {
  const { call, signIn, app } = await startServer(t);
  const boss = await signIn(BOSS);
  const add = (json) => call('POST', '/api/users', { token: boss, json });
  const login = (username, password) => call('POST', '/api/auth/login', { json: { username, password } });

  // A username, a role and a password of at least 8 characters.
  assert.equal((await add({ username: 'ab', role: 'system_manager', password: PASSWORD })).status, 400);
  assert.equal((await add({ username: 'has space', role: 'system_manager', password: PASSWORD })).status, 400);
  assert.equal((await add({ username: 'patrick', role: 'system_manager', password: 'short' })).status, 400);
  assert.equal((await add({ username: 'patrick', role: 'system_manager' })).status, 400);
  const made = await add({ username: 'Patrick', role: 'system_manager', password: 'starfish-rock-1' });
  assert.equal(made.status, 201);
  const text = await made.text();
  assert.doesNotMatch(text, /starfish|scrypt|password_hash/);
  const patrick = JSON.parse(text);
  assert.deepEqual([patrick.username, patrick.role, patrick.has_password], ['patrick', 'system_manager', true]);
  assert.equal((await add({ username: 'patrick', role: 'content_uploader', password: PASSWORD })).status, 409);
  // Only a scrambled form is kept, and the list never shows it.
  const stored = app.locals.db.prepare(`SELECT password_hash FROM users WHERE email = 'patrick'`).get().password_hash;
  assert.match(stored, /^scrypt\$[0-9a-f]{32}\$[0-9a-f]{64}$/);
  assert.doesNotMatch(await (await call('GET', '/api/users', { token: boss })).text(), /scrypt|password_hash/);

  const first = await (await login('patrick', 'starfish-rock-1')).json();
  assert.equal(first.role, 'system_manager');
  const second = await (await login('patrick', 'starfish-rock-1')).json();

  // Patrick changes his own password: his other sign-ins end, this one stays.
  const change = (json) => call('POST', '/api/auth/password', { token: second.token, json });
  assert.equal((await change({ current_password: 'wrong', new_password: 'jellyfish-net-2' })).status, 403);
  assert.equal((await change({ current_password: 'starfish-rock-1', new_password: 'short' })).status, 400);
  assert.equal((await change({ current_password: 'starfish-rock-1', new_password: 'jellyfish-net-2' })).status, 200);
  assert.equal((await call('GET', '/api/me', { token: first.token })).status, 401);
  assert.equal((await call('GET', '/api/me', { token: second.token })).status, 200);
  assert.equal((await login('patrick', 'starfish-rock-1')).status, 401);
  assert.equal((await login('patrick', 'jellyfish-net-2')).status, 200);

  // Spongebob gives him a new password: he is signed out everywhere and uses the new one.
  assert.equal((await call('PATCH', `/api/users/${patrick.id}`, { token: boss, json: { password: 'x' } })).status, 400);
  assert.equal((await call('PATCH', `/api/users/${patrick.id}`, { token: boss, json: {} })).status, 400);
  assert.equal((await call('PATCH', `/api/users/${patrick.id}`, { token: boss, json: { password: 'krabby-patty-3' } })).status, 200);
  assert.equal((await call('GET', '/api/me', { token: second.token })).status, 401);
  assert.equal((await login('patrick', 'krabby-patty-3')).status, 200);
  // Only Spongebob can do that.
  const patrickToken = (await (await login('patrick', 'krabby-patty-3')).json()).token;
  assert.equal((await call('PATCH', `/api/users/${patrick.id}`, { token: patrickToken, json: { password: 'pineapple-9x' } })).status, 403);

  // Removing him signs him out and his password stops working.
  assert.equal((await call('DELETE', `/api/users/${patrick.id}`, { token: boss })).status, 200);
  assert.equal((await call('GET', '/api/me', { token: patrickToken })).status, 401);
  assert.equal((await login('patrick', 'krabby-patty-3')).status, 401);
});

test('sign-in: five wrong passwords lock a username for a while', async (t) => {
  const { call } = await startServer(t);
  const login = (password) => call('POST', '/api/auth/login', { json: { username: BOSS, password } });
  for (let i = 0; i < 5; i++) assert.equal((await login(`guess-${i}`)).status, 401);
  // Now even the right password is refused, with a reason.
  const locked = await login(PASSWORD);
  assert.equal(locked.status, 429);
  assert.match((await locked.json()).error, /Try again in 5 minutes/);
  // Another username is not affected.
  assert.equal((await call('POST', '/api/auth/login', { json: { username: 'someone-else', password: 'x' } })).status, 401);
});

test('a first admin with an unusable password is not made', async (t) => {
  const { call } = await startServer(t, { firstAdmin: { username: 'admin', password: 'short' } });
  assert.equal((await call('POST', '/api/auth/login', { json: { username: 'admin', password: 'short' } })).status, 401);
});

test('roles: what each role may and may not do', async (t) => {
  const { call, signIn } = await startServer(t);
  const boss = await signIn(BOSS);

  // The superadmin invites a system manager and a content uploader.
  for (const [email, role] of [['manager@example.com', 'system_manager'], ['uploader@example.com', 'content_uploader']]) {
    assert.equal((await call('POST', '/api/users', { token: boss, json: { username: email, role, password: PASSWORD } })).status, 201);
  }
  assert.equal((await call('POST', '/api/users', { token: boss, json: { username: 'manager@example.com', role: 'superadmin', password: PASSWORD } })).status, 409);
  assert.equal((await call('POST', '/api/users', { token: boss, json: { username: 'x@example.com', role: 'king', password: PASSWORD } })).status, 400);
  const manager = await signIn('manager@example.com');
  const uploader = await signIn('uploader@example.com');

  // Everyone can work on content.
  for (const token of [boss, manager, uploader]) {
    assert.equal((await call('GET', '/api/playlists', { token })).status, 200);
  }
  // Only superadmin and system manager can manage TVs.
  assert.equal((await call('GET', '/api/devices', { token: manager })).status, 200);
  assert.equal((await call('GET', '/api/devices', { token: uploader })).status, 403);
  // Only the superadmin can manage users.
  assert.equal((await call('GET', '/api/users', { token: manager })).status, 403);
  assert.equal((await call('GET', '/api/users', { token: uploader })).status, 403);

  // Changing a role takes effect straight away, on the same session.
  const users = await (await call('GET', '/api/users', { token: boss })).json();
  const uploaderRow = users.find((u) => u.email === 'uploader@example.com');
  const bossRow = users.find((u) => u.email === BOSS);
  await call('PATCH', `/api/users/${uploaderRow.id}`, { token: boss, json: { role: 'system_manager' } });
  assert.equal((await call('GET', '/api/devices', { token: uploader })).status, 200);

  // The superadmin can't demote or remove themselves (so one always remains).
  assert.equal((await call('PATCH', `/api/users/${bossRow.id}`, { token: boss, json: { role: 'content_uploader' } })).status, 400);
  assert.equal((await call('DELETE', `/api/users/${bossRow.id}`, { token: boss })).status, 400);

  // Removing a user signs them out.
  assert.equal((await call('DELETE', `/api/users/${uploaderRow.id}`, { token: boss })).status, 200);
  assert.equal((await call('GET', '/api/playlists', { token: uploader })).status, 401);
});

test('library: Drive folder sync, shapes, and file picker upload into Drive', async (t) => {
  const { call, signIn, upload, google } = await startServer(t);
  const boss = await signIn(BOSS);

  // Someone drops files into the Drive folder; only playable types appear,
  // and each one is sorted into landscape or portrait from its size.
  const dropped = google.addFile('Lobby promo.mp4', 'video/mp4', crypto.randomBytes(5000), { width: 3840, height: 2160 });
  google.addFile('Menu board.jpg', 'image/jpeg', crypto.randomBytes(800), { width: 1080, height: 1920 });
  google.addFile('notes.txt', 'text/plain', Buffer.from('hello'));
  let library = await (await call('GET', '/api/media', { token: boss })).json();
  assert.deepEqual(
    library.items.map((m) => [m.filename, m.type, m.orientation]).sort(),
    [['Lobby promo.mp4', 'video', 'landscape'], ['Menu board.jpg', 'image', 'portrait']]
  );
  assert.equal(library.sync_error, null);

  // A brand-new video Drive hasn't measured yet shows as "still checking"
  // (orientation null) until a later sync fills it in.
  const fresh = google.addFile('Fresh upload.mp4', 'video/mp4', crypto.randomBytes(900), null);
  library = await (await call('POST', '/api/media/sync', { token: boss })).json();
  assert.equal(library.items.find((m) => m.filename === 'Fresh upload.mp4').orientation, null);
  google.setDims(fresh.id, 1080, 1920);
  library = await (await call('GET', '/api/media', { token: boss })).json(); // re-syncs because one was checking
  assert.equal(library.items.find((m) => m.filename === 'Fresh upload.mp4').orientation, 'portrait');

  // The file picker upload goes into Drive and into the library.
  const imageBytes = crypto.randomBytes(2000);
  const up = await upload(boss, 'menu.JPG', imageBytes);
  assert.equal(up.status, 201);
  const image = await up.json();
  assert.equal(image.type, 'image');
  assert.equal(image.orientation, 'landscape');
  assert.equal(image.md5, crypto.createHash('md5').update(imageBytes).digest('hex'));

  // Bad types and oversized files are refused.
  assert.equal((await upload(boss, 'notes.txt', 'hi', 'text/plain')).status, 415);
  assert.equal((await upload(boss, 'big.mp4', crypto.randomBytes(2 * 1024 * 1024))).status, 413);

  // "Remove from Portal4U" leaves Google Drive alone, and the next sync doesn't bring it back.
  const video = library.items.find((m) => m.filename === 'Lobby promo.mp4');
  assert.equal((await call('DELETE', `/api/media/${video.id}`, { token: boss })).status, 200);
  assert.equal(google.has(dropped.id), true);
  const afterRemove = await (await call('POST', '/api/media/sync', { token: boss })).json();
  assert.equal(afterRemove.items.some((m) => m.id === video.id), false);
  assert.deepEqual(afterRemove.removed.map((m) => [m.id, m.removed_reason]), [[video.id, 'removed']]);

  // If Drive is unreachable, a refresh fails but the last known list is still shown.
  google.setFailing(true);
  assert.equal((await call('POST', '/api/media/sync', { token: boss })).status, 502);
  // An upload Drive refuses gets a clear error instead of hanging.
  assert.equal((await upload(boss, 'later.mp4', crypto.randomBytes(200_000), 'video/mp4')).status, 502);
  library = await (await call('GET', '/api/media', { token: boss })).json();
  assert.ok(library.items.some((m) => m.filename === 'menu.JPG'));
});

test('library: the app is told when Google Drive is unreachable', async (t) => {
  const { call, signIn, google } = await startServer(t);
  const boss = await signIn(BOSS);
  google.setFailing(true);
  const library = await (await call('GET', '/api/media', { token: boss })).json();
  assert.deepEqual(library.items, []);
  assert.match(library.sync_error, /Google Drive/);
});

test('playlists: several named playlists, each landscape or portrait', async (t) => {
  const { call, signIn, upload } = await startServer(t);
  const boss = await signIn(BOSS);
  const a = await (await upload(boss, 'a.jpg', crypto.randomBytes(100), 'image/jpeg')).json();
  const b = await (await upload(boss, 'b.jpg', crypto.randomBytes(100), 'image/jpeg')).json();

  assert.equal((await call('POST', '/api/playlists', { token: boss, json: { name: '', orientation: 'landscape' } })).status, 400);
  assert.equal((await call('POST', '/api/playlists', { token: boss, json: { name: 'X', orientation: 'square' } })).status, 400);
  const lobby = await (await call('POST', '/api/playlists', { token: boss, json: { name: 'Lobby screens', orientation: 'landscape', location_id: await lobbyId(call, boss) } })).json();
  const recep = await (await call('POST', '/api/playlists', { token: boss, json: { name: 'Reception portrait', orientation: 'portrait', location_id: await lobbyId(call, boss) } })).json();
  assert.equal(lobby.item_count, 0);

  // Save items, in order; the version goes up each time.
  const saved = await (await call('PUT', `/api/playlists/${lobby.id}/items`, {
    token: boss, json: { items: [{ media_id: b.id, image_seconds: 5 }, { media_id: a.id, start_at: null, end_at: null }] },
  })).json();
  assert.deepEqual(saved.items.map((i) => [i.media_id, i.image_seconds]), [[b.id, 5], [a.id, 10]]);
  assert.ok(saved.version > lobby.version);
  assert.equal((await call('PUT', `/api/playlists/${lobby.id}/items`, { token: boss, json: { items: [{ media_id: 999 }] } })).status, 400);
  assert.equal((await call('PUT', `/api/playlists/${lobby.id}/items`, {
    token: boss, json: { items: [{ media_id: a.id, start_at: 20, end_at: 10 }] },
  })).status, 400);
  assert.equal((await call('PUT', `/api/playlists/${lobby.id}/items`, {
    token: boss, json: { items: [{ media_id: a.id, start_at: 20 }] },
  })).status, 400);

  // The same file can be in several playlists.
  await call('PUT', `/api/playlists/${recep.id}/items`, { token: boss, json: { items: [{ media_id: a.id }] } });
  const list = await (await call('GET', '/api/playlists', { token: boss })).json();
  assert.deepEqual(list.map((p) => [p.name, p.orientation, p.item_count, p.auto]), [
    ['Landscape', 'landscape', 0, true], ['Portrait', 'portrait', 0, true], // the site's automatic two come first
    ['Lobby screens', 'landscape', 2, false], ['Reception portrait', 'portrait', 1, false],
  ]);

  // Rename and change shape.
  const renamed = await (await call('PATCH', `/api/playlists/${recep.id}`, { token: boss, json: { name: 'Reception' } })).json();
  assert.equal(renamed.name, 'Reception');
  assert.equal(renamed.orientation, 'portrait');

  // Deleting a file takes it out of every playlist.
  await call('DELETE', `/api/media/${a.id}`, { token: boss });
  const after = await (await call('GET', `/api/playlists/${lobby.id}`, { token: boss })).json();
  assert.deepEqual(after.items.map((i) => i.media_id), [b.id]);
  assert.equal((await (await call('GET', `/api/playlists/${recep.id}`, { token: boss })).json()).item_count, 0);

  // An unused playlist can be deleted.
  assert.equal((await call('DELETE', `/api/playlists/${recep.id}`, { token: boss })).status, 200);
  assert.equal((await call('GET', `/api/playlists/${recep.id}`, { token: boss })).status, 404);
});

test('playlist item play dates are saved and only active files are sent to players', async (t) => {
  const { call, signIn, upload } = await startServer(t);
  const boss = await signIn(BOSS);
  const file = await (await upload(boss, 'scheduled.jpg', crypto.randomBytes(100), 'image/jpeg')).json();
  const playlist = await (await call('POST', '/api/playlists', {
    token: boss, json: { name: 'Scheduled', orientation: 'landscape', location_id: await lobbyId(call, boss) },
  })).json();
  const now = Date.now();
  const dates = {
    upcoming: { start_at: now + 60 * 60 * 1000, end_at: now + 2 * 60 * 60 * 1000 },
    active: { start_at: now - 60 * 60 * 1000, end_at: now + 60 * 60 * 1000 },
    expired: { start_at: now - 2 * 60 * 60 * 1000, end_at: now - 60 * 60 * 1000 },
  };
  const saved = await call('PUT', `/api/playlists/${playlist.id}/items`, {
    token: boss,
    json: { items: Object.values(dates).map((range) => ({ media_id: file.id, ...range })) },
  });
  assert.equal(saved.status, 200);
  assert.deepEqual((await saved.json()).items.map(({ start_at, end_at }) => [start_at, end_at]), [
    [dates.upcoming.start_at, dates.upcoming.end_at],
    [dates.active.start_at, dates.active.end_at],
    [dates.expired.start_at, dates.expired.end_at],
  ]);

  const tv = await (await call('POST', '/api/player/register', { json: {} })).json();
  await call('POST', '/api/devices/claim', {
    token: boss, json: { code: tv.pairing_code, name: 'Scheduled TV', location: 'Lobby', playlist_id: playlist.id },
  });
  const playerPlaylist = await (await call('GET', '/api/player/playlist', { token: tv.token })).json();
  assert.equal(playerPlaylist.items.length, 1);
  assert.equal(playerPlaylist.items[0].id, file.id);
  assert.ok(playerPlaylist.version.endsWith('.1'));
});

test('pairing a TV by QR code or PIN, setting it up, then playing its playlist', async (t) => {
  const { call, signIn, upload, google } = await startServer(t);
  const boss = await signIn(BOSS);

  const videoBytes = crypto.randomBytes(50_000);
  const video = await (await upload(boss, 'Lobby promo.mp4', videoBytes, 'video/mp4')).json();
  const image = await (await upload(boss, 'menu.png', crypto.randomBytes(1000), 'image/png')).json();
  const lobby = await (await call('POST', '/api/playlists', { token: boss, json: { name: 'Lobby screens', orientation: 'landscape', location_id: await lobbyId(call, boss) } })).json();
  const recep = await (await call('POST', '/api/playlists', { token: boss, json: { name: 'Reception', orientation: 'portrait', location_id: await lobbyId(call, boss) } })).json();
  await call('PUT', `/api/playlists/${lobby.id}/items`, {
    token: boss, json: { items: [{ media_id: image.id, image_seconds: 5 }, { media_id: video.id }] },
  });
  await call('PUT', `/api/playlists/${recep.id}/items`, { token: boss, json: { items: [{ media_id: image.id }] } });

  // Two TVs register. Each gets a code and a QR payload; neither can play yet.
  const tvA = await (await call('POST', '/api/player/register', { json: { app_version: '0.1.0' } })).json();
  const tvB = await (await call('POST', '/api/player/register', { json: {} })).json();
  assert.match(tvA.pairing_code, /^[A-Z0-9]{6}$/);
  assert.equal(tvA.qr_payload, `kiosk-pair:${tvA.pairing_code}`);
  assert.equal((await call('GET', '/api/player/playlist', { token: tvA.token })).status, 403);

  // TV A is paired by scanning its QR code and set up as a landscape lobby screen...
  assert.equal((await call('POST', '/api/devices/claim', { token: boss, json: { code: 'kiosk-pair:ZZZZZZ', name: 'x', location: 'Lobby' } })).status, 404);
  assert.equal((await call('POST', '/api/devices/claim', { token: boss, json: { code: tvA.qr_payload, name: 'Front', orientation: 'upside' } })).status, 400);
  const claimA = await call('POST', '/api/devices/claim', {
    token: boss, json: { code: tvA.qr_payload, name: 'Front window', location: 'Main lobby', orientation: 'landscape', playlist_id: lobby.id },
  });
  assert.equal(claimA.status, 200);
  const front = await claimA.json();
  assert.deepEqual([front.location, front.orientation, front.playlist_name], ['Main lobby', 'landscape', 'Lobby screens']);
  // ...and TV B by typing the PIN, in lower case with a dash, as a portrait reception screen.
  const typed = (tvB.pairing_code.slice(0, 3) + '-' + tvB.pairing_code.slice(3)).toLowerCase();
  const claimB = await call('POST', '/api/devices/claim', {
    token: boss, json: { code: typed, name: 'Reception', location: 'Branch office', orientation: 'portrait_right', playlist_id: recep.id },
  });
  assert.equal(claimB.status, 200);
  assert.deepEqual(await (await call('GET', '/api/player/status', { token: tvA.token })).json(), {
    claimed: true, name: 'Front window', pairing_code: null, qr_payload: null,
  });

  // Each TV gets its own playlist and how to turn the picture.
  const plA = await (await call('GET', '/api/player/playlist', { token: tvA.token })).json();
  assert.equal(plA.orientation, 'landscape');
  assert.equal(plA.playlist_name, 'Lobby screens');
  assert.deepEqual(plA.items.map((i) => [i.id, i.type, i.duration_seconds]), [[image.id, 'image', 5], [video.id, 'video', null]]);
  assert.equal(plA.items[1].md5, crypto.createHash('md5').update(videoBytes).digest('hex'));
  const plB = await (await call('GET', '/api/player/playlist', { token: tvB.token })).json();
  assert.equal(plB.orientation, 'portrait_right');
  assert.deepEqual(plB.items.map((i) => i.id), [image.id]);

  // A playlist in use can't be deleted.
  const blocked = await call('DELETE', `/api/playlists/${recep.id}`, { token: boss });
  assert.equal(blocked.status, 409);
  assert.match((await blocked.json()).error, /Reception/);

  // The TV downloads the video through the server, and can resume part-way.
  const full = await call('GET', plA.items[1].url, { token: tvA.token });
  assert.equal(full.headers.get('content-type'), 'video/mp4');
  assert.ok(Buffer.from(await full.arrayBuffer()).equals(videoBytes));
  const partial = await call('GET', plA.items[1].url, { token: tvA.token, headers: { range: 'bytes=1000-' } });
  assert.equal(partial.status, 206);
  assert.equal(partial.headers.get('content-range'), `bytes 1000-${videoBytes.length - 1}/${videoBytes.length}`);
  assert.ok(Buffer.from(await partial.arrayBuffer()).equals(videoBytes.subarray(1000)));
  assert.equal((await call('GET', plA.items[1].url)).status, 401);

  // Heartbeat makes it show as online and playing the video; the reply carries the version.
  const beat = await (await call('POST', '/api/player/heartbeat', { token: tvA.token, json: { current_media_id: video.id, free_bytes: 123456 } })).json();
  assert.equal(beat.version, plA.version);
  const devices = await (await call('GET', '/api/devices', { token: boss })).json();
  const frontRow = devices.find((d) => d.name === 'Front window');
  assert.equal(frontRow.online, true);
  assert.equal(frontRow.current_filename, 'Lobby promo.mp4');

  // Moving TV A to the other playlist (and turning it portrait) changes its version.
  await call('PATCH', `/api/devices/${frontRow.id}`, { token: boss, json: { playlist_id: recep.id, orientation: 'portrait_left' } });
  const moved = await (await call('GET', '/api/player/playlist', { token: tvA.token })).json();
  assert.notEqual(moved.version, plA.version);
  assert.equal(moved.orientation, 'portrait_left');
  assert.deepEqual(moved.items.map((i) => i.id), [image.id]);
  assert.equal((await call('PATCH', `/api/devices/${frontRow.id}`, { token: boss, json: { playlist_id: 999 } })).status, 400);

  // Someone replaces the image's content in Drive: after a sync the version
  // changes and the md5 changes, so TVs know to download it again.
  const newBytes = crypto.randomBytes(1200);
  google.replaceContent(google.findByName('menu.png').id, newBytes);
  await call('POST', '/api/media/sync', { token: boss });
  const changed = await (await call('GET', '/api/player/playlist', { token: tvA.token })).json();
  assert.notEqual(changed.version, moved.version);
  assert.equal(changed.items[0].md5, crypto.createHash('md5').update(newBytes).digest('hex'));

  // Someone deletes the image straight from Drive: it leaves the playlist too.
  google.removeFile(google.findByName('menu.png').id);
  await call('POST', '/api/media/sync', { token: boss });
  const empty = await (await call('GET', '/api/player/playlist', { token: tvA.token })).json();
  assert.deepEqual(empty.items, []);

  // Removing a TV locks it out; it would register again and show a new code.
  assert.equal((await call('DELETE', `/api/devices/${frontRow.id}`, { token: boss })).status, 200);
  assert.equal((await call('GET', '/api/player/playlist', { token: tvA.token })).status, 401);
});

test('media cache: the first download comes from Drive, later ones from the local copy', async (t) => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-cache-'));
  t.after(() => fs.rmSync(cacheDir, { recursive: true, force: true }));
  const { call, signIn, upload, google } = await startServer(t, { mediaCacheDir: cacheDir });
  const boss = await signIn(BOSS);
  const bytes = crypto.randomBytes(80_000);
  const video = await (await upload(boss, 'promo.mp4', bytes, 'video/mp4')).json();
  const tv = await (await call('POST', '/api/player/register', { json: {} })).json();
  await call('POST', '/api/devices/claim', { token: boss, json: { code: tv.pairing_code, location: 'Lobby', name: 'TV' } });

  const first = await call('GET', `/media/${video.id}`, { token: tv.token });
  assert.ok(Buffer.from(await first.arrayBuffer()).equals(bytes));
  assert.equal(google.downloadCount(), 1);
  await untilCopied(cacheDir);

  // Second TV download, and a resumed (Range) one: both from the local copy.
  const second = await call('GET', `/media/${video.id}`, { token: tv.token });
  assert.ok(Buffer.from(await second.arrayBuffer()).equals(bytes));
  const part = await call('GET', `/media/${video.id}`, { token: tv.token, headers: { range: 'bytes=5000-' } });
  assert.equal(part.status, 206);
  assert.ok(Buffer.from(await part.arrayBuffer()).equals(bytes.subarray(5000)));
  assert.equal(google.downloadCount(), 1);

  // Deleting the file removes its local copy too.
  assert.equal(fs.readdirSync(cacheDir).length, 1);
  await call('DELETE', `/api/media/${video.id}`, { token: boss });
  assert.equal(fs.readdirSync(cacheDir).length, 0);
});

test('Home Assistant sidebar: trusted only on the ingress port, from Home Assistant', async (t) => {
  const { app, base, call } = await startServer(t);
  const ingress = createIngressServer(app, '127.0.0.1');
  await new Promise((resolve) => ingress.listen(0, '127.0.0.1', resolve));
  t.after(() => ingress.close());
  const ingressBase = `http://127.0.0.1:${ingress.address().port}`;
  const haHeaders = { 'x-remote-user-id': 'abc123', 'x-remote-user-name': 'hairil', 'x-remote-user-display-name': 'Hairil' };

  // Through the ingress port, the Home Assistant user is a superadmin.
  const me = await (await fetch(`${ingressBase}/api/me`, { headers: haHeaders })).json();
  assert.deepEqual(me, { username: 'Hairil', email: 'Hairil', role: 'superadmin', via_home_assistant: true });
  assert.equal((await fetch(`${ingressBase}/api/users`, { headers: haHeaders })).status, 200);
  // The same page is served there too.
  assert.match(await (await fetch(`${ingressBase}/`)).text(), /Portal4U/);

  // On the normal port, the same headers mean nothing.
  assert.equal((await fetch(`${base}/api/me`, { headers: haHeaders })).status, 401);

  // From anywhere other than Home Assistant, the ingress port says no.
  const outsider = createIngressServer(app, '10.9.9.9');
  await new Promise((resolve) => outsider.listen(0, '127.0.0.1', resolve));
  t.after(() => outsider.close());
  assert.equal((await fetch(`http://127.0.0.1:${outsider.address().port}/api/me`, { headers: haHeaders })).status, 403);
  void call;
});

test('settings page: Drive folder, cache switch, connection test, download progress', async (t) => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-cache-'));
  t.after(() => fs.rmSync(cacheDir, { recursive: true, force: true }));
  const { call, signIn, upload, google } = await startServer(t, { mediaCacheDir: cacheDir });
  const boss = await signIn(BOSS);

  // Only superadmins see settings.
  await call('POST', '/api/users', { token: boss, json: { username: 'manager@example.com', role: 'system_manager', password: PASSWORD } });
  const manager = await signIn('manager@example.com');
  assert.equal((await call('GET', '/api/settings', { token: manager })).status, 403);

  let settings = await (await call('GET', '/api/settings', { token: boss })).json();
  assert.equal(settings.drive_folder_id, 'folder-original');
  assert.deepEqual(settings.cache, { available: true, enabled: true, files: 0, bytes: 0 });
  assert.equal(settings.users, 2); // people with a password

  // Change the Drive folder from the web page.
  assert.equal((await call('PATCH', '/api/settings', { token: boss, json: { drive_folder_id: 'x' } })).status, 400);
  settings = await (await call('PATCH', '/api/settings', { token: boss, json: { drive_folder_id: '0AbCdEfGhIjKlMnOpQ' } })).json();
  assert.equal(settings.drive_folder_id, '0AbCdEfGhIjKlMnOpQ');
  assert.equal(google.getFolderId(), '0AbCdEfGhIjKlMnOpQ');
  assert.equal(settings.drive_folder_changed_on_web, true);

  // Test the connection.
  google.addFile('a.jpg', 'image/jpeg', crypto.randomBytes(10));
  assert.deepEqual(await (await call('POST', '/api/settings/test-drive', { token: boss })).json(), { ok: true, files: 1 });
  google.setFailing(true);
  assert.equal((await call('POST', '/api/settings/test-drive', { token: boss })).status, 502);
  google.setFailing(false);

  // Cache: a download fills it; switching it off stops using it; clearing empties it.
  const bytes = crypto.randomBytes(5000);
  const video = await (await upload(boss, 'v.mp4', bytes, 'video/mp4')).json();
  await (await call('GET', `/media/${video.id}`, { token: boss })).arrayBuffer();
  await untilCopied(cacheDir);
  settings = await (await call('GET', '/api/settings', { token: boss })).json();
  assert.equal(settings.cache.files, 1);
  await call('PATCH', '/api/settings', { token: boss, json: { cache_media: false } });
  const before = google.downloadCount();
  await (await call('GET', `/media/${video.id}`, { token: boss })).arrayBuffer();
  assert.equal(google.downloadCount(), before + 1); // fetched from Drive again
  settings = await (await call('POST', '/api/settings/clear-cache', { token: boss })).json();
  assert.equal(settings.cache.files, 0);

  // A TV reports download progress in its heartbeat; the screen overview shows it.
  const tv = await (await call('POST', '/api/player/register', { json: {} })).json();
  await call('POST', '/api/devices/claim', { token: boss, json: { code: tv.pairing_code, location: 'Lobby', name: 'TV' } });
  await call('POST', '/api/player/heartbeat', { token: tv.token, json: { download_done: 1, download_total: 3 } });
  let [device] = await (await call('GET', '/api/devices', { token: boss })).json();
  assert.deepEqual(device.download, { done: 1, total: 3 });
  await call('POST', '/api/player/heartbeat', { token: tv.token, json: {} });
  [device] = await (await call('GET', '/api/devices', { token: boss })).json();
  assert.equal(device.download, null);

  const withTranscode = await (await call('GET', '/api/settings', { token: boss })).json();
  assert.equal(typeof withTranscode.transcode.ffmpeg, 'boolean');
  assert.equal(withTranscode.transcode.enabled, false);
  assert.equal((await call('PATCH', '/api/settings', { token: boss, json: { transcode_videos: 'yes' } })).status, 400);
});

test('playback copies: weak TVs get 1080p, capable ones get 4K, the original stays put', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-renditions-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const calls = [];
  const probe = {
    video: {
      codec: 'hevc', profile: 'Main 10', level: 153, width: 3840, height: 2160,
      pixFmt: 'yuv420p10le', fps: 60, variableFrameRate: false,
    },
    audio: { codec: 'ac3', channels: 6, profile: null },
  };
  const { call, signIn, upload, google, app } = await startServer(t, {
    transcode: {
      enabled: true,
      hevc4k: true,
      inline: true,
      dir,
      probe: async () => probe,
      run: async (args) => {
        calls.push(args);
        const output = args[args.length - 1];
        const profile = output.includes('hevc_2160') ? 'hevc_2160' : output.includes('h264_720') ? 'h264_720' : 'h264_1080';
        fs.writeFileSync(output, Buffer.from(`rendition:${profile}`));
      },
    },
  });
  const boss = await signIn(BOSS);
  const bytes = crypto.randomBytes(4000);
  const video = await (await upload(boss, 'Lobby promo.mp4', bytes, 'video/mp4')).json();
  assert.equal(video.playback_warning, null);
  assert.equal(google.findByName('Lobby promo.mp4').data.equals(bytes), true);
  assert.equal(fs.readdirSync(dir).some((name) => name.startsWith('.src-')), false);

  const flat = calls.flat().map(String);
  assert.ok(flat.includes('libx264') && flat.includes('4.1') && flat.includes('yuv420p') && flat.includes('+faststart'));
  assert.ok(flat.includes('3.1') && flat.includes('libx265') && flat.includes('hvc1'));
  assert.ok(!flat.some((arg) => arg.includes('10le') || arg.includes('main10')));

  const playlist = await (await call('POST', '/api/playlists', { token: boss, json: { name: 'Lobby', orientation: 'landscape', location_id: await lobbyId(call, boss) } })).json();
  await call('PUT', `/api/playlists/${playlist.id}/items`, { token: boss, json: { items: [{ media_id: video.id }] } });

  async function claim(name) {
    const tv = await (await call('POST', '/api/player/register', { json: {} })).json();
    await call('POST', '/api/devices/claim', { token: boss, json: { code: tv.pairing_code, location: 'Lobby', name, playlist_id: playlist.id } });
    return tv;
  }

  const oldTv = await claim('Old box');
  const oldList = await (await call('GET', '/api/player/playlist', { token: oldTv.token })).json();
  assert.equal(oldList.items[0].rendition, 'h264_1080');
  // A copy of an older upload must not be served after the file in Drive changes.
  app.locals.db.prepare(`UPDATE renditions SET source_md5 = 'replaced' WHERE media_id = ?`).run(video.id);
  const staleList = await (await call('GET', '/api/player/playlist', { token: oldTv.token })).json();
  assert.equal(staleList.items[0].rendition, null);
  assert.equal(staleList.items[0].md5, video.md5);
  assert.equal((await call('GET', `/media/${video.id}?rendition=h264_1080`, { token: oldTv.token })).status, 404);
  app.locals.db.prepare(`UPDATE renditions SET source_md5 = ? WHERE media_id = ?`).run(video.md5, video.id);
  assert.equal(oldList.items[0].url, `/media/${video.id}?rendition=h264_1080`);
  const copy = Buffer.from(await (await call('GET', oldList.items[0].url, { token: oldTv.token })).arrayBuffer());
  assert.equal(copy.toString(), 'rendition:h264_1080');
  assert.notEqual(oldList.items[0].md5, video.md5);
  const original = Buffer.from(await (await call('GET', `/media/${video.id}`, { token: oldTv.token })).arrayBuffer());
  assert.ok(original.equals(bytes));
  const partial = await call('GET', oldList.items[0].url, { token: oldTv.token, headers: { range: 'bytes=0-4' } });
  assert.equal(partial.status, 206);
  assert.equal(Buffer.from(await partial.arrayBuffer()).toString(), 'rendi');

  const capable = await claim('4K box');
  await call('POST', '/api/player/heartbeat', {
    token: capable.token,
    json: {
      decoders: {
        display_width: 3840, display_height: 2160, h264_level: 51,
        h264_max_long: 3840, h264_max_short: 2160, hevc: true, hevc_max_long: 3840, hevc_max_short: 2160,
      },
    },
  });
  const hevcList = await (await call('GET', '/api/player/playlist', { token: capable.token })).json();
  assert.equal(hevcList.items[0].rendition, 'hevc_2160');
  assert.notEqual(hevcList.version, oldList.version);

  const weak = await claim('720 box');
  await call('POST', '/api/player/heartbeat', {
    token: weak.token,
    json: { decoders: { display_width: 1280, display_height: 720, h264_level: 31, h264_max_long: 1280, h264_max_short: 720, hevc: false } },
  });
  const smallList = await (await call('GET', '/api/player/playlist', { token: weak.token })).json();
  assert.equal(smallList.items[0].rendition, 'h264_720');

  await call('POST', '/api/player/heartbeat', { token: weak.token, json: { playback_error: 'Lobby promo.mp4: decoder failed' } });
  let [device] = (await (await call('GET', '/api/devices', { token: boss })).json()).filter((d) => d.name === '720 box');
  assert.equal(device.playback_error, 'Lobby promo.mp4: decoder failed');
  assert.equal(device.decoders.h264_level, 31);
  assert.equal(device.decoders.display_width, 1280);
  await call('POST', '/api/player/heartbeat', { token: weak.token, json: { playback_error: '' } });
  [device] = (await (await call('GET', '/api/devices', { token: boss })).json()).filter((d) => d.name === '720 box');
  assert.equal(device.playback_error, null);
  assert.equal(device.last_restart, null);

  // The TV's app closed by itself and reopened: shown for a week.
  const closedAt = Date.now() - 60_000;
  await call('POST', '/api/player/heartbeat', { token: weak.token, json: { last_restart_reason: 'Android closed it to free memory', last_restart_at: closedAt } });
  [device] = (await (await call('GET', '/api/devices', { token: boss })).json()).filter((d) => d.name === '720 box');
  assert.deepEqual(device.last_restart, { reason: 'Android closed it to free memory', at: closedAt });
  // A heartbeat without it keeps the note; an old one isn't shown.
  await call('POST', '/api/player/heartbeat', { token: weak.token, json: {} });
  [device] = (await (await call('GET', '/api/devices', { token: boss })).json()).filter((d) => d.name === '720 box');
  assert.equal(device.last_restart.reason, 'Android closed it to free memory');
  await call('POST', '/api/player/heartbeat', { token: weak.token, json: { last_restart_reason: 'The app crashed', last_restart_at: Date.now() - 8 * 24 * 3600_000 } });
  [device] = (await (await call('GET', '/api/devices', { token: boss })).json()).filter((d) => d.name === '720 box');
  assert.equal(device.last_restart, null);

  await call('DELETE', `/api/media/${video.id}`, { token: boss });
  assert.equal(fs.readdirSync(dir).length, 0);
});

test('library warns about a video weak boxes may not play while copies are off', async (t) => {
  const { call, signIn, upload, google } = await startServer(t);
  const boss = await signIn(BOSS);
  google.setUploadDims({ width: 1920, height: 1080 });
  const small = await (await upload(boss, 'ok.mp4', crypto.randomBytes(200), 'video/mp4')).json();
  assert.equal(small.playback_warning, null);
  google.setUploadDims({ width: 3840, height: 2160 });
  const big = await (await upload(boss, 'huge.mp4', crypto.randomBytes(200), 'video/mp4')).json();
  assert.match(big.playback_warning, /turned off/);
  assert.match(big.playback_warning, /3840×2160/);
});

test('new TVs wait on a list, so they can be added without typing their code', async (t) => {
  const { call, signIn, app } = await startServer(t, { siteName: 'Head office' });
  const boss = await signIn(BOSS);
  await call('POST', '/api/users', { token: boss, json: { username: 'up@example.com', role: 'content_uploader', password: PASSWORD } });
  const uploader = await signIn('up@example.com');

  // The server ID stays the same, so a TV can recognise its server after an address change.
  const id = (await (await call('GET', '/api/config')).json()).server_id;
  assert.equal((await (await call('GET', '/api/config')).json()).server_id, id);

  const tv = await (await call('POST', '/api/player/register', { json: { app_version: '0.4.0', model: '  Xiaomi MIBOX4  ' } })).json();
  const waiting = await (await call('GET', '/api/devices/waiting', { token: boss })).json();
  assert.equal(waiting.length, 1);
  assert.equal(waiting[0].model, 'Xiaomi MIBOX4');
  assert.equal(waiting[0].site, 'Head office');
  assert.equal(waiting[0].pairing_code, tv.pairing_code);
  assert.equal((await call('GET', '/api/devices/waiting', { token: uploader })).status, 403);

  // Adding it (the "Add" button sends the code) takes it off the list.
  const added = await (await call('POST', '/api/devices/claim', {
    token: boss, json: { code: waiting[0].pairing_code, name: 'Lobby TV', location: 'Lobby' },
  })).json();
  assert.equal(added.site, 'Head office');
  assert.equal(added.model, 'Xiaomi MIBOX4');
  assert.deepEqual(await (await call('GET', '/api/devices/waiting', { token: boss })).json(), []);

  // A TV that stopped asking drops off the list, and is forgotten after a day.
  const old = await (await call('POST', '/api/player/register', { json: {} })).json();
  app.locals.db.prepare(`UPDATE devices SET last_seen = ?, created_at = ? WHERE token = ?`)
    .run(Date.now() - 20 * 60 * 1000, Date.now() - 20 * 60 * 1000, old.token);
  assert.deepEqual(await (await call('GET', '/api/devices/waiting', { token: boss })).json(), []);
  assert.equal((await call('GET', '/api/player/status', { token: old.token })).status, 200);
  assert.equal((await (await call('GET', '/api/devices/waiting', { token: boss })).json()).length, 1);
  app.locals.db.prepare(`UPDATE devices SET last_seen = ?, created_at = ? WHERE token = ?`)
    .run(Date.now() - 25 * 60 * 60 * 1000, Date.now() - 25 * 60 * 60 * 1000, old.token);
  await call('GET', '/api/devices/waiting', { token: boss });
  assert.equal((await call('GET', '/api/player/status', { token: old.token })).status, 401);
});

// A TV behind a relay asked for a playback copy (/media/5?rendition=…) and got the original:
// the relay passed on /media/5 only. Wrong size and fingerprint, so the TV threw it away and
// tried again forever ("Download problem, retrying…").
test('playback copies reach TVs behind a relay, and the relay keeps the copy apart from the original', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-renditions-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const probe = {
    video: { codec: 'hevc', profile: 'Main 10', level: 153, width: 3840, height: 2160, pixFmt: 'yuv420p10le', fps: 60, variableFrameRate: false },
    audio: { codec: 'ac3', channels: 6, profile: null },
  };
  const { call, signIn, upload, google, base } = await startServer(t, {
    siteName: 'Head office',
    transcode: {
      enabled: true, hevc4k: false, inline: true, dir, probe: async () => probe,
      run: async (args) => {
        const output = args[args.length - 1];
        const profile = output.includes('h264_720') ? 'h264_720' : 'h264_1080';
        fs.writeFileSync(output, Buffer.from(`rendition:${profile}:`.padEnd(3000, 'x')));
      },
    },
  });
  const boss = await signIn(BOSS);
  const bytes = crypto.randomBytes(4000);
  const video = await (await upload(boss, 'Branch promo.mp4', bytes, 'video/mp4')).json();

  const relayDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-relay-'));
  const relayApp = createRelay({ mainUrl: base, siteName: 'Orchard branch', dataDir: relayDir, log: () => {}, pruneIntervalMs: 0, heartbeatMs: 0 });
  const relayServer = await new Promise((resolve) => { const s = relayApp.listen(0, () => resolve(s)); });
  t.after(async () => {
    await new Promise((resolve) => relayServer.close(resolve));
    fs.rmSync(relayDir, { recursive: true, force: true });
  });
  const relay = `http://127.0.0.1:${relayServer.address().port}`;
  const viaRelay = (url, { token, json, headers = {} } = {}) => {
    if (token) headers.authorization = `Bearer ${token}`;
    if (json !== undefined) headers['content-type'] = 'application/json';
    return fetch(relay + url, { method: json !== undefined ? 'POST' : 'GET', headers, body: json !== undefined ? JSON.stringify(json) : undefined });
  };
  const md5 = (buf) => crypto.createHash('md5').update(buf).digest('hex');

  const playlist = await (await call('POST', '/api/playlists', { token: boss, json: { name: 'Branch', orientation: 'landscape', location_id: await lobbyId(call, boss) } })).json();
  await call('PUT', `/api/playlists/${playlist.id}/items`, { token: boss, json: { items: [{ media_id: video.id }] } });
  const tv = await (await viaRelay('/api/player/register', { json: { model: 'Branch box' } })).json();
  await call('POST', '/api/devices/claim', { token: boss, json: { code: tv.pairing_code, location: 'Lobby', name: 'Branch TV', playlist_id: playlist.id } });

  const list = await (await viaRelay('/api/player/playlist', { token: tv.token })).json();
  const item = list.items[0];
  assert.equal(item.rendition, 'h264_1080');
  // Through the relay, the TV gets exactly what the playlist promised: the copy.
  const first = Buffer.from(await (await viaRelay(item.url, { token: tv.token })).arrayBuffer());
  assert.equal(first.length, item.size);
  assert.equal(md5(first), item.md5);
  assert.ok(first.toString().startsWith('rendition:h264_1080'));
  // A resumed download (Range) gets the rest of the copy, too.
  const rest = await viaRelay(item.url, { token: tv.token, headers: { range: 'bytes=1000-' } });
  const tail = Buffer.from(await rest.arrayBuffer());
  assert.ok(tail.equals(first.subarray(1000)));
  // Once the relay has its own copy, it serves the copy from there, and the original is still
  // the original (not mixed up with the copy).
  await relayApp.locals.waitForCopies();
  const downloads = google.downloadCount();
  const again = Buffer.from(await (await viaRelay(item.url, { token: tv.token })).arrayBuffer());
  assert.equal(md5(again), item.md5);
  const original = Buffer.from(await (await viaRelay(`/media/${video.id}`, { token: tv.token })).arrayBuffer());
  assert.ok(original.equals(bytes));
  assert.equal(google.downloadCount(), downloads + 1); // only the original went to Drive
  // Only a file number and a copy's name are passed on, nothing else.
  assert.equal((await viaRelay('/media/1%2F..%2F..%2Fapi%2Fme', { token: tv.token })).status, 404);
  assert.equal((await viaRelay(`/media/${video.id}?rendition=../../x`, { token: tv.token })).status, 404);
});

test('another site: TVs reach the main server through a relay that keeps copies of files', async (t) => {
  const { call, signIn, upload, google, base } = await startServer(t, { siteName: 'Head office' });
  const boss = await signIn(BOSS);

  const relayDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-relay-'));
  const relayApp = createRelay({ mainUrl: base, siteName: 'Orchard branch', dataDir: relayDir, log: () => {}, pruneIntervalMs: 0 });
  const relayServer = await new Promise((resolve) => {
    const s = relayApp.listen(0, () => resolve(s));
  });
  t.after(async () => {
    await new Promise((resolve) => relayServer.close(resolve));
    fs.rmSync(relayDir, { recursive: true, force: true });
  });
  const relay = `http://127.0.0.1:${relayServer.address().port}`;
  const viaRelay = (url, { token, json, headers = {} } = {}) => {
    if (token) headers.authorization = `Bearer ${token}`;
    if (json !== undefined) headers['content-type'] = 'application/json';
    return fetch(relay + url, { method: json !== undefined ? 'POST' : 'GET', headers, body: json !== undefined ? JSON.stringify(json) : undefined });
  };

  // TVs find the relay just like a main server, and it says which site it is.
  const config = await (await viaRelay('/api/config')).json();
  assert.equal(config.kind, 'kiosk-signage');
  assert.equal(config.role, 'relay');
  assert.equal(config.site_name, 'Orchard branch');

  // A TV at the branch registers through the relay and waits on the main server's list.
  const tv = await (await viaRelay('/api/player/register', { json: { model: 'Branch box' } })).json();
  const [waiting] = await (await call('GET', '/api/devices/waiting', { token: boss })).json();
  assert.equal(waiting.site, 'Orchard branch');

  const data = crypto.randomBytes(5000);
  const media = await (await upload(boss, 'promo.jpg', data, 'image/jpeg')).json();
  const playlist = await (await call('POST', '/api/playlists', { token: boss, json: { name: 'Branch', orientation: 'landscape', location_id: await lobbyId(call, boss) } })).json();
  await call('PUT', `/api/playlists/${playlist.id}/items`, { token: boss, json: { items: [{ media_id: media.id }] } });
  await call('POST', '/api/devices/claim', { token: boss, json: { code: tv.pairing_code, location: 'Lobby', name: 'Branch TV', playlist_id: playlist.id } });

  const list = await (await viaRelay('/api/player/playlist', { token: tv.token })).json();
  assert.equal(list.items.length, 1);
  const [screen] = await (await call('GET', '/api/devices', { token: boss })).json();
  assert.equal(screen.site, 'Orchard branch');

  // The first download goes to the main server; later ones (and resumed
  // ones) come from the relay's own copy.
  const before = google.downloadCount();
  const first = await viaRelay(list.items[0].url, { token: tv.token });
  assert.equal(first.status, 200);
  assert.deepEqual(Buffer.from(await first.arrayBuffer()), data);
  await relayApp.locals.waitForCopies();
  await untilCopied(path.join(relayDir, 'media-cache'));
  const again = await viaRelay(list.items[0].url, { token: tv.token });
  assert.deepEqual(Buffer.from(await again.arrayBuffer()), data);
  const part = await viaRelay(list.items[0].url, { token: tv.token, headers: { range: 'bytes=4000-' } });
  assert.equal(part.status, 206);
  assert.deepEqual(Buffer.from(await part.arrayBuffer()), data.subarray(4000));
  assert.equal(google.downloadCount() - before, 1);

  // Heartbeats keep the site, and the status page knows the TV.
  await viaRelay('/api/player/heartbeat', { token: tv.token, json: { app_version: '0.4.0' } });
  const status = await (await viaRelay('/api/relay/status')).json();
  assert.equal(status.main.reachable, true);
  assert.equal(status.tvs_seen, 1);
  assert.equal(status.cache.files, 1);

  // Files are only for real, paired TVs.
  assert.equal((await viaRelay(list.items[0].url, { token: 'made-up' })).status, 401);
  assert.equal((await viaRelay(list.items[0].url)).status, 401);
});

test('file expiry: an expired file leaves Portal4U and every screen, but stays in Google Drive', async (t) => {
  const { call, signIn, upload, google, app } = await startServer(t);
  const boss = await signIn(BOSS);
  await call('POST', '/api/users', { token: boss, json: { username: 'up@example.com', role: 'content_uploader', password: PASSWORD } });
  const uploader = await signIn('up@example.com');
  const inAWeek = Date.now() + 7 * 24 * 60 * 60 * 1000;

  // An expiry can be chosen while uploading, or set later (also by content uploaders).
  const offer = await (await upload(boss, 'offer.jpg', crypto.randomBytes(300), 'image/jpeg')).json();
  const promo = await (await call('POST', '/api/media', {
    token: boss, body: crypto.randomBytes(400), headers: { 'content-type': 'image/jpeg', 'x-filename': 'promo.jpg', 'x-expires-at': String(inAWeek) },
  })).json();
  assert.equal(promo.expires_at, inAWeek);
  const set = await call('PATCH', `/api/media/${offer.id}`, { token: uploader, json: { expires_at: inAWeek } });
  assert.equal((await set.json()).expires_at, inAWeek);
  assert.equal((await call('PATCH', `/api/media/${offer.id}`, { token: boss, json: { expires_at: Date.now() - 1000 } })).status, 400);
  assert.equal((await call('PATCH', `/api/media/${offer.id}`, { token: boss, json: { expires_at: 'soon' } })).status, 400);

  // Both files play on a TV.
  const playlist = await (await call('POST', '/api/playlists', { token: boss, json: { name: 'Lobby', orientation: 'landscape', location_id: await lobbyId(call, boss) } })).json();
  await call('PUT', `/api/playlists/${playlist.id}/items`, { token: boss, json: { items: [{ media_id: offer.id }, { media_id: promo.id }] } });
  const tv = await (await call('POST', '/api/player/register', { json: {} })).json();
  await call('POST', '/api/devices/claim', { token: boss, json: { code: tv.pairing_code, location: 'Lobby', name: 'Lobby TV', playlist_id: playlist.id } });
  const before = await (await call('GET', '/api/player/playlist', { token: tv.token })).json();
  assert.deepEqual(before.items.map((i) => i.id), [offer.id, promo.id]);

  // The offer's date passes (pretend time moved on).
  app.locals.db.prepare(`UPDATE media SET expires_at = ? WHERE id = ?`).run(Date.now() - 1, offer.id);
  const beat = await (await call('POST', '/api/player/heartbeat', { token: tv.token, json: { app_version: '0.4.0' } })).json();
  assert.notEqual(beat.version, before.version); // the TV knows to update
  const after = await (await call('GET', '/api/player/playlist', { token: tv.token })).json();
  assert.deepEqual(after.items.map((i) => i.id), [promo.id]);
  assert.equal((await call('GET', `/media/${offer.id}`, { token: tv.token })).status, 404);
  assert.deepEqual((await (await call('GET', `/api/playlists/${playlist.id}`, { token: boss })).json()).items.map((i) => i.media_id), [promo.id]);

  // It's in "Expired and removed", Drive still has it, and syncing doesn't bring it back.
  const library = await (await call('POST', '/api/media/sync', { token: boss })).json();
  assert.deepEqual(library.items.map((m) => m.id), [promo.id]);
  assert.deepEqual(library.removed.map((m) => [m.id, m.removed_reason]), [[offer.id, 'expired']]);
  assert.equal(google.has(google.findByName('offer.jpg').id), true);
  assert.equal((await call('PUT', `/api/playlists/${playlist.id}/items`, { token: boss, json: { items: [{ media_id: offer.id }] } })).status, 400);

  // Restoring needs a new date (or none), and brings it back to the library only.
  assert.equal((await call('POST', `/api/media/${offer.id}/restore`, { token: boss, json: { expires_at: Date.now() - 5 } })).status, 400);
  const restored = await (await call('POST', `/api/media/${offer.id}/restore`, { token: boss, json: { expires_at: null } })).json();
  assert.equal(restored.expires_at, null);
  const back = await (await call('GET', '/api/media', { token: boss })).json();
  assert.deepEqual(back.items.map((m) => m.id).sort(), [offer.id, promo.id].sort());
  assert.deepEqual(back.removed, []);
  assert.equal((await (await call('GET', `/api/playlists/${playlist.id}`, { token: boss })).json()).item_count, 1);

  // Once a file is gone from Drive itself, it's gone from the removed list too.
  await call('DELETE', `/api/media/${offer.id}`, { token: boss });
  google.removeFile(google.findByName('offer.jpg').id);
  assert.deepEqual((await (await call('POST', '/api/media/sync', { token: boss })).json()).removed, []);
});

test('file start dates: not on screens before the start, but downloaded a day ahead', async (t) => {
  const { call, signIn, upload } = await startServer(t);
  const boss = await signIn(BOSS);
  const hour = 60 * 60 * 1000;
  const now = await (await upload(boss, 'now.jpg', crypto.randomBytes(100), 'image/jpeg')).json();
  const soon = await (await call('POST', '/api/media', {
    token: boss, body: crypto.randomBytes(200), headers: { 'content-type': 'image/jpeg', 'x-filename': 'soon.jpg', 'x-starts-at': String(Date.now() + 2 * hour) },
  })).json();
  const later = await (await upload(boss, 'later.jpg', crypto.randomBytes(300), 'image/jpeg')).json();
  assert.ok(soon.starts_at > Date.now());
  // Start in 3 days, end in 5: allowed. End before start: refused.
  assert.equal((await call('PATCH', `/api/media/${later.id}`, { token: boss, json: { starts_at: Date.now() + 3 * 24 * hour, expires_at: Date.now() + 5 * 24 * hour } })).status, 200);
  assert.equal((await call('PATCH', `/api/media/${later.id}`, { token: boss, json: { expires_at: Date.now() + 24 * hour } })).status, 400);

  const playlist = await (await call('POST', '/api/playlists', { token: boss, json: { name: 'Lobby', orientation: 'landscape', location_id: await lobbyId(call, boss) } })).json();
  await call('PUT', `/api/playlists/${playlist.id}/items`, { token: boss, json: { items: [now, soon, later].map((m) => ({ media_id: m.id })) } });
  const tv = await (await call('POST', '/api/player/register', { json: {} })).json();
  await call('POST', '/api/devices/claim', { token: boss, json: { code: tv.pairing_code, location: 'Lobby', name: 'Lobby TV', playlist_id: playlist.id } });
  const list = await (await call('GET', '/api/player/playlist', { token: tv.token })).json();
  assert.deepEqual(list.items.map((i) => i.id), [now.id]);
  assert.deepEqual(list.upcoming.map((i) => i.id), [soon.id]); // later.jpg is more than a day away

  // Once its start passes, it plays (and the version changes, so the TV updates).
  await call('PATCH', `/api/media/${soon.id}`, { token: boss, json: { starts_at: null } });
  const after = await (await call('GET', '/api/player/playlist', { token: tv.token })).json();
  assert.deepEqual(after.items.map((i) => i.id), [now.id, soon.id]);
  assert.notEqual(after.version, list.version);
});

test('locations: add, rename, working hours to the TV, and delete only when empty with the name typed', async (t) => {
  const { call, signIn } = await startServer(t);
  const boss = await signIn(BOSS);
  await call('POST', '/api/users', { token: boss, json: { username: 'up@example.com', role: 'content_uploader', password: PASSWORD } });
  const uploader = await signIn('up@example.com');

  const lobby = await (await call('POST', '/api/locations', { token: boss, json: { name: 'Main lobby' } })).json();
  assert.equal(lobby.hours_summary, 'Always on');
  assert.equal((await call('POST', '/api/locations', { token: boss, json: { name: 'Main lobby' } })).status, 409);
  assert.equal((await call('POST', '/api/locations', { token: boss, json: { name: ' ' } })).status, 400);
  assert.equal((await call('POST', '/api/locations', { token: uploader, json: { name: 'Back office' } })).status, 403);

  // A TV set up in the lobby gets the lobby's hours with its playlist.
  const tv = await (await call('POST', '/api/player/register', { json: {} })).json();
  await call('POST', '/api/devices/claim', { token: boss, json: { code: tv.pairing_code, name: 'Lobby TV', location: 'Main lobby' } });
  const before = await (await call('GET', '/api/player/playlist', { token: tv.token })).json();
  assert.equal(before.hours, null);
  const weekdays = { open: '08:00', close: '18:00' };
  const hours = { mon: weekdays, tue: weekdays, wed: weekdays, thu: weekdays, fri: weekdays, sat: { open: '10:00', close: '16:00' }, sun: null };
  assert.equal((await call('PATCH', `/api/locations/${lobby.id}`, { token: boss, json: { hours: { ...hours, mon: { open: '8am', close: '6pm' } } } })).status, 400);
  const saved = await (await call('PATCH', `/api/locations/${lobby.id}`, { token: boss, json: { hours } })).json();
  assert.equal(saved.hours_summary, 'Mon–Fri 08:00–18:00 · Sat 10:00–16:00 · Sun closed');
  const after = await (await call('GET', '/api/player/playlist', { token: tv.token })).json();
  assert.deepEqual(after.hours, hours);
  assert.notEqual(after.version, before.version);

  // Renaming moves its screens along; a location typed in the phone app is added automatically.
  await call('PATCH', `/api/locations/${lobby.id}`, { token: boss, json: { name: 'Lobby' } });
  const [screen] = await (await call('GET', '/api/devices', { token: boss })).json();
  assert.equal(screen.location, 'Lobby');
  assert.equal(screen.location_id, lobby.id);
  assert.equal(screen.hours_summary, saved.hours_summary);
  await call('PATCH', `/api/devices/${screen.id}`, { token: boss, json: { location: 'Café' } });
  const all = await (await call('GET', '/api/locations', { token: boss })).json();
  assert.deepEqual(all.locations.map((l) => [l.name, l.screens.length]), [['Café', 1], ['Lobby', 0]]);

  // Deleting needs the exact name, and an empty location.
  const cafe = all.locations.find((l) => l.name === 'Café');
  assert.equal((await call('DELETE', `/api/locations/${cafe.id}`, { token: boss, json: { confirm_name: 'cafe' } })).status, 400);
  const busy = await call('DELETE', `/api/locations/${cafe.id}`, { token: boss, json: { confirm_name: 'Café' } });
  assert.equal(busy.status, 409);
  assert.match((await busy.json()).error, /Lobby TV/);
  assert.equal((await call('DELETE', `/api/locations/${lobby.id}`, { token: boss, json: { confirm_name: 'Lobby' } })).status, 200);
  assert.equal((await call('GET', `/api/locations/${lobby.id}`, { token: boss })).status, 404);
});

test('working hours: open, closed, and past midnight', () => {
  const { isOpenAt, summarizeHours, checkHours } = require('../src/hours');
  const at = (iso) => Date.parse(iso);
  const day = { open: '08:00', close: '18:00' };
  const hours = { mon: day, tue: day, wed: day, thu: day, fri: { open: '18:00', close: '02:00' }, sat: null, sun: null };
  assert.equal(isOpenAt(null, at('2026-11-02T03:00:00Z'), 'UTC'), true); // always on
  assert.equal(isOpenAt(hours, at('2026-11-02T10:00:00Z'), 'UTC'), true); // Monday 10:00
  assert.equal(isOpenAt(hours, at('2026-11-02T18:00:00Z'), 'UTC'), false); // closes at 18:00
  assert.equal(isOpenAt(hours, at('2026-11-02T10:00:00Z'), 'Asia/Singapore'), false); // 18:00 in Singapore
  assert.equal(isOpenAt(hours, at('2026-11-07T01:30:00Z'), 'UTC'), true); // Friday night runs into Saturday
  assert.equal(isOpenAt(hours, at('2026-11-07T03:00:00Z'), 'UTC'), false);
  assert.equal(isOpenAt(hours, at('2026-11-08T12:00:00Z'), 'UTC'), false); // Sunday closed
  assert.equal(summarizeHours(hours), 'Mon–Thu 08:00–18:00 · Fri 18:00–02:00 · Sat–Sun closed');
  assert.match(checkHours({ mon: { open: '09:00', close: '09:00' } }).error, /same/);
});

test('notifications: Home Assistant hears when a screen is offline during working hours', async (t) => {
  const sent = [];
  let failing = false;
  const homeAssistant = {
    async listTargets() { return [{ id: 'mobile_app_pixel', name: 'Phone or tablet: pixel' }, { id: 'persistent_notification', name: 'bell' }]; },
    async send(target, message) { if (failing) throw new Error('down'); sent.push({ target, ...message }); },
  };
  const { call, signIn, app } = await startServer(t, { homeAssistant, monitorIntervalMs: 0 });
  const boss = await signIn(BOSS);
  const db = app.locals.db;
  const monday10 = Date.parse('2026-11-02T10:00:00Z');
  const minute = 60 * 1000;

  // Settings: pick the phone, and send a test.
  assert.deepEqual((await (await call('GET', '/api/settings/notify-targets', { token: boss })).json()).targets.map((x) => x.id), ['mobile_app_pixel', 'persistent_notification']);
  assert.equal((await call('POST', '/api/settings/test-notification', { token: boss })).status, 400); // nothing ticked yet
  assert.equal((await call('PATCH', '/api/settings', { token: boss, json: { notify_targets: ['not valid!'] } })).status, 400);
  const settings = await (await call('PATCH', '/api/settings', { token: boss, json: { notify_targets: ['mobile_app_pixel'] } })).json();
  assert.deepEqual(settings.notifications, { available: true, targets: ['mobile_app_pixel'] });
  assert.equal((await call('POST', '/api/settings/test-notification', { token: boss })).status, 200);
  assert.equal(sent.pop().target, 'mobile_app_pixel');

  // Two lobby screens, open Monday–Friday 08:00–18:00 (UTC TVs).
  const lobby = await (await call('POST', '/api/locations', { token: boss, json: { name: 'Main lobby' } })).json();
  const day = { open: '08:00', close: '18:00' };
  await call('PATCH', `/api/locations/${lobby.id}`, { token: boss, json: { hours: { mon: day, tue: day, wed: day, thu: day, fri: day, sat: null, sun: null } } });
  const screens = [];
  for (const name of ['Back wall', 'Front window']) {
    const tv = await (await call('POST', '/api/player/register', { json: {} })).json();
    await call('POST', '/api/devices/claim', { token: boss, json: { code: tv.pairing_code, name, location: 'Main lobby' } });
    await call('POST', '/api/player/heartbeat', { token: tv.token, json: { app_version: '0.4.0', time_zone: 'UTC', after_hours: 'standby' } });
    screens.push(tv);
  }
  const lastSeen = (name, ms) => db.prepare(`UPDATE devices SET last_seen = ? WHERE name = ?`).run(ms, name);
  lastSeen('Back wall', monday10);
  lastSeen('Front window', monday10);

  // 3 minutes of silence: nothing yet. 6 minutes: one notification.
  await app.locals.checkScreens(monday10 + 3 * minute);
  assert.equal(sent.length, 0);
  await app.locals.checkScreens(monday10 + 6 * minute);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].title, '2 screens are offline');
  assert.match(sent[0].message, /Back wall \(Main lobby\): last seen 10:00/);
  assert.equal(sent[0].data.url, '/hassio/ingress/local_kiosk_server');
  // It isn't repeated every minute.
  await app.locals.checkScreens(monday10 + 7 * minute);
  assert.equal(sent.length, 1);

  // One comes back.
  lastSeen('Back wall', monday10 + 8 * minute);
  await app.locals.checkScreens(monday10 + 8 * minute);
  assert.equal(sent[1].title, 'Back wall is back online');
  assert.equal(sent[1].data.tag, `kiosk-screen-${db.prepare(`SELECT id FROM devices WHERE name = 'Back wall'`).get().id}`);

  // Outside working hours (Monday 20:00, or Saturday), going quiet is expected.
  lastSeen('Back wall', monday10 + 9 * 60 * minute);
  await app.locals.checkScreens(monday10 + 10 * 60 * minute);
  assert.equal(sent.length, 2);
  // A screen that doesn't wake at Tuesday 08:00 is reported at 08:05, not at 08:00.
  const tuesday8 = Date.parse('2026-11-03T08:00:00Z');
  await app.locals.checkScreens(tuesday8 + minute);
  assert.equal(sent.length, 2);
  await app.locals.checkScreens(tuesday8 + 6 * minute);
  assert.equal(sent[2].title, 'Back wall is offline');

  // If Home Assistant can't be reached, it tries again next minute.
  lastSeen('Back wall', tuesday8 + 7 * minute);
  failing = true;
  await app.locals.checkScreens(tuesday8 + 7 * minute);
  failing = false;
  await app.locals.checkScreens(tuesday8 + 8 * minute);
  assert.equal(sent[3].title, 'Back wall is back online');
});

test('notifications: a whole site going quiet is reported as the site, not screen by screen', async (t) => {
  const sent = [];
  const homeAssistant = { async listTargets() { return []; }, async send(target, message) { sent.push(message); } };
  const { call, signIn, app } = await startServer(t, { homeAssistant, monitorIntervalMs: 0, siteName: 'Head office' });
  const boss = await signIn(BOSS);
  await call('PATCH', '/api/settings', { token: boss, json: { notify_targets: ['mobile_app_pixel'] } });
  for (const name of ['Branch 1', 'Branch 2']) {
    const tv = await (await call('POST', '/api/player/register', { json: {}, headers: { 'x-kiosk-site': 'Orchard branch' } })).json();
    await call('POST', '/api/devices/claim', { token: boss, json: { code: tv.pairing_code, location: 'Lobby', name } });
  }
  app.locals.db.prepare(`UPDATE devices SET last_seen = ?`).run(Date.now() - 10 * 60 * 1000);
  await app.locals.checkScreens();
  assert.equal(sent.length, 1);
  assert.match(sent[0].message, /Orchard branch: all 2 screens are offline/);
});

test('Home Assistant notify services are read from its API', async () => {
  const { createHomeAssistant } = require('../src/notify');
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push([init.method, url, init.headers.authorization, init.body]);
    return new Response(JSON.stringify(url.endsWith('/services')
      ? [{ domain: 'light', services: { turn_on: {} } }, { domain: 'notify', services: { send_message: {}, mobile_app_pixel_8: {}, persistent_notification: {} } }]
      : []), { status: 200 });
  };
  const ha = createHomeAssistant({ baseUrl: 'http://supervisor/core/api', token: 'secret', fetchImpl });
  assert.deepEqual(await ha.listTargets(), [
    { id: 'mobile_app_pixel_8', name: 'Phone or tablet: pixel 8' },
    { id: 'persistent_notification', name: 'Home Assistant notifications (the bell in the sidebar)' },
  ]);
  await ha.send('mobile_app_pixel_8', { title: 'Hi', message: 'There' });
  assert.deepEqual(calls[1].slice(0, 3), ['POST', 'http://supervisor/core/api/services/notify/mobile_app_pixel_8', 'Bearer secret']);
  await assert.rejects(ha.send('../../config', { title: 'x', message: 'y' }));
});

test('the notification link follows the add-on\'s name in Home Assistant', async () => {
  const { createHomeAssistant } = require('../src/notify');
  let asked = 0;
  let answer = () => new Response(JSON.stringify({ result: 'ok', data: { slug: 'a1b2c3d4_kiosk_server' } }), { status: 200 });
  const fetchImpl = async (url, init) => {
    asked++;
    assert.equal(url, 'http://supervisor/addons/self/info');
    assert.equal(init.headers.authorization, 'Bearer secret');
    return answer();
  };
  const make = () => createHomeAssistant({ baseUrl: 'http://supervisor/core/api', supervisorUrl: 'http://supervisor', token: 'secret', fetchImpl });

  // Installed from an add-on repository: the Supervisor says what it's called. Asked once.
  const fromStore = make();
  assert.equal(await fromStore.panelPath(), '/hassio/ingress/a1b2c3d4_kiosk_server');
  assert.equal(await fromStore.panelPath(), '/hassio/ingress/a1b2c3d4_kiosk_server');
  assert.equal(asked, 1);

  // The Supervisor can't be asked, or answers oddly: the hand-copied add-on's name is used.
  answer = () => new Response('no', { status: 403 });
  assert.equal(await make().panelPath(), '/hassio/ingress/local_kiosk_server');
  answer = () => new Response(JSON.stringify({ data: { slug: '../../evil' } }), { status: 200 });
  assert.equal(await make().panelPath(), '/hassio/ingress/local_kiosk_server');
  answer = () => { throw new Error('down'); };
  assert.equal(await make().panelPath(), '/hassio/ingress/local_kiosk_server');
  const outside = createHomeAssistant({ baseUrl: 'http://ha/api', token: 'secret', fetchImpl });
  assert.equal(await outside.panelPath(), '/hassio/ingress/local_kiosk_server');
});

test('the Google key can be added on the Settings page, and is never sent back', async (t) => {
  const keyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-key-'));
  t.after(() => fs.rmSync(keyDir, { recursive: true, force: true }));
  const googleKeyFile = path.join(keyDir, 'google-key.json');
  const { call, signIn, google } = await startServer(t, { googleKeyFile });
  const boss = await signIn(BOSS);
  const put = (key, token = boss) => call('PUT', '/api/settings/google-key', { token, json: { key } });

  let settings = await (await call('GET', '/api/settings', { token: boss })).json();
  assert.deepEqual(settings.google_key, { present: true, email: 'robot@test.iam.gserviceaccount.com', can_change: true, added_here: false });

  // Things that aren't a key are turned away with a reason, and nothing is saved.
  for (const bad of ['', 'hello', '[]', JSON.stringify({ type: 'authorized_user' }), JSON.stringify({ type: 'service_account', client_email: 'a@b.c' })]) {
    const res = await put(bad);
    assert.equal(res.status, 400);
    assert.ok((await res.json()).error.length > 10);
  }
  assert.equal(fs.existsSync(googleKeyFile), false);

  const key = { type: 'service_account', project_id: 'p', client_email: 'new-robot@p.iam.gserviceaccount.com', private_key: '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n' };
  const saved = await put(JSON.stringify(key));
  assert.equal(saved.status, 200);
  const text = await saved.text();
  assert.doesNotMatch(text, /PRIVATE KEY/);
  settings = JSON.parse(text);
  assert.deepEqual(settings.google_key, { present: true, email: 'new-robot@p.iam.gserviceaccount.com', can_change: true, added_here: true });
  assert.equal(google.keyEmail(), 'new-robot@p.iam.gserviceaccount.com');
  assert.equal(JSON.parse(fs.readFileSync(googleKeyFile, 'utf8')).client_email, 'new-robot@p.iam.gserviceaccount.com');
  if (process.platform !== 'win32') assert.equal(fs.statSync(googleKeyFile).mode & 0o077, 0);

  // Only Spongebob (superadmin) may change it.
  await call('POST', '/api/users', { token: boss, json: { username: 'uploader@example.com', role: 'content_uploader', password: PASSWORD } });
  const uploader = await signIn('uploader@example.com');
  assert.equal((await put(JSON.stringify(key), uploader)).status, 403);
});

test('without a place to keep it, the Google key can\'t be changed on the page', async (t) => {
  const { call, signIn } = await startServer(t);
  const boss = await signIn(BOSS);
  const settings = await (await call('GET', '/api/settings', { token: boss })).json();
  assert.equal(settings.google_key.can_change, false);
  assert.equal((await call('PUT', '/api/settings/google-key', { token: boss, json: { key: '{}' } })).status, 400);
});

test('Drive problems are explained in plain words', () => {
  const { explainDriveError, createGoogle } = require('../src/google');
  const robot = 'robot@p.iam.gserviceaccount.com';
  assert.match(explainDriveError(Object.assign(new Error('File not found: 1_abc.'), { code: 404, status: 404 }), robot), /share the folder with robot@p\.iam\.gserviceaccount\.com as Editor/);
  assert.match(explainDriveError(Object.assign(new Error('Service Accounts do not have storage quota.'), { status: 403, errors: [{ reason: 'storageQuotaExceeded' }] }), robot), /no storage of its own/);
  assert.match(explainDriveError(Object.assign(new Error('Google Drive API has not been used in project 1 before or it is disabled.'), { status: 403 }), robot), /Enable "Google Drive API"/);
  assert.match(explainDriveError(Object.assign(new Error('invalid_grant: Invalid JWT Signature.'), { status: 400 }), robot), /didn't accept the key/);
  assert.match(explainDriveError(Object.assign(new Error('nope'), { status: 403 }), null), /client_email in the key file/);
  assert.match(explainDriveError(new Error('getaddrinfo ENOTFOUND'), robot), /Could not reach Google Drive/);

  // The real client starts without a key and says so until one is set.
  const google = createGoogle({ webClientId: 'w', folderId: 'f' });
  assert.equal(google.keyEmail(), null);
  return assert.rejects(google.listFolder(), (err) => {
    assert.equal(err.code, 'NO_GOOGLE_KEY');
    assert.match(explainDriveError(err, null), /Settings → Google key/);
    return true;
  });
});

test('a Drive folder the server can\'t see is explained on the page, not just "unreachable"', async (t) => {
  const { call, signIn, google } = await startServer(t);
  const boss = await signIn(BOSS);
  google.listFolder = async () => { throw Object.assign(new Error('File not found: 1_abc.'), { code: 404, status: 404 }); };
  const res = await call('POST', '/api/settings/test-drive', { token: boss });
  assert.equal(res.status, 502);
  assert.match((await res.json()).error, /share the folder with robot@test\.iam\.gserviceaccount\.com/);
  const library = await (await call('GET', '/api/media', { token: boss })).json();
  assert.match(library.sync_error, /can't find the Drive folder.*Showing the last known list\./);
});

test('a relay\'s main server address gets port 3000 when none is typed', () => {
  const { normalizeMainUrl } = require('../src/relay');
  assert.equal(normalizeMainUrl('100.65.116.39'), 'http://100.65.116.39:3000');
  assert.equal(normalizeMainUrl(' http://100.65.116.39/ '), 'http://100.65.116.39:3000');
  assert.equal(normalizeMainUrl('100.65.116.39:3000'), 'http://100.65.116.39:3000');
  assert.equal(normalizeMainUrl('homeassistant.tail1234.ts.net:8123'), 'http://homeassistant.tail1234.ts.net:8123');
  assert.equal(normalizeMainUrl('https://kiosk.example.com'), 'https://kiosk.example.com');
  assert.equal(normalizeMainUrl(''), '');
});

test('a relay says why it can\'t reach the main server', async (t) => {
  const { whyUnreachable, createRelay } = require('../src/relay');
  const failed = (code) => Object.assign(new TypeError('fetch failed'), { cause: { code } });
  assert.match(whyUnreachable(failed('ECONNREFUSED')), /nothing is listening.*:3000/);
  assert.match(whyUnreachable(failed('EHOSTUNREACH')), /userspace networking/);
  assert.match(whyUnreachable(Object.assign(new Error('timed out'), { name: 'TimeoutError' })), /userspace networking/);
  assert.match(whyUnreachable(failed('ENOTFOUND')), /Tailscale address/);
  assert.match(whyUnreachable(new Error('odd')), /Can't reach it/);

  // A real relay pointed at a port with nothing on it reports the reason on its status page.
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-relay-'));
  const closed = await new Promise((resolve) => {
    const probe = require('node:net').createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
  const relay = createRelay({ mainUrl: `http://127.0.0.1:${closed}`, siteName: 'Branch', dataDir, log: () => {}, pruneIntervalMs: 0 });
  const server = await new Promise((resolve) => { const s = relay.listen(0, () => resolve(s)); });
  t.after(async () => { await new Promise((resolve) => server.close(resolve)); fs.rmSync(dataDir, { recursive: true, force: true }); });
  const status = await (await fetch(`http://127.0.0.1:${server.address().port}/api/relay/status`)).json();
  assert.equal(status.main.reachable, false);
  assert.match(status.main.reason, /nothing is listening/);
});

// A TV at a site: relays add the X-Kiosk-Site header; no header means this server's own site.
async function addScreen(call, boss, { name, site = null, orientation = 'landscape', appVersion = '0.5.0', ...rest }) {
  const headers = site ? { 'x-kiosk-site': site } : {};
  const tv = await (await call('POST', '/api/player/register', { json: { app_version: appVersion }, headers: { ...headers } })).json();
  const claimed = await (await call('POST', '/api/devices/claim', { token: boss, json: { code: tv.pairing_code, name, orientation, location: 'Lobby', ...rest } })).json();
  const playlist = async () => (await call('GET', '/api/player/playlist', { token: tv.token, headers: { ...headers } })).json();
  return { ...tv, id: claimed.id, view: claimed, playlist };
}

test('a landscape screen can be mounted upside down, if its TV app is new enough', async (t) => {
  const { call, signIn } = await startServer(t);
  const boss = await signIn(BOSS);
  const tv = await addScreen(call, boss, { name: 'Ceiling', flipped: true });
  assert.deepEqual([tv.view.orientation, tv.view.flipped, tv.view.can_flip], ['landscape', true, true]);
  // Apps from before this still read "orientation"; the flip travels beside it.
  const sent = await tv.playlist();
  assert.deepEqual([sent.orientation, sent.flipped], ['landscape', true]);

  // Turning it on its side clears the flip; only landscape can be upside down.
  const side = await (await call('PATCH', `/api/devices/${tv.id}`, { token: boss, json: { orientation: 'portrait_left' } })).json();
  assert.deepEqual([side.orientation, side.flipped], ['portrait_left', false]);
  assert.equal((await (await call('PATCH', `/api/devices/${tv.id}`, { token: boss, json: { flipped: true } })).json()).flipped, false);
  const back = await (await call('PATCH', `/api/devices/${tv.id}`, { token: boss, json: { orientation: 'landscape', flipped: true } })).json();
  assert.equal(back.flipped, true);
  assert.notEqual((await tv.playlist()).version, sent.version);
  assert.equal((await call('PATCH', `/api/devices/${tv.id}`, { token: boss, json: { flipped: 'yes' } })).status, 400);

  const old = await addScreen(call, boss, { name: 'Old box', appVersion: '0.4.0' });
  assert.equal(old.view.can_flip, false);
});


test('every location has an automatic Landscape and Portrait playlist, and screens follow the one that fits', async (t) => {
  const { call, signIn, upload } = await startServer(t, { siteName: 'Main Centre' });
  const boss = await signIn(BOSS);
  const wide = await (await upload(boss, 'wide.jpg', crypto.randomBytes(100), 'image/jpeg')).json();
  const tall = await (await upload(boss, 'tall.jpg', crypto.randomBytes(100), 'image/jpeg')).json();
  const location = async (name) => (await (await call('POST', '/api/locations', { token: boss, json: { name } })).json()).id;
  const qoltured = await location('Qoltured');
  const linsy = await location('Linsy');
  assert.equal((await call('POST', '/api/locations', { token: boss, json: { name: 'qoltured' } })).status, 409); // one list, one of each name

  // With no screens anywhere, each location already has its two, and the main server has none of its own.
  let list = await (await call('GET', '/api/playlists', { token: boss })).json();
  assert.deepEqual(list.map((p) => [p.location, p.name, p.auto, p.location_id]), [
    ['Linsy', 'Landscape', true, linsy], ['Linsy', 'Portrait', true, linsy],
    ['Qoltured', 'Landscape', true, qoltured], ['Qoltured', 'Portrait', true, qoltured],
  ]);
  const at = (loc, name) => list.find((p) => p.location === loc && p.name === name);

  // A screen is in a location whichever Home Assistant it connects through: this one came in through a relay.
  const window_ = await addScreen(call, boss, { name: 'Front window', site: 'Qoltured relay', location: 'Qoltured' });
  const totem = await addScreen(call, boss, { name: 'Totem', orientation: 'portrait_left', location: 'Qoltured' });
  const counter = await addScreen(call, boss, { name: 'Counter', location: 'Linsy' });
  assert.deepEqual([window_.view.playlist_id, window_.view.playlist_auto, window_.view.playlist_name], [null, true, 'Landscape']);
  assert.equal(window_.view.location_id, qoltured);
  assert.equal(totem.view.playlist_name, 'Portrait');
  assert.equal((await (await call('GET', '/api/locations', { token: boss })).json()).locations.length, 2); // the relay made no third location

  // Filling Qoltured's playlists reaches Qoltured's screens only.
  await call('PUT', `/api/playlists/${at('Qoltured', 'Landscape').id}/items`, { token: boss, json: { items: [{ media_id: wide.id }] } });
  await call('PUT', `/api/playlists/${at('Qoltured', 'Portrait').id}/items`, { token: boss, json: { items: [{ media_id: tall.id }] } });
  assert.deepEqual((await window_.playlist()).items.map((i) => i.id), [wide.id]);
  assert.deepEqual((await totem.playlist()).items.map((i) => i.id), [tall.id]);
  assert.deepEqual((await counter.playlist()).items, []);
  list = await (await call('GET', '/api/playlists', { token: boss })).json();
  assert.deepEqual(at('Qoltured', 'Landscape').devices.map((d) => d.name), ['Front window']);
  assert.deepEqual(at('Linsy', 'Landscape').devices.map((d) => d.name), ['Counter']);

  // Turned on its side, a screen moves to Portrait; moved to Linsy, it follows Linsy.
  const before = (await window_.playlist()).version;
  await call('PATCH', `/api/devices/${window_.id}`, { token: boss, json: { orientation: 'portrait_right' } });
  const turned = await window_.playlist();
  assert.deepEqual(turned.items.map((i) => i.id), [tall.id]);
  assert.notEqual(turned.version, before);
  await call('PATCH', `/api/devices/${window_.id}`, { token: boss, json: { orientation: 'landscape', location: 'Linsy' } });
  assert.deepEqual((await window_.playlist()).items, []);
  await call('PATCH', `/api/devices/${window_.id}`, { token: boss, json: { location: 'Qoltured' } });

  // The automatic two can't be renamed, reshaped, moved or deleted.
  const auto = at('Qoltured', 'Landscape');
  assert.equal((await call('PATCH', `/api/playlists/${auto.id}`, { token: boss, json: { name: 'Mine' } })).status, 409);
  assert.equal((await call('PATCH', `/api/playlists/${auto.id}`, { token: boss, json: { orientation: 'portrait' } })).status, 409);
  assert.equal((await call('PATCH', `/api/playlists/${auto.id}`, { token: boss, json: { location_id: linsy } })).status, 409);
  assert.equal((await call('DELETE', `/api/playlists/${auto.id}`, { token: boss })).status, 409);

  // An extra playlist belongs to a location, and one screen can be pinned to it.
  assert.equal((await call('POST', '/api/playlists', { token: boss, json: { name: 'X', orientation: 'landscape' } })).status, 400);
  assert.equal((await call('POST', '/api/playlists', { token: boss, json: { name: 'X', orientation: 'landscape', location_id: 999 } })).status, 400);
  const menu = await (await call('POST', '/api/playlists', { token: boss, json: { name: 'Menu board', orientation: 'landscape', location_id: qoltured } })).json();
  assert.deepEqual([menu.location, menu.auto, menu.unassigned], ['Qoltured', false, false]);
  await call('PUT', `/api/playlists/${menu.id}/items`, { token: boss, json: { items: [{ media_id: tall.id }, { media_id: wide.id }] } });
  const pinned = await (await call('PATCH', `/api/devices/${window_.id}`, { token: boss, json: { playlist_id: menu.id } })).json();
  assert.deepEqual([pinned.playlist_id, pinned.playlist_auto, pinned.playlist_name], [menu.id, false, 'Menu board']);
  assert.deepEqual((await window_.playlist()).items.map((i) => i.id), [tall.id, wide.id]);
  list = await (await call('GET', '/api/playlists', { token: boss })).json();
  assert.deepEqual(at('Qoltured', 'Landscape').devices, []);
  assert.equal((await call('DELETE', `/api/playlists/${menu.id}`, { token: boss })).status, 409); // still on Front window
  const back = await (await call('PATCH', `/api/devices/${window_.id}`, { token: boss, json: { playlist_id: null } })).json();
  assert.deepEqual([back.playlist_id, back.playlist_auto, back.playlist_name], [null, true, 'Landscape']);

  // Renaming a location keeps its playlists and screens.
  await call('PATCH', `/api/locations/${qoltured}`, { token: boss, json: { name: 'Qoltured Cafe' } });
  list = await (await call('GET', '/api/playlists', { token: boss })).json();
  assert.deepEqual(at('Qoltured Cafe', 'Landscape').devices.map((d) => d.name), ['Front window']);
  assert.deepEqual((await window_.playlist()).items.map((i) => i.id), [wide.id]);

  // Deleting an emptied location: its automatic two go, an extra is kept without a location.
  for (const tv of [window_, totem]) await call('PATCH', `/api/devices/${tv.id}`, { token: boss, json: { location: 'Linsy' } });
  assert.equal((await call('DELETE', `/api/locations/${qoltured}`, { token: boss, json: { confirm_name: 'Qoltured Cafe' } })).status, 200);
  list = await (await call('GET', '/api/playlists', { token: boss })).json();
  assert.deepEqual(list.map((p) => [p.location, p.name, p.unassigned]), [
    ['Linsy', 'Landscape', false], ['Linsy', 'Portrait', false], [null, 'Menu board', true],
  ]);
  // ...and can be moved to another location.
  const moved = await (await call('PATCH', `/api/playlists/${menu.id}`, { token: boss, json: { location_id: linsy } })).json();
  assert.deepEqual([moved.location, moved.unassigned], ['Linsy', false]);
});

test('a screen has to be in a location', async (t) => {
  const { call, signIn } = await startServer(t);
  const boss = await signIn(BOSS);
  const tv = await (await call('POST', '/api/player/register', { json: { app_version: '0.5.0' } })).json();
  const claim = (json) => call('POST', '/api/devices/claim', { token: boss, json: { code: tv.pairing_code, name: 'TV', ...json } });
  for (const bad of [{}, { location: '' }, { location: '   ' }, { location: null }]) {
    const res = await claim(bad);
    assert.equal(res.status, 400);
    assert.match((await res.json()).error, /Choose a location/);
  }
  // A new name typed on the phone makes the location.
  const added = await (await claim({ location: 'Lobby' })).json();
  assert.equal(added.location, 'Lobby');
  assert.equal(added.playlist_name, 'Landscape');
  // It can be moved, but not taken out of every location.
  assert.equal((await call('PATCH', `/api/devices/${added.id}`, { token: boss, json: { location: null } })).status, 400);
  assert.equal((await call('PATCH', `/api/devices/${added.id}`, { token: boss, json: { name: 'Renamed' } })).status, 200);
});

// An install as it was: tables filled by hand before the server starts.
function oldInstall(t, fill) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-old-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const { openDatabase, setSetting } = require('../src/db');
  const db = openDatabase(dataDir);
  const now = Date.now();
  fill({
    db,
    setSetting: (key, value) => setSetting(db, key, value),
    location: (site, name) => db.prepare(`INSERT INTO locations (site, name, created_at) VALUES (?, ?, ?)`).run(site, name, now).lastInsertRowid,
    playlist: (name, orientation, extra = {}) => db.prepare(`INSERT INTO playlists (name, orientation, site, auto, created_at) VALUES (?, ?, ?, ?, ?)`)
      .run(name, orientation, extra.site ?? null, extra.auto ? 1 : 0, now).lastInsertRowid,
    item: (playlistId, mediaId) => db.prepare(`INSERT INTO playlist_items (playlist_id, media_id, position) VALUES (?, ?, 0)`).run(playlistId, mediaId),
    media: (name) => db.prepare(`INSERT INTO media (drive_file_id, filename, type, mime, size, md5, created_at) VALUES (?, ?, 'image', 'image/jpeg', 1, 'x', ?)`)
      .run(`drive-${name}`, name, now).lastInsertRowid,
    screen: (name, site, location, orientation, playlistId) => db.prepare(
      `INSERT INTO devices (token, name, site, location, orientation, playlist_id, claimed, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?)`
    ).run(`tok-${name}`, name, site, location, orientation, playlistId, now),
  });
  db.close();
  return dataDir;
}

test('playlists from 0.5: a site\'s playlists are dropped when it has several locations', async (t) => {
  let extra;
  const dataDir = oldInstall(t, (old) => {
    old.setSetting('playlists_by_site', 1);
    old.location('Main Centre', 'Qoltured');
    old.location('Main Centre', 'Linsy');
    const filled = old.playlist('Landscape', 'landscape', { site: 'Main Centre', auto: true });
    old.item(filled, old.media('a.jpg'));
    old.playlist('Portrait', 'portrait', { site: 'Main Centre', auto: true });
    extra = old.playlist('Menu board', 'landscape', { site: 'Main Centre' });
    old.screen('Cafe', 'Main Centre', 'Qoltured', 'landscape', extra);
    old.playlist('Spare', 'landscape', { site: 'Main Centre' });
  });
  const { call, signIn } = await startServer(t, { dataDir, siteName: 'Main Centre' });
  const boss = await signIn(BOSS);
  const list = await (await call('GET', '/api/playlists', { token: boss })).json();
  // The main centre's own two are gone (even the filled one); each location has a fresh, empty pair.
  assert.deepEqual(list.filter((p) => p.auto).map((p) => [p.location, p.name, p.item_count]), [
    ['Linsy', 'Landscape', 0], ['Linsy', 'Portrait', 0], ['Qoltured', 'Landscape', 0], ['Qoltured', 'Portrait', 0],
  ]);
  // An extra a screen was pinned to moves to that screen's location; an unused one is kept as "older".
  assert.deepEqual(list.filter((p) => !p.auto).map((p) => [p.location, p.name, p.unassigned, p.devices.map((d) => d.name)]), [
    ['Qoltured', 'Menu board', false, ['Cafe']], [null, 'Spare', true, []],
  ]);
  assert.equal(list.find((p) => p.name === 'Menu board').id, Number(extra));
});

test('playlists from 0.5: a site with one location hands its playlists to it', async (t) => {
  let filled;
  const dataDir = oldInstall(t, (old) => {
    old.setSetting('playlists_by_site', 1);
    old.location('', 'Lobby');
    filled = old.playlist('Landscape', 'landscape', { site: '', auto: true });
    old.item(filled, old.media('a.jpg'));
    old.playlist('Portrait', 'portrait', { site: '', auto: true });
    old.screen('TV', null, 'Lobby', 'landscape', null);
  });
  const { call, signIn } = await startServer(t, { dataDir });
  const boss = await signIn(BOSS);
  const list = await (await call('GET', '/api/playlists', { token: boss })).json();
  assert.deepEqual(list.map((p) => [p.location, p.name, p.auto, p.item_count, p.devices.map((d) => d.name)]), [
    ['Lobby', 'Landscape', true, 1, ['TV']], ['Lobby', 'Portrait', true, 0, []],
  ]);
  assert.equal(list[0].id, Number(filled)); // the same playlist, so the TV keeps playing it
});

test('playlists from before 0.5: the ones in use become each location\'s automatic playlists', async (t) => {
  let main, promo, unused;
  const dataDir = oldInstall(t, (old) => {
    old.location('', 'Lobby');
    main = old.playlist('Main loop', 'landscape');
    promo = old.playlist('Promo', 'landscape');
    unused = old.playlist('Old ideas', 'portrait');
    old.screen('A', null, 'Lobby', 'landscape', main);
    old.screen('B', null, 'Lobby', 'landscape', main);
    old.screen('C', null, 'Lobby', 'landscape', promo);
    old.screen('D', null, null, 'landscape', null); // never given a location
  });
  const { call, signIn } = await startServer(t, { dataDir });
  const boss = await signIn(BOSS);
  const list = await (await call('GET', '/api/playlists', { token: boss })).json();
  const row = (id) => list.find((p) => p.id === Number(id));
  assert.deepEqual([row(main).location, row(main).name, row(main).auto, row(main).devices.map((d) => d.name)], ['Lobby', 'Landscape', true, ['A', 'B']]);
  assert.deepEqual([row(promo).location, row(promo).name, row(promo).auto, row(promo).devices.map((d) => d.name)], ['Lobby', 'Promo', false, ['C']]);
  assert.deepEqual([row(unused).unassigned, row(unused).location], [true, null]);
  // A screen with no location has nothing to play until it is given one.
  const devices = await (await call('GET', '/api/devices', { token: boss })).json();
  const d = devices.find((x) => x.name === 'D');
  assert.deepEqual([d.location, d.playlist_name, d.playing_playlist_id], [null, null, null]);
});

test('Sound: off by default for every screen, and turned on from Settings', async (t) => {
  const { call, signIn } = await startServer(t);
  const boss = await signIn(BOSS);
  const tv = await addScreen(call, boss, { name: 'Lobby' });
  const settings = async () => (await call('GET', '/api/settings', { token: boss })).json();
  assert.equal((await settings()).sound.on, false);
  assert.equal((await tv.playlist()).sound, false);

  assert.equal((await call('PATCH', '/api/settings', { token: boss, json: { play_sound: 'yes' } })).status, 400);
  assert.equal((await call('PATCH', '/api/settings', { token: boss, json: { play_sound: true } })).status, 200);
  assert.equal((await settings()).sound.on, true);
  assert.equal((await tv.playlist()).sound, true);
});

test('Reset sync: Spongebob asks, the TV gets it with its playlist, reports progress, and it finishes', async (t) => {
  const { call, signIn } = await startServer(t);
  const boss = await signIn(BOSS);
  await call('POST', '/api/users', { token: boss, json: { username: 'patrick', role: 'system_manager', password: PASSWORD } });
  const patrick = await signIn('patrick');
  const tv = await addScreen(call, boss, { name: 'Lobby' });
  const beat = (json) => call('POST', '/api/player/heartbeat', { token: tv.token, json });
  const view = async () => (await (await call('GET', '/api/devices', { token: boss })).json()).find((d) => d.id === tv.id);

  // An app from before 0.11.0 can't do it.
  assert.equal((await call('POST', `/api/devices/${tv.id}/resync`, { token: boss })).status, 409);
  await beat({ version_code: 10, android_sdk: 30, can_install_apps: true });
  assert.deepEqual((await view()).app.android_sdk, 30);

  // Only Spongebob.
  assert.equal((await call('POST', `/api/devices/${tv.id}/resync`, { token: patrick })).status, 403);
  const started = await (await call('POST', `/api/devices/${tv.id}/resync`, { token: boss })).json();
  assert.equal(started.resync.step, 'waiting');
  const id = (await tv.playlist()).actions.resync;
  assert.match(id, /^[0-9a-f]{16}$/);

  // A report for another request is ignored; the right one shows on the card.
  await beat({ resync: { id: 'other', step: 'done' } });
  assert.equal((await view()).resync.step, 'waiting');
  await beat({ resync: { id, step: 'downloading', done: 2, total: 5 } });
  assert.deepEqual([(await view()).resync.step, (await view()).resync.done, (await view()).resync.total], ['downloading', 2, 5]);
  assert.equal((await tv.playlist()).actions.resync, id, 'still asked for until it is done');

  await beat({ resync: { id, step: 'done' } });
  assert.equal((await view()).resync.step, 'done');
  assert.equal((await tv.playlist()).actions.resync, null);
});

test('App updates: the TV app that came with the server, offered to screens that can take it', async (t) => {
  const appDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-app-'));
  t.after(() => fs.rmSync(appDir, { recursive: true, force: true }));
  const apk = crypto.randomBytes(4096);
  fs.writeFileSync(path.join(appDir, 'kiosk-player.apk'), apk);
  fs.writeFileSync(path.join(appDir, 'kiosk-player.json'), JSON.stringify({ version: '0.11.1', version_code: 11 }));
  const { call, signIn } = await startServer(t, { playerAppDir: appDir });
  const boss = await signIn(BOSS);
  const lobby = await addScreen(call, boss, { name: 'Lobby' });
  const counter = await addScreen(call, boss, { name: 'Counter' });
  const old = await addScreen(call, boss, { name: 'Old box' });
  const beat = (tv, json) => call('POST', '/api/player/heartbeat', { token: tv.token, json });
  const view = async (tv) => (await (await call('GET', '/api/devices', { token: boss })).json()).find((d) => d.id === tv.id);
  await beat(lobby, { version_code: 10, app_version: '0.11.0', android_sdk: 31, can_install_apps: true });
  await beat(counter, { version_code: 10, app_version: '0.11.0', android_sdk: 30, can_install_apps: false });

  const v = await view(lobby);
  assert.deepEqual([v.app.update_available, v.app.latest.version], [true, '0.11.1']);
  assert.equal((await view(old)).app.update_available, false, 'an app from before 0.11.0 is updated by hand once');

  // Not allowed to install apps yet, or too old: refused with a reason.
  assert.match((await (await call('POST', `/api/devices/${counter.id}/update`, { token: boss })).json()).error, /Install unknown apps/);
  assert.equal((await call('POST', `/api/devices/${old.id}/update`, { token: boss })).status, 409);

  // Update all starts only the screens that can take it.
  assert.deepEqual(await (await call('POST', '/api/devices/update-all', { token: boss })).json(), { started: 1 });
  const action = (await lobby.playlist()).actions.update;
  assert.equal(action.version_code, 11);
  assert.equal(action.sha256, crypto.createHash('sha256').update(apk).digest('hex'));
  assert.equal(action.size, apk.length);

  // The file itself, for that TV only.
  const file = await call('GET', action.url, { token: lobby.token });
  assert.equal(file.status, 200);
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), apk);
  assert.equal((await call('GET', action.url)).status, 401);

  await beat(lobby, { update: { id: action.id, step: 'installing' } });
  assert.equal((await view(lobby)).app.update.step, 'installing');
  // The new app checks in with the new build number: done.
  await beat(lobby, { version_code: 11, app_version: '0.11.1' });
  const after = await view(lobby);
  assert.deepEqual([after.app.update.step, after.app.update_available], ['done', false]);
  assert.equal((await lobby.playlist()).actions.update, null);
});

test('App updates: a server without the TV app offers none', async (t) => {
  const { call, signIn } = await startServer(t);
  const boss = await signIn(BOSS);
  const tv = await addScreen(call, boss, { name: 'Lobby' });
  await call('POST', '/api/player/heartbeat', { token: tv.token, json: { version_code: 10, can_install_apps: true } });
  assert.equal((await call('POST', `/api/devices/${tv.id}/update`, { token: boss })).status, 409);
  assert.equal((await call('GET', '/api/player/app.apk', { token: tv.token })).status, 404);
});

test('App updates reach TVs behind a relay: the app file comes through whole', async (t) => {
  const appDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-app-'));
  t.after(() => fs.rmSync(appDir, { recursive: true, force: true }));
  const apk = crypto.randomBytes(300_000);
  fs.writeFileSync(path.join(appDir, 'kiosk-player.apk'), apk);
  fs.writeFileSync(path.join(appDir, 'kiosk-player.json'), JSON.stringify({ version: '0.11.1', version_code: 11 }));
  const { call, signIn, base } = await startServer(t, { siteName: 'Head office', playerAppDir: appDir });
  const boss = await signIn(BOSS);
  const relayDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-relay-'));
  const relayApp = createRelay({ mainUrl: base, siteName: 'Orchard branch', dataDir: relayDir, log: () => {}, pruneIntervalMs: 0 });
  const relayServer = await new Promise((resolve) => { const s = relayApp.listen(0, () => resolve(s)); });
  t.after(async () => {
    await new Promise((resolve) => relayServer.close(resolve));
    fs.rmSync(relayDir, { recursive: true, force: true });
  });
  const relay = `http://127.0.0.1:${relayServer.address().port}`;
  const tv = await (await fetch(`${relay}/api/player/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).json();
  await call('POST', '/api/devices/claim', { token: boss, json: { code: tv.pairing_code, location: 'Lobby', name: 'Branch TV' } });
  const got = await fetch(`${relay}/api/player/app.apk`, { headers: { authorization: `Bearer ${tv.token}` } });
  assert.equal(got.status, 200);
  assert.deepEqual(Buffer.from(await got.arrayBuffer()), apk);
  assert.equal((await fetch(`${relay}/api/player/app.apk`)).status, 401);
});

test('0.13.0 behind a relay: the Windows installer comes through whole, and so does a screenshot', async (t) => {
  const appDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-winapp-'));
  t.after(() => fs.rmSync(appDir, { recursive: true, force: true }));
  const exe = crypto.randomBytes(400_000);
  fs.writeFileSync(path.join(appDir, 'setup.exe'), exe);
  const ready = { version: '0.13.1', size: exe.length, sha256: crypto.createHash('sha256').update(exe).digest('hex'), file: path.join(appDir, 'setup.exe') };
  const windowsApp = { version: '0.13.1', ready, problem: null, fetch: async () => ready };
  const { call, signIn, base } = await startServer(t, { siteName: 'Head office', windowsApp });
  const boss = await signIn(BOSS);
  const relayDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-relay-'));
  const relayApp = createRelay({ mainUrl: base, siteName: 'Orchard branch', dataDir: relayDir, log: () => {}, pruneIntervalMs: 0 });
  const relayServer = await new Promise((resolve) => { const s = relayApp.listen(0, () => resolve(s)); });
  t.after(async () => {
    await new Promise((resolve) => relayServer.close(resolve));
    fs.rmSync(relayDir, { recursive: true, force: true });
  });
  const relay = `http://127.0.0.1:${relayServer.address().port}`;
  const pc = await (await fetch(`${relay}/api/player/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'browser', app_version: '0.13.0' }) })).json();
  const added = await (await call('POST', '/api/devices/claim', { token: boss, json: { code: pc.pairing_code, location: 'Lobby', name: 'Branch PC' } })).json();
  const auth = { authorization: `Bearer ${pc.token}` };
  const got = await fetch(`${relay}/api/player/windows-app.exe`, { headers: auth });
  assert.equal(got.status, 200);
  assert.deepEqual(Buffer.from(await got.arrayBuffer()), exe);

  // A picture of about 1 MB, through the relay.
  await call('POST', `/api/devices/${added.id}/screenshot`, { token: boss });
  const list = await (await fetch(`${relay}/api/player/playlist`, { headers: auth })).json();
  const picture = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), crypto.randomBytes(1_000_000)]);
  const sent = await fetch(`${relay}/api/player/screenshot/${list.actions.screenshot}`, {
    method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ jpeg: picture.toString('base64') }),
  });
  assert.equal(sent.status, 200);
  const back = await call('GET', `/api/devices/${added.id}/screenshot.jpg`, { token: boss });
  assert.deepEqual(Buffer.from(await back.arrayBuffer()), picture);
});

test('a TV waiting to be added says how its picture is turned, for the Add dialog', async (t) => {
  const { call, signIn } = await startServer(t);
  const boss = await signIn(BOSS);
  const tv = await (await call('POST', '/api/player/register', { json: {} })).json();
  await call('GET', '/api/player/status?mounting=portrait_left', { token: tv.token });
  let [waiting] = await (await call('GET', '/api/devices/waiting', { token: boss })).json();
  assert.equal(waiting.mounting, 'portrait_left');
  await call('GET', '/api/player/status?mounting=sideways', { token: tv.token });
  [waiting] = await (await call('GET', '/api/devices/waiting', { token: boss })).json();
  assert.equal(waiting.mounting, 'portrait_left', 'an unknown value is ignored');
});
