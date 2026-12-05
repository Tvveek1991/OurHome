(() => {
  'use strict';
  const cloud = window.homeMenuCloud;
  const days = ['Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота', 'Воскресенье'];
  const meals = ['Завтрак', 'Обед', 'Ужин'];
  const empty = () => days.map(() => ['', '', '']);
  const copy = value => JSON.parse(JSON.stringify(value));
  const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  function normalize(value) {
    if (value === null) return empty();
    if (!Array.isArray(value) || value.length !== 7 || value.some(day => !Array.isArray(day) || day.length !== 3 || day.some(meal => typeof meal !== 'string'))) {
      throw new Error('Меню в Firebase имеет неизвестный формат. Данные не перезаписаны.');
    }
    return copy(value);
  }
  const section = document.createElement('section');
  section.id = 'menu';
  section.className = 'view';
  section.innerHTML = `<div class="heading"><div><h1>Меню на неделю</h1><p class="sub">Понедельник — воскресенье · планируем вместе</p></div></div>
    <div class="menu-toolbar card"><span id="menuStatus" role="status" aria-live="polite"></span><button type="button" class="save" id="menuSave" disabled>Сохранить в Firebase</button></div>
    <div id="menuConflict" class="menu-conflict card" hidden><b>Меню изменилось на другом компьютере</b><p>Ваш черновик сохранён. Сравните отличия и выберите, какое меню оставить.</p><ul id="menuDifferences"></ul><div class="menu-conflict-actions"><button type="button" class="cancel" id="menuUseRemote">Принять меню из Firebase</button><button type="button" class="cancel" id="menuKeepLocal">Оставить мой черновик</button></div></div>
    <div class="menu-grid">${days.map((day, d) => `<article class="card menu-day" data-day="${d}"><div class="menu-day-heading"><h2>${day}</h2><span class="menu-changed" hidden>Изменено</span></div>${meals.map((meal, m) => `<label class="menu-meal"><span>${meal}</span><input type="text" data-day="${d}" data-meal="${m}" aria-label="${day}: ${meal.toLowerCase()}" placeholder="Что приготовим?" autocomplete="off"></label>`).join('')}</article>`).join('')}</div>
    <p class="menu-hint">Черновик остаётся на этом компьютере. Чтобы поделиться меню, сохраните его в Firebase.</p>`;
  document.querySelector('main.app').append(section);
  const nav = document.createElement('button');
  nav.className = 'nav';
  nav.dataset.view = 'menu';
  nav.innerHTML = '<span class="ico" aria-hidden="true"><svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 3v5a3 3 0 0 0 6 0V3M7 3v18M18 3c-3 3-4 6-4 10h4M18 3v18"/></svg></span>Меню';
  document.querySelector('.nav[data-view="settings"]').before(nav);
  nav.onclick = () => {
    document.querySelectorAll('.nav').forEach(button => button.classList.toggle('on', button === nav));
    document.querySelectorAll('.view').forEach(view => view.classList.toggle('active', view === section));
    sync();
  };
  const status = section.querySelector('#menuStatus');
  const saveButton = section.querySelector('#menuSave');
  const conflictBox = section.querySelector('#menuConflict');
  let identity, cacheKey, draft = empty(), baseline = null, conflict = null, generation = 0;
  let checked = false, saving = false, reading = false, errorText = '', diskError = false, savedAt = '';
  const dirty = () => !equal(draft, normalize(baseline));
  const keyFor = id => 'our-home-menu-v1:' + (id || 'offline');
  function persist() {
    try { localStorage.setItem(cacheKey, JSON.stringify({ draft, baseline, savedAt })); diskError = false; }
    catch { diskError = true; }
  }
  function showFields() {
    section.querySelectorAll('input').forEach(input => { input.value = draft[Number(input.dataset.day)][Number(input.dataset.meal)]; });
  }
  function render() {
    const changed = dirty();
    saveButton.disabled = !changed || !identity || !checked || saving || conflict !== null;
    saveButton.textContent = saving ? 'Сохранение…' : 'Сохранить в Firebase';
    status.dataset.kind = changed ? 'pending' : 'ok';
    status.textContent = diskError ? 'Не удалось сохранить черновик на компьютере. Не закрывайте окно.'
      : saving ? 'Сохраняем меню в Firebase…'
      : errorText || (conflict !== null ? 'Нужно сверить изменения с Firebase'
      : !identity ? 'Для синхронизации войдите в Firebase в настройках'
      : !checked ? 'Подключение к Firebase…'
      : changed ? 'Есть несохранённые изменения'
      : `Синхронизировано${savedAt ? ' · ' + savedAt : ''}`);
    if (errorText || diskError) status.dataset.kind = 'error';
    else if (!identity || !checked || saving) status.dataset.kind = 'pending';
    const saved = normalize(baseline);
    section.querySelectorAll('.menu-day').forEach(card => {
      const dayChanged = !equal(draft[Number(card.dataset.day)], saved[Number(card.dataset.day)]);
      card.classList.toggle('is-changed', dayChanged);
      card.querySelector('.menu-changed').hidden = !dayChanged;
    });
    conflictBox.hidden = conflict === null;
    const differences = section.querySelector('#menuDifferences');
    differences.replaceChildren();
    if (conflict !== null) {
      const remote = normalize(conflict.value);
      days.forEach((day, d) => meals.forEach((meal, m) => {
        if (draft[d][m] === remote[d][m]) return;
        const li = document.createElement('li');
        li.textContent = `${day}, ${meal.toLowerCase()}: ваш черновик — «${draft[d][m] || 'пусто'}»; Firebase — «${remote[d][m] || 'пусто'}».`;
        differences.append(li);
      }));
    }
  }
  function changeIdentity() {
    const next = cloud.identity();
    if (next === identity) return;
    identity = next;
    generation++;
    cacheKey = keyFor(identity);
    draft = empty(); baseline = null; savedAt = ''; conflict = null;
    checked = false; saving = false; reading = false; errorText = ''; diskError = false;
    let adopted = false;
    try {
      let cached = JSON.parse(localStorage.getItem(cacheKey) || 'null');
      // Adopt an offline draft once, without mixing drafts belonging to accounts.
      if (!cached && identity) {
        cached = JSON.parse(localStorage.getItem(keyFor(null)) || 'null');
        if (cached) { cached.baseline = null; cached.savedAt = ''; adopted = true; }
      }
      if (cached) { draft = normalize(cached.draft); baseline = cached.baseline; normalize(baseline); savedAt = cached.savedAt || ''; }
    } catch { draft = empty(); baseline = null; errorText = 'Не удалось прочитать локальный черновик.'; }
    persist();
    if (adopted && !diskError) localStorage.removeItem(keyFor(null));
    showFields(); render();
  }
  function receive(value) {
    const remote = normalize(value);
    if (!dirty() || equal(draft, remote)) {
      if (!equal(normalize(baseline), remote)) savedAt = '';
      draft = remote; baseline = copy(value); conflict = null; showFields();
    } else if (!equal(normalize(baseline), remote)) {
      conflict = { value: copy(value) };
    } else { baseline = copy(value); conflict = null; }
    checked = true;
    persist();
  }
  async function sync() {
    changeIdentity();
    if (!identity || saving || reading) return;
    const account = identity, requestGeneration = generation;
    reading = true;
    try {
      const value = await cloud.read();
      if (account !== identity || saving || requestGeneration !== generation) return;
      receive(value); errorText = '';
    } catch (error) {
      if (account === identity && requestGeneration === generation) errorText = `Нет синхронизации: ${error.message}`;
    } finally { if (account === identity) { reading = false; render(); } }
  }
  section.addEventListener('input', event => {
    const input = event.target;
    if (!input.matches('.menu-meal input')) return;
    draft[Number(input.dataset.day)][Number(input.dataset.meal)] = input.value;
    errorText = ''; persist(); render();
  });
  saveButton.onclick = async () => {
    if (saveButton.disabled) return;
    const account = identity, sent = copy(draft), base = copy(baseline), saveGeneration = ++generation;
    saving = true; errorText = ''; render();
    try {
      await cloud.save(sent, base);
      if (account !== identity || saveGeneration !== generation) return;
      baseline = sent;
      savedAt = new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
      persist();
    } catch (error) {
      if (account !== identity || saveGeneration !== generation) return;
      if (error.menuConflict) {
        try { receive(error.remote); } catch (invalid) { errorText = invalid.message; }
      } else errorText = `Не сохранено: ${error.message}`;
    } finally { if (account === identity && saveGeneration === generation) { saving = false; render(); } }
  };
  section.querySelector('#menuUseRemote').onclick = () => {
    if (conflict === null) return;
    baseline = copy(conflict.value); draft = normalize(baseline); conflict = null;
    errorText = ''; persist(); showFields(); render();
  };
  section.querySelector('#menuKeepLocal').onclick = () => {
    if (conflict === null) return;
    baseline = copy(conflict.value); conflict = null;
    errorText = ''; persist(); render();
  };
  window.addEventListener('home-firebase-session', sync);
  window.addEventListener('online', sync);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) sync(); });
  setInterval(sync, 15000);
  sync();
})();
