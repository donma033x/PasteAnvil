/* global PasteHistory, chrome */
'use strict';
const sink = document.getElementById('sink');
const LIMIT_TEXT = 1024 * 1024;
const LIMIT_IMAGE = 16 * 1024 * 1024;
let first = true;
let last = null;
let reading = false;
let timer;
// This document is created only after explicit permission and Start. Its lifetime is the capture session.
function read() {
  sink.focus();
  try { document.execCommand('paste'); } finally { sink.value = ''; }
}
sink.addEventListener('paste', async event => {
  event.preventDefault();
  if (reading || !event.clipboardData) return;
  const data = event.clipboardData;
  const image = [...data.items].find(x => x.kind === 'file' && /^image\//i.test(x.type));
  let kind = image ? 'image' : 'text';
  let text = '';
  let blob;
  if (image) {
    blob = image.getAsFile();
    if (!blob || blob.size > LIMIT_IMAGE) return;
  } else {
    text = data.getData('text/plain');
    if (!text || text.length > LIMIT_TEXT) return;
    blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    if (blob.size > LIMIT_TEXT) return;
  }
  reading = true;
  try {
    const key = await PasteHistory.fingerprint(blob, kind);
    if (key === last) return;
    last = key;
    if (first) { first = false; return; }
    if (kind === 'image') {
      const bmp = await createImageBitmap(blob);
      const valid = bmp.width > 0 && bmp.height > 0 && bmp.width * bmp.height <= 16000000;
      bmp.close();
      if (!valid) return;
    }
    await PasteHistory.add({ key, kind, text, blob });
  } catch (_) { /* Do not log clipboard contents. */ }
  finally { reading = false; }
});
chrome.runtime.onMessage.addListener((m, sender, send) => {
  if (m && m.to === 'capture' && m.action === 'start' && sender.id === chrome.runtime.id && !timer) {
    // Ignore the existing clipboard at the start of the session.
    read();
    if (!reading) first = false;
    timer = setInterval(read, 1500);
    send(true);
  }
});
