'use strict';
/*
 * HEIC/HEIF decoder (libheif-js, WASM). Loaded lazily: nothing is fetched until a
 * HEIC/HEIF file is added. The loader script and the .wasm live in vendor/libheif/.
 * API: WicHeic.load(onProgress) -> Promise<libheif>; WicHeic.decodeToCanvas(file) -> Promise<HTMLCanvasElement>
 */
(function (root) {
  const BASE = 'vendor/libheif/';
  let loading = null;

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = resolve;
      s.onerror = () => reject(new Error('Could not load the HEIC decoder (' + src + '). Check your connection and try again.'));
      document.head.appendChild(s);
    });
  }

  // Fetch the wasm with progress. onProgress(fraction 0..1, loadedBytes); fraction is null when the size is unknown.
  async function fetchWasm(onProgress) {
    const res = await fetch(BASE + 'libheif.wasm');
    if (!res.ok) throw new Error('Could not load the HEIC decoder (HTTP ' + res.status + ').');
    const total = Number(res.headers.get('content-length')) || 0;
    if (!res.body || !res.body.getReader) return new Uint8Array(await res.arrayBuffer());
    const reader = res.body.getReader();
    const chunks = [];
    let loaded = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      loaded += value.length;
      // content-length can be the compressed size while bytes arrive decompressed -> clamp.
      if (onProgress) onProgress(total && loaded <= total ? loaded / total : null, loaded);
    }
    const out = new Uint8Array(loaded);
    let off = 0;
    for (const c of chunks) { out.set(c, off); off += c.length; }
    return out;
  }

  function load(onProgress) {
    if (!loading) {
      loading = (async () => {
        const [wasmBinary] = await Promise.all([fetchWasm(onProgress), loadScript(BASE + 'libheif.js')]);
        if (typeof root.libheif !== 'function') throw new Error('HEIC decoder failed to initialise.');
        return await root.libheif({ wasmBinary });
      })();
      loading.catch(() => { loading = null; }); // allow retry after a failure
    }
    return loading;
  }

  const nextFrame = () => new Promise(r => setTimeout(r, 0));

  async function decodeToCanvas(file) {
    const lh = await load();
    const buf = new Uint8Array(await file.arrayBuffer());
    await nextFrame(); // let the "Converting…" state paint; decode below blocks the main thread
    const decoder = new lh.HeifDecoder();
    const images = decoder.decode(buf);
    if (!images || !images.length) throw new Error('No image found in HEIC file.');
    const img = images[0];
    try {
      const w = img.get_width(), h = img.get_height();
      const canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext('2d');
      const data = ctx.createImageData(w, h);
      await new Promise((resolve, reject) => img.display(data, r => (r ? resolve() : reject(new Error('HEIC decode failed.')))));
      ctx.putImageData(data, 0, 0);
      return canvas;
    } finally {
      for (const i of images) { try { i.free(); } catch (_) { /* ignore */ } }
    }
  }

  root.WicHeic = { load, decodeToCanvas };
})(self);
