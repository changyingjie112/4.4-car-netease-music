// API client for NeteaseCloudMusicApi (Enhanced), reached same-origin via /api proxy.
// XHR-based (robust on old WebViews). Cookie kept in localStorage and appended to every call.
'use strict'

var API = (function () {
  var BASE = serverBase() + '/api'
  var nativeSequence = 0
  var nativePending = {}
  window.__nativeApiResult = function (id, success, payload) {
    var pending = nativePending[id]
    if (!pending) return
    delete nativePending[id]
    try {
      var decoded = decodeURIComponent(escape(atob(payload)))
      if (success) acceptResponse(pending.endpoint, JSON.parse(decoded), pending.resolve, pending.reject)
      else pending.reject(new Error(decoded || '网络请求失败'))
    } catch (e) { pending.reject(e) }
  }

  function serverBase() {
    var configured = location.origin
    return splitServer(configured).base
  }

  function splitServer(configured) {
    var clean = configured || ''
    var hash = clean.indexOf('#')
    if (hash >= 0) clean = clean.slice(0, hash)
    var query = clean.indexOf('?')
    var search = query >= 0 ? clean.slice(query + 1) : ''
    var keyMatch = /(?:^|&)key=([^&]*)/.exec(search)
    return {
      base: (query >= 0 ? clean.slice(0, query) : clean).replace(/\/$/, ''),
      key: keyMatch ? decodeURIComponent(keyMatch[1]) : ''
    }
  }

  function store(k, v) {
    if (v === undefined) { try { return localStorage.getItem(k) } catch (e) { return null } }
    try { localStorage.setItem(k, v) } catch (e) {}
  }

  function syncAuthBackup() {
    if (window.Android && window.Android.backupAuth) {
      try { window.Android.backupAuth(store('ncm_cookie') || '', store('ncm_uid') || '', store('ncm_name') || '', store('ncm_avatar') || '') } catch (e) {}
    }
  }

  function getCookie() {
    var c = store('ncm_cookie')
    if (!c && window.Android && window.Android.getBackupAuth) {
      try {
        var raw = window.Android.getBackupAuth()
        if (raw) {
          var data = JSON.parse(raw)
          if (data && data.cookie) {
            c = data.cookie
            store('ncm_cookie', c)
            if (data.uid) store('ncm_uid', data.uid)
            if (data.name) store('ncm_name', data.name)
            if (data.avatar) store('ncm_avatar', data.avatar)
          }
        }
      } catch (e) {}
    }
    return c || ''
  }
  function setCookie(c) { store('ncm_cookie', c || ''); syncAuthBackup() }

  ;(function () {
    var legacy = /[?&]key=([^&]+)/.exec(location.search)
    if (legacy) store('ncm_gate_key', decodeURIComponent(legacy[1]))
  })()
  function getKey() { return store('ncm_gate_key') || '' }

  function acceptResponse(endpoint, result, resolve, reject) {
    var code = Number(endpoint === 'login/status' && result && result.data ? result.data.code : result && result.code)
    if (code === 301 && getCookie() && endpoint.indexOf('login/qr/') !== 0) {
      if (window.__ncmAuthExpired) window.__ncmAuthExpired()
      reject(new Error('登录已失效，请重新扫码'))
      return
    }
    if (code >= 400 && endpoint.indexOf('login/qr/') !== 0) {
      reject(new Error((result && result.message) || '服务暂不可用（' + code + '）'))
      return
    }
    resolve(result)
  }

  function call(endpoint, params, retried) {
    if (window.NativeApi && window.NativeApi.request) {
      return new Promise(function (resolve, reject) {
        var id = ++nativeSequence
        nativePending[id] = { resolve: resolve, reject: reject, endpoint: endpoint }
        try {
          window.NativeApi.request(id, endpoint, JSON.stringify(params || {}), getCookie())
        } catch (e) {
          delete nativePending[id]
          reject(e)
        }
      })
    }
    return new Promise(function (resolve, reject) {
      var parts = []
      var p = params || {}
      p._t = String(Date.now())   // cache-buster: API caches GET for 2min; QR login must not get a stale key
      var ck = getCookie()
      if (ck) p.cookie = ck
      Object.keys(p).forEach(function (k) {
        if (p[k] === undefined || p[k] === null || p[k] === '') return
        parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(p[k]))
      })
      var url = BASE + '/' + endpoint + (parts.length ? '?' + parts.join('&') : '')
      var xhr = new XMLHttpRequest()
      xhr.open('GET', url, true)
      xhr.timeout = 20000
      var gk = getKey()
      if (gk) xhr.setRequestHeader('X-Gate-Key', gk)
      xhr.onload = function () {
        if (xhr.status === 403 && !retried && window.Android && window.Android.resyncGateCookie) {
          try { window.Android.resyncGateCookie() } catch (e) {}
          call(endpoint, params, true).then(resolve, reject)
          return
        }
        if (xhr.status >= 500) { reject(new Error('服务暂不可用（HTTP ' + xhr.status + '）')); return }
        try { acceptResponse(endpoint, JSON.parse(xhr.responseText), resolve, reject) }
        catch (e) { reject(new Error('服务返回的数据无法解析')) }
      }
      xhr.onerror = function () { reject(new Error('网络错误（后端未启动或不可达）')) }
      xhr.ontimeout = function () { reject(new Error('请求超时')) }
      xhr.send()
    })
  }

  function httpsPic(u) {
    if (!u) return ''
    return u.replace(/^http:\/\//, 'https://')
  }

  return {
    call: call,
    getCookie: getCookie,
    setCookie: setCookie,
    clearAuth: function () {
      store('ncm_cookie', '')
      store('ncm_uid', '')
      store('ncm_name', '')
      store('ncm_avatar', '')
      if (window.Android && window.Android.clearBackupAuth) {
        try { window.Android.clearBackupAuth() } catch (e) {}
      }
    },
    httpsPic: httpsPic,

    // ---- login (QR) ----
    qrKey: function () { return call('login/qr/key') },
    qrCreate: function (key) {
      if (!(window.NativeApi && window.NativeApi.request)) return call('login/qr/create', { key: key, qrimg: true })
      return new Promise(function (resolve, reject) {
        try {
          var holder = document.createElement('div')
          holder.style.cssText = 'position:absolute;left:-10000px;top:-10000px'
          document.body.appendChild(holder)
          new QRCode(holder, { text: 'https://music.163.com/login?codekey=' + encodeURIComponent(key), width: 240, height: 240 })
          setTimeout(function () {
            var canvas = holder.getElementsByTagName('canvas')[0]
            var image = holder.getElementsByTagName('img')[0]
            var src = canvas ? canvas.toDataURL('image/png') : (image ? image.src : '')
            document.body.removeChild(holder)
            if (src) resolve({ code: 200, data: { qrimg: src } })
            else reject(new Error('无法生成二维码'))
          }, 100)
        } catch (e) { reject(e) }
      })
    },
    qrCheck: function (key) { return call('login/qr/check', { key: key }) },
    loginStatus: function () { return call('login/status') },

    // ---- library ----
    userPlaylist: function (uid, offset, limit) {
      return call('user/playlist', { uid: uid, offset: offset || 0, limit: limit || 100 })
    },
    playlistTracks: function (id, offset, limit) {
      return call('playlist/track/all', { id: id, offset: offset || 0, limit: limit || 300 })
    },
    songDetail: function (ids) { return call('song/detail', { ids: ids }) },
    songUrl: function (id, level) {
      return call('song/url/v1', { id: id, level: level || 'exhigh' })
    },
    lyric: function (id) { return call('lyric', { id: id }) },
    personalFm: function () { return call('personal_fm') },
    recommendSongs: function () { return call('recommend/songs') },
    recommendPlaylists: function () { return call('recommend/resource') },
    toplistDetail: function () { return call('toplist/detail') },
    topPlaylist: function (offset, limit) { return call('top/playlist', { offset: offset || 0, limit: limit || 12 }) },
    likelist: function (uid) { return call('likelist', { uid: uid }) },
    like: function (id, t) { return call('like', { id: id, t: t ? 'true' : 'false' }) },
    search: function (kw, offset, limit) {
      return call('search', { keywords: kw, type: 1, offset: offset || 0, limit: limit || 40 })
    },

    // ---- helpers ----
    isLogged: function () { return !!getCookie() },
    uid: function () { return store('ncm_uid') || '' },
    name: function () { return store('ncm_name') || '' },
    saveProfile: function (uid, name, avatar) {
      store('ncm_uid', String(uid || ''))
      store('ncm_name', name || '')
      store('ncm_avatar', avatar ? httpsPic(avatar) : '')
      syncAuthBackup()
    },
    avatar: function () { return store('ncm_avatar') || '' },
  }
})()
