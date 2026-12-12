(() => {
  'use strict';
  const files = document.getElementById('web-library-files');
  const list = document.getElementById('web-library-list');
  const filter = document.getElementById('web-library-favorites');
  const message = document.getElementById('web-library-status');
  if (!files || !list || !filter || !message) return;

  let database;
  let renderVersion = 0;
  function connect() {
    if (database) return database;
    database = new Promise((resolve, reject) => {
      const request = indexedDB.open('dmm-style-library', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('styles', { keyPath: 'id' });
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => { db.close(); database = null; };
        resolve(db);
      };
      request.onerror = () => reject(request.error);
    });
    database.catch(() => { database = null; });
    return database;
  }

  async function transact(mode, change) {
    const db = await connect();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction('styles', mode);
      const result = change(transaction.objectStore('styles'));
      transaction.oncomplete = () => resolve(result?.result);
      transaction.onabort = () => reject(transaction.error);
    });
  }

  function control(label, action, secondary = true) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = secondary ? 'button secondary' : 'button';
    button.textContent = label;
    button.addEventListener('click', action);
    return button;
  }

  async function update(change, success) {
    try {
      await transact('readwrite', change);
      message.textContent = success;
      await render();
    } catch (error) {
      message.textContent = error?.name === 'QuotaExceededError'
        ? 'Device storage is full. Remove a saved style and try again.'
        : 'The style list could not be saved in this browser.';
    }
  }

  async function render() {
    const version = ++renderVersion;
    try {
      const entries = await transact('readonly', store => store.getAll());
      if (version !== renderVersion) return;
      list.replaceChildren();
      for (const style of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (filter.checked && !style.favorite) continue;
        const row = document.createElement('li');
        const name = document.createElement('span');
        name.textContent = style.name;
        const open = control('Load', async () => {
          try {
            const saved = await transact('readonly', store => store.get(style.id));
            if (!saved) { await render(); return; }
            const file = saved.file instanceof File ? saved.file : new File([saved.file], saved.name);
            if (window.MinistryWebPlayer?.loadFile(file)) {
              message.textContent = 'Opening ' + style.name + '…';
              document.getElementById('web-file').scrollIntoView({ block: 'center' });
            } else message.textContent = 'Check your player access before loading a saved style.';
          } catch { message.textContent = 'This saved style could not be opened.'; }
        }, false);
        const favorite = control(style.favorite ? '★' : '☆', () => update(store => {
          const request = store.get(style.id);
          request.onsuccess = () => {
            if (request.result) store.put({ ...request.result, favorite: !request.result.favorite });
          };
        }, 'Favorites updated.'));
        favorite.setAttribute('aria-label', (style.favorite ? 'Remove from favorites: ' : 'Add to favorites: ') + style.name);
        favorite.setAttribute('aria-pressed', String(style.favorite));
        const remove = control('Remove', () => update(store => store.delete(style.id), 'Style removed from this device.'));
        remove.setAttribute('aria-label', 'Remove saved style: ' + style.name);
        row.append(name, open, favorite, remove);
        list.append(row);
      }
      if (!list.childElementCount) {
        const empty = document.createElement('li');
        empty.textContent = filter.checked ? 'No favorite styles yet.' : 'No styles saved on this device yet.';
        list.append(empty);
      }
    } catch { message.textContent = 'The local style list is unavailable in this browser.'; }
  }

  files.addEventListener('change', async () => {
    const selected = [...files.files].filter(file => /\.aus$/i.test(file.name) && file.size > 0 && file.size <= 128 * 1024 * 1024);
    files.value = '';
    if (!selected.length) { message.textContent = 'Choose a supported .aus file up to 128 MB.'; return; }
    files.disabled = true;
    const total = selected.length;
    await update(store => {
      for (const file of selected) {
        const id = JSON.stringify([file.name, file.size, file.lastModified]);
        const existing = store.get(id);
        existing.onsuccess = () => {
          if (!existing.result) store.put({ id, name: file.name, file, favorite: false });
        };
      }
    }, total === 1 ? 'Style saved on this device.' : 'Styles saved on this device.');
    files.disabled = false;
  });
  filter.addEventListener('change', render);
  document.getElementById('web-library').addEventListener('toggle', event => {
    if (event.currentTarget.open) void render();
  });
})();
