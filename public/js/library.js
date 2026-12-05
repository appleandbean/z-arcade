// 방장 휴대폰 안에만 저장되는 게임(ROM) 목록. 브라우저 IndexedDB 에 보관하며 서버로 올리지 않는다.
"use strict";

const Library = (() => {
  const DB = "zarcade", STORE = "roms";
  let dbp = null;
  function db() {
    if (!dbp) {
      dbp = new Promise((res, rej) => {
        const r = indexedDB.open(DB, 1);
        r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: "id" });
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
    }
    return dbp;
  }
  async function tx(mode, fn) {
    const d = await db();
    return new Promise((res, rej) => {
      const t = d.transaction(STORE, mode);
      const s = t.objectStore(STORE);
      let out;
      Promise.resolve(fn(s)).then(v => { out = v; });
      t.oncomplete = () => res(out);
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error || new Error("저장 공간이 부족하거나 저장이 거부되었습니다."));
    });
  }
  const req = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

  return {
    async list() {
      const all = await tx("readonly", s => req(s.getAll()));
      // 목록에는 파일 내용(blob)을 빼고 돌려준다
      // 없앤 기종(예: MAME 2003+)으로 등록된 게임은 대신 쓸 기종으로 보여 준다
      return (all || []).map(({ blob, ...meta }) => Object.assign(meta, { system: normalizeSystem(meta.system) })).sort((a, b) => (b.lastPlayed || b.addedAt) - (a.lastPlayed || a.addedAt));
    },
    async get(id) {
      const e = await tx("readonly", s => req(s.get(id)));
      if (e) e.system = normalizeSystem(e.system); // update() 로 다시 저장될 때 새 기종으로 바뀐다
      return e;
    },
    async add(file, system) {
      // 같은 파일 이름+크기면 덮어쓴다
      const existing = (await this.list()).find(e => e.fileName === file.name && e.size === file.size);
      const entry = {
        id: existing ? existing.id : randomId(8),
        fileName: file.name,
        size: file.size,
        system: system || guessSystem(file.name),
        addedAt: Date.now(),
        lastPlayed: existing ? existing.lastPlayed : 0,
        blob: file,
      };
      if (navigator.storage && navigator.storage.persist) { try { await navigator.storage.persist(); } catch { /* 무시 */ } }
      await tx("readwrite", s => req(s.put(entry)));
      return entry;
    },
    async update(id, patch) {
      const e = await this.get(id);
      if (!e) return;
      Object.assign(e, patch);
      await tx("readwrite", s => req(s.put(e)));
    },
    async remove(id) { await tx("readwrite", s => req(s.delete(id))); },
  };
})();
