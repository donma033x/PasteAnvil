/* global indexedDB */
'use strict';
const PasteHistory = (() => {
  let opening;
  function open() {
    if (!opening) opening = new Promise((resolve, reject) => {
      const q = indexedDB.open('pasteanvil-history', 1);
      q.onupgradeneeded = () => q.result.createObjectStore('items', { keyPath: 'key' });
      q.onsuccess = () => resolve(q.result);
      q.onerror = () => reject(q.error);
      q.onblocked = () => reject(Error('History unavailable'));
    });
    return opening;
  }
  async function transaction(mode, run) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('items', mode);
      let result;
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(tx.error || Error('History transaction aborted'));
      const store = tx.objectStore('items');
      const q = store.getAll();
      q.onsuccess = () => { try { result = run(store, q.result); } catch (err) { tx.abort(); } };
    });
  }
  async function fingerprint(blob, kind) {
    const bytes = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
    return kind + ':' + Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
  }
  const newest = (a, b) => b.at - a.at || a.key.localeCompare(b.key);
  function add(item) {
    return transaction('readwrite', (store, all) => {
      const prior = all.find(x => x.key === item.key);
      if (prior) { prior.at = Date.now(); store.put(prior); return 'reused'; }
      item.at = Date.now(); item.pinned = false;
      const removable = all.filter(x => !x.pinned).sort(newest).reverse();
      let n = all.length + 1;
      let bytes = all.reduce((sum, x) => sum + x.blob.size, item.blob.size);
      const evict = [];
      while (n > 100 || bytes > 32 * 1024 * 1024) {
        const old = removable.shift();
        if (!old) return 'full';
        bytes -= old.blob.size; n--; evict.push(old.key);
      }
      evict.forEach(key => store.delete(key)); store.put(item);
      return 'added';
    });
  }
  return {
    add, fingerprint,
    list: () => transaction('readonly', (_, all) => all.sort((a,b) => Number(b.pinned)-Number(a.pinned) || newest(a,b))),
    remove: key => transaction('readwrite', s => s.delete(key) && true),
    clear: () => transaction('readwrite', s => s.clear() && true),
    pin: key => transaction('readwrite', (s, all) => {
      const row = all.find(x => x.key === key);
      if (row) { row.pinned = !row.pinned; s.put(row); }
      return true;
    })
  };
})();
