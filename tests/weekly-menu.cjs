const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'our-home-menu-'));
app.setPath('userData', path.join(directory, 'profile'));
const dist = path.join(__dirname, '..', 'dist');
const source = fs.readFileSync(path.join(dist, 'index.html'), 'utf8')
  .replace('<script src="menu.js"></script>', () => `<script>${fs.readFileSync(path.join(dist, 'menu.js'), 'utf8')}</script>`)
  .replace('<link rel="stylesheet" href="menu.css">', () => `<style>${fs.readFileSync(path.join(dist, 'menu.css'), 'utf8')}</style>`);

function installBackend() {
  window.testErrors = [];
  addEventListener('error', event => testErrors.push(event.message));
  addEventListener('unhandledrejection', event => testErrors.push(String(event.reason)));
  if (!localStorage.getItem('test-initialized')) {
    localStorage.clear();
    localStorage.setItem('test-initialized', '1');
    localStorage.setItem('our-home-firebase-v1', JSON.stringify({ projectId: 'test', apiKey: 'fake', revision: 1, updateTime: 'v1', session: { userId: 'test-user', email: 'test@example.invalid', idToken: 'fake', refreshToken: 'fake', expiresAt: Date.now() + 3600000 } }));
  }
  const cached = JSON.parse(localStorage.getItem('test-document') || 'null');
  window.backend = { doc: cached, writes: [], offline: false, hold: false, failOnce: false, release: null };
  window.fetch = async (url, options = {}) => {
    if (backend.offline) throw new Error('Нет сети');
    if (!String(url).startsWith('https://firestore.googleapis.com/')) throw new Error('Unexpected request: ' + url);
    if (!backend.doc) {
      const read = (key, fallback) => JSON.parse(localStorage.getItem(key) || 'null') || fallback;
      backend.doc = { updateTime: 'v1', fields: { revision: { integerValue: '1' }, payload: { stringValue: JSON.stringify({ members: read('our-home-members-v1', []), templates: read('our-home-recurring-v2', []), sharedTasks: read('our-home-tasks', []), completions: read('our-home-period-completions', {}) }) } } };
    }
    if (options.method === 'PATCH') {
      const parsed = new URL(url), fields = JSON.parse(options.body).fields;
      backend.writes.push({ masks: parsed.searchParams.getAll('updateMask.fieldPaths'), fields });
      if (backend.hold && fields.mealPlan) await new Promise(resolve => { backend.release = resolve; });
      if (backend.failOnce) { backend.failOnce = false; backend.doc.updateTime += 'x'; }
      if (parsed.searchParams.get('currentDocument.updateTime') !== backend.doc.updateTime) return { ok: false, status: 409, json: async () => ({ error: { message: 'Conflict' } }) };
      const masks = parsed.searchParams.getAll('updateMask.fieldPaths');
      if (!masks.length) backend.doc.fields = fields;
      else masks.forEach(key => { backend.doc.fields[key] = fields[key]; });
      backend.doc.updateTime += 'x';
      localStorage.setItem('test-document', JSON.stringify(backend.doc));
    }
    const result = JSON.parse(JSON.stringify(backend.doc));
    if (!options.method && backend.holdRead) { backend.holdRead = false; await new Promise(resolve => { backend.releaseRead = resolve; }); }
    return { ok: true, status: 200, json: async () => result };
  };
}

