// Process only a paste delivered to this tab. Nothing is stored across visits.

(function () {
  'use strict';

  // 试行上限(设计稿):单文件 16 MiB、像素总量 16 MP。实测 Win7 硬件后再调。
  var MAX_FILE_BYTES = 16 * 1024 * 1024;
  var MAX_PIXELS = 16000000;

  var MAX_TEXT_BYTES = 1024 * 1024;

  var PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

  var els = {
    dropzone: document.getElementById('dropzone'),
    hint: document.getElementById('hint'),
    pasteKey: document.getElementById('pasteKey'),
    emptyState: document.getElementById('emptyState'),
    status: document.getElementById('status'),
    capability: document.getElementById('capability'),
    result: document.getElementById('result'),
    preview: document.getElementById('preview'),
    metaSize: document.getElementById('metaSize'),
    metaBytes: document.getElementById('metaBytes'),
    metaSource: document.getElementById('metaSource'),
    metaOutput: document.getElementById('metaOutput'),
    saveBtn: document.getElementById('saveBtn'),
    clearBtn: document.getElementById('clearBtn'),
    savedNote: document.getElementById('savedNote'),
    textResult: document.getElementById('textResult'),
    textPreview: document.getElementById('textPreview'),
    textSize: document.getElementById('textSize'),
    copyTextBtn: document.getElementById('copyTextBtn'),
    saveTextBtn: document.getElementById('saveTextBtn'),
    clearTextBtn: document.getElementById('clearTextBtn'),
    textSavedNote: document.getElementById('textSavedNote')
  };

  var current = null;
  var historyKey = null;
  var pasteVersion = 0;

  function isMacPlatform() {
    var p = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || '';
    return /mac|iphone|ipad|ipod/i.test(p);
  }

  function setStatus(text, isError) {
    els.status.textContent = text || '';
    els.status.className = isError ? 'status status-error' : 'status';
  }

  function formatBytes(n) {
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KiB';
    return (n / (1024 * 1024)).toFixed(2) + ' MiB';
  }

  function suggestedName(ext) {
    var d = new Date();
    function pad(x) { return (x < 10 ? '0' : '') + x; }
    return 'clipboard-' +
      d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) +
      '-' + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds()) +
      '.' + ext;
  }

  function checkCapabilities() {
    var problems = [];
    if (typeof Blob === 'undefined' || typeof URL === 'undefined' || !URL.createObjectURL) {
      problems.push('缺少 Blob/ObjectURL 支持');
    }
    var canvas = document.createElement('canvas');
    if (!canvas.getContext || !canvas.getContext('2d')) {
      problems.push('缺少 canvas 2d 支持');
    } else if (!canvas.toBlob && !canvas.toDataURL) {
      problems.push('缺少 PNG 编码能力(canvas.toBlob / toDataURL)');
    }
    if (problems.length) {
      els.capability.hidden = false;
      els.capability.textContent = '这个浏览器缺少必要能力:' + problems.join(';') +
        '。粘贴预览可能不可用,请换用受支持的浏览器。';
    }
  }

  function decodeImage(blob) {
    if (typeof createImageBitmap === 'function') {
      return createImageBitmap(blob).then(function (bmp) {
        return { width: bmp.width, height: bmp.height, drawable: bmp, close: function () { bmp.close && bmp.close(); } };
      });
    }
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(blob);
      var img = new Image();
      img.onload = function () {
        URL.revokeObjectURL(url);
        resolve({ width: img.naturalWidth, height: img.naturalHeight, drawable: img, close: function () {} });
      };
      img.onerror = function () {
        URL.revokeObjectURL(url);
        reject(new Error('decode-failed'));
      };
      img.src = url;
    });
  }

  function readBlobBytes(blob) {
    if (blob.arrayBuffer) return blob.arrayBuffer();
    return new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onload = function () { resolve(r.result); };
      r.onerror = function () { reject(new Error('read-failed')); };
      r.readAsArrayBuffer(blob);
    });
  }

  function hasPngSignature(buf) {
    var b = new Uint8Array(buf, 0, Math.min(buf.byteLength, PNG_SIGNATURE.length));
    if (b.length < PNG_SIGNATURE.length) return false;
    for (var i = 0; i < PNG_SIGNATURE.length; i++) {
      if (b[i] !== PNG_SIGNATURE[i]) return false;
    }
    return true;
  }

  function dataUrlToBlob(dataUrl) {
    var parts = dataUrl.split(',');
    var mime = (parts[0].match(/:(.*?);/) || [null, 'image/png'])[1];
    var bin = atob(parts[1]);
    var arr = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return new Blob([arr], { type: mime });
  }

  function encodePng(drawable, width, height) {
    var canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    var ctx = canvas.getContext('2d');
    ctx.drawImage(drawable, 0, 0);
    return new Promise(function (resolve, reject) {
      if (canvas.toBlob) {
        canvas.toBlob(function (b) {
          if (b && b.size > 0) resolve(b);
          else reject(new Error('encode-failed'));
        }, 'image/png');
      } else {
        try {
          var b = dataUrlToBlob(canvas.toDataURL('image/png'));
          if (b.size > 0) resolve(b); else reject(new Error('encode-failed'));
        } catch (e) { reject(e); }
      }
    });
  }

  function pickImageFile(clipboardData) {
    if (!clipboardData) return null;
    var items = clipboardData.items;
    if (items && items.length) {
      for (var i = 0; i < items.length; i++) {
        var it = items[i];
        if (it.kind === 'file' && it.type && it.type.indexOf('image/') === 0) {
          var f = it.getAsFile();
          if (f) return f;
        }
      }
    }
    // 有的实现只填 files 列表。
    var files = clipboardData.files;
    if (files && files.length) {
      for (var j = 0; j < files.length; j++) {
        if (files[j].type && files[j].type.indexOf('image/') === 0) return files[j];
      }
    }
    return null;
  }

  function resetPreview() {
    if (current && current.url) URL.revokeObjectURL(current.url);
    current = null;
    historyKey = null;
    els.preview.removeAttribute('src');
    els.result.hidden = true;
    els.textPreview.textContent = '';
    els.textResult.hidden = true;
    els.savedNote.hidden = true;
    els.textSavedNote.hidden = true;
  }

  function readStatus(kind, startedAt) {
    var t = [startedAt.getHours(), startedAt.getMinutes(), startedAt.getSeconds()].map(function (n) {
      return (n < 10 ? '0' : '') + n;
    }).join(':');
    setStatus('已于 ' + t + ' 从这次粘贴读取' + kind + '，仅在本机处理，未联网。', false);
  }

  function showText(text, startedAt, key) {
    // Enforce a UTF-8 byte limit without allocating an encoded copy of a huge input.
    var blob = text.length <= MAX_TEXT_BYTES ? new Blob([text], { type: 'text/plain;charset=utf-8' }) : null;
    if (!blob || blob.size > MAX_TEXT_BYTES) {
      setStatus('文本超过 1 MiB 上限。' + (current ? '已保留上一项内容。' : ''), true);
      return;
    }
    var url = URL.createObjectURL(blob);
    resetPreview();
    current = { kind: 'text', text: text, url: url };
    historyKey = key || null;
    els.textPreview.textContent = text;
    els.textSize.textContent = 'UTF-8 · ' + formatBytes(blob.size);
    els.textResult.hidden = false;
    readStatus('文本', startedAt);
  }

  function showImage(state, key) {
    resetPreview();
    historyKey = key || null;
    current = state;
    els.preview.src = state.url;
    els.result.hidden = false;
    els.metaSize.textContent = state.width + ' × ' + state.height + ' 像素';
    els.metaBytes.textContent = formatBytes(state.blob.size);
    els.metaSource.textContent = state.sourceType + (state.reencoded ? '(已在本地转为 PNG)' : '(PNG 原始字节,未改动)');
    els.metaOutput.textContent = 'PNG · ' + formatBytes(state.blob.size);
    els.savedNote.hidden = true;
  }

  function handlePasteEvent(e) {
    processPaste(e.clipboardData, () => e.preventDefault());
  }

  function processPaste(data, cancel, key) {
    var version = ++pasteVersion;
    var startedAt = new Date();
    cancel();
    var file = pickImageFile(data);
    if (!file) {
      var text = data ? data.getData('text/plain') : '';
      if (text.length) showText(text, startedAt);
      else setStatus('没有可用的图片或纯文本。不会读取 HTML 或下载链接。' +
        (current ? '已保留上一项内容。' : ''), true);
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      setStatus('图片文件过大(' + formatBytes(file.size) + ',试行上限 ' + formatBytes(MAX_FILE_BYTES) + ')。' +
        (current ? '已保留上一项内容。' : ''), true);
      return;
    }

    var sourceType = file.type || '未知类型';

    readBlobBytes(file.slice(0, 8)).then(function (head) {
      var isPngBytes = hasPngSignature(head);
      return decodeImage(file).then(function (decoded) {
        if (!decoded.width || !decoded.height) {
          decoded.close();
          throw new Error('empty-image');
        }
        if (decoded.width * decoded.height > MAX_PIXELS) {
          var err = new Error('too-many-pixels');
          err.width = decoded.width;
          err.height = decoded.height;
          decoded.close();
          throw err;
        }
        if (isPngBytes) {
          // 字节本身就是 PNG(与声明的类型无关):原样保留,不重新编码。
          decoded.close();
          return { blob: file, reencoded: false };
        }
        // 其他可解码位图:本地重新编码成 PNG。
        return Promise.resolve().then(function () {
          return encodePng(decoded.drawable, decoded.width, decoded.height);
        }).then(function (pngBlob) {
          return { blob: pngBlob, reencoded: true };
        }).finally(decoded.close);
      });
    }).then(function (out) {
      if (version !== pasteVersion) return;
      // Verify encoded output before replacing the old preview.
      return decodeImage(out.blob).then(function (finalDims) {
        finalDims.close();
        if (version !== pasteVersion) return;
        var png = out.blob.type === 'image/png' ? out.blob : new Blob([out.blob], { type: 'image/png' });
        var url = URL.createObjectURL(png);
        showImage({
          kind: 'image', blob: png, url: url, width: finalDims.width, height: finalDims.height,
          sourceType: sourceType, reencoded: out.reencoded
        }, key);
        if (key) setStatus('已打开历史图片。', false);
        else readStatus(' 1 张图片', startedAt);
      });
    }).catch(function (err) {
      if (version !== pasteVersion) return;
      var msg;
      if (err && err.message === 'too-many-pixels') {
        msg = '图片像素过大(' + err.width + ' × ' + err.height + ',试行上限 1600 万像素)。';
      } else {
        msg = '这张图片无法解码(可能已损坏或格式不受支持)。';
      }
      setStatus(msg + (current ? '已保留上一项内容。' : ''), true);
    });
  }

  function saveCurrent() {
    if (!current) return;
    var isText = current.kind === 'text';
    var name = suggestedName(isText ? 'txt' : 'png');
    var a = document.createElement('a');
    a.href = current.url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    var note = isText ? els.textSavedNote : els.savedNote;
    note.hidden = false;
    note.textContent = '已向浏览器请求保存为 ' + name + '。请在下载记录查看结果，文件用完可手动删除。';
  }

  function copyText() {
    if (!current || current.kind !== 'text') return;
    var state = current;
    function failed() {
      if (current === state) setStatus('浏览器未允许自动复制。可选择预览里的文字，再使用浏览器的复制快捷键。', true);
    }
    try {
      if (!navigator.clipboard || !navigator.clipboard.writeText) return failed();
      navigator.clipboard.writeText(state.text).then(function () {
        if (current === state) setStatus('已复制文本到系统剪贴板。', false);
      }, failed);
    } catch (err) { failed(); }
  }

  function clearCurrent() {
    pasteVersion++;
    resetPreview();
    setStatus('已清空当前预览。', false);
    els.dropzone.focus();
  }

  function init() {
    if (isMacPlatform()) els.pasteKey.textContent = '⌘';
    checkCapabilities();
    window.addEventListener('paste', handlePasteEvent);
    els.saveBtn.addEventListener('click', saveCurrent);
    els.clearBtn.addEventListener('click', clearCurrent);
    els.copyTextBtn.addEventListener('click', copyText);
    els.saveTextBtn.addEventListener('click', saveCurrent);
    els.clearTextBtn.addEventListener('click', clearCurrent);
    window.addEventListener('pagehide', function () {
      pasteVersion++;
      resetPreview();
    });
    els.dropzone.addEventListener('click', function () { els.dropzone.focus(); });
  }

  window.PastePreview = {
    empty: () => !current,
    clear: clearCurrent,
    key: () => historyKey,
    open: function (row) {
      if (row.kind === 'text') { pasteVersion++; showText(row.text, new Date(), row.key); setStatus('已打开历史文本。', false); return; }
      processPaste({ files: [row.blob] }, () => {}, row.key);
    }
  };

  init();
})();
