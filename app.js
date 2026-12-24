(function () {
  'use strict';

  var SUPABASE_URL = 'https://ckpdyheeuvghzrrnqtua.supabase.co';
  var SUPABASE_ANON_KEY = 'sb_publishable_iCBPr_6ms6oSV1oVlxlISg_ip72-LcE';
  var BUCKET_NAME = 'bridge6';
  var TABLE_NAME = 'bridge6_files';
  var MAX_UPLOAD_BYTES = 50 * 1024 * 1024; // 50 MB Cloud
  var MAX_P2P_BYTES = 250 * 1024 * 1024;   // 250 MB Mode Lokal Tethering (0 Data)
  var STORAGE_LIMIT_BYTES = 1024 * 1024 * 1024;
  var TEXT_MARKER_PATH = 'text://msg';
  var RTC_SIGNAL_PATH = 'text://rtc';

  var state = {
    page: 'chat',
    tab: 'active',
    items: [],
    chatItems: [],
    chatInitialized: false,
    lastRenderedDate: '',
    pendingUploads: [],
    localRxMap: {},
    chatSignature: '',
    chatPollingTimer: null,
    chatLoading: false,
    selected: {},
    defaultHd: false,
    composerFiles: [],
    composerMode: 'std', // 'std' | 'hd' | 'doc'
    composerUnmirrorVideo: false,
    composerObjUrl: null,
    camStream: null,
    camFacing: 'user',
    camMode: 'photo',
    camRecorder: null,
    camChunks: [],
    camRecording: false,
    camTimerId: null,
    camStartSec: 0,
    peerId: 'p_' + Date.now() + '_' + Math.floor(Math.random() * 99999),
    p2pState: 'off', // 'off' | 'pairing' | 'connected'
    p2pPc: null,
    p2pChannel: null,
    p2pPollTimer: null,
    p2pTargetId: '',
    p2pSeenSignals: {},
    p2pRxCurrent: null,
    rtSocket: null,
    rtConnected: false,
    rtHeartbeatTimer: null,
    rtRefCounter: 1,
    currentModalItem: null,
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

  function makeFile(blob, fileName, mimeType) {
    try {
      return new File([blob], fileName, { type: mimeType });
    } catch (e) {
      blob.name = fileName;
      return blob;
    }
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

  function isItemUnmirrored(item) {
    var sp = String(item.storage_path || '');
    return sp.indexOf('unmir_') === 0;
  }

  function detectItemMode(item) {
    var sp = String(item.storage_path || '');
    if (sp === TEXT_MARKER_PATH || (item.mime_type === 'text/plain' && Number(item.size) === 0 && sp.indexOf('text://') === 0)) {
      return 'text';
    }
    if (sp.indexOf('unmir_') === 0) {
      sp = sp.slice(6);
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
      if (!state.chatInitialized) {
        loadChat(true);
      } else {
        loadChat(false);
      }
    } else if (page === 'gallery') {
      loadGallery();
    } else if (page === 'home') {
      loadHomeData();
    }
  }

  /* ==================== SUPABASE REALTIME WEBSOCKET (< 0.1 DETIK INSTANT SYNC) ==================== */

  function nextRtRef() {
    state.rtRefCounter += 1;
    return String(state.rtRefCounter);
  }

  function sendRealtimeBroadcast(eventName, payloadObj) {
    if (!state.rtSocket || state.rtSocket.readyState !== 1 || !state.rtConnected) {
      return false;
    }
    try {
      state.rtSocket.send(JSON.stringify({
        topic: 'realtime:bridge6-sync',
        event: 'broadcast',
        payload: {
          type: 'broadcast',
          event: eventName,
          payload: payloadObj
        },
        ref: nextRtRef()
      }));
      return true;
    } catch (e) {
      return false;
    }
  }

  function handleRealtimeBroadcast(eventName, payload) {
    if (!payload) {
      return;
    }
    if (eventName === 'chat_insert' && payload.id) {
      if (payload.storage_path === RTC_SIGNAL_PATH) {
        return;
      }
      if (state.chatInitialized && findChatItemIndex(payload.id) === -1 && !$('bubble-' + payload.id)) {
        var wasNear = isNearBottom();
        state.chatItems.push(payload);
        state.chatSignature = computeSignature(state.chatItems);
        appendBubbleToDom(payload, false);
        if (wasNear && state.page === 'chat') {
          scrollChatToBottom();
        }
      }
      return;
    }

    if (eventName === 'chat_remove' && payload.id) {
      var dom = $('bubble-' + payload.id);
      if (dom && dom.parentNode) {
        dom.parentNode.removeChild(dom);
      }
      var idx = findChatItemIndex(payload.id);
      if (idx !== -1) {
        state.chatItems.splice(idx, 1);
        state.chatSignature = computeSignature(state.chatItems);
      }
      return;
    }

    if (eventName === 'rtc_signal' && state.p2pState === 'pairing') {
      processIncomingRtcSignalObj(payload);
    }
  }

  function connectRealtimeSocket() {
    if (!window.WebSocket || !isConfigured()) {
      return;
    }
    if (state.rtSocket && (state.rtSocket.readyState === 0 || state.rtSocket.readyState === 1)) {
      return;
    }

    var wsUrl = SUPABASE_URL.replace(/^https:\/\//i, 'wss://') +
      '/realtime/v1/websocket?apikey=' + encodeURIComponent(SUPABASE_ANON_KEY) + '&vsn=1.0.0';

    var ws;
    try {
      ws = new WebSocket(wsUrl);
    } catch (e) {
      return;
    }
    state.rtSocket = ws;
    state.rtConnected = false;

    ws.onopen = function () {
      try {
        ws.send(JSON.stringify({
          topic: 'realtime:bridge6-sync',
          event: 'phx_join',
          payload: { config: { broadcast: { self: false } } },
          ref: nextRtRef()
        }));
      } catch (eJoin) {}

      if (state.rtHeartbeatTimer) {
        clearInterval(state.rtHeartbeatTimer);
      }
      state.rtHeartbeatTimer = setInterval(function () {
        if (state.rtSocket && state.rtSocket.readyState === 1) {
          try {
            state.rtSocket.send(JSON.stringify({
              topic: 'phoenix',
              event: 'heartbeat',
              payload: {},
              ref: nextRtRef()
            }));
          } catch (eHb) {}
        }
      }, 25000);
    };

    ws.onmessage = function (evt) {
      var msg = null;
      try {
        msg = JSON.parse(evt.data);
      } catch (e) {
        return;
      }
      if (!msg) {
        return;
      }
      if (msg.event === 'phx_reply' && msg.topic === 'realtime:bridge6-sync' && msg.payload && msg.payload.status === 'ok') {
        state.rtConnected = true;
        return;
      }
      if (msg.event === 'broadcast' && msg.payload && msg.payload.event) {
        handleRealtimeBroadcast(msg.payload.event, msg.payload.payload);
      }
    };

    ws.onclose = function () {
      state.rtConnected = false;
      setTimeout(connectRealtimeSocket, 2500);
    };

    ws.onerror = function () {
      state.rtConnected = false;
    };
  }

  /* ==================== MODE LOKAL (HOTSPOT TETHERING / WI-FI P2P 0 KUOTA) ==================== */

  function isP2pReady() {
    return !!(state.p2pState === 'connected' && state.p2pChannel && state.p2pChannel.readyState === 'open');
  }

  function updateP2pButtonUi() {
    var btn = $('btn-p2p-toggle');
    if (!btn) {
      return;
    }
    if (state.p2pState === 'connected') {
      btn.className = 'btn-small btn-p2p connected';
      btn.innerHTML = '&#9889; Lokal ON';
    } else if (state.p2pState === 'pairing') {
      btn.className = 'btn-small btn-p2p pairing';
      btn.innerHTML = '&#9889; Mencari...';
    } else {
      btn.className = 'btn-small btn-p2p';
      btn.innerHTML = '&#9889; Lokal';
    }
    updateHeaderSyncStatus();
  }

  function cleanupRtcSignals() {
    sbRest(TABLE_NAME + '?storage_path=eq.' + encodeURIComponent(RTC_SIGNAL_PATH), {
      method: 'DELETE'
    }).catch(function () {});
  }

  function postRtcSignal(payloadObj) {
    // Kirim instan via WebSocket (< 50ms!) + cadangan tabel REST
    sendRealtimeBroadcast('rtc_signal', payloadObj);
    return sbRest(TABLE_NAME, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Prefer': 'return=minimal'
      },
      body: JSON.stringify({
        name: state.peerId,
        mime_type: 'text/plain',
        size: 0,
        caption: JSON.stringify(payloadObj),
        storage_path: RTC_SIGNAL_PATH,
        trashed: false
      })
    }).catch(function () {});
  }

  function stopP2pMode(silent) {
    if (state.p2pPollTimer) {
      clearInterval(state.p2pPollTimer);
      state.p2pPollTimer = null;
    }
    if (state.p2pChannel) {
      try { state.p2pChannel.close(); } catch (e) {}
      state.p2pChannel = null;
    }
    if (state.p2pPc) {
      try { state.p2pPc.close(); } catch (e2) {}
      state.p2pPc = null;
    }
    state.p2pTargetId = '';
    state.p2pRxCurrent = null;
    state.p2pState = 'off';
    updateP2pButtonUi();
    if (!silent) {
      cleanupRtcSignals();
    }
  }

  function bindDataChannel(dc) {
    state.p2pChannel = dc;
    dc.binaryType = 'arraybuffer';

    dc.onopen = function () {
      if (state.p2pPollTimer) {
        clearInterval(state.p2pPollTimer);
        state.p2pPollTimer = null;
      }
      state.p2pState = 'connected';
      updateP2pButtonUi();
      cleanupRtcSignals();
    };

    dc.onclose = function () {
      if (state.p2pState !== 'off') {
        stopP2pMode(true);
      }
    };

    dc.onerror = function () {
      if (state.p2pState !== 'off' && !isP2pReady()) {
        stopP2pMode(true);
      }
    };

    dc.onmessage = function (evt) {
      handleP2pIncomingData(evt.data);
    };
  }

  function handleP2pIncomingData(data) {
    if (typeof data === 'string') {
      var msg;
      try {
        msg = JSON.parse(data);
      } catch (e) {
        return;
      }
      if (!msg || !msg.kind) {
        return;
      }

      if (msg.kind === 'text') {
        var txtItem = {
          id: msg.id || ('p2p_txt_' + Date.now()),
          name: 'Pesan',
          mime_type: 'text/plain',
          size: 0,
          caption: msg.caption || '',
          storage_path: TEXT_MARKER_PATH,
          created_at: msg.created_at || new Date().toISOString(),
          isIncomingP2p: true
        };
        state.localRxMap[txtItem.id] = txtItem;
        var wasNearT = isNearBottom();
        appendBubbleToDom(txtItem, false);
        if (wasNearT) {
          scrollChatToBottom();
        }
        return;
      }

      if (msg.kind === 'file-start') {
        state.p2pRxCurrent = {
          meta: msg,
          chunks: [],
          received: 0
        };
        var tempRx = {
          id: msg.id,
          name: msg.name || 'berkas',
          mime_type: msg.mime_type || 'application/octet-stream',
          size: Number(msg.size) || 0,
          caption: msg.caption || '',
          mode: msg.mode || 'hd',
          unmirrorVideo: !!msg.unmirrorVideo,
          localUrl: '',
          progress: 5,
          error: '',
          created_at: msg.created_at || new Date().toISOString(),
          isIncomingP2p: true
        };
        var wasNearF = isNearBottom();
        appendBubbleToDom(tempRx, true);
        if (wasNearF) {
          scrollChatToBottom();
        }
        return;
      }

      if (msg.kind === 'file-end' && state.p2pRxCurrent && state.p2pRxCurrent.meta.id === msg.id) {
        var rx = state.p2pRxCurrent;
        state.p2pRxCurrent = null;
        var blob = new Blob(rx.chunks, { type: rx.meta.mime_type || 'application/octet-stream' });
        var blobUrl = URL.createObjectURL(blob);
        var doneItem = {
          id: rx.meta.id,
          name: rx.meta.name || 'berkas',
          mime_type: rx.meta.mime_type || 'application/octet-stream',
          size: blob.size || rx.meta.size || 0,
          caption: rx.meta.caption || '',
          mode: rx.meta.mode || 'hd',
          unmirrorVideo: !!rx.meta.unmirrorVideo,
          localBlobUrl: blobUrl,
          storage_path: (rx.meta.unmirrorVideo ? 'unmir_' : '') + (rx.meta.mode === 'doc' ? 'doc_' : 'hd_') + (rx.meta.name || 'file'),
          created_at: rx.meta.created_at || new Date().toISOString(),
          isIncomingP2p: true
        };
        state.localRxMap[doneItem.id] = doneItem;

        // Ganti balon penerima secara in-place tanpa scroll ke atas
        var oldRow = $('bubble-' + doneItem.id);
        if (oldRow) {
          oldRow.outerHTML = buildBubbleHtml(doneItem, false);
        } else {
          appendBubbleToDom(doneItem, false);
        }
        return;
      }
      return;
    }

    // Data biner chunk file (ArrayBuffer atau Blob)
    if (state.p2pRxCurrent) {
      var cur = state.p2pRxCurrent;
      cur.chunks.push(data);
      var byteLen = data.byteLength || data.size || 0;
      cur.received += byteLen;
      var total = Number(cur.meta.size) || 1;
      var pct = Math.min(99, Math.round((cur.received / total) * 100));
      var ovEl = $('ov-pct-' + cur.meta.id);
      if (ovEl) {
        ovEl.textContent = '\u26A1 ' + pct + '%';
      }
      var docSub = $('doc-sub-' + cur.meta.id);
      if (docSub) {
        docSub.textContent = '\u26A1 Menerima ' + pct + '%...';
      }
    }
  }

  function createPeerConnectionInstance() {
    var PeerConn = window.RTCPeerConnection || window.webkitRTCPeerConnection;
    if (!PeerConn) {
      return null;
    }
    // Prioritaskan kandidat host LAN / Hotspot lokal; STUN hanya cadangan
    var pc = new PeerConn({
      iceServers: [{ urls: 'stun:stun.l.google.com:19302' }]
    });
    return pc;
  }

  function waitIceGatheringComplete(pc, callback) {
    var done = false;
    function finish() {
      if (done) {
        return;
      }
      done = true;
      callback(pc.localDescription);
    }
    if (pc.iceGatheringState === 'complete') {
      finish();
      return;
    }
    pc.onicegatheringstatechange = function () {
      if (pc.iceGatheringState === 'complete') {
        finish();
      }
    };
    pc.onicecandidate = function (evt) {
      if (!evt.candidate) {
        finish();
      }
    };
    // Batas tunggu 650ms agar koneksi Hotspot lokal langsung nyambung kilat (< 1 detik)
    setTimeout(finish, 650);
  }

  function startCallerOffer(remotePeerId) {
    if (state.p2pPc || state.p2pTargetId) {
      return;
    }
    var pc = createPeerConnectionInstance();
    if (!pc) {
      alert('Browser ini tidak mendukung WebRTC Mode Lokal.');
      stopP2pMode(true);
      return;
    }
    state.p2pTargetId = remotePeerId;
    state.p2pPc = pc;
    var dc = pc.createDataChannel('bridge6');
    bindDataChannel(dc);

    pc.createOffer()
      .then(function (offer) {
        return pc.setLocalDescription(offer);
      })
      .then(function () {
        waitIceGatheringComplete(pc, function (desc) {
          if (desc) {
            postRtcSignal({
              type: 'offer',
              from: state.peerId,
              to: remotePeerId,
              sdp: { type: desc.type, sdp: desc.sdp }
            });
          }
        });
      })
      .catch(function () {
        stopP2pMode(true);
      });
  }

  function handleIncomingOffer(sig) {
    if (state.p2pPc) {
      return;
    }
    var pc = createPeerConnectionInstance();
    if (!pc) {
      return;
    }
    state.p2pTargetId = sig.from;
    state.p2pPc = pc;
    pc.ondatachannel = function (evt) {
      if (evt.channel) {
        bindDataChannel(evt.channel);
      }
    };

    var SessionDesc = window.RTCSessionDescription || function (d) { return d; };
    pc.setRemoteDescription(new SessionDesc(sig.sdp))
      .then(function () {
        return pc.createAnswer();
      })
      .then(function (answer) {
        return pc.setLocalDescription(answer);
      })
      .then(function () {
        waitIceGatheringComplete(pc, function (desc) {
          if (desc) {
            postRtcSignal({
              type: 'answer',
              from: state.peerId,
              to: sig.from,
              sdp: { type: desc.type, sdp: desc.sdp }
            });
          }
        });
      })
      .catch(function () {
        stopP2pMode(true);
      });
  }

  function handleIncomingAnswer(sig) {
    if (!state.p2pPc || state.p2pTargetId !== sig.from) {
      return;
    }
    var SessionDesc = window.RTCSessionDescription || function (d) { return d; };
    state.p2pPc.setRemoteDescription(new SessionDesc(sig.sdp)).catch(function () {});
  }

  function processIncomingRtcSignalObj(sig) {
    if (!sig || !sig.from || sig.from === state.peerId || state.p2pState !== 'pairing') {
      return;
    }
    var sigKey = sig.type + ':' + sig.from + ':' + (sig.to || '');
    if (sig.type !== 'hello' && state.p2pSeenSignals[sigKey]) {
      return;
    }
    if (sig.type !== 'hello') {
      state.p2pSeenSignals[sigKey] = true;
    }

    if (sig.type === 'hello' && !state.p2pPc) {
      if (state.peerId > sig.from) {
        startCallerOffer(sig.from);
      } else if (!state.p2pSeenSignals['hello_echo_' + sig.from]) {
        state.p2pSeenSignals['hello_echo_' + sig.from] = true;
        postRtcSignal({ type: 'hello', from: state.peerId });
      }
    } else if (sig.type === 'offer' && sig.to === state.peerId) {
      handleIncomingOffer(sig);
    } else if (sig.type === 'answer' && sig.to === state.peerId) {
      handleIncomingAnswer(sig);
    }
  }

  function pollRtcSignals() {
    if (state.p2pState !== 'pairing') {
      return;
    }
    sbRest(TABLE_NAME + '?storage_path=eq.' + encodeURIComponent(RTC_SIGNAL_PATH) + '&order=created_at.asc&limit=20')
      .then(function (rows) {
        if (state.p2pState !== 'pairing') {
          return;
        }
        var list = rows || [];
        for (var i = 0; i < list.length; i++) {
          var r = list[i];
          if (state.p2pSeenSignals[r.id]) {
            continue;
          }
          state.p2pSeenSignals[r.id] = true;
          var sig = null;
          try {
            sig = JSON.parse(r.caption || '{}');
          } catch (e) {
            sig = null;
          }
          processIncomingRtcSignalObj(sig);
        }
      })
      .catch(function () {});
  }

  function toggleP2pMode() {
    if (state.p2pState !== 'off') {
      stopP2pMode(false);
      return;
    }
    var PeerConn = window.RTCPeerConnection || window.webkitRTCPeerConnection;
    if (!PeerConn) {
      alert('Perangkat ini tidak mendukung WebRTC Mode Lokal.');
      return;
    }
    state.p2pState = 'pairing';
    state.p2pSeenSignals = {};
    updateP2pButtonUi();

    postRtcSignal({ type: 'hello', from: state.peerId });
    pollRtcSignals();
    state.p2pPollTimer = setInterval(pollRtcSignals, 1500);

    // Timeout pencarian 45 detik jika HP kedua belum mengetuk Lokal
    setTimeout(function () {
      if (state.p2pState === 'pairing') {
        stopP2pMode(false);
      }
    }, 45000);
  }

  function streamBlobOverP2p(pItem, blob, finalMime, onProgress) {
    return new Promise(function (resolve, reject) {
      if (!isP2pReady()) {
        reject(new Error('Koneksi Lokal terputus.'));
        return;
      }
      var dc = state.p2pChannel;
      var total = blob.size || 0;
      var msgId = 'p2p_' + Date.now() + '_' + Math.floor(Math.random() * 99999);

      try {
        dc.send(JSON.stringify({
          kind: 'file-start',
          id: msgId,
          name: pItem.name,
          mime_type: finalMime,
          size: total,
          caption: (pItem.caption || '').slice(0, 500),
          mode: pItem.mode,
          unmirrorVideo: !!pItem.unmirrorVideo,
          created_at: pItem.created_at
        }));
      } catch (eStart) {
        reject(eStart);
        return;
      }

      var offset = 0;
      var sliceSize = 524288; // Baca 512 KB per langkah (3x lebih kencang lewat Wi-Fi Hotspot)
      var packetSize = 16384; // Paket 16 KB (aman untuk WebRTC Safari 12 & Chrome)

      function readNextSlice() {
        if (!isP2pReady()) {
          reject(new Error('Koneksi Lokal terputus di tengah pengiriman.'));
          return;
        }
        if (offset >= total) {
          try {
            dc.send(JSON.stringify({ kind: 'file-end', id: msgId }));
            resolve({
              id: msgId,
              name: pItem.name,
              mime_type: finalMime,
              size: total,
              caption: pItem.caption || '',
              mode: pItem.mode,
              unmirrorVideo: !!pItem.unmirrorVideo,
              localBlobUrl: pItem.localUrl || URL.createObjectURL(blob),
              storage_path: (pItem.unmirrorVideo ? 'unmir_' : '') + (pItem.mode === 'doc' ? 'doc_' : (pItem.mode === 'hd' ? 'hd_' : 'std_')) + pItem.name,
              created_at: pItem.created_at,
              isLocalSentP2p: true
            });
          } catch (eEnd) {
            reject(eEnd);
          }
          return;
        }

        // Buffer pipa WebRTC diperbesar ke 1.5 MB agar transfer video Tethering melaju maksimal
        if (dc.bufferedAmount > 1572864) {
          setTimeout(readNextSlice, 4);
          return;
        }

        var end = Math.min(total, offset + sliceSize);
        var slice = blob.slice(offset, end);
        var reader = new FileReader();
        reader.onload = function () {
          var buf = reader.result;
          var pos = 0;
          var len = buf.byteLength;
          try {
            while (pos < len) {
              var chunkEnd = Math.min(len, pos + packetSize);
              dc.send(buf.slice(pos, chunkEnd));
              pos = chunkEnd;
            }
          } catch (eSend) {
            reject(eSend);
            return;
          }
          offset = end;
          if (onProgress && total > 0) {
            onProgress(Math.min(99, Math.round((offset / total) * 100)));
          }
          // Langsung lanjut baca slice berikutnya tanpa jeda setTimeout jika buffer masih longgar
          if (dc.bufferedAmount < 786432) {
            readNextSlice();
          } else {
            setTimeout(readNextSlice, 2);
          }
        };
        reader.onerror = function () {
          reject(new Error('Gagal membaca berkas lokal.'));
        };
        reader.readAsArrayBuffer(slice);
      }

      readNextSlice();
    });
  }

  /* ==================== KAMERA LANGSUNG IN-APP ANTI-MIRROR ==================== */

  function isAndroidDevice() {
    return /Android/i.test(navigator.userAgent || '');
  }

  function isIosDevice() {
    return /iPad|iPhone|iPod/i.test(navigator.userAgent || '');
  }

  /* ==================== SIMPAN LANGSUNG KE GALERI HP (ANDROID & IPHONE) ==================== */

  function buildGalleryFileInfo(item) {
    var rawName = String(item.name || ('Bridge6_' + Date.now()));
    var mime = String(item.mime_type || 'application/octet-stream');
    var cleanBase = rawName.replace(/\.[^/.]+$/, '') || ('Bridge6_' + Date.now());

    if (mime.indexOf('image/png') === 0) {
      return { fileName: cleanBase + '.png', mimeType: 'image/png' };
    }
    if (mime.indexOf('image/webp') === 0) {
      return { fileName: cleanBase + '.webp', mimeType: 'image/webp' };
    }
    if (mime.indexOf('image/gif') === 0) {
      return { fileName: cleanBase + '.gif', mimeType: 'image/gif' };
    }
    if (mime.indexOf('image/') === 0) {
      return { fileName: cleanBase + '.jpg', mimeType: 'image/jpeg' };
    }
    if (mime.indexOf('video/') === 0) {
      // Di Android, video .MOV dari iPhone 6 (H.264) disimpan sebagai .mp4 agar langsung muncul di aplikasi Galeri Android!
      if (!isIosDevice() && (mime === 'video/quicktime' || /\.mov$/i.test(rawName))) {
        return { fileName: cleanBase + '.mp4', mimeType: 'video/mp4' };
      }
      if (mime.indexOf('webm') !== -1) {
        return { fileName: cleanBase + '.webm', mimeType: 'video/webm' };
      }
      var hasVidExt = /\.(mp4|mov|m4v|3gp)$/i.test(rawName);
      return { fileName: hasVidExt ? rawName : (cleanBase + '.mp4'), mimeType: mime };
    }
    return { fileName: rawName, mimeType: mime };
  }

  function xhrFetchBlob(url, onProgress) {
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      xhr.open('GET', url, true);
      xhr.responseType = 'blob';
      xhr.onprogress = function (evt) {
        if (onProgress && evt.lengthComputable && evt.total > 0) {
          onProgress(Math.min(99, Math.round((evt.loaded / evt.total) * 100)));
        }
      };
      xhr.onload = function () {
        if (xhr.status >= 200 && xhr.status < 300 && xhr.response) {
          resolve(xhr.response);
        } else {
          reject(new Error('Gagal mengunduh berkas (HTTP ' + xhr.status + ')'));
        }
      };
      xhr.onerror = function () {
        reject(new Error('Koneksi terputus saat menyimpan.'));
      };
      xhr.send();
    });
  }

  function triggerBlobDownload(blob, fileName) {
    var blobUrl = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.style.display = 'none';
    a.href = blobUrl;
    a.setAttribute('download', fileName);
    document.body.appendChild(a);
    a.click();
    setTimeout(function () {
      if (a.parentNode) {
        a.parentNode.removeChild(a);
      }
      try { URL.revokeObjectURL(blobUrl); } catch (e) {}
    }, 20000);
  }

  function saveMediaToGallery(item, btnEl) {
    if (!item) {
      return;
    }
    var srcUrl = item.localBlobUrl ? item.localBlobUrl : getPublicUrl(item.storage_path);
    if (!isSafeMediaSrc(srcUrl)) {
      return;
    }

    var mime = String(item.mime_type || '');
    var isImg = mime.indexOf('image/') === 0;
    var info = buildGalleryFileInfo(item);

    // Cek dukungan iOS modern (iOS 15+ Web Share Files -> "Save Image / Save Video" langsung ke Foto iPhone)
    var canIosShareFiles = false;
    if (isIosDevice() && navigator.share && navigator.canShare) {
      try {
        var testFile = makeFile(new Blob(['x'], { type: info.mimeType }), info.fileName, info.mimeType);
        canIosShareFiles = !!(testFile instanceof File && navigator.canShare({ files: [testFile] }));
      } catch (eShareCheck) {
        canIosShareFiles = false;
      }
    }

    // Khusus iPhone 6 (iOS 12): Safari iOS 12 tidak mengizinkan web menulis diam-diam ke Rol Kamera tanpa tekan-tahan "Save Image"
    if (isIosDevice() && !canIosShareFiles) {
      if (isImg) {
        openPreviewModal(item.id, true);
      } else if (isSafeHttpsUrl(srcUrl)) {
        window.open(srcUrl + '?download=' + encodeURIComponent(info.fileName), '_blank');
      }
      return;
    }

    var origLabel = btnEl ? btnEl.innerHTML : '';
    if (btnEl) {
      btnEl.disabled = true;
      btnEl.textContent = 'Menyimpan...';
    }

    xhrFetchBlob(srcUrl, function (pct) {
      if (btnEl) {
        btnEl.textContent = 'Menyimpan ' + pct + '%...';
      }
    })
      .then(function (rawBlob) {
        var typedBlob = new Blob([rawBlob], { type: info.mimeType });

        if (canIosShareFiles) {
          var shareFile = makeFile(typedBlob, info.fileName, info.mimeType);
          return navigator.share({ files: [shareFile], title: info.fileName }).then(function () {
            if (btnEl) {
              btnEl.disabled = false;
              btnEl.textContent = '\u2713 Masuk Galeri';
              setTimeout(function () { btnEl.innerHTML = origLabel; }, 2500);
            }
          });
        }

        // Android & Desktop: simpan via same-origin Blob dengan ekstensi bersih (.jpg/.png/.mp4) agar langsung terindeks di Galeri!
        triggerBlobDownload(typedBlob, info.fileName);
        if (btnEl) {
          btnEl.disabled = false;
          btnEl.textContent = '\u2713 Masuk Galeri';
          setTimeout(function () { btnEl.innerHTML = origLabel; }, 2800);
        }
      })
      .catch(function () {
        if (btnEl) {
          btnEl.disabled = false;
          btnEl.innerHTML = origLabel;
        }
        // Fallback aman jika XHR blob gagal
        if (isSafeHttpsUrl(srcUrl)) {
          window.open(srcUrl + '?download=' + encodeURIComponent(info.fileName), '_blank');
        }
      });
  }

  function hasGetUserMedia() {
    return !!(navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function');
  }

  function getSupportedVideoRecorderMime() {
    if (typeof MediaRecorder === 'undefined') {
      return '';
    }
    var candidates = [
      'video/mp4;codecs=avc1,mp4a.40.2',
      'video/mp4;codecs=avc1',
      'video/mp4',
      'video/webm;codecs=h264',
      'video/webm;codecs=vp8,opus',
      'video/webm'
    ];
    for (var i = 0; i < candidates.length; i++) {
      try {
        if (!MediaRecorder.isTypeSupported || MediaRecorder.isTypeSupported(candidates[i])) {
          return candidates[i];
        }
      } catch (e) {}
    }
    return '';
  }

  function stopLiveCamStream() {
    if (state.camTimerId) {
      clearInterval(state.camTimerId);
      state.camTimerId = null;
    }
    state.camRecording = false;
    state.camRecorder = null;
    $('livecam-timer').className = 'livecam-timer hidden';

    var vid = $('livecam-video');
    if (vid) {
      try { vid.pause(); } catch (e) {}
      try { vid.srcObject = null; } catch (e2) {}
      vid.removeAttribute('src');
    }
    if (state.camStream) {
      try {
        var tracks = state.camStream.getTracks();
        for (var i = 0; i < tracks.length; i++) {
          tracks[i].stop();
        }
      } catch (e3) {}
      state.camStream = null;
    }
  }

  function closeLiveCam() {
    stopLiveCamStream();
    $('wa-livecam-modal').className = 'livecam-modal hidden';
  }

  function triggerNativeCameraFallback(facing, mode) {
    closeLiveCam();
    if (mode === 'video') {
      $(facing === 'user' ? 'input-wa-cam-front-video' : 'input-wa-cam-back-video').click();
    } else {
      $(facing === 'user' ? 'input-wa-cam-front-photo' : 'input-wa-cam-back-photo').click();
    }
  }

  function updateLiveCamUi() {
    var badge = $('livecam-badge');
    badge.textContent = state.camFacing === 'user'
      ? 'Kamera Depan \u2022 Anti-Mirror'
      : 'Kamera Belakang';

    var hdBtn = $('btn-livecam-hd');
    hdBtn.className = state.defaultHd ? 'wa-mode-pill livecam-hd-btn active' : 'wa-mode-pill livecam-hd-btn';
    hdBtn.textContent = state.defaultHd ? 'HD \u2713' : 'HD';

    $('btn-cam-mode-photo').className = state.camMode === 'photo' ? 'cam-mode-tab active' : 'cam-mode-tab';
    $('btn-cam-mode-video').className = state.camMode === 'video' ? 'cam-mode-tab active' : 'cam-mode-tab';

    var inner = $('livecam-shutter-inner');
    if (state.camMode === 'photo') {
      inner.className = 'livecam-shutter-inner';
    } else {
      inner.className = state.camRecording ? 'livecam-shutter-inner video-rec' : 'livecam-shutter-inner video-ready';
    }
  }

  function startLiveCamStream() {
    stopLiveCamStream();
    updateLiveCamUi();

    if (!hasGetUserMedia()) {
      triggerNativeCameraFallback(state.camFacing, state.camMode);
      return;
    }

    if (state.camMode === 'video' && !getSupportedVideoRecorderMime()) {
      // Contoh: iPhone 6 iOS 12 belum mendukung MediaRecorder -> langsung gunakan perekam video iOS (hasil asli iOS sudah non-mirror)
      triggerNativeCameraFallback(state.camFacing, 'video');
      return;
    }

    var wantAudio = state.camMode === 'video';
    var primaryConstraints = {
      video: {
        facingMode: state.camFacing,
        width: { ideal: 1920 },
        height: { ideal: 1080 }
      },
      audio: wantAudio
    };

    function attachStream(stream) {
      state.camStream = stream;
      var vid = $('livecam-video');
      try {
        vid.srcObject = stream;
      } catch (e) {
        vid.src = URL.createObjectURL(stream);
      }
      var playPromise = vid.play();
      if (playPromise && playPromise.catch) {
        playPromise.catch(function () {});
      }
    }

    navigator.mediaDevices.getUserMedia(primaryConstraints)
      .then(attachStream)
      .catch(function () {
        // Fallback tanpa ideal resolution / tanpa audio jika izin mikrofon ditolak
        navigator.mediaDevices.getUserMedia({
          video: { facingMode: state.camFacing },
          audio: false
        })
          .then(attachStream)
          .catch(function () {
            triggerNativeCameraFallback(state.camFacing, state.camMode);
          });
      });
  }

  function openLiveCam(facing, mode) {
    closeAttachMenu();
    state.camFacing = facing || 'user';
    state.camMode = mode || 'photo';

    if (!hasGetUserMedia() || (state.camMode === 'video' && !getSupportedVideoRecorderMime())) {
      triggerNativeCameraFallback(state.camFacing, state.camMode);
      return;
    }

    $('wa-livecam-modal').className = 'livecam-modal';
    startLiveCamStream();
  }

  function captureLivePhoto() {
    var vid = $('livecam-video');
    var w = vid.videoWidth || 0;
    var h = vid.videoHeight || 0;
    if (!w || !h) {
      return;
    }
    var canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    var ctx = canvas.getContext('2d');
    // Gambar langsung dari sensor tanpa flip mirror (100% sesuai tampilan layar Anti-Mirror!)
    ctx.drawImage(vid, 0, 0, w, h);

    var fileName = (state.camFacing === 'user' ? 'kamera-depan-' : 'kamera-belakang-') + Date.now() + '.jpg';

    function finishBlob(blob) {
      if (!blob) {
        return;
      }
      var photoFile = makeFile(blob, fileName, 'image/jpeg');
      closeLiveCam();
      openComposer([photoFile], state.defaultHd ? 'hd' : 'std', false);
    }

    if (canvas.toBlob) {
      canvas.toBlob(function (b) {
        finishBlob(b);
      }, 'image/jpeg', 0.95);
    } else {
      finishBlob(dataUrlToBlob(canvas.toDataURL('image/jpeg', 0.95)));
    }
  }

  function toggleLiveVideoRecord() {
    if (!state.camStream) {
      return;
    }
    if (state.camRecording && state.camRecorder) {
      try {
        state.camRecorder.stop();
      } catch (e) {
        closeLiveCam();
      }
      return;
    }

    var recMime = getSupportedVideoRecorderMime();
    if (!recMime) {
      triggerNativeCameraFallback(state.camFacing, 'video');
      return;
    }

    state.camChunks = [];
    var recorder;
    try {
      // Bitrate tinggi 8 Mbps agar kualitas rekaman video jernih & tajam setara kamera asli
      recorder = new MediaRecorder(state.camStream, {
        mimeType: recMime,
        videoBitsPerSecond: 8000000,
        audioBitsPerSecond: 128000
      });
    } catch (e0) {
      try {
        recorder = new MediaRecorder(state.camStream, { mimeType: recMime });
      } catch (e1) {
        try {
          recorder = new MediaRecorder(state.camStream);
        } catch (e2) {
          triggerNativeCameraFallback(state.camFacing, 'video');
          return;
        }
      }
    }

    state.camRecorder = recorder;
    state.camRecording = true;
    state.camStartSec = Math.floor(Date.now() / 1000);
    updateLiveCamUi();

    var timerEl = $('livecam-timer');
    timerEl.textContent = '\u25CF 00:00';
    timerEl.className = 'livecam-timer';
    state.camTimerId = setInterval(function () {
      var elapsed = Math.max(0, Math.floor(Date.now() / 1000) - state.camStartSec);
      var mm = pad2(Math.floor(elapsed / 60));
      var ss = pad2(elapsed % 60);
      timerEl.textContent = '\u25CF ' + mm + ':' + ss;
    }, 500);

    recorder.ondataavailable = function (evt) {
      if (evt.data && evt.data.size > 0) {
        state.camChunks.push(evt.data);
      }
    };

    recorder.onstop = function () {
      var actualMime = (recorder.mimeType || recMime || 'video/mp4').split(';')[0];
      var ext = actualMime.indexOf('webm') !== -1 ? '.webm' : '.mp4';
      var blob = new Blob(state.camChunks, { type: actualMime });
      var vName = (state.camFacing === 'user' ? 'video-depan-' : 'video-belakang-') + Date.now() + ext;
      var videoFile = makeFile(blob, vName, actualMime);
      state.camChunks = [];
      closeLiveCam();
      // Stream dari getUserMedia sudah 100% non-mirror seperti viewfinder!
      openComposer([videoFile], state.defaultHd ? 'hd' : 'std', false);
    };

    recorder.start(1000);
  }

  /* ==================== HELPER BALIK HORIZONTAL (ANTI-MIRROR FOTO & VIDEO) ==================== */

  function flipImageFileHorizontally(file, callback) {
    if (!file || !window.URL || !URL.createObjectURL) {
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
        var canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        var ctx = canvas.getContext('2d');
        ctx.translate(w, 0);
        ctx.scale(-1, 1);
        ctx.drawImage(img, 0, 0, w, h);

        var outMime = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
        var origName = file.name || ('foto-' + Date.now() + '.jpg');

        if (canvas.toBlob) {
          canvas.toBlob(function (blob) {
            if (blob) {
              callback(makeFile(blob, origName, outMime));
            } else {
              callback(file);
            }
          }, outMime, 0.95);
        } else {
          var dBlob = dataUrlToBlob(canvas.toDataURL(outMime, 0.95));
          callback(makeFile(dBlob, origName, outMime));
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

  /* ==================== RUANG CHAT ALA WHATSAPP (INCREMENTAL DOM - ANTI SCROLL JUMP) ==================== */

  function isNearBottom() {
    var el = $('chat-stream');
    if (!el) {
      return true;
    }
    return (el.scrollHeight - el.scrollTop - el.clientHeight) < 160;
  }

  function scrollChatToBottom() {
    var el = $('chat-stream');
    if (!el) {
      return;
    }
    el.scrollTop = el.scrollHeight + 1000;
    setTimeout(function () {
      el.scrollTop = el.scrollHeight + 1000;
    }, 40);
  }

  function computeSignature(rows) {
    var parts = [];
    for (var i = 0; i < rows.length; i++) {
      parts.push(rows[i].id);
    }
    return parts.join('|');
  }

  function findChatItemIndex(id) {
    for (var i = 0; i < state.chatItems.length; i++) {
      if (state.chatItems[i].id === id) {
        return i;
      }
    }
    return -1;
  }

  function clearEmptyPlaceholder() {
    var container = $('chat-stream');
    var emptyEl = container.querySelector('.chat-empty, .chat-loading');
    if (emptyEl && emptyEl.parentNode) {
      emptyEl.parentNode.removeChild(emptyEl);
    }
  }

  function appendDateDividerIfNeeded(iso) {
    var container = $('chat-stream');
    var dLabel = formatDateLabel(iso);
    if (dLabel !== state.lastRenderedDate) {
      state.lastRenderedDate = dLabel;
      container.insertAdjacentHTML(
        'beforeend',
        '<div class="wa-date-divider"><span class="wa-date-chip">' + escapeHtml(dLabel) + '</span></div>'
      );
    }
  }

  function appendBubbleToDom(item, isPending) {
    clearEmptyPlaceholder();
    appendDateDividerIfNeeded(item.created_at);
    $('chat-stream').insertAdjacentHTML('beforeend', buildBubbleHtml(item, isPending));
  }

  function loadChat(initialScroll) {
    if (state.chatLoading) {
      return;
    }
    state.chatLoading = true;
    sbRest(TABLE_NAME + '?trashed=eq.false&storage_path=neq.' + encodeURIComponent(RTC_SIGNAL_PATH) + '&order=created_at.desc&limit=35')
      .then(function (rows) {
        state.chatLoading = false;
        var list = (rows || []).slice();
        list.reverse();

        // Pertama kali buka aplikasi: render penuh sekali saja lalu kunci scroll di paling bawah
        if (!state.chatInitialized) {
          state.chatInitialized = true;
          state.chatItems = list;
          state.chatSignature = computeSignature(list);
          renderChatStreamFull();
          scrollChatToBottom();

          // Jaga scroll tetap di bawah saat gambar awal pertama kali selesai dimuat
          var imgs = $('chat-stream').querySelectorAll('img');
          var userScrolledUp = false;
          var onUserTouch = function () { userScrolledUp = !isNearBottom(); };
          $('chat-stream').addEventListener('touchmove', onUserTouch, false);
          for (var m = 0; m < imgs.length; m++) {
            imgs[m].addEventListener('load', function () {
              if (!userScrolledUp) {
                var c = $('chat-stream');
                if (c) { c.scrollTop = c.scrollHeight; }
              }
            });
          }
          setTimeout(function () {
            $('chat-stream').removeEventListener('touchmove', onUserTouch, false);
          }, 2000);
          return;
        }

        // Sinkronisasi inkremental: JANGAN pernah reset innerHTML agar posisi scroll tidak pernah loncat ke atas!
        var sig = computeSignature(list);
        if (sig === state.chatSignature) {
          if (initialScroll) {
            scrollChatToBottom();
          }
          return;
        }

        var wasNear = isNearBottom();
        var incomingMap = {};
        var i;
        for (i = 0; i < list.length; i++) {
          incomingMap[list[i].id] = list[i];
        }

        // 1. Hapus balon yang sudah dihapus di perangkat lain
        for (i = state.chatItems.length - 1; i >= 0; i--) {
          var oldId = state.chatItems[i].id;
          if (!incomingMap[oldId]) {
            var oldDom = $('bubble-' + oldId);
            if (oldDom && oldDom.parentNode) {
              oldDom.parentNode.removeChild(oldDom);
            }
            state.chatItems.splice(i, 1);
          }
        }

        // 2. Tambahkan HANYA balon baru yang belum ada di layar
        var appendedNew = false;
        for (i = 0; i < list.length; i++) {
          var row = list[i];
          if (findChatItemIndex(row.id) === -1 && !$('bubble-' + row.id)) {
            state.chatItems.push(row);
            appendBubbleToDom(row, false);
            appendedNew = true;
          }
        }

        state.chatSignature = computeSignature(state.chatItems);
        if (initialScroll || (appendedNew && wasNear)) {
          scrollChatToBottom();
        }
      })
      .catch(function (err) {
        state.chatLoading = false;
        if (!state.chatInitialized && !state.chatItems.length && !state.pendingUploads.length) {
          $('chat-stream').innerHTML = '<div class="chat-empty">Gagal memuat chat: ' + escapeHtml(err.message || 'Koneksi bermasalah') + '</div>';
        }
      });
  }

  function buildBubbleHtml(item, isPending) {
    var id = escapeHtml(item.id);
    var mode = isPending ? item.mode : detectItemMode(item);
    var unmir = isPending ? !!item.unmirrorVideo : isItemUnmirrored(item);
    var mime = String(item.mime_type || '');
    var isImg = mime.indexOf('image/') === 0;
    var isVid = mime.indexOf('video/') === 0;
    var name = escapeHtml(item.name || 'Berkas');
    var rawCaption = item.caption || '';
    var timeStr = escapeHtml(formatTime(item.created_at));
    var sizeStr = escapeHtml(formatBytes(item.size));
    var mediaUrl = isPending
      ? (item.localUrl || '')
      : (item.localBlobUrl ? item.localBlobUrl : getPublicUrl(item.storage_path));
    var dlUrl = (!isPending && mode !== 'text' && isSafeMediaSrc(mediaUrl))
      ? (item.localBlobUrl ? item.localBlobUrl : (mediaUrl + '?download=' + encodeURIComponent(item.name || 'bridge6-file')))
      : '';
    var rowClass = item.isIncomingP2p ? 'wa-row wa-row-in' : 'wa-row';
    var p2pBadge = (item.isIncomingP2p || item.isLocalSentP2p) ? '<span class="wa-p2p-tag">&#9889; LOKAL</span>' : '';

    if (mode === 'text') {
      return (
        '<div class="' + rowClass + '" id="bubble-' + id + '">' +
          '<div class="wa-bubble wa-bubble-textonly">' +
            '<div class="wa-caption">' + p2pBadge + linkifyText(rawCaption) + '</div>' +
            '<div class="wa-meta">' +
              '<div class="wa-meta-actions" id="meta-act-' + id + '">' +
                (!isPending && !item.isIncomingP2p && !item.isLocalSentP2p ? '<button type="button" class="wa-del-btn" data-chat-action="delete-text" data-id="' + id + '">Hapus</button>' : '') +
              '</div>' +
              '<div class="wa-meta-right" id="meta-rt-' + id + '">' +
                '<span>' + timeStr + '</span>' +
                (isPending ? '<span class="wa-clock">&#9203;</span>' : '<span class="wa-ticks">&#10003;&#10003;</span>') +
              '</div>' +
            '</div>' +
          '</div>' +
        '</div>'
      );
    }

    var uploadOverlay = '';
    if (isPending) {
      var ovText = item.error ? ('! ' + escapeHtml(item.error)) : (isVid ? 'Mengirim...' : ((Number(item.progress) || 10) + '%'));
      uploadOverlay =
        '<div class="wa-upload-overlay" id="ov-wrap-' + id + '">' +
          '<span class="wa-upload-pill" id="ov-pct-' + id + '">' + ovText + '</span>' +
        '</div>';
    }

    var innerMedia = '';

    if (mode === 'doc' || (!isImg && !isVid)) {
      var ext = escapeHtml(getFileExt(item.name, mime));
      innerMedia =
        '<div class="wa-doc-card" id="media-click-' + id + '" data-chat-action="preview" data-id="' + id + '">' +
          '<div class="wa-doc-icon">' + ext + '</div>' +
          '<div class="wa-doc-info">' +
            '<div class="wa-doc-name">' + name + '</div>' +
            '<div class="wa-doc-sub" id="doc-sub-' + id + '">' +
              (isPending && !item.error ? ('Mengirim ' + (item.progress || 5) + '%...') : (sizeStr + ' \u2022 ' + ext + ' \u2022 File Asli')) +
            '</div>' +
          '</div>' +
          (dlUrl ? '<button type="button" class="wa-doc-dl" id="doc-dl-' + id + '" data-chat-action="save-gallery" data-id="' + id + '" title="Simpan ke Perangkat">&#8595;</button>' : '<span class="wa-doc-dl" id="doc-dl-' + id + '">&#8593;</span>') +
        '</div>';
    } else if (isImg) {
      var imgBadges = (p2pBadge || mode === 'hd')
        ? ('<div class="wa-badge-overlay">' + p2pBadge + (mode === 'hd' ? '<span class="wa-hd-tag">HD</span>' : '') + '</div>')
        : '';
      innerMedia =
        '<div class="wa-media-box" id="media-click-' + id + '" data-chat-action="preview" data-id="' + id + '">' +
          imgBadges +
          uploadOverlay +
          (isSafeMediaSrc(mediaUrl)
            ? '<img class="wa-bubble-img" id="media-el-' + id + '" src="' + escapeHtml(mediaUrl) + '" alt="' + name + '">'
            : '<div class="thumb-placeholder" id="media-el-' + id + '">Foto (' + sizeStr + ')</div>') +
        '</div>';
    } else if (isVid) {
      var vidBadges =
        '<div class="wa-badge-overlay">' +
          p2pBadge +
          (mode === 'hd' ? '<span class="wa-hd-tag">HD</span>' : '') +
          '<span class="wa-type-tag">&#9654; VIDEO</span>' +
        '</div>';
      var playType = (mime === 'video/quicktime' || mime === 'video/mp4') ? 'video/mp4' : mime;
      var vidClass = unmir ? 'wa-bubble-video unmirrored-media' : 'wa-bubble-video';
      innerMedia =
        '<div class="wa-media-box" id="media-click-' + id + '">' +
          vidBadges +
          uploadOverlay +
          (isSafeMediaSrc(mediaUrl)
            ? ('<video class="' + vidClass + '" id="media-el-' + id + '" controls playsinline webkit-playsinline preload="metadata">' +
                '<source src="' + escapeHtml(mediaUrl) + '" type="' + escapeHtml(playType) + '">' +
                '<source src="' + escapeHtml(mediaUrl) + '">' +
              '</video>')
            : '<div class="thumb-placeholder" id="media-el-' + id + '">&#9654; Video (' + sizeStr + ')</div>') +
        '</div>';
    }

    var errHtml = (isPending && item.error) ? ('<div class="wa-prog-err" id="err-box-' + id + '">Gagal: ' + escapeHtml(item.error) + '</div>') : '';

    return (
      '<div class="' + rowClass + '" id="bubble-' + id + '">' +
        '<div class="wa-bubble">' +
          innerMedia +
          errHtml +
          (rawCaption ? '<div class="wa-caption">' + linkifyText(rawCaption) + '</div>' : '') +
          '<div class="wa-meta">' +
            '<div class="wa-meta-actions" id="meta-act-' + id + '">' +
              (dlUrl ? '<button type="button" class="wa-save-btn" data-chat-action="save-gallery" data-id="' + id + '">&#8595; Simpan Galeri (' + sizeStr + ')</button>' : '<span>' + sizeStr + '</span>') +
              (!isPending && !item.isIncomingP2p && !item.isLocalSentP2p ? '<button type="button" class="wa-del-btn" data-chat-action="trash" data-id="' + id + '">Hapus</button>' : '') +
            '</div>' +
            '<div class="wa-meta-right" id="meta-rt-' + id + '">' +
              '<span>' + timeStr + '</span>' +
              (isPending ? '<span class="wa-clock">&#9203;</span>' : '<span class="wa-ticks">&#10003;&#10003;</span>') +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>'
    );
  }

  // Update balon langsung di tempat (in-place) saat upload selesai -> 0 reload gambar, 0 kedip, 0 scroll ke atas!
  function finalizeBubbleInPlace(tempId, pItem, savedRow) {
    if (!savedRow || !savedRow.id) {
      return;
    }
    if (savedRow.localBlobUrl) {
      state.localRxMap[savedRow.id] = savedRow;
    } else if (findChatItemIndex(savedRow.id) === -1) {
      state.chatItems.push(savedRow);
      state.chatSignature = computeSignature(state.chatItems);
    }

    var rowEl = $('bubble-' + tempId);
    if (!rowEl) {
      return;
    }

    var realId = savedRow.id;
    var safeRealId = escapeHtml(realId);
    var publicUrl = savedRow.localBlobUrl ? savedRow.localBlobUrl : getPublicUrl(savedRow.storage_path);
    var dlUrl = savedRow.localBlobUrl ? savedRow.localBlobUrl : (publicUrl + '?download=' + encodeURIComponent(savedRow.name || 'bridge6-file'));
    var sizeStr = escapeHtml(formatBytes(savedRow.size));
    var timeStr = escapeHtml(formatTime(savedRow.created_at));
    var safeName = escapeHtml(savedRow.name || 'Berkas');

    // Hapus spinner tengah tanpa mengubah tinggi balon
    var ov = $('ov-wrap-' + tempId);
    if (ov && ov.parentNode) {
      ov.parentNode.removeChild(ov);
    }

    var clickBox = $('media-click-' + tempId);
    if (clickBox) {
      clickBox.setAttribute('data-id', realId);
      clickBox.removeAttribute('id');
    }

    // Jika dokumen, perbarui teks status & tombol unduh kartu dokumen
    var docSub = $('doc-sub-' + tempId);
    if (docSub) {
      var ext = getFileExt(savedRow.name, savedRow.mime_type);
      docSub.textContent = formatBytes(savedRow.size) + ' \u2022 ' + ext + ' \u2022 File Asli';
      docSub.removeAttribute('id');
    }
    var docDl = $('doc-dl-' + tempId);
    if (docDl && docDl.parentNode) {
      var bTag = document.createElement('button');
      bTag.type = 'button';
      bTag.className = 'wa-doc-dl';
      bTag.setAttribute('data-chat-action', 'save-gallery');
      bTag.setAttribute('data-id', realId);
      bTag.setAttribute('title', 'Simpan ke Perangkat');
      bTag.innerHTML = '&#8595;';
      docDl.parentNode.replaceChild(bTag, docDl);
    }

    // Jika gambar memakai blob URL lokal, preload URL publik di belakang layar sebelum menukar src agar 0 kedip & memori bersih.
    // Untuk VIDEO, pertahankan blob URL lokal agar pemutaran 100% instan tanpa buffering ulang & kualitas utuh!
    var mediaEl = $('media-el-' + tempId);
    if (mediaEl) {
      mediaEl.removeAttribute('id');
      if (mediaEl.tagName === 'VIDEO' && pItem.localUrl) {
        pItem.keepLocalUrl = true;
      } else if (mediaEl.tagName === 'IMG' && pItem.localUrl && isSafeHttpsUrl(publicUrl)) {
        var oldBlobUrl = pItem.localUrl;
        pItem.localUrl = '';
        var preImg = new Image();
        preImg.onload = function () {
          mediaEl.src = publicUrl;
          try { URL.revokeObjectURL(oldBlobUrl); } catch (e) {}
        };
        preImg.onerror = function () {
          try { URL.revokeObjectURL(oldBlobUrl); } catch (e) {}
        };
        preImg.src = publicUrl;
      } else if (mediaEl.tagName !== 'IMG' && mediaEl.tagName !== 'VIDEO' && String(savedRow.mime_type || '').indexOf('image/') === 0) {
        var newImg = document.createElement('img');
        newImg.className = 'wa-bubble-img';
        newImg.src = publicUrl;
        newImg.alt = savedRow.name || 'Foto';
        mediaEl.parentNode.replaceChild(newImg, mediaEl);
      }
    }

    var metaAct = $('meta-act-' + tempId);
    if (metaAct) {
      if (detectItemMode(savedRow) === 'text') {
        metaAct.innerHTML = savedRow.isLocalSentP2p ? '' : '<button type="button" class="wa-del-btn" data-chat-action="delete-text" data-id="' + safeRealId + '">Hapus</button>';
      } else {
        metaAct.innerHTML =
          '<button type="button" class="wa-save-btn" data-chat-action="save-gallery" data-id="' + safeRealId + '">&#8595; Simpan Galeri (' + sizeStr + ')</button>' +
          (savedRow.isLocalSentP2p ? '' : '<button type="button" class="wa-del-btn" data-chat-action="trash" data-id="' + safeRealId + '">Hapus</button>');
      }
      metaAct.removeAttribute('id');
    }

    var metaRt = $('meta-rt-' + tempId);
    if (metaRt) {
      metaRt.innerHTML = '<span>' + timeStr + '</span><span class="wa-ticks">&#10003;&#10003;</span>';
      metaRt.removeAttribute('id');
    }

    rowEl.id = 'bubble-' + realId;
  }

  function renderChatStreamFull() {
    var container = $('chat-stream');
    state.lastRenderedDate = '';
    if (!state.chatItems.length && !state.pendingUploads.length) {
      container.innerHTML =
        '<div class="chat-empty">' +
          '<strong>Ruang Chat Bridge6 Siap!</strong><br>' +
          'Ketuk ikon kamera atau klip <strong>&#128206;</strong> di bawah untuk kirim <strong>Foto &amp; Video Anti-Mirror</strong>, <strong>HD</strong>, atau <strong>File Asli</strong> antar iPhone 6 &amp; Android.' +
        '</div>';
      return;
    }

    var html = [];
    for (var i = 0; i < state.chatItems.length; i++) {
      var it = state.chatItems[i];
      var dLabel = formatDateLabel(it.created_at);
      if (dLabel !== state.lastRenderedDate) {
        state.lastRenderedDate = dLabel;
        html.push('<div class="wa-date-divider"><span class="wa-date-chip">' + escapeHtml(dLabel) + '</span></div>');
      }
      html.push(buildBubbleHtml(it, false));
    }

    for (var j = 0; j < state.pendingUploads.length; j++) {
      var pItem = state.pendingUploads[j];
      if (state.lastRenderedDate !== 'Hari ini') {
        state.lastRenderedDate = 'Hari ini';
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

  // Kompresi cepat ala WhatsApp Standar (1280px @ 0.72 -> ~90-150 KB, terkirim <0.5 detik!). Mode HD & File tetap 100% asli utuh!
  function prepareStandardImage(file, callback) {
    var mime = String(file.type || '');
    if (mime.indexOf('image/') !== 0 || mime === 'image/gif' || file.size <= 180 * 1024 || !window.URL || !URL.createObjectURL) {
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
        var maxDim = 1280;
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
          }, 'image/jpeg', 0.72);
        } else {
          var dUrl = canvas.toDataURL('image/jpeg', 0.72);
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
      } else if (state.pendingUploads[i].localUrl && !state.pendingUploads[i].keepLocalUrl) {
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
    var sumPct = 0;
    for (var i = 0; i < state.pendingUploads.length; i++) {
      if (!state.pendingUploads[i].error) {
        activePending++;
        sumPct += Number(state.pendingUploads[i].progress) || 0;
      }
    }
    if (activePending > 0) {
      var avg = Math.round(sumPct / activePending);
      sub.textContent = (isP2pReady() ? '\u26A1 Kirim Lokal ' : 'Sinkronisasi cloud ') + avg + '% (' + activePending + ' berkas)...';
    } else if (state.p2pState === 'connected') {
      sub.textContent = '\u26A1 Terhubung Lokal (Hotspot/Wi-Fi \u2022 0 Kuota Data)';
    } else if (state.p2pState === 'pairing') {
      sub.textContent = 'Ketuk \u26A1 Lokal di HP satunya (Hotspot/Wi-Fi sama)...';
    } else {
      sub.textContent = 'Foto \u2022 Video \u2022 HD \u2022 File';
    }
  }

  function scheduleOneSecondInstantSendUi(pObj) {
    setTimeout(function () {
      if (pObj.error) {
        return;
      }
      // Hilangkan loading overlay tepat dalam ~1 detik agar video/media langsung bebas diputar & bercentang terkirim!
      var ov = $('ov-wrap-' + pObj.id);
      if (ov && ov.parentNode) {
        ov.parentNode.removeChild(ov);
      }
      var rt = $('meta-rt-' + pObj.id);
      if (rt) {
        rt.innerHTML = '<span>' + escapeHtml(formatTime(pObj.created_at)) + '</span><span class="wa-ticks">&#10003;&#10003;</span>';
      }
    }, 900);
  }

  function enqueueFilesToChat(files, mode, captionText, unmirrorVideo) {
    if (!files || !files.length) {
      return;
    }
    var queue = [];

    for (var i = 0; i < files.length; i++) {
      var f = files[i];
      var tempId = 'temp_' + Date.now() + '_' + i + '_' + Math.floor(Math.random() * 9999);
      var mime = f.type || 'application/octet-stream';
      var isVid = mime.indexOf('video/') === 0;
      var localUrl = '';
      if ((mime.indexOf('image/') === 0 || isVid) && mode !== 'doc' && (isVid || files.length <= 4) && window.URL && URL.createObjectURL) {
        localUrl = URL.createObjectURL(f);
      }

      // Kualitas video SELALU 100% asli sesuai yang dikirim (tidak pernah dikompres ulang)
      var effectiveMode = (isVid && mode === 'std') ? 'hd' : mode;

      var pObj = {
        id: tempId,
        file: f,
        name: f.name || ('media-' + Date.now()),
        mime_type: mime,
        size: f.size,
        caption: i === 0 ? (captionText || '') : '',
        mode: effectiveMode,
        unmirrorVideo: !!(unmirrorVideo && isVid),
        localUrl: localUrl,
        keepLocalUrl: false,
        progress: 10,
        error: '',
        created_at: new Date().toISOString()
      };

      var maxAllowed = isP2pReady() ? MAX_P2P_BYTES : MAX_UPLOAD_BYTES;
      if (f.size > maxAllowed) {
        pObj.error = isP2pReady() ? 'Melebihi 250 MB' : 'Melebihi 50 MB';
      } else {
        queue.push(pObj);
      }
      state.pendingUploads.push(pObj);
      appendBubbleToDom(pObj, true);

      // Untuk video (dan media aktif), tampilkan loading ~1 detik lalu langsung tampil terkirim & siap diputar
      if (!pObj.error && isVid) {
        scheduleOneSecondInstantSendUi(pObj);
      }
    }

    scrollChatToBottom();
    updateHeaderSyncStatus();

    var idx = 0;
    var concurrency = Math.min(3, queue.length);

    function markBubbleError(pItem, errMsg) {
      pItem.error = errMsg;
      var ovPct = $('ov-pct-' + pItem.id);
      if (ovPct) {
        ovPct.textContent = 'Gagal';
      }
      var docSub = $('doc-sub-' + pItem.id);
      if (docSub) {
        docSub.textContent = 'Gagal: ' + errMsg;
      }
      var rowEl = $('bubble-' + pItem.id);
      if (rowEl) {
        var b = rowEl.querySelector('.wa-bubble');
        if (b && !$('err-box-' + pItem.id)) {
          b.insertAdjacentHTML('beforeend', '<div class="wa-prog-err" id="err-box-' + escapeHtml(pItem.id) + '">Gagal: ' + escapeHtml(errMsg) + '</div>');
        }
      }
    }

    function processOne(pItem) {
      var prepareFn = (pItem.mode === 'std' && pItem.mime_type.indexOf('image/') === 0)
        ? prepareStandardImage
        : function (rawFile, cb) { cb(rawFile); };

      prepareFn(pItem.file, function (finalBlob) {
        var finalMime = (finalBlob && finalBlob.type) ? finalBlob.type : pItem.mime_type;
        var finalSize = finalBlob ? finalBlob.size : pItem.size;

        // JALUR CEPAT 0 KUOTA: Jika Mode Lokal (Tethering/Wi-Fi P2P) sedang aktif, kirim langsung antar-HP tanpa lewat Cloud!
        if (isP2pReady()) {
          pItem.keepLocalUrl = true;
          streamBlobOverP2p(pItem, finalBlob, finalMime, function (pct) {
            pItem.progress = pct;
            updateHeaderSyncStatus();
            var ovElP = $('ov-pct-' + pItem.id);
            if (ovElP) {
              ovElP.textContent = '\u26A1 ' + pct + '%';
            }
            var docSubP = $('doc-sub-' + pItem.id);
            if (docSubP) {
              docSubP.textContent = '\u26A1 Kirim Lokal ' + pct + '%...';
            }
          })
            .then(function (localSaved) {
              finalizeBubbleInPlace(pItem.id, pItem, localSaved);
              removePendingById(pItem.id);
              updateHeaderSyncStatus();
              runNext();
            })
            .catch(function (errP) {
              markBubbleError(pItem, errP && errP.message ? errP.message : 'Gagal kirim lokal');
              updateHeaderSyncStatus();
              runNext();
            });
          return;
        }

        var modePrefix = pItem.mode === 'hd' ? 'hd_' : (pItem.mode === 'doc' ? 'doc_' : 'std_');
        var prefix = (pItem.unmirrorVideo ? 'unmir_' : '') + modePrefix;
        var storagePath = prefix + Date.now() + '_' + Math.floor(Math.random() * 10000) + '_' + sanitizeFileName(pItem.name);

        xhrUploadStorage(storagePath, finalBlob, finalMime, function (pct) {
          pItem.progress = pct;
          updateHeaderSyncStatus();
          var ovEl = $('ov-pct-' + pItem.id);
          if (ovEl) {
            ovEl.textContent = pct + '%';
          }
          var docSub = $('doc-sub-' + pItem.id);
          if (docSub) {
            docSub.textContent = 'Mengirim ' + pct + '%...';
          }
        })
          .then(function () {
            return sbRest(TABLE_NAME, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'Prefer': 'return=representation'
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
          .then(function (insertedRows) {
            var savedRow = (insertedRows && insertedRows[0]) ? insertedRows[0] : null;
            // Finalisasi in-place + push instan via WebSocket ke HP sebelah dalam <0.1 detik!
            finalizeBubbleInPlace(pItem.id, pItem, savedRow);
            if (savedRow) {
              sendRealtimeBroadcast('chat_insert', savedRow);
            }
            removePendingById(pItem.id);
            updateHeaderSyncStatus();
            runNext();
          })
          .catch(function (err) {
            markBubbleError(pItem, err && err.message ? err.message : 'Gagal mengirim');
            updateHeaderSyncStatus();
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

    for (var w = 0; w < concurrency; w++) {
      runNext();
    }
  }

  function sendTextMessage() {
    var input = $('chat-text-input');
    var text = (input.value || '').trim();
    if (!text) {
      return;
    }
    input.value = '';
    input.focus();

    var tempId = 'temp_txt_' + Date.now();
    var pObj = {
      id: tempId,
      name: 'Pesan',
      mime_type: 'text/plain',
      size: 0,
      caption: text.slice(0, 1000),
      mode: 'text',
      progress: 100,
      error: '',
      created_at: new Date().toISOString()
    };
    state.pendingUploads.push(pObj);
    appendBubbleToDom(pObj, true);
    scrollChatToBottom();

    // Jika Mode Lokal Tethering aktif, kirim teks langsung antar-HP dalam <5ms tanpa kuota!
    if (isP2pReady()) {
      var localTxtId = 'p2p_txt_' + Date.now();
      try {
        state.p2pChannel.send(JSON.stringify({
          kind: 'text',
          id: localTxtId,
          caption: pObj.caption,
          created_at: pObj.created_at
        }));
        finalizeBubbleInPlace(tempId, pObj, {
          id: localTxtId,
          name: 'Pesan',
          mime_type: 'text/plain',
          size: 0,
          caption: pObj.caption,
          storage_path: TEXT_MARKER_PATH,
          created_at: pObj.created_at,
          isLocalSentP2p: true
        });
        removePendingById(tempId);
      } catch (eP2p) {}
      return;
    }

    sbRest(TABLE_NAME, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Prefer': 'return=representation'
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
      .then(function (insertedRows) {
        var savedRow = (insertedRows && insertedRows[0]) ? insertedRows[0] : null;
        finalizeBubbleInPlace(tempId, pObj, savedRow);
        if (savedRow) {
          sendRealtimeBroadcast('chat_insert', savedRow);
        }
        removePendingById(tempId);
      })
      .catch(function (err) {
        var rt = $('meta-rt-' + tempId);
        if (rt) {
          rt.innerHTML = '<span style="color:#fca5a5;">Gagal</span>';
        }
      });
  }

  /* ==================== WA MEDIA PREVIEW COMPOSER ==================== */

  function closeAttachMenu() {
    var menu = $('wa-attach-menu');
    if (menu) {
      menu.className = 'wa-attach-menu hidden';
    }
  }

  function updateComposerUi() {
    var hdBtn = $('btn-comp-hd');
    var docBtn = $('btn-comp-doc');
    var unmirBtn = $('btn-comp-unmirror');
    var banner = $('comp-mode-banner');

    hdBtn.className = state.composerMode === 'hd' ? 'wa-mode-pill active' : 'wa-mode-pill';
    hdBtn.textContent = state.composerMode === 'hd' ? 'HD \u2713' : 'HD';
    docBtn.className = state.composerMode === 'doc' ? 'wa-mode-pill active' : 'wa-mode-pill';

    var first = state.composerFiles[0];
    var firstMime = first ? String(first.type || '') : '';
    var canFlip = state.composerFiles.length === 1 && (firstMime.indexOf('image/') === 0 || firstMime.indexOf('video/') === 0);
    unmirBtn.className = canFlip
      ? (state.composerUnmirrorVideo ? 'wa-mode-pill active' : 'wa-mode-pill')
      : 'wa-mode-pill hidden';

    var vidEl = $('comp-preview-video');
    if (vidEl && vidEl.className.indexOf('hidden') === -1) {
      vidEl.className = state.composerUnmirrorVideo ? 'wa-comp-video unmirrored-media' : 'wa-comp-video';
    }

    if (state.composerMode === 'hd') {
      banner.textContent = 'Kualitas HD (100% Asli) \u2022 Warna & resolusi utuh tanpa kompresi';
    } else if (state.composerMode === 'doc') {
      banner.textContent = 'Mode File / Dokumen \u2022 Dikirim utuh sebagai lampiran berkas asli';
    } else {
      banner.textContent = 'Kualitas Standar \u2022 Ukuran lebih hemat & cepat terkirim';
    }
  }

  function renderComposerStage() {
    if (state.composerObjUrl) {
      try { URL.revokeObjectURL(state.composerObjUrl); } catch (e) {}
      state.composerObjUrl = null;
    }

    var arr = state.composerFiles;
    var imgEl = $('comp-preview-img');
    var vidEl = $('comp-preview-video');
    var cardEl = $('comp-preview-card');
    imgEl.className = 'wa-comp-img hidden';
    imgEl.removeAttribute('src');
    vidEl.pause();
    vidEl.className = 'wa-comp-video hidden';
    vidEl.removeAttribute('src');
    cardEl.className = 'wa-comp-filecard hidden';

    if (!arr.length) {
      return;
    }

    var first = arr[0];
    var mime = String(first.type || '');

    if (arr.length === 1 && state.composerMode !== 'doc' && mime.indexOf('image/') === 0 && window.URL && URL.createObjectURL) {
      state.composerObjUrl = URL.createObjectURL(first);
      imgEl.src = state.composerObjUrl;
      imgEl.className = 'wa-comp-img';
    } else if (arr.length === 1 && state.composerMode !== 'doc' && mime.indexOf('video/') === 0 && window.URL && URL.createObjectURL) {
      state.composerObjUrl = URL.createObjectURL(first);
      vidEl.src = state.composerObjUrl;
      vidEl.className = state.composerUnmirrorVideo ? 'wa-comp-video unmirrored-media' : 'wa-comp-video';
    } else {
      var totalBytes = 0;
      var names = [];
      for (var k = 0; k < arr.length; k++) {
        totalBytes += arr[k].size || 0;
        if (k < 4) {
          names.push(escapeHtml(arr[k].name) + ' (' + formatBytes(arr[k].size) + ')');
        }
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
  }

  function openComposer(fileList, initialMode, autoUnmirrorNativeFront) {
    closeAttachMenu();
    if (!fileList || !fileList.length) {
      return;
    }
    var arr = [];
    for (var i = 0; i < fileList.length; i++) {
      arr.push(fileList[i]);
    }

    var first = arr[0];
    var mime = String(first.type || '');
    var allMedia = (mime.indexOf('image/') === 0 || mime.indexOf('video/') === 0);

    state.composerFiles = arr;
    state.composerMode = (!allMedia && initialMode !== 'doc') ? 'doc' : (initialMode || (state.defaultHd ? 'hd' : 'std'));
    // Jika rekaman video berasal dari fallback native kamera depan Android (yang biasanya di-mirror oleh kamera bawaan HP), otomatis aktifkan Anti-Mirror
    state.composerUnmirrorVideo = !!(autoUnmirrorNativeFront && isAndroidDevice() && mime.indexOf('video/') === 0);

    $('comp-caption-input').value = '';

    // Jika foto berasal dari fallback native kamera depan Android, balik otomatis agar langsung tidak mirror
    if (autoUnmirrorNativeFront && isAndroidDevice() && arr.length === 1 && mime.indexOf('image/') === 0) {
      flipImageFileHorizontally(first, function (unmirroredFile) {
        state.composerFiles = [unmirroredFile];
        renderComposerStage();
        updateComposerUi();
        $('wa-composer-modal').className = 'wa-composer';
      });
      return;
    }

    renderComposerStage();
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
    state.composerUnmirrorVideo = false;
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
          if (list[i].storage_path === TEXT_MARKER_PATH || list[i].storage_path === RTC_SIGNAL_PATH) {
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
    sbRest(TABLE_NAME + '?trashed=eq.' + (isTrash ? 'true' : 'false') + '&storage_path=not.in.(' + encodeURIComponent('"' + TEXT_MARKER_PATH + '","' + RTC_SIGNAL_PATH + '"') + ')&order=created_at.desc&limit=40')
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
    if (state.localRxMap[id]) {
      return state.localRxMap[id];
    }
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

  function openPreviewModal(id, highlightIosTip) {
    var item = findAnyItemById(id);
    if (!item) {
      return;
    }
    state.currentModalItem = item;
    var fileUrl = item.localBlobUrl ? item.localBlobUrl : getPublicUrl(item.storage_path);
    var mime = String(item.mime_type || '');
    var isImage = mime.indexOf('image/') === 0;
    var isVideo = mime.indexOf('video/') === 0;
    var unmir = !!item.unmirrorVideo || isItemUnmirrored(item);

    $('modal-title').textContent = item.name || 'Preview';
    $('modal-loading').className = 'muted-text hidden';

    var imgEl = $('modal-img');
    var vidEl = $('modal-video');
    var iosTip = $('modal-ios-tip');
    imgEl.className = 'modal-img hidden';
    imgEl.removeAttribute('src');
    vidEl.pause();
    vidEl.className = 'modal-video hidden';
    vidEl.removeAttribute('src');
    $('modal-note').className = 'modal-note hidden';
    iosTip.className = 'ios-save-tip hidden';
    $('btn-modal-download').className = 'btn btn-wa-green modal-action hidden';
    $('btn-modal-drive').className = 'btn btn-secondary modal-action hidden';
    $('preview-modal').className = 'modal';

    if (isSafeMediaSrc(fileUrl)) {
      if (isSafeHttpsUrl(fileUrl)) {
        $('btn-modal-drive').href = fileUrl;
        $('btn-modal-drive').className = 'btn btn-secondary modal-action';
      }
      if (!(isIosDevice() && isImage && !navigator.canShare)) {
        $('btn-modal-download').innerHTML = '&#8595; Simpan ke Galeri';
        $('btn-modal-download').className = 'btn btn-wa-green modal-action';
      }
    }

    if (isImage && isSafeMediaSrc(fileUrl)) {
      imgEl.src = fileUrl;
      imgEl.className = 'modal-img';
      if (isIosDevice() || highlightIosTip) {
        iosTip.className = 'ios-save-tip';
      }
    } else if (isVideo && isSafeMediaSrc(fileUrl)) {
      vidEl.src = fileUrl;
      vidEl.className = unmir ? 'modal-video unmirrored-media' : 'modal-video';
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
    $('btn-p2p-toggle').addEventListener('click', function () {
      toggleP2pMode();
    });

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

    // Tombol Kamera Langsung Anti-Mirror
    $('btn-inline-cam').addEventListener('click', function () {
      openLiveCam('user', 'photo');
    });
    $('btn-attach-cam-front').addEventListener('click', function () {
      openLiveCam('user', 'photo');
    });
    $('btn-attach-cam-back').addEventListener('click', function () {
      openLiveCam('environment', 'photo');
    });
    $('btn-attach-cam-vid').addEventListener('click', function () {
      openLiveCam('user', 'video');
    });

    // Kontrol Modal Kamera Langsung
    $('btn-livecam-close').addEventListener('click', closeLiveCam);
    $('btn-livecam-gallery').addEventListener('click', closeLiveCam);

    $('btn-livecam-hd').addEventListener('click', function () {
      state.defaultHd = !state.defaultHd;
      $('btn-bar-hd').className = state.defaultHd ? 'wa-hd-chip active' : 'wa-hd-chip';
      updateLiveCamUi();
    });

    $('btn-cam-mode-photo').addEventListener('click', function () {
      if (state.camMode === 'photo' || state.camRecording) {
        return;
      }
      state.camMode = 'photo';
      startLiveCamStream();
    });

    $('btn-cam-mode-video').addEventListener('click', function () {
      if (state.camMode === 'video' || state.camRecording) {
        return;
      }
      state.camMode = 'video';
      startLiveCamStream();
    });

    $('btn-livecam-switch').addEventListener('click', function () {
      if (state.camRecording) {
        return;
      }
      state.camFacing = state.camFacing === 'user' ? 'environment' : 'user';
      startLiveCamStream();
    });

    $('btn-livecam-shutter').addEventListener('click', function () {
      if (state.camMode === 'photo') {
        captureLivePhoto();
      } else {
        toggleLiveVideoRecord();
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

    // File Pickers Galeri & Fallback Native Camera
    $('input-wa-media').addEventListener('change', function () {
      openComposer(this.files, state.defaultHd ? 'hd' : 'std', false);
      this.value = '';
    });

    $('input-wa-hd').addEventListener('change', function () {
      openComposer(this.files, 'hd', false);
      this.value = '';
    });

    $('input-wa-doc').addEventListener('change', function () {
      openComposer(this.files, 'doc', false);
      this.value = '';
    });

    $('input-wa-cam-front-photo').addEventListener('change', function () {
      openComposer(this.files, state.defaultHd ? 'hd' : 'std', true);
      this.value = '';
    });

    $('input-wa-cam-back-photo').addEventListener('change', function () {
      openComposer(this.files, state.defaultHd ? 'hd' : 'std', false);
      this.value = '';
    });

    $('input-wa-cam-front-video').addEventListener('change', function () {
      openComposer(this.files, state.defaultHd ? 'hd' : 'std', true);
      this.value = '';
    });

    $('input-wa-cam-back-video').addEventListener('change', function () {
      openComposer(this.files, state.defaultHd ? 'hd' : 'std', false);
      this.value = '';
    });

    // Kontrol WA Preview Composer
    $('btn-comp-cancel').addEventListener('click', closeComposer);

    $('btn-comp-unmirror').addEventListener('click', function () {
      if (state.composerFiles.length !== 1) {
        return;
      }
      var f = state.composerFiles[0];
      var mime = String(f.type || '');
      if (mime.indexOf('image/') === 0) {
        var btn = this;
        btn.disabled = true;
        flipImageFileHorizontally(f, function (flipped) {
          btn.disabled = false;
          state.composerFiles = [flipped];
          renderComposerStage();
          updateComposerUi();
        });
      } else if (mime.indexOf('video/') === 0) {
        state.composerUnmirrorVideo = !state.composerUnmirrorVideo;
        updateComposerUi();
      }
    });

    $('btn-comp-hd').addEventListener('click', function () {
      state.composerMode = state.composerMode === 'hd' ? 'std' : 'hd';
      renderComposerStage();
      updateComposerUi();
    });

    $('btn-comp-doc').addEventListener('click', function () {
      state.composerMode = state.composerMode === 'doc' ? (state.defaultHd ? 'hd' : 'std') : 'doc';
      renderComposerStage();
      updateComposerUi();
    });

    $('btn-comp-send').addEventListener('click', function () {
      var filesToSend = state.composerFiles.slice();
      var modeToSend = state.composerMode;
      var unmirVid = state.composerUnmirrorVideo;
      var cap = ($('comp-caption-input').value || '').trim();
      closeComposer();
      enqueueFilesToChat(filesToSend, modeToSend, cap, unmirVid);
    });

    $('comp-caption-input').addEventListener('keydown', function (e) {
      if (e.keyCode === 13) {
        e.preventDefault();
        $('btn-comp-send').click();
      }
    });

    // Klik di dalam Ruang Chat
    $('chat-stream').addEventListener('click', function (e) {
      var el = e.target;
      while (el && el !== $('chat-stream')) {
        var act = el.getAttribute ? el.getAttribute('data-chat-action') : null;
        if (act) {
          var id = el.getAttribute('data-id');
          if (act === 'save-gallery') {
            e.stopPropagation();
            saveMediaToGallery(findAnyItemById(id), el);
          } else if (act === 'preview') {
            openPreviewModal(id, false);
          } else if (act === 'trash') {
            if (window.confirm('Pindahkan media/berkas ini ke Sampah Bridge6?')) {
              var bDom = $('bubble-' + id);
              if (bDom && bDom.parentNode) {
                bDom.parentNode.removeChild(bDom);
              }
              var cIdx = findChatItemIndex(id);
              if (cIdx !== -1) {
                state.chatItems.splice(cIdx, 1);
                state.chatSignature = computeSignature(state.chatItems);
              }
              sbRest(TABLE_NAME + '?id=eq.' + encodeURIComponent(id), {
                method: 'PATCH',
                body: JSON.stringify({ trashed: true })
              }).then(function () {
                sendRealtimeBroadcast('chat_remove', { id: id });
              }).catch(function () {});
            }
          } else if (act === 'delete-text') {
            if (window.confirm('Hapus pesan teks ini?')) {
              var tDom = $('bubble-' + id);
              if (tDom && tDom.parentNode) {
                tDom.parentNode.removeChild(tDom);
              }
              var tIdx = findChatItemIndex(id);
              if (tIdx !== -1) {
                state.chatItems.splice(tIdx, 1);
                state.chatSignature = computeSignature(state.chatItems);
              }
              sbRest(TABLE_NAME + '?id=eq.' + encodeURIComponent(id), { method: 'DELETE' })
                .then(function () {
                  sendRealtimeBroadcast('chat_remove', { id: id });
                })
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

    $('btn-modal-download').addEventListener('click', function () {
      if (state.currentModalItem) {
        saveMediaToGallery(state.currentModalItem, this);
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
    window.addEventListener('beforeunload', function (e) {
      for (var i = 0; i < state.pendingUploads.length; i++) {
        if (!state.pendingUploads[i].error) {
          var msg = 'Video/berkas masih disinkronkan ke cloud. Tunggu sebentar agar tidak terputus.';
          e.returnValue = msg;
          return msg;
        }
      }
    });
  }

  function startAutoSync() {
    connectRealtimeSocket();

    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) {
        connectRealtimeSocket();
        if (state.page === 'chat') {
          loadChat(false);
        }
      }
    });

    window.addEventListener('online', function () {
      connectRealtimeSocket();
      if (state.page === 'chat') {
        loadChat(false);
      }
    });

    if (state.chatPollingTimer) {
      clearInterval(state.chatPollingTimer);
    }
    // Polling cadangan dipercepat ke 2.5 detik (tetap jalan walau ada upload latar belakang!)
    state.chatPollingTimer = setInterval(function () {
      if (state.page === 'chat' && !document.hidden) {
        loadChat(false);
      }
    }, 2500);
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