async function main() {
  await app.whenReady();
  const file = path.join(directory, 'test.html');
  fs.writeFileSync(file, source.replace('<script>', `<script>(${installBackend.toString()})();</script><script>`));
  const win = new BrowserWindow({ show: false, width: 1180, height: 900, webPreferences: { sandbox: true, backgroundThrottling: false } });
  const run = script => win.webContents.executeJavaScript(script);
  async function until(expression) {
    for (let i = 0; i < 150; i++) { if (await run(expression)) return; await new Promise(resolve => setTimeout(resolve, 20)); }
    throw new Error('Timed out: ' + expression + '\n' + await run('document.querySelector("#menuStatus").textContent'));
  }
  const edit = (value, day = 0, meal = 0) => run(`(() => { const input = document.querySelector('#menu input[data-day="${day}"][data-meal="${meal}"]'); input.value = ${JSON.stringify(value)}; input.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  try {
    await win.loadFile(file);
    await until(`document.querySelector('#menuStatus').textContent.startsWith('Синхронизировано')`);
    await run(`document.querySelector('.nav[data-view="menu"]').click()`);
    assert.equal(await run(`document.querySelectorAll('#menu input').length`), 21);
    assert.equal(await run(`document.querySelector('#menuSave').disabled`), true);
    await edit('Овсянка');
    assert.equal(await run(`document.querySelector('#menuSave').disabled`), false);
    await edit('');
    assert.equal(await run(`document.querySelector('#menuSave').disabled`), true, 'reverting text clears dirty state');
    await edit('Овсянка');
    await run(`localStorage.setItem('our-home-tasks', localStorage.getItem('our-home-tasks'))`);
    await until('backend.writes.length > 0');
    assert.equal(await run('Boolean(backend.doc.fields.mealPlan)'), false, 'task autosave must not publish draft');
    await run(`document.querySelector('#menuSave').click()`);
    await until(`document.querySelector('#menuSave').disabled && document.querySelector('#menuStatus').textContent.startsWith('Синхронизировано')`);
    assert.equal(await run(`JSON.parse(backend.doc.fields.mealPlan.stringValue)[0][0]`), 'Овсянка');
    assert.deepEqual(await run(`backend.writes.find(write => write.fields.mealPlan).masks`), ['mealPlan']);
    const saved = await run('backend.doc.fields.mealPlan.stringValue');
    await run(`localStorage.setItem('our-home-tasks', localStorage.getItem('our-home-tasks'))`);
    await until(`backend.writes.filter(write => write.fields.payload).length >= 2`);
    assert.equal(await run('backend.doc.fields.mealPlan.stringValue'), saved, 'task save preserves saved menu');
    await edit('Новый черновик');
    await win.reload();
    await until(`document.querySelector('#menuSave') && !document.querySelector('#menuSave').disabled`);
    assert.equal(await run(`document.querySelector('#menu input').value`), 'Новый черновик', 'draft survives reload');
    await run(`backend.offline = true; document.querySelector('#menuSave').click()`);
    await until(`document.querySelector('#menuStatus').textContent.startsWith('Не сохранено')`);
    assert.equal(await run(`document.querySelector('#menuSave').disabled`), false, 'failure permits retry');
    await run(`backend.offline = false; backend.hold = true; document.querySelector('#menuSave').click()`);
    await until('Boolean(backend.release)');
    await edit('Правка во время сохранения');
    await run('backend.hold = false; backend.release()');
    await until(`!document.querySelector('#menuSave').disabled`);
    assert.equal(await run('JSON.parse(backend.doc.fields.mealPlan.stringValue)[0][0]'), 'Новый черновик');
    await run(`backend.failOnce = true; document.querySelector('#menuSave').click()`);
    await until(`document.querySelector('#menuStatus').textContent.startsWith('Синхронизировано')`);
    assert.equal(await run('JSON.parse(backend.doc.fields.mealPlan.stringValue)[0][0]'), 'Правка во время сохранения', 'retry task-only concurrent writes');
    await edit('После задержанного чтения');
    await run(`backend.holdRead = true; window.dispatchEvent(new Event('online'))`);
    await until('Boolean(backend.releaseRead)');
    await run(`document.querySelector('#menuSave').click()`);
    await until(`document.querySelector('#menuStatus').textContent.startsWith('Синхронизировано')`);
    await run('backend.releaseRead()');
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(await run(`document.querySelector('#menu input').value`), 'После задержанного чтения', 'late poll must not roll back completed save');
    await edit('Мой вариант');
    await run(`{ const remote = JSON.parse(backend.doc.fields.mealPlan.stringValue); remote[0][0] = 'Другой вариант'; backend.doc.fields.mealPlan.stringValue = JSON.stringify(remote); backend.doc.updateTime += 'x'; document.querySelector('#menuSave').click(); }`);
    await until(`!document.querySelector('#menuConflict').hidden`);
    assert.equal(await run(`document.querySelector('#menuSave').disabled`), true);
    assert.equal(await run('JSON.parse(backend.doc.fields.mealPlan.stringValue)[0][0]'), 'Другой вариант', 'conflicting remote menu is not overwritten');
    await run(`document.querySelector('#menuKeepLocal').click(); document.querySelector('#menuSave').click()`);
    await until(`document.querySelector('#menuStatus').textContent.startsWith('Синхронизировано')`);
    assert.equal(await run('JSON.parse(backend.doc.fields.mealPlan.stringValue)[0][0]'), 'Мой вариант');
    await run(`{ const remote = JSON.parse(backend.doc.fields.mealPlan.stringValue); remote[1][1] = 'Суп'; backend.doc.fields.mealPlan.stringValue = JSON.stringify(remote); window.dispatchEvent(new Event('online')); }`);
    await until(`document.querySelector('#menu input[data-day="1"][data-meal="1"]').value === 'Суп'`);
    assert.equal(await run(`document.querySelector('#menuSave').disabled`), true, 'remote update refreshes clean menu');
    await run(`document.querySelector('.nav[data-view="menu"]').click()`);
    for (const width of [1180, 800, 390, 320]) {
      win.setContentSize(width, 1000);
      await new Promise(resolve => setTimeout(resolve, 80));
      assert.equal(await run(`document.documentElement.scrollWidth <= innerWidth`), true, `no overflow at ${width}px`);
    }
    await run(`document.querySelector('#firebaseSignOut').click()`);
    assert.equal(await run(`document.querySelector('#menuSave').disabled`), true);
    assert.equal(await run(`document.querySelector('#menu input').value`), '', 'logout hides account draft');
    assert.deepEqual(await run('testErrors'), []);
    console.log('PASS weekly menu: editing, dirty state, persistence, scoped writes, retries, in-flight edits, conflicts, remote sync, logout, responsive widths');
  } finally { win.destroy(); }
}
app.on('window-all-closed', () => {});
main().then(() => app.exit(0)).catch(error => { console.error(error); app.exit(1); });
