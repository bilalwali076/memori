(function () {
  'use strict';

  var SUPABASE_URL = 'https://ckpdyheeuvghzrrnqtua.supabase.co';
  var SUPABASE_ANON_KEY = 'sb_publishable_iCBPr_6ms6oSV1oVlxlISg_ip72-LcE';
  var BUCKET_NAME = 'bridge6';
  var TABLE_NAME = 'bridge6_files';
  var MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
  var STORAGE_LIMIT_BYTES = 1024 * 1024 * 1024;

  var state = {
    page: 'home',
    tab: 'active',
    items: [],
    selected: {},
    cameraFile: null,
    cameraObjectUrl: null,
    uploadFile: null,
    uploadObjectUrl: null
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

  function isSafeHttpsUrl(url) {
    return typeof url === 'string' && /^https:\/\//i.test(url);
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
      return Promise.reject(new Error('Isi SUPABASE_URL dan SUPABASE_ANON_KEY di app.js terlebih dahulu.'));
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
    var pages = ['home', 'camera', 'upload', 'gallery'];
    for (var i = 0; i < pages.length; i++) {
      var p = pages[i];
      var el = $('page-' + p);
      if (el) {
        el.className = p === page ? 'page' : 'page hidden';
      }
    }
    var navBtns = document.querySelectorAll('.nav-btn');
    for (var j = 0; j < navBtns.length; j++) {
      var btn = navBtns[j];
      var target = btn.getAttribute('data-page');
      btn.className = target === page ? 'nav-btn active' : 'nav-btn';
    }
    if (page === 'home') {
      loadHomeData();
    } else if (page === 'gallery') {
      loadGallery();
    }
  }

  function loadHomeData() {
    $('quota-text').textContent = 'Memuat kuota...';
    sbRest(TABLE_NAME + '?select=size,trashed')
      .then(function (rows) {
        var list = rows || [];
        var used = 0;
        var activeCount = 0;
        var trashCount = 0;
        for (var i = 0; i < list.length; i++) {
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

  function handleFilePick(mode, file) {
    var statusId = mode === 'camera' ? 'camera-status' : 'upload-status';
    var wrap = $(mode === 'camera' ? 'camera-preview-wrap' : 'upload-preview-wrap');
    var img = $(mode === 'camera' ? 'camera-preview-img' : 'upload-preview-img');
    var info = $(mode === 'camera' ? 'camera-file-info' : 'upload-file-info');
    var btn = $(mode === 'camera' ? 'btn-camera-upload' : 'btn-file-upload');

    if (mode === 'camera' && state.cameraObjectUrl) {
      URL.revokeObjectURL(state.cameraObjectUrl);
      state.cameraObjectUrl = null;
    }
    if (mode === 'upload' && state.uploadObjectUrl) {
      URL.revokeObjectURL(state.uploadObjectUrl);
      state.uploadObjectUrl = null;
    }

    setStatus(statusId, '');

    if (!file) {
      if (mode === 'camera') {
        state.cameraFile = null;
      } else {
        state.uploadFile = null;
      }
      wrap.className = 'preview-wrap hidden';
      btn.disabled = true;
      return;
    }

    if (file.size > MAX_UPLOAD_BYTES) {
      if (mode === 'camera') {
        state.cameraFile = null;
      } else {
        state.uploadFile = null;
      }
      wrap.className = 'preview-wrap hidden';
      btn.disabled = true;
      setStatus(statusId, 'Ukuran file melebihi batas 8 MB (' + formatBytes(file.size) + ').');
      return;
    }

    if (mode === 'camera') {
      state.cameraFile = file;
    } else {
      state.uploadFile = file;
    }

    wrap.className = 'preview-wrap';
    info.textContent = file.name + ' (' + formatBytes(file.size) + ')';

    if (file.type && file.type.indexOf('image/') === 0 && window.URL && URL.createObjectURL) {
      var objUrl = URL.createObjectURL(file);
      if (mode === 'camera') {
        state.cameraObjectUrl = objUrl;
      } else {
        state.uploadObjectUrl = objUrl;
      }
      img.src = objUrl;
      img.className = 'preview-img';
    } else {
      img.removeAttribute('src');
      img.className = 'preview-img hidden';
    }

    btn.disabled = false;
  }

  function sanitizeFileName(name) {
    return String(name || 'file').replace(/[^a-zA-Z0-9._-]/g, '_');
  }

  function createThumbnailBlob(file, maxDim, quality, callback) {
    if (!file || !file.type || file.type.indexOf('image/') !== 0 || !window.URL || !URL.createObjectURL) {
      callback(null);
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
          callback(null);
          return;
        }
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
            callback(blob || null);
          }, 'image/jpeg', quality);
        } else {
          callback(null);
        }
      } catch (e) {
        callback(null);
      }
    };
    img.onerror = function () {
      URL.revokeObjectURL(objUrl);
      callback(null);
    };
    img.src = objUrl;
  }

  function submitUpload(mode) {
    var file = mode === 'camera' ? state.cameraFile : state.uploadFile;
    var captionEl = $(mode === 'camera' ? 'camera-caption' : 'upload-caption');
    var btn = $(mode === 'camera' ? 'btn-camera-upload' : 'btn-file-upload');
    var inputEl = $(mode === 'camera' ? 'camera-input' : 'upload-input');
    var statusId = mode === 'camera' ? 'camera-status' : 'upload-status';

    if (!file) {
      return;
    }
    if (!isConfigured()) {
      setStatus(statusId, 'Isi SUPABASE_URL dan SUPABASE_ANON_KEY di app.js terlebih dahulu.');
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      setStatus(statusId, 'Ukuran file melebihi 8 MB.');
      return;
    }

    btn.disabled = true;
    setStatus(statusId, 'Menyiapkan thumbnail & mengunggah...');

    var origName = file.name || ('foto-' + Date.now() + '.jpg');
    var mimeType = file.type || 'application/octet-stream';
    var storagePath = Date.now() + '_' + Math.floor(Math.random() * 10000) + '_' + sanitizeFileName(origName);

    createThumbnailBlob(file, 320, 0.72, function (thumbBlob) {
      var uploadOriginal = fetch(SUPABASE_URL + '/storage/v1/object/' + BUCKET_NAME + '/' + encodeURIComponent(storagePath), {
        method: 'POST',
        headers: sbHeaders({
          'Content-Type': mimeType,
          'x-upsert': 'false'
        }),
        body: file
      }).then(function (res) {
        if (!res.ok) {
          return res.text().then(function (t) {
            throw new Error(t || ('Upload storage gagal: HTTP ' + res.status));
          });
        }
      });

      var uploadThumb = thumbBlob
        ? fetch(SUPABASE_URL + '/storage/v1/object/' + BUCKET_NAME + '/thumbs/' + encodeURIComponent(storagePath), {
            method: 'POST',
            headers: sbHeaders({
              'Content-Type': 'image/jpeg',
              'x-upsert': 'true'
            }),
            body: thumbBlob
          }).catch(function () {})
        : Promise.resolve();

      Promise.all([uploadOriginal, uploadThumb])
        .then(function () {
          return sbRest(TABLE_NAME, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Prefer': 'return=representation'
            },
            body: JSON.stringify({
              name: origName,
              mime_type: mimeType,
              size: file.size,
              caption: (captionEl.value || '').slice(0, 200),
              storage_path: storagePath,
              trashed: false
            })
          });
        })
        .then(function () {
          setStatus(statusId, 'Berhasil diunggah (thumbnail ringan + file asli tersimpan).');
          captionEl.value = '';
          inputEl.value = '';
          handleFilePick(mode, null);
        })
        .catch(function (err) {
          btn.disabled = false;
          setStatus(statusId, err.message || 'Gagal mengunggah.');
        });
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
    sbRest(TABLE_NAME + '?trashed=eq.' + (isTrash ? 'true' : 'false') + '&order=created_at.desc&limit=25')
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
      grid.innerHTML = '<div class="gallery-empty">Belum ada berkas di tab ini.</div>';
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
      var thumbUrl = getPublicUrl('thumbs/' + item.storage_path);
      var isImage = item.mime_type && item.mime_type.indexOf('image/') === 0;
      var thumbHtml;

      if (isImage && isSafeHttpsUrl(fileUrl)) {
        thumbHtml = '<img class="thumb-img" src="' + escapeHtml(thumbUrl) + '" data-fallback="' + escapeHtml(fileUrl) + '" onerror="if(this.getAttribute(\'data-fallback\')){var f=this.getAttribute(\'data-fallback\');this.removeAttribute(\'data-fallback\');this.src=f;}" alt="' + name + '">';
      } else {
        thumbHtml = '<div class="thumb-placeholder"><div>' + escapeHtml(item.mime_type || 'Berkas') + '</div></div>';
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
            '<div class="thumb-box" data-action="open-preview" data-id="' + id + '">' +
              '<div class="thumb-inner">' + thumbHtml + '</div>' +
            '</div>' +
            '<div class="item-meta">' +
              '<div class="item-name">' + name + '</div>' +
              (caption ? '<div class="item-caption">' + caption + '</div>' : '') +
              '<div class="item-actions">' + actionBtns + '</div>' +
            '</div>' +
          '</div>' +
        '</div>'
      );
    }

    grid.innerHTML = html.join('');
    updateBulkControls();
  }

  function findItemById(id) {
    for (var i = 0; i < state.items.length; i++) {
      if (state.items[i].id === id) {
        return state.items[i];
      }
    }
    return null;
  }

  function openPreviewModal(id) {
    var item = findItemById(id);
    if (!item) {
      return;
    }
    var fileUrl = getPublicUrl(item.storage_path);
    var isImage = item.mime_type && item.mime_type.indexOf('image/') === 0;

    $('modal-title').textContent = item.name || 'Preview';
    $('modal-loading').className = 'muted-text hidden';
    $('modal-img').className = 'modal-img hidden';
    $('modal-img').removeAttribute('src');
    $('modal-note').className = 'modal-note hidden';
    $('btn-modal-download').className = 'btn btn-primary modal-action hidden';
    $('btn-modal-drive').className = 'btn btn-secondary modal-action hidden';
    $('preview-modal').className = 'modal';

    if (isSafeHttpsUrl(fileUrl)) {
      $('btn-modal-drive').href = fileUrl;
      $('btn-modal-drive').className = 'btn btn-secondary modal-action';
      $('btn-modal-download').href = fileUrl + '?download=' + encodeURIComponent(item.name || 'bridge6-file');
      $('btn-modal-download').setAttribute('download', item.name || 'bridge6-file');
      $('btn-modal-download').className = 'btn btn-primary modal-action';
    }

    if (isImage && isSafeHttpsUrl(fileUrl)) {
      $('modal-img').src = fileUrl;
      $('modal-img').className = 'modal-img';
    } else {
      $('modal-note').textContent = 'Preview gambar tidak tersedia untuk tipe berkas ini.';
      $('modal-note').className = 'modal-note';
    }
  }

  function closePreviewModal() {
    $('preview-modal').className = 'modal hidden';
    $('modal-img').removeAttribute('src');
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
        var it = findItemById(ids[i]);
        if (it && it.storage_path) {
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
        loadGallery();
      })
      .catch(function (err) {
        setStatus('gallery-status', err.message || 'Aksi gagal.');
      });
  }

  function bindEvents() {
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

    $('camera-input').addEventListener('change', function () {
      var file = this.files && this.files[0] ? this.files[0] : null;
      handleFilePick('camera', file);
    });

    $('upload-input').addEventListener('change', function () {
      var file = this.files && this.files[0] ? this.files[0] : null;
      handleFilePick('upload', file);
    });

    $('btn-camera-upload').addEventListener('click', function () {
      submitUpload('camera');
    });

    $('btn-file-upload').addEventListener('click', function () {
      submitUpload('upload');
    });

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
    registerSw();
    switchPage('home');
  }

  init();
})();
