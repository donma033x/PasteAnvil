'use strict';
const OFFSCREEN = chrome.runtime.getURL('capture.html');
let serial = Promise.resolve();
let active = false;
const queue = f => { const next = serial.then(f); serial = next.catch(() => {}); return next; };
const permission = () => chrome.permissions.contains({ permissions: ['clipboardRead'] });
async function exists() {
  if (!chrome.offscreen) return false;
  if (chrome.runtime.getContexts) return !!(await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [OFFSCREEN] })).length;
  return (await clients.matchAll()).some(client => client.url === OFFSCREEN);
}
async function badge(on) {
  await chrome.action.setBadgeBackgroundColor({ color: '#9b252a' });
  await chrome.action.setBadgeText({ text: on ? 'ON' : '' });
  await chrome.action.setTitle({ title: on ? 'PasteAnvil：正在自动读取剪贴板，点击打开暂停按钮' : '打开 PasteAnvil' });
}
async function stop() {
  if (await exists()) {
    try { await chrome.offscreen.closeDocument(); } catch (err) { if (await exists()) throw err; }
  }
  active = false;
  await badge(false);
}
async function start() {
  if (!chrome.offscreen) throw Error('当前浏览器没有后台剪贴板支持。');
  if (!(await permission())) throw Error('未授予剪贴板读取权限。');
  // Display the ON badge before any clipboard read can begin.
  await badge(true);
  try {
    if (!(await exists())) await chrome.offscreen.createDocument({ url: 'capture.html', reasons: ['CLIPBOARD'], justification: 'User-opted-in local clipboard history with visible recording badge' });
    await chrome.runtime.sendMessage({ to: 'capture', action: 'start' });
    active = true;
  } catch (err) { await stop(); throw err; }
}
chrome.action.onClicked.addListener(() => chrome.tabs.create({ url: chrome.runtime.getURL('workbench.html') }));
chrome.runtime.onStartup.addListener(() => { queue(stop).catch(() => {}); });
chrome.runtime.onInstalled.addListener(() => { queue(stop).catch(() => {}); });
chrome.permissions.onRemoved.addListener(() => { queue(async () => { if (!(await permission())) await stop(); }).catch(() => {}); });
chrome.runtime.onMessage.addListener((m, sender, send) => {
  if (!m || m.to !== 'worker' || sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL('workbench.html')) return;
  queue(async () => {
    if (m.action === 'start') await start();
    if (m.action === 'pause') await stop();
    if (m.action === 'forget') { await stop(); await chrome.permissions.remove({ permissions: ['clipboardRead'] }); }
    const running = await exists();
    if (!running && active) await stop();
    return { running, supported: !!chrome.offscreen, permission: await permission() };
  }).then(send, err => send({ error: err.message }));
  return true;
});
