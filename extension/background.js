// 剪贴板工作台 - 后台服务 worker
// 唯一职责:点击工具栏图标时,打开一个常驻的工作台标签页。
// 不监听剪贴板、不注入任何页面、不发起网络请求。

'use strict';

chrome.action.onClicked.addListener(function () {
  chrome.tabs.create({ url: chrome.runtime.getURL('workbench.html') });
});
