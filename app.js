(function () {
  'use strict';

  var SUPABASE_URL = 'https://ckpdyheeuvghzrrnqtua.supabase.co';
  var SUPABASE_ANON_KEY = 'sb_publishable_iCBPr_6ms6oSV1oVlxlISg_ip72-LcE';
  var BUCKET_NAME = 'bridge6';
  var TABLE_NAME = 'bridge6_files';
  var MAX_UPLOAD_BYTES = 50 * 1024 * 1024; // 50 MB (foto HD, video, & dokumen)
  var STORAGE_LIMIT_BYTES = 1024 * 1024 * 1024;
  var TEXT_MARKER_PATH = 'text://msg';

  var state = {
    page: 'chat',
    tab: 'active',
    items: [],
    chatItems: [],
    pendingUploads: [],
    chatSignature: '',
    chatPollingTimer: null,
    chatLoading: false,
    selected: {},
    defaultHd: false,
    composerFiles: [],
    composerMode: 'std', // 'std' | 'hd' | 'doc'
    composerObjUrl: null,
    deferredPrompt: null
  };

  function $(id) {
    return document.getElementById(id);
  }

  function escapeHtml(str) {
    if (str === null || str === undefined) {
      return '';
    }
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function linkifyText(str) {
    var safe = escapeHtml(str);
    return safe.replace(/(https:\/\/[^\s<]+)/gi, function (m) {
      return '<a href="' + m + '" target="_blank" rel="noopener noreferrer">' + m + '</a>';
    });
  }

  function isSafeHttpsUrl(url) {
    return typeof url === 'string' && /^https:\/\//i.test(url);
  }

  function isSafeMediaSrc(url) {
    return typeof url === 'string' && (/^https:\/\//i.test(url) || /^blob:/i.test(url));
  }

  function formatBytes(bytes) {
    var n = Number(bytes) || 0;
    if (n < 1024) {
      return n + ' B';
    }
    if (n < 1024 * 1024) {
      return (n / 1024).toFixed(1) + ' KB';
    }
    if (n < 1024 * 1024 * 1024) {
      return (n / (1024 * 1024)).toFixed(2) + ' MB';
    }
    return (n / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
  }

  function pad2(n) {
    return n < 10 ? '0' + n : String(n);
  }

  function formatTime(iso) {
    if (!iso) {
      return '';
    }
    var d = new Date(iso);
    if (isNaN(d.getTime())) {
      return '';
    }
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  function formatDateLabel(iso) {
    if (!iso) {
      return 'Hari ini';
    }
    var d = new Date(iso);
    if (isNaN(d.getTime())) {
      return 'Hari ini';
    }
    var now = new Date();
    var dKey = d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
    var nowKey = now.getFullYear() + '-' + pad2(now.getMonth() + 1) + '-' + pad2(now.getDate());
    if (dKey === nowKey) {
      return 'Hari ini';
    }
    var yest = new Date(now.getTime() - 86400000);
    var yKey = yest.getFullYear() + '-' + pad2(yest.getMonth() + 1) + '-' + pad2(yest.getDate());
    if (dKey === yKey) {
      return 'Kemarin';
    }
    var months = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
    return d.getDate() + ' ' + months[d.getMonth()] + ' ' + d.getFullYear();
  }

  function getFileExt(name, mime) {
    var s = String(name || '');
    var dot = s.lastIndexOf('.');
    if (dot !== -1 && dot < s.length - 1) {
      return s.slice(dot + 1).toUpperCase().slice(0, 5);
    }
    if (mime) {
      var parts = String(mime).split('/');
      if (parts[1]) {
        return parts[1].toUpperCase().slice(0, 5);
      }
    }
    return 'FILE';
  }

  function detectItemMode(item) {
    var sp = String(item.storage_path || '');
    if (sp === TEXT_MARKER_PATH || item.mime_type === 'text/plain' && Number(item.size) === 0 && sp.indexOf('text://') === 0) {
      return 'text';
    }
    if (sp.indexOf('hd_') === 0) {
      return 'hd';
    }
    if (sp.indexOf('doc_') === 0) {
      return 'doc';
    }
    var mime = String(item.mime_type || '');
    if (mime.indexOf('image/') !== 0 && mime.indexOf('video/') !== 0) {
      return 'doc';
    }
    return 'std';
  }

  function setStatus(id, msg) {
    var el = $(id);
    if (!el) {
      return;
    }
    if (msg) {
      el.textContent = msg;
      el.className = 'status-msg';
    } else {
      el.textContent = '';
      el.className = 'status-msg hidden';
    }
  }

  function isConfigured() {
    return (
      isSafeHttpsUrl(SUPABASE_URL) &&
      SUPABASE_URL.indexOf('GANTI_PROJECT_ID') === -1 &&
      SUPABASE_ANON_KEY &&
      SUPABASE_ANON_KEY.indexOf('GANTI_ANON_KEY') === -1
    );
  }

  function getPublicUrl(storagePath) {
    var parts = String(storagePath || '').split('/');
    var encoded = [];
    for (var i = 0; i < parts.length; i++) {
      encoded.push(encodeURIComponent(parts[i]));
    }
    return SUPABASE_URL + '/storage/v1/object/public/' + BUCKET_NAME + '/' + encoded.join('/');
  }

  function sbHeaders(extra) {
    var h = {
      'apikey': SUPABASE_ANON_KEY,
      'Authorization': 'Bearer ' + SUPABASE_ANON_KEY
    };
    if (extra) {
      for (var k in extra) {
        if (Object.prototype.hasOwnProperty.call(extra, k)) {
          h[k] = extra[k];
        }
      }
    }
    return h;
  }

  function sbRest(path, options) {
    if (!isConfigured()) {
      return Promise.reject(new Error('Konfigurasi Supabase belum lengkap.'));
    }
    var opts = options || {};
    var headers = sbHeaders(opts.headers || { 'Content-Type': 'application/json' });
    return fetch(SUPABASE_URL + '/rest/v1/' + path, {
      method: opts.method || 'GET',
      headers: headers,
      body: opts.body
    }).then(function (res) {
      return res.text().then(function (text) {
        var data = null;
        if (text) {
          try {
            data = JSON.parse(text);
          } catch (e) {
            data = null;
          }
        }
        if (!res.ok) {
          var msg = (data && (data.message || data.error || data.hint)) ? (data.message || data.error || data.hint) : ('HTTP ' + res.status);
          throw new Error(msg);
        }
        return data;
      });
    });
  }

  function renderQuota(used) {
    var u = Number(used) || 0;
    var pct = STORAGE_LIMIT_BYTES > 0 ? Math.min(100, Math.round((u / STORAGE_LIMIT_BYTES) * 100)) : 0;
    $('quota-fill').style.width = pct + '%';
    $('quota-text').textContent = formatBytes(u) + ' / ' + formatBytes(STORAGE_LIMIT_BYTES) + ' (' + pct + '%)';
  }

  function switchPage(page) {
    state.page = page;
    closeAttachMenu();

    var contentEl = $('main-content');
    if (contentEl) {
      contentEl.className = page === 'chat' ? 'content chat-mode' : 'content';
    }

    var pages = ['chat', 'gallery', 'home'];
    for (var i = 0; i < pages.length; i++) {
      var p = pages[i];
      var el = $('page-' + p);
      if (el) {
        el.className = p === page ? (p === 'chat' ? 'page page-chat' : 'page') : 'page hidden';
      }
    }

    var navBtns = document.querySelectorAll('.nav-btn');
    for (var j = 0; j < navBtns.length; j++) {
      var btn = navBtns[j];
      var target = btn.getAttribute('data-page');
      btn.className = target === page ? 'nav-btn active' : 'nav-btn';
    }

    if (page === 'chat') {
      loadChat(true);
    } else if (page === 'gallery') {
      loadGallery();
    } else if (page === 'home') {
      loadHomeData();
    }
  }

  /* ==================== RUANG CHAT ALA WHATSAPP ==================== */

  function isNearBottom() {
    var scrollY = window.pageYOffset || document.documentElement.scrollTop || document.body.scrollTop || 0;
    var winH = window.innerHeight || document.documentElement.clientHeight || 600;
    var docH = Math.max(document.body.scrollHeight || 0, document.documentElement.scrollHeight || 0);
    return (docH - (scrollY + winH)) < 180;
  }

  function scrollChatToBottom() {
    setTimeout(function () {
      var docH = Math.max(document.body.scrollHeight || 0, document.documentElement.scrollHeight || 0);
      window.scrollTo(0, docH + 500);
    }, 30);
  }

  function computeSignature(rows) {
    var parts = [];
    for (var i = 0; i < rows.length; i++) {
      parts.push(rows[i].id + ':' + (rows[i].trashed ? '1' : '0'));
    }
    return parts.join('|');
  }

  function loadChat(forceScroll) {
    if (state.chatLoading) {
      return;
    }
    state.chatLoading = true;
    sbRest(TABLE_NAME + '?trashed=eq.false&order=created_at.desc&limit=60')
      .then(function (rows) {
        state.chatLoading = false;
        var list = (rows || []).slice();
        list.reverse(); // Urutan kronologis WA: lama di atas, terbaru di bawah
        var sig = computeSignature(list);
        var wasNearBottom = isNearBottom();
        state.chatItems = list;

        if (sig !== state.chatSignature || forceScroll) {
          state.chatSignature = sig;
          renderChatStream();
          if (forceScroll || wasNearBottom) {
            scrollChatToBottom();
          }
        }
      })
      .catch(function (err) {
        state.chatLoading = false;
        if (!state.chatItems.length && !state.pendingUploads.length) {
          $('chat-stream').innerHTML = '<div class="chat-empty">Gagal memuat chat: ' + escapeHtml(err.message || 'Koneksi bermasalah') + '</div>';
        }
      });
  }

  function buildBubbleHtml(item, isPending) {
    var id = escapeHtml(item.id);
    var mode = isPending ? item.mode : detectItemMode(item);
    var mime = String(item.mime_type || '');
    var isImg = mime.indexOf('image/') === 0;
    var isVid = mime.indexOf('video/') === 0;
    var name = escapeHtml(item.name || 'Berkas');
    var rawCaption = item.caption || '';
    var timeStr = escapeHtml(formatTime(item.created_at));
    var sizeStr = escapeHtml(formatBytes(item.size));
    var mediaUrl = isPending ? (item.localUrl || '') : getPublicUrl(item.storage_path);
    var dlUrl = (!isPending && mode !== 'text' && isSafeHttpsUrl(mediaUrl))
      ? (mediaUrl + '?download=' + encodeURIComponent(item.name || 'bridge6-file'))
      : '';

    // 1. Pesan Teks Murni
    if (mode === 'text') {
      return (
        '<div class="wa-row" id="bubble-' + id + '">' +
          '<div class="wa-bubble wa-bubble-textonly">' +
            '<div class="wa-caption">' + linkifyText(rawCaption) + '</div>' +
            '<div class="wa-meta">' +
              '<div class="wa-meta-actions">' +
                (!isPending ? '<button type="button" class="wa-del-btn" data-chat-action="delete-text" data-id="' + id + '">Hapus</button>' : '') +
              '</div>' +
              '<div class="wa-meta-right">' +
                '<span>' + timeStr + '</span>' +
                (isPending ? '<span class="wa-clock">&#9203;</span>' : '<span class="wa-ticks">&#10003;&#10003;</span>') +
              '</div>' +
            '</div>' +
          '</div>' +
        '</div>'
      );
    }

    var innerMedia = '';

    // 2. Mode File / Dokumen (atau file non-foto/video)
    if (mode === 'doc' || (!isImg && !isVid)) {
      var ext = escapeHtml(getFileExt(item.name, mime));
      innerMedia =
        '<div class="wa-doc-card" data-chat-action="preview" data-id="' + id + '">' +
          '<div class="wa-doc-icon">' + ext + '</div>' +
          '<div class="wa-doc-info">' +
            '<div class="wa-doc-name">' + name + '</div>' +
            '<div class="wa-doc-sub">' + sizeStr + ' &bull; ' + ext + ' &bull; File Asli</div>' +
          '</div>' +
          (dlUrl ? '<a class="wa-doc-dl" href="' + escapeHtml(dlUrl) + '" download="' + name + '" onclick="event.stopPropagation();" title="Unduh">&#8595;</a>' : '') +
        '</div>';
    } else if (isImg && isSafeMediaSrc(mediaUrl)) {
      // 3. Mode Foto (Standar atau HD)
      var imgBadges = mode === 'hd' ? '<div class="wa-badge-overlay"><span class="wa-hd-tag">HD</span></div>' : '';
      innerMedia =
        '<div class="wa-media-box" data-chat-action="preview" data-id="' + id + '">' +
          imgBadges +
          '<img class="wa-bubble-img" src="' + escapeHtml(mediaUrl) + '" alt="' + name + '">' +
        '</div>';
    } else if (isVid && isSafeMediaSrc(mediaUrl)) {
      // 4. Mode Video (Standar atau HD)
      var vidBadges =
        '<div class="wa-badge-overlay">' +
          (mode === 'hd' ? '<span class="wa-hd-tag">HD</span>' : '') +
          '<span class="wa-type-tag">&#9654; VIDEO</span>' +
        '</div>';
      var playType = (mime === 'video/quicktime' || mime === 'video/mp4') ? 'video/mp4' : mime;
      innerMedia =
        '<div class="wa-media-box">' +
          vidBadges +
          '<video class="wa-bubble-video" controls playsinline webkit-playsinline preload="metadata">' +
            '<source src="' + escapeHtml(mediaUrl) + '" type="' + escapeHtml(playType) + '">' +
            '<source src="' + escapeHtml(mediaUrl) + '">' +
          '</video>' +
        '</div>';
    }

    var progHtml = '';
    if (isPending) {
      if (item.error) {
        progHtml = '<div class="wa-prog-err">Gagal: ' + escapeHtml(item.error) + '</div>';
      } else {
        var pct = Number(item.progress) || 5;
        progHtml =
          '<div class="wa-prog-wrap">' +
            '<div class="wa-prog-bar"><div id="prog-fill-' + id + '" class="wa-prog-fill" style="width:' + pct + '%;"></div></div>' +
          '</div>';
      }
    }

    return (
      '<div class="wa-row" id="bubble-' + id + '">' +
        '<div class="wa-bubble">' +
          innerMedia +
          progHtml +
          (rawCaption ? '<div class="wa-caption">' + linkifyText(rawCaption) + '</div>' : '') +
          '<div class="wa-meta">' +
            '<div class="wa-meta-actions">' +
              (dlUrl ? '<a href="' + escapeHtml(dlUrl) + '" download="' + name + '">&#8595; Unduh (' + sizeStr + ')</a>' : '<span>' + sizeStr + '</span>') +
              (!isPending ? '<button type="button" class="wa-del-btn" data-chat-action="trash" data-id="' + id + '">Hapus</button>' : '') +
            '</div>' +
            '<div class="wa-meta-right">' +
              '<span id="status-txt-' + id + '">' + (isPending && !item.error ? (item.progress + '%') : timeStr) + '</span>' +
              (isPending ? '<span class="wa-clock">&#9203;</span>' : '<span class="wa-ticks">&#10003;&#10003;</span>') +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>'
    );
  }

  function renderChatStream() {
    var container = $('chat-stream');
    if (!state.chatItems.length && !state.pendingUploads.length) {
      container.innerHTML =
        '<div class="chat-empty">' +
          '<strong>Ruang Chat Bridge6 Siap!</strong><br>' +
          'Ketuk ikon klip <strong>&#128206;</strong> atau kamera di bawah untuk kirim <strong>Foto Biasa</strong>, <strong>Foto/Video HD</strong>, <strong>Video</strong>, atau <strong>File Asli</strong> antar iPhone 6 &amp; Android.' +
        '</div>';
      return;
    }

    var html = [];
    var lastDateLabel = '';

    for (var i = 0; i < state.chatItems.length; i++) {
      var it = state.chatItems[i];
      var dLabel = formatDateLabel(it.created_at);
      if (dLabel !== lastDateLabel) {
        lastDateLabel = dLabel;
        html.push('<div class="wa-date-divider"><span class="wa-date-chip">' + escapeHtml(dLabel) + '</span></div>');
      }
      html.push(buildBubbleHtml(it, false));
    }

    for (var j = 0; j < state.pendingUploads.length; j++) {
      var pItem = state.pendingUploads[j];
      var pLabel = 'Hari ini';
      if (pLabel !== lastDateLabel) {
        lastDateLabel = pLabel;
        html.push('<div class="wa-date-divider"><span class="wa-date-chip">Hari ini</span></div>');
      }
      html.push(buildBubbleHtml(pItem, true));
    }

    container.innerHTML = html.join('');
  }

  /* ==================== PENGIRIMAN PESAN, FOTO, VIDEO, HD, & FILE ==================== */

  function sanitizeFileName(name) {
    return String(name || 'file').replace(/[^a-zA-Z0-9._-]/g, '_');
  }

  function dataUrlToBlob(dataUrl) {
    var parts = dataUrl.split(',');
    var mimeMatch = parts[0].match(/:(.*?);/);
    var mime = mimeMatch ? mimeMatch[1] : 'image/jpeg';
    var bstr = atob(parts[1]);
    var n = bstr.length;
    var u8 = new Uint8Array(n);
    for (var i = 0; i < n; i++) {
      u8[i] = bstr.charCodeAt(i);
    }
    return new Blob([u8], { type: mime });
  }

  // Kompresi ringan HANYA untuk Foto Standar (HD OFF). Mode HD & File 100% utuh tanpa sentuhan canvas!
  function prepareStandardImage(file, callback) {
    var mime = String(file.type || '');
    if (mime.indexOf('image/') !== 0 || mime === 'image/gif' || file.size <= 350 * 1024 || !window.URL || !URL.createObjectURL) {
      callback(file);
      return;
    }
    var objUrl = URL.createObjectURL(file);
    var img = new Image();
    img.onload = function () {
      try {
        var w = img.naturalWidth || img.width || 0;
        var h = img.naturalHeight || img.height || 0;
        URL.revokeObjectURL(objUrl);
        if (!w || !h) {
          callback(file);
          return;
        }
        var maxDim = 1600;
        var scale = Math.min(1, maxDim / Math.max(w, h));
        var tw = Math.max(1, Math.round(w * scale));
        var th = Math.max(1, Math.round(h * scale));
        var canvas = document.createElement('canvas');
        canvas.width = tw;
        canvas.height = th;
        var ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, tw, th);

        if (canvas.toBlob) {
          canvas.toBlob(function (blob) {
            if (blob && blob.size < file.size) {
              callback(blob);
            } else {
              callback(file);
            }
          }, 'image/jpeg', 0.82);
        } else {
          var dUrl = canvas.toDataURL('image/jpeg', 0.82);
          var fallbackBlob = dataUrlToBlob(dUrl);
          callback(fallbackBlob.size < file.size ? fallbackBlob : file);
        }
      } catch (e) {
        callback(file);
      }
    };
    img.onerror = function () {
      URL.revokeObjectURL(objUrl);
      callback(file);
    };
    img.src = objUrl;
  }

  function xhrUploadStorage(storagePath, blobOrFile, mimeType, onProgress) {
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      var url = SUPABASE_URL + '/storage/v1/object/' + BUCKET_NAME + '/' + encodeURIComponent(storagePath);
      xhr.open('POST', url, true);
      xhr.setRequestHeader('apikey', SUPABASE_ANON_KEY);
      xhr.setRequestHeader('Authorization', 'Bearer ' + SUPABASE_ANON_KEY);
      xhr.setRequestHeader('Content-Type', mimeType || 'application/octet-stream');
      xhr.setRequestHeader('x-upsert', 'false');

      if (xhr.upload && onProgress) {
        xhr.upload.onprogress = function (evt) {
          if (evt.lengthComputable && evt.total > 0) {
            var pct = Math.max(5, Math.min(99, Math.round((evt.loaded / evt.total) * 100)));
            onProgress(pct);
          }
        };
      }

      xhr.onload = function () {
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve();
        } else {
          var errText = xhr.responseText || ('HTTP ' + xhr.status);
          try {
            var parsed = JSON.parse(errText);
            if (parsed && (parsed.message || parsed.error)) {
              errText = parsed.message || parsed.error;
            }
          } catch (e) {}
          reject(new Error(errText));
        }
      };

      xhr.onerror = function () {
        reject(new Error('Koneksi jaringan terputus saat mengunggah.'));
      };

      xhr.send(blobOrFile);
    });
  }

  function removePendingById(tempId) {
    var next = [];
    for (var i = 0; i < state.pendingUploads.length; i++) {
      if (state.pendingUploads[i].id !== tempId) {
        next.push(state.pendingUploads[i]);
      } else if (state.pendingUploads[i].localUrl) {
        try {
          URL.revokeObjectURL(state.pendingUploads[i].localUrl);
        } catch (e) {}
      }
    }
    state.pendingUploads = next;
  }

  function updateHeaderSyncStatus() {
    var sub = $('wa-room-sub');
    if (!sub) {
      return;
    }
    var activePending = 0;
    for (var i = 0; i < state.pendingUploads.length; i++) {
      if (!state.pendingUploads[i].error) {
        activePending++;
      }
    }
    if (activePending > 0) {
      sub.textContent = 'Mengirim ' + activePending + ' berkas di latar belakang...';
    } else {
      sub.textContent = 'Foto \u2022 Video \u2022 HD \u2022 File';
    }
  }

  function enqueueFilesToChat(files, mode, captionText) {
    if (!files || !files.length) {
      return;
    }
    var queue = [];

    for (var i = 0; i < files.length; i++) {
      var f = files[i];
      var tempId = 'temp_' + Date.now() + '_' + i + '_' + Math.floor(Math.random() * 9999);
      var mime = f.type || 'application/octet-stream';
      var localUrl = '';
      if ((mime.indexOf('image/') === 0 || mime.indexOf('video/') === 0) && mode !== 'doc' && files.length <= 3 && window.URL && URL.createObjectURL) {
        localUrl = URL.createObjectURL(f);
      }

      var pObj = {
        id: tempId,
        file: f,
        name: f.name || ('media-' + Date.now()),
        mime_type: mime,
        size: f.size,
        caption: i === 0 ? (captionText || '') : '',
        mode: mode,
        localUrl: localUrl,
        progress: 5,
        error: '',
        created_at: new Date().toISOString()
      };

      if (f.size > MAX_UPLOAD_BYTES) {
        pObj.error = 'Melebihi batas 50 MB (' + formatBytes(f.size) + ')';
      } else {
        queue.push(pObj);
      }
      state.pendingUploads.push(pObj);
    }

    renderChatStream();
    scrollChatToBottom();
    updateHeaderSyncStatus();

    var idx = 0;
    var concurrency = Math.min(2, queue.length);

    function processOne(pItem) {
      var prepareFn = (pItem.mode === 'std' && pItem.mime_type.indexOf('image/') === 0)
        ? prepareStandardImage
        : function (rawFile, cb) { cb(rawFile); };

      prepareFn(pItem.file, function (finalBlob) {
        var finalMime = (finalBlob && finalBlob.type) ? finalBlob.type : pItem.mime_type;
        var finalSize = finalBlob ? finalBlob.size : pItem.size;
        var prefix = pItem.mode === 'hd' ? 'hd_' : (pItem.mode === 'doc' ? 'doc_' : 'std_');
        var storagePath = prefix + Date.now() + '_' + Math.floor(Math.random() * 10000) + '_' + sanitizeFileName(pItem.name);

        xhrUploadStorage(storagePath, finalBlob, finalMime, function (pct) {
          pItem.progress = pct;
          var barEl = $('prog-fill-' + pItem.id);
          if (barEl) {
            barEl.style.width = pct + '%';
          }
          var txtEl = $('status-txt-' + pItem.id);
          if (txtEl) {
            txtEl.textContent = pct + '%';
          }
        })
          .then(function () {
            return sbRest(TABLE_NAME, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'Prefer': 'return=minimal'
              },
              body: JSON.stringify({
                name: pItem.name,
                mime_type: finalMime,
                size: finalSize,
                caption: (pItem.caption || '').slice(0, 500),
                storage_path: storagePath,
                trashed: false
              })
            });
          })
          .then(function () {
            removePendingById(pItem.id);
            updateHeaderSyncStatus();
            loadChat(false);
            runNext();
          })
          .catch(function (err) {
            pItem.error = err && err.message ? err.message : 'Gagal mengirim';
            updateHeaderSyncStatus();
            renderChatStream();
            runNext();
          });
      });
    }

    function runNext() {
      if (idx >= queue.length) {
        return;
      }
      var item = queue[idx];
      idx++;
      processOne(item);
    }

    setTimeout(function () {
      for (var w = 0; w < concurrency; w++) {
        runNext();
      }
    }, 0);
  }

  function sendTextMessage() {
    var input = $('chat-text-input');
    var text = (input.value || '').trim();
    if (!text) {
      return;
    }
    input.value = '';

    var tempId = 'temp_txt_' + Date.now();
    state.pendingUploads.push({
      id: tempId,
      name: 'Pesan',
      mime_type: 'text/plain',
      size: 0,
      caption: text.slice(0, 1000),
      mode: 'text',
      progress: 100,
      error: '',
      created_at: new Date().toISOString()
    });
    renderChatStream();
    scrollChatToBottom();

    sbRest(TABLE_NAME, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Prefer': 'return=minimal'
      },
      body: JSON.stringify({
        name: 'Pesan',
        mime_type: 'text/plain',
        size: 0,
        caption: text.slice(0, 1000),
        storage_path: TEXT_MARKER_PATH,
        trashed: false
      })
    })
      .then(function () {
        removePendingById(tempId);
        loadChat(true);
      })
      .catch(function (err) {
        for (var i = 0; i < state.pendingUploads.length; i++) {
          if (state.pendingUploads[i].id === tempId) {
            state.pendingUploads[i].error = err.message || 'Gagal kirim teks';
          }
        }
        renderChatStream();
      });
  }

  /* ==================== WA MEDIA PREVIEW COMPOSER (HD / STANDAR / FILE) ==================== */

  function closeAttachMenu() {
    var menu = $('wa-attach-menu');
    if (menu) {
      menu.className = 'wa-attach-menu hidden';
    }
  }

  function updateComposerUi() {
    var hdBtn = $('btn-comp-hd');
    var docBtn = $('btn-comp-doc');
    var banner = $('comp-mode-banner');

    hdBtn.className = state.composerMode === 'hd' ? 'wa-mode-pill active' : 'wa-mode-pill';
    hdBtn.textContent = state.composerMode === 'hd' ? 'HD \u2713' : 'HD';
    docBtn.className = state.composerMode === 'doc' ? 'wa-mode-pill active' : 'wa-mode-pill';

    if (state.composerMode === 'hd') {
      banner.textContent = 'Kualitas HD (100% Asli) \u2022 Warna & resolusi utuh tanpa kompresi';
    } else if (state.composerMode === 'doc') {
      banner.textContent = 'Mode File / Dokumen \u2022 Dikirim utuh sebagai lampiran berkas asli';
    } else {
      banner.textContent = 'Kualitas Standar \u2022 Ukuran lebih hemat & cepat terkirim';
    }
  }

  function openComposer(fileList, initialMode) {
    closeAttachMenu();
    if (!fileList || !fileList.length) {
      return;
    }
    var arr = [];
    var totalBytes = 0;
    for (var i = 0; i < fileList.length; i++) {
      arr.push(fileList[i]);
      totalBytes += fileList[i].size || 0;
    }
    state.composerFiles = arr;
    state.composerMode = initialMode || (state.defaultHd ? 'hd' : 'std');

    if (state.composerObjUrl) {
      try { URL.revokeObjectURL(state.composerObjUrl); } catch (e) {}
      state.composerObjUrl = null;
    }

    var imgEl = $('comp-preview-img');
    var vidEl = $('comp-preview-video');
    var cardEl = $('comp-preview-card');
    imgEl.className = 'wa-comp-img hidden';
    imgEl.removeAttribute('src');
    vidEl.pause();
    vidEl.className = 'wa-comp-video hidden';
    vidEl.removeAttribute('src');
    cardEl.className = 'wa-comp-filecard hidden';

    var first = arr[0];
    var mime = String(first.type || '');
    var allMedia = (mime.indexOf('image/') === 0 || mime.indexOf('video/') === 0);

    if (!allMedia && initialMode !== 'doc') {
      state.composerMode = 'doc';
    }

    if (arr.length === 1 && state.composerMode !== 'doc' && mime.indexOf('image/') === 0 && window.URL && URL.createObjectURL) {
      state.composerObjUrl = URL.createObjectURL(first);
      imgEl.src = state.composerObjUrl;
      imgEl.className = 'wa-comp-img';
    } else if (arr.length === 1 && state.composerMode !== 'doc' && mime.indexOf('video/') === 0 && window.URL && URL.createObjectURL) {
      state.composerObjUrl = URL.createObjectURL(first);
      vidEl.src = state.composerObjUrl;
      vidEl.className = 'wa-comp-video';
    } else {
      var names = [];
      for (var k = 0; k < Math.min(4, arr.length); k++) {
        names.push(escapeHtml(arr[k].name) + ' (' + formatBytes(arr[k].size) + ')');
      }
      if (arr.length > 4) {
        names.push('+' + (arr.length - 4) + ' berkas lainnya');
      }
      cardEl.innerHTML =
        '<div style="font-size:17px;font-weight:700;margin-bottom:8px;">' + arr.length + ' Berkas Dipilih</div>' +
        '<div style="font-size:13px;color:#99e6d5;margin-bottom:10px;">Total: ' + formatBytes(totalBytes) + '</div>' +
        '<div style="font-size:12px;color:#cbd5e1;line-height:1.6;word-break:break-all;">' + names.join('<br>') + '</div>';
      cardEl.className = 'wa-comp-filecard';
    }

    $('comp-caption-input').value = '';
    updateComposerUi();
    $('wa-composer-modal').className = 'wa-composer';
  }

  function closeComposer() {
    var vidEl = $('comp-preview-video');
    vidEl.pause();
    vidEl.removeAttribute('src');
    $('comp-preview-img').removeAttribute('src');
    if (state.composerObjUrl) {
      try { URL.revokeObjectURL(state.composerObjUrl); } catch (e) {}
      state.composerObjUrl = null;
    }
    state.composerFiles = [];
    $('wa-composer-modal').className = 'wa-composer hidden';
  }

  /* ==================== HOME & GALERI ==================== */

  function loadHomeData() {
    $('quota-text').textContent = 'Memuat kuota...';
    sbRest(TABLE_NAME + '?select=size,trashed,storage_path')
      .then(function (rows) {
        var list = rows || [];
        var used = 0;
        var activeCount = 0;
        var trashCount = 0;
        for (var i = 0; i < list.length; i++) {
          if (list[i].storage_path === TEXT_MARKER_PATH) {
            continue;
          }
          used += Number(list[i].size) || 0;
          if (list[i].trashed) {
            trashCount++;
          } else {
            activeCount++;
          }
        }
        renderQuota(used);
        $('stat-active').textContent = String(activeCount);
        $('stat-trash').textContent = String(trashCount);
      })
      .catch(function (err) {
        $('quota-text').textContent = err.message || 'Gagal memuat ringkasan.';
      });
  }

  function updateBulkControls() {
    var ids = getSelectedIds();
    var hasSel = ids.length > 0;
    var isTrash = state.tab === 'trash';

    $('btn-bulk-trash').className = (!isTrash && hasSel) ? 'btn-small btn-danger' : 'btn-small btn-danger hidden';
    $('btn-bulk-restore').className = (isTrash && hasSel) ? 'btn-small btn-accent' : 'btn-small btn-accent hidden';
    $('btn-bulk-delete').className = (isTrash && hasSel) ? 'btn-small btn-danger' : 'btn-small btn-danger hidden';

    $('chk-select-all').checked = state.items.length > 0 && ids.length === state.items.length;
  }

  function getSelectedIds() {
    var ids = [];
    for (var id in state.selected) {
      if (Object.prototype.hasOwnProperty.call(state.selected, id) && state.selected[id]) {
        ids.push(id);
      }
    }
    return ids;
  }

  function loadGallery() {
    state.selected = {};
    $('chk-select-all').checked = false;
    updateBulkControls();
    setStatus('gallery-status', 'Memuat galeri...');

    var isTrash = state.tab === 'trash';
    sbRest(TABLE_NAME + '?trashed=eq.' + (isTrash ? 'true' : 'false') + '&storage_path=neq.' + encodeURIComponent(TEXT_MARKER_PATH) + '&order=created_at.desc&limit=40')
      .then(function (rows) {
        state.items = rows || [];
        setStatus('gallery-status', '');
        renderGallery();
      })
      .catch(function (err) {
        state.items = [];
        renderGallery();
        setStatus('gallery-status', err.message || 'Gagal memuat galeri.');
      });
  }

  function renderGallery() {
    var grid = $('gallery-grid');
    if (!state.items.length) {
      grid.innerHTML = '<div class="gallery-empty">Belum ada media atau berkas di tab ini.</div>';
      updateBulkControls();
      return;
    }

    var isTrash = state.tab === 'trash';
    var html = [];

    for (var i = 0; i < state.items.length; i++) {
      var item = state.items[i];
      var id = escapeHtml(item.id);
      var name = escapeHtml(item.name || 'Tanpa nama');
      var caption = escapeHtml(item.caption || '');
      var checked = state.selected[item.id] ? ' checked' : '';
      var fileUrl = getPublicUrl(item.storage_path);
      var mode = detectItemMode(item);
      var mime = String(item.mime_type || '');
      var isImage = mime.indexOf('image/') === 0;
      var isVideo = mime.indexOf('video/') === 0;
      var thumbHtml;

      var badgeRight = '';
      if (mode === 'hd') {
        badgeRight = '<div class="gal-badge-right"><span class="wa-hd-tag">HD</span></div>';
      } else if (mode === 'doc') {
        badgeRight = '<div class="gal-badge-right"><span class="wa-type-tag">FILE</span></div>';
      }

      if (isImage && isSafeHttpsUrl(fileUrl)) {
        thumbHtml = '<img class="thumb-img" src="' + escapeHtml(fileUrl) + '" alt="' + name + '">';
      } else if (isVideo) {
        thumbHtml = '<div class="thumb-placeholder">&#9654; VIDEO<br><span style="font-size:11px;color:#8696a0;">' + escapeHtml(formatBytes(item.size)) + '</span></div>';
      } else {
        thumbHtml = '<div class="thumb-placeholder">' + escapeHtml(getFileExt(item.name, mime)) + '<br><span style="font-size:11px;color:#8696a0;">' + escapeHtml(formatBytes(item.size)) + '</span></div>';
      }

      var actionBtns;
      if (!isTrash) {
        actionBtns = '<button type="button" class="btn-small btn-danger" data-action="trash-one" data-id="' + id + '">Hapus</button>';
      } else {
        actionBtns =
          '<button type="button" class="btn-small btn-accent" data-action="restore-one" data-id="' + id + '">Pulihkan</button>' +
          '<button type="button" class="btn-small btn-danger" data-action="delete-one" data-id="' + id + '">Hapus Permanen</button>';
      }

      html.push(
        '<div class="gallery-item-wrap">' +
          '<div class="gallery-card">' +
            '<input type="checkbox" class="item-check" data-id="' + id + '"' + checked + '>' +
            badgeRight +
            '<div class="thumb-box" data-action="open-preview" data-id="' + id + '">' +
              '<div class="thumb-inner">' + thumbHtml + '</div>' +
            '</div>' +
            '<div class="item-meta">' +
              '<div class="item-name">' + name + '</div>' +
              '<div class="item-caption">' + (caption || escapeHtml(formatBytes(item.size))) + '</div>' +
              '<div class="item-actions">' + actionBtns + '</div>' +
            '</div>' +
          '</div>' +
        '</div>'
      );
    }

    grid.innerHTML = html.join('');
    updateBulkControls();
  }

  function findAnyItemById(id) {
    var i;
    for (i = 0; i < state.chatItems.length; i++) {
      if (state.chatItems[i].id === id) {
        return state.chatItems[i];
      }
    }
    for (i = 0; i < state.items.length; i++) {
      if (state.items[i].id === id) {
        return state.items[i];
      }
    }
    return null;
  }

  function openPreviewModal(id) {
    var item = findAnyItemById(id);
    if (!item) {
      return;
    }
    var fileUrl = getPublicUrl(item.storage_path);
    var mime = String(item.mime_type || '');
    var isImage = mime.indexOf('image/') === 0;
    var isVideo = mime.indexOf('video/') === 0;

    $('modal-title').textContent = item.name || 'Preview';
    $('modal-loading').className = 'muted-text hidden';

    var imgEl = $('modal-img');
    var vidEl = $('modal-video');
    imgEl.className = 'modal-img hidden';
    imgEl.removeAttribute('src');
    vidEl.pause();
    vidEl.className = 'modal-video hidden';
    vidEl.removeAttribute('src');
    $('modal-note').className = 'modal-note hidden';
    $('btn-modal-download').className = 'btn btn-wa-green modal-action hidden';
    $('btn-modal-drive').className = 'btn btn-secondary modal-action hidden';
    $('preview-modal').className = 'modal';

    if (isSafeHttpsUrl(fileUrl)) {
      $('btn-modal-drive').href = fileUrl;
      $('btn-modal-drive').className = 'btn btn-secondary modal-action';
      $('btn-modal-download').href = fileUrl + '?download=' + encodeURIComponent(item.name || 'bridge6-file');
      $('btn-modal-download').setAttribute('download', item.name || 'bridge6-file');
      $('btn-modal-download').className = 'btn btn-wa-green modal-action';
    }

    if (isImage && isSafeHttpsUrl(fileUrl)) {
      imgEl.src = fileUrl;
      imgEl.className = 'modal-img';
    } else if (isVideo && isSafeHttpsUrl(fileUrl)) {
      vidEl.src = fileUrl;
      vidEl.className = 'modal-video';
    } else {
      $('modal-note').innerHTML =
        '<strong>' + escapeHtml(item.name || 'Berkas') + '</strong><br>' +
        'Ukuran: ' + escapeHtml(formatBytes(item.size)) + ' &bull; Tipe: ' + escapeHtml(mime || 'File') + '<br><br>' +
        'Ketuk tombol <strong>Unduh</strong> di bawah untuk menyimpan berkas asli.';
      $('modal-note').className = 'modal-note';
    }
  }

  function closePreviewModal() {
    var vidEl = $('modal-video');
    vidEl.pause();
    vidEl.removeAttribute('src');
    $('modal-img').removeAttribute('src');
    $('preview-modal').className = 'modal hidden';
  }

  function runGalleryAction(action, ids, confirmText) {
    if (!ids || !ids.length) {
      return;
    }
    if (!window.confirm(confirmText)) {
      return;
    }
    setStatus('gallery-status', 'Memproses ' + ids.length + ' item...');
    var idList = '(' + ids.join(',') + ')';

    var req;
    if (action === 'trash' || action === 'restore') {
      req = sbRest(TABLE_NAME + '?id=in.' + encodeURIComponent(idList), {
        method: 'PATCH',
        body: JSON.stringify({ trashed: action === 'trash' })
      });
    } else {
      var paths = [];
      for (var i = 0; i < ids.length; i++) {
        var it = findAnyItemById(ids[i]);
        if (it && it.storage_path && it.storage_path !== TEXT_MARKER_PATH) {
          paths.push(it.storage_path);
          paths.push('thumbs/' + it.storage_path);
        }
      }
      var deleteStorage = paths.length
        ? fetch(SUPABASE_URL + '/storage/v1/object/' + BUCKET_NAME, {
            method: 'DELETE',
            headers: sbHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({ prefixes: paths })
          })
        : Promise.resolve();

      req = deleteStorage.then(function () {
        return sbRest(TABLE_NAME + '?id=in.' + encodeURIComponent(idList), {
          method: 'DELETE'
        });
      });
    }

    req
      .then(function () {
        setStatus('gallery-status', 'Selesai memproses ' + ids.length + ' item.');
        if (state.page === 'gallery') {
          loadGallery();
        } else if (state.page === 'chat') {
          loadChat(false);
        }
      })
      .catch(function (err) {
        setStatus('gallery-status', err.message || 'Aksi gagal.');
      });
  }

  /* ==================== EVENT BINDINGS ==================== */

  function bindEvents() {
    $('btn-chat-sync').addEventListener('click', function () {
      if (state.page === 'chat') {
        loadChat(true);
      } else if (state.page === 'gallery') {
        loadGallery();
      } else {
        loadHomeData();
      }
    });

    $('btn-refresh-home').addEventListener('click', function () {
      loadHomeData();
    });

    var quickBtns = document.querySelectorAll('.quick-btn');
    for (var i = 0; i < quickBtns.length; i++) {
      quickBtns[i].addEventListener('click', function () {
        switchPage(this.getAttribute('data-go'));
      });
    }

    var navBtns = document.querySelectorAll('.nav-btn');
    for (var j = 0; j < navBtns.length; j++) {
      navBtns[j].addEventListener('click', function () {
        switchPage(this.getAttribute('data-page'));
      });
    }

    // Menu Lampiran WA (+)
    $('btn-wa-attach').addEventListener('click', function (e) {
      e.stopPropagation();
      var menu = $('wa-attach-menu');
      var isHidden = menu.className.indexOf('hidden') !== -1;
      menu.className = isHidden ? 'wa-attach-menu' : 'wa-attach-menu hidden';
    });

    document.addEventListener('click', function (e) {
      var menu = $('wa-attach-menu');
      if (menu && menu.className.indexOf('hidden') === -1) {
        var t = e.target;
        while (t) {
          if (t === menu || t === $('btn-wa-attach')) {
            return;
          }
          t = t.parentNode;
        }
        closeAttachMenu();
      }
    });

    // Toggle Default HD di bar bawah
    $('btn-bar-hd').addEventListener('click', function () {
      state.defaultHd = !state.defaultHd;
      this.className = state.defaultHd ? 'wa-hd-chip active' : 'wa-hd-chip';
    });

    // Kirim Pesan Teks
    $('btn-wa-send-text').addEventListener('click', function () {
      sendTextMessage();
    });
    $('chat-text-input').addEventListener('keydown', function (e) {
      if (e.keyCode === 13) {
        e.preventDefault();
        sendTextMessage();
      }
    });

    // File Pickers WA
    $('input-wa-media').addEventListener('change', function () {
      var files = this.files;
      openComposer(files, state.defaultHd ? 'hd' : 'std');
      this.value = '';
    });

    $('input-wa-hd').addEventListener('change', function () {
      var files = this.files;
      openComposer(files, 'hd');
      this.value = '';
    });

    $('input-wa-doc').addEventListener('change', function () {
      var files = this.files;
      openComposer(files, 'doc');
      this.value = '';
    });

    $('input-wa-cam-photo').addEventListener('change', function () {
      var files = this.files;
      openComposer(files, state.defaultHd ? 'hd' : 'std');
      this.value = '';
    });

    $('input-wa-cam-video').addEventListener('change', function () {
      var files = this.files;
      openComposer(files, state.defaultHd ? 'hd' : 'std');
      this.value = '';
    });

    // Kontrol WA Preview Composer
    $('btn-comp-cancel').addEventListener('click', closeComposer);

    $('btn-comp-hd').addEventListener('click', function () {
      state.composerMode = state.composerMode === 'hd' ? 'std' : 'hd';
      updateComposerUi();
    });

    $('btn-comp-doc').addEventListener('click', function () {
      state.composerMode = state.composerMode === 'doc' ? (state.defaultHd ? 'hd' : 'std') : 'doc';
      updateComposerUi();
    });

    $('btn-comp-send').addEventListener('click', function () {
      var filesToSend = state.composerFiles.slice();
      var modeToSend = state.composerMode;
      var cap = ($('comp-caption-input').value || '').trim();
      closeComposer();
      enqueueFilesToChat(filesToSend, modeToSend, cap);
    });

    $('comp-caption-input').addEventListener('keydown', function (e) {
      if (e.keyCode === 13) {
        e.preventDefault();
        $('btn-comp-send').click();
      }
    });

    // Klik di dalam Ruang Chat (Preview & Hapus)
    $('chat-stream').addEventListener('click', function (e) {
      var el = e.target;
      while (el && el !== $('chat-stream')) {
        var act = el.getAttribute ? el.getAttribute('data-chat-action') : null;
        if (act) {
          var id = el.getAttribute('data-id');
          if (act === 'preview') {
            openPreviewModal(id);
          } else if (act === 'trash') {
            runGalleryAction('trash', [id], 'Pindahkan media/berkas ini ke Sampah Bridge6?');
          } else if (act === 'delete-text') {
            if (window.confirm('Hapus pesan teks ini?')) {
              sbRest(TABLE_NAME + '?id=eq.' + encodeURIComponent(id), { method: 'DELETE' })
                .then(function () { loadChat(false); })
                .catch(function () {});
            }
          }
          return;
        }
        el = el.parentNode;
      }
    });

    // Tab & Aksi Galeri
    $('tab-active').addEventListener('click', function () {
      if (state.tab === 'active') {
        return;
      }
      state.tab = 'active';
      $('tab-active').className = 'tab-btn active';
      $('tab-trash').className = 'tab-btn';
      loadGallery();
    });

    $('tab-trash').addEventListener('click', function () {
      if (state.tab === 'trash') {
        return;
      }
      state.tab = 'trash';
      $('tab-active').className = 'tab-btn';
      $('tab-trash').className = 'tab-btn active';
      loadGallery();
    });

    $('btn-gallery-refresh').addEventListener('click', function () {
      loadGallery();
    });

    $('chk-select-all').addEventListener('change', function () {
      var checked = this.checked;
      state.selected = {};
      var boxes = document.querySelectorAll('.item-check');
      for (var k = 0; k < boxes.length; k++) {
        boxes[k].checked = checked;
        if (checked) {
          state.selected[boxes[k].getAttribute('data-id')] = true;
        }
      }
      updateBulkControls();
    });

    $('btn-bulk-trash').addEventListener('click', function () {
      var ids = getSelectedIds();
      runGalleryAction('trash', ids, 'Pindahkan ' + ids.length + ' item ke Sampah Bridge6?');
    });

    $('btn-bulk-restore').addEventListener('click', function () {
      var ids = getSelectedIds();
      runGalleryAction('restore', ids, 'Pulihkan ' + ids.length + ' item dari Sampah?');
    });

    $('btn-bulk-delete').addEventListener('click', function () {
      var ids = getSelectedIds();
      runGalleryAction('deletePermanent', ids, 'Hapus permanen ' + ids.length + ' item? Tindakan ini tidak bisa dibatalkan.');
    });

    $('gallery-grid').addEventListener('change', function (e) {
      var target = e.target;
      if (target && target.className.indexOf('item-check') !== -1) {
        var id = target.getAttribute('data-id');
        if (target.checked) {
          state.selected[id] = true;
        } else {
          delete state.selected[id];
        }
        updateBulkControls();
      }
    });

    $('gallery-grid').addEventListener('click', function (e) {
      var el = e.target;
      while (el && el !== $('gallery-grid')) {
        var action = el.getAttribute ? el.getAttribute('data-action') : null;
        if (action) {
          var id = el.getAttribute('data-id');
          if (action === 'open-preview') {
            openPreviewModal(id);
          } else if (action === 'trash-one') {
            runGalleryAction('trash', [id], 'Pindahkan item ini ke Sampah Bridge6?');
          } else if (action === 'restore-one') {
            runGalleryAction('restore', [id], 'Pulihkan item ini?');
          } else if (action === 'delete-one') {
            runGalleryAction('deletePermanent', [id], 'Hapus permanen item ini? Tindakan ini tidak bisa dibatalkan.');
          }
          return;
        }
        el = el.parentNode;
      }
    });

    $('btn-modal-close').addEventListener('click', closePreviewModal);
    $('modal-backdrop').addEventListener('click', closePreviewModal);

    // Instal PWA
    $('btn-install-close').addEventListener('click', function () {
      $('install-modal').className = 'modal hidden';
    });
    $('install-backdrop').addEventListener('click', function () {
      $('install-modal').className = 'modal hidden';
    });
    $('btn-install').addEventListener('click', function () {
      if (state.deferredPrompt) {
        state.deferredPrompt.prompt();
        state.deferredPrompt.userChoice.then(function () {
          state.deferredPrompt = null;
        });
        return;
      }
      var ua = navigator.userAgent || '';
      var isIos = /iPad|iPhone|iPod/i.test(ua);
      if (isIos) {
        $('install-guide-text').innerHTML =
          '<strong>Cara instal di iPhone (Safari):</strong><br><br>' +
          '1. Ketuk tombol <strong>Share</strong> (kotak dengan panah ke atas di bawah layar).<br>' +
          '2. Pilih <strong>Add to Home Screen (Tambahkan ke Layar Utama)</strong>.<br>' +
          '3. Ketuk <strong>Add</strong>.';
      } else {
        $('install-guide-text').innerHTML =
          '<strong>Cara instal di Android (Chrome):</strong><br><br>' +
          '1. Ketuk menu <strong>&#8942;</strong> di pojok kanan atas browser.<br>' +
          '2. Pilih <strong>Instal aplikasi</strong> atau <strong>Tambahkan ke Layar utama</strong>.';
      }
      $('install-modal').className = 'modal';
    });
  }

  function startAutoSync() {
    if (state.chatPollingTimer) {
      clearInterval(state.chatPollingTimer);
    }
    state.chatPollingTimer = setInterval(function () {
      if (state.page === 'chat' && !document.hidden && state.pendingUploads.length === 0) {
        loadChat(false);
      }
    }, 6000);
  }

  function setupInstallButton() {
    var isStandalone = (window.navigator && window.navigator.standalone === true) ||
      (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
    if (isStandalone) {
      return;
    }

    var btn = $('btn-install');
    btn.className = 'btn-small btn-wa-install';

    window.addEventListener('beforeinstallprompt', function (e) {
      e.preventDefault();
      state.deferredPrompt = e;
      btn.className = 'btn-small btn-wa-install';
    });

    window.addEventListener('appinstalled', function () {
      state.deferredPrompt = null;
      btn.className = 'btn-small btn-wa-install hidden';
    });
  }

  function registerSw() {
    if ('serviceWorker' in navigator) {
      window.addEventListener('load', function () {
        navigator.serviceWorker.register('./sw.js').catch(function () {});
      });
    }
  }

  function init() {
    bindEvents();
    setupInstallButton();
    registerSw();
    switchPage('chat');
    startAutoSync();
  }

  init();
})();
