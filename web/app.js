// Car music app: views + HTML5 audio player. Native APK owns 方控/MediaSession
// and calls window.__bridge.onMediaKey(key) for play/pause/next/prev — see onMediaKey below.
'use strict'

var App = (function () {
  var audio = document.getElementById('audio')
  var state = {
    view: 'playlists',
    queue: [],        // [{id,name,ar,al,pic,url}]
    queuePlaylist: null,
    index: -1,
    mode: 'list',     // 'list' | 'fm'
    fmBuffer: [],
    quality: localStorage.getItem('ncm_quality') || 'exhigh',
    playMode: localStorage.getItem('ncm_play_mode') || 'list',
    driveMode: false,
  }
  var driveHudTimer = null
  var currentLrcLines = []
  var currentLrcTrackId = null
  var driveActiveLrcIndex = -1
  var lastOverlayText = ''
  var debugCaptureTimer = null
  var playRequestSerial = 0
  var pendingResume = false
  var pendingSeek = 0
  var activeTrackId = ''
  var shuffleHistory = []
  var lastSavedAt = 0
  var isSeeking = false

  var ICON = {
    play: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>',
    pause: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M6 5h4v14H6zM14 5h4v14h-4z"/></svg>',
    prev: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M6 6h2v12H6zM9.5 12l8.5 6V6z"/></svg>',
    next: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M6 18l8.5-6L6 6v12zM16 6h2v12H16z"/></svg>'
  }
  function setPlayIcon(el, playing) { if (el) el.innerHTML = playing ? ICON.pause : ICON.play }
  function applySafeBottom() {
    var on = localStorage.getItem('ncm_safe_bottom_on') !== '0'
    var v = parseInt(localStorage.getItem('ncm_safe_bottom') || '20', 10)
    var safe = (on ? v : 0) + 'px'
    if (document.documentElement.style.setProperty) document.documentElement.style.setProperty('--safe-bottom', safe)
    document.getElementById('nav').style.paddingBottom = (14 + (on ? v : 0)) + 'px'
    document.getElementById('content').style.paddingBottom = (144 + (on ? v : 0)) + 'px'
    document.getElementById('player-bar').style.bottom = safe
    document.getElementById('playback-error').style.bottom = (112 + (on ? v : 0)) + 'px'
    document.getElementById('app-notice').style.bottom = (130 + (on ? v : 0)) + 'px'
  }
  function applyZoom() {
    var z = parseFloat(localStorage.getItem('ncm_zoom') || '1')
    document.documentElement.style.zoom = String(z)
  }

  function screenshotFeedbackAvailable() {
    if (!window.Android || !window.Android.captureScreenshot || !window.Android.supportsScreenshotFeedback) return false
    try { return window.Android.supportsScreenshotFeedback() } catch (error) { return false }
  }
  function debugEnabled() { return screenshotFeedbackAvailable() && localStorage.getItem('ncm_debug_on') === '1' }
  function applyDebugMode() {
    var button = document.getElementById('debug-shot')
    button.hidden = !debugEnabled()
  }

  function captureDebugScreenshot() {
    var button = document.getElementById('debug-shot')
    if (!window.Android || !window.Android.captureScreenshot) return
    button.hidden = true
    button.style.display = 'none'
    clearTimeout(debugCaptureTimer)
    debugCaptureTimer = setTimeout(function () {
      try {
        window.Android.captureScreenshot(state.view, localStorage.getItem('ncm_zoom') || '1')
      } catch (error) {
        window.__debugCaptureDone(false)
      }
    }, 120)
  }

  function eachNode(nodes, fn) {
    for (var i = 0; i < nodes.length; i++) fn(nodes[i], i)
  }

  function hasClass(node, name) {
    return new RegExp('(^|\\s)' + name + '(\\s|$)').test(node.className)
  }

  function toggleClass(node, name, enabled) {
    if (enabled && !hasClass(node, name)) node.className = (node.className + ' ' + name).replace(/^\s+|\s+$/g, '')
    if (!enabled && hasClass(node, name)) node.className = node.className.replace(new RegExp('(^|\\s)' + name + '(?=\\s|$)', 'g'), ' ').replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, '')
  }

  // ---------- utils ----------
  function fmt(s) { s = s || 0; var m = Math.floor(s / 60), r = Math.floor(s % 60); return m + ':' + (r < 10 ? '0' : '') + r }
  function el(html) { var d = document.createElement('div'); d.innerHTML = html.trim(); return d.firstChild }
  function empty(n) { while (n.firstChild) n.removeChild(n.firstChild) }
  function errorMessage(error) {
    var message = error && error.message || ''
    if (/timeout|timed out|超时/i.test(message)) return '请求超时，请检查网络后重试'
    if (/UnknownHost|Unable to resolve host|No address associated|ConnectException|Connection refused|SocketException|SSLException|网络错误|Failed to fetch/i.test(message)) return '网络连接失败，请检查网络后重试'
    return message || '请求失败，请重试'
  }
  function showRetry(container, message, retry) {
    empty(container)
    var box = el('<div class="request-error"></div>')
    box.appendChild(textNode('div', '', message))
    var button = textNode('button', 'btn', '重试')
    button.onclick = retry
    box.appendChild(button)
    container.appendChild(box)
  }
  function textNode(tag, className, text) {
    var node = document.createElement(tag)
    if (className) node.className = className
    node.textContent = text == null ? '' : String(text)
    return node
  }
  function imageNode(className, src) {
    var image = document.createElement('img')
    if (className) image.className = className
    image.alt = ''
    if (src) image.src = thumbnailUrl(src, className === 'cv' || className === 'nav-avatar' ? 64 : 160)
    return image
  }

  function thumbnailUrl(src, size) {
    if (!src || !/^https?:\/\//.test(src)) return src
    if (/([?&])param=\d+y\d+/.test(src)) return src.replace(/([?&])param=\d+y\d+/, '$1param=' + size + 'y' + size)
    return src + (src.indexOf('?') < 0 ? '?' : '&') + 'param=' + size + 'y' + size
  }

  function trackArtist(t) {
    var a = t.ar || t.artists || []; return a.map(function (x) { return x.name || x }).join('/')
  }
  function trackName(t) { return t.name || (t.al && t.al.name) || '-' }
  function trackPic(t) {
    var p = t.al && t.al.picUrl; if (p) return thumbnailUrl(API.httpsPic(p), 240)
    p = t.album && t.album.picUrl; if (p) return thumbnailUrl(API.httpsPic(p), 240)
    p = t.picUrl; return p ? thumbnailUrl(API.httpsPic(p), 240) : ''
  }

  function feeBadge(song) {
    var fee = Number(song.fee)
    if (fee !== 1 && fee !== 4) return null
    return textNode('span', 'fee-badge ' + (fee === 1 ? 'fee-vip' : 'fee-paid'), fee === 1 ? 'VIP' : '单购')
  }

  function setTrackTitle(node, song) {
    empty(node)
    node.appendChild(document.createTextNode(trackName(song)))
    var badge = feeBadge(song)
    if (badge) node.appendChild(badge)
  }

  function compactSong(song) {
    var album = song.al || song.album || {}
    return { id: song.id, name: song.name,
      ar: (song.ar || song.artists || []).map(function (artist) { return { name: artist.name || artist } }),
      al: { name: album.name || '', picUrl: album.picUrl || '' },
      picUrl: song.picUrl || '', fee: song.fee, dt: song.dt || song.duration || 0 }
  }

  // A small in-memory index of the account's liked songs. The server is authoritative;
  // buttons remain unchanged until the like/unlike request succeeds.
  var likedIds = {}
  var likesUser = ''
  var likesLoadedAt = 0
  var likesPromise = null
  var likePending = {}
  var noticeTimer = null
  function notice(message) {
    var box = document.getElementById('app-notice')
    box.textContent = message
    box.hidden = false
    clearTimeout(noticeTimer)
    noticeTimer = setTimeout(function () { box.hidden = true }, 3200)
  }
  function resetLikes() {
    likedIds = {}; likesUser = ''; likesLoadedAt = 0; likesPromise = null; likePending = {}
    refreshLikeButtons()
  }
  function syncLikeButton(button, id) {
    if (!button) return
    if (!id) { button.hidden = true; button.removeAttribute('data-like-id'); return }
    button.hidden = false
    var liked = !!likedIds[String(id)]
    button.textContent = liked ? '♥' : '♡'
    button.setAttribute('aria-label', liked ? '取消喜欢' : '收藏到我喜欢的音乐')
    button.setAttribute('data-like-id', String(id))
    toggleClass(button, 'liked', liked)
    button.disabled = !!likePending[String(id)]
  }
  function refreshLikeButtons() {
    eachNode(document.querySelectorAll('[data-like-id]'), function (button) {
      syncLikeButton(button, button.getAttribute('data-like-id'))
    })
  }
  function ensureLikes(force) {
    var uid = API.uid()
    if (!uid) return new Promise(function (resolve, reject) { reject(new Error('请先登录')) })
    if (likesUser !== uid) { resetLikes(); likesUser = uid }
    if (!force && likesLoadedAt && Date.now() - likesLoadedAt < 5 * 60 * 1000) return new Promise(function (resolve) { resolve() })
    if (likesPromise) return likesPromise
    likesPromise = API.likelist(uid).then(function (response) {
      if (API.uid() !== uid) return
      if (!response.ids || !Array.isArray(response.ids)) throw new Error('未收到喜欢列表')
      var next = {}
      response.ids.forEach(function (id) { next[String(id)] = true })
      likedIds = next; likesUser = uid; likesLoadedAt = Date.now()
      refreshLikeButtons()
    }).then(function (value) { likesPromise = null; return value }, function (error) {
      likesPromise = null; throw error
    })
    return likesPromise
  }
  function toggleLike(song) {
    if (!song || !song.id) return
    var id = String(song.id)
    if (likePending[id]) return
    ensureLikes().then(function () {
      if (likePending[id]) return
      var shouldLike = !likedIds[id]
      likePending[id] = true; refreshLikeButtons()
      return API.like(id, shouldLike).then(function () {
        if (shouldLike) likedIds[id] = true
        else delete likedIds[id]
        notice(shouldLike ? '已加入我喜欢的音乐' : '已取消喜欢')
      }).then(function () { delete likePending[id]; refreshLikeButtons() }, function (error) {
        delete likePending[id]; refreshLikeButtons(); throw error
      })
    }).catch(function (error) { notice('操作失败：' + errorMessage(error)) })
  }
  function likeButton(song) {
    var button = textNode('button', 'like-btn', '')
    syncLikeButton(button, song.id)
    button.onclick = function (event) {
      event.stopPropagation()
      toggleLike(song)
    }
    return button
  }

  function savePlayback(position) {
    if (!API.isLogged() || !cur()) return
    try {
      localStorage.setItem('ncm_playback', JSON.stringify({ uid: API.uid(),
        queue: state.queue.map(compactSong), index: state.index,
        queuePlaylist: state.queuePlaylist, mode: state.mode, playMode: state.playMode,
        position: Math.max(0, Math.floor(position == null ? (pendingSeek || audio.currentTime || 0) : position)) }))
      lastSavedAt = Date.now()
    } catch (error) {}
  }

  function restorePlayback() {
    try {
      var saved = JSON.parse(localStorage.getItem('ncm_playback') || 'null')
      if (!saved || saved.uid !== API.uid() || !saved.queue || !saved.queue.length) return
      if (saved.index < 0 || saved.index >= saved.queue.length || saved.index >= 40) return
      state.queue = saved.queue.slice(0, 40)
      state.index = saved.index
      state.queuePlaylist = saved.queuePlaylist || null
      state.mode = saved.mode === 'fm' ? 'fm' : 'list'
      state.playMode = saved.playMode || state.playMode
      pendingSeek = Math.max(0, Number(saved.position) || 0)
      pendingResume = true
      showBarLoading(cur())
      document.getElementById('pb-cur').textContent = fmt(pendingSeek)
    } catch (error) {}
  }

  // ---------- routing ----------
  function go(view) {
    state.view = view
    applyDebugMode()
    eachNode(document.querySelectorAll('.nav-btn'), function (b) {
      toggleClass(b, 'active', b.getAttribute('data-view') === view)
    })
    var content = document.getElementById('content')
    content.scrollTop = 0
    if (view === 'login') return renderLogin()
    if (!API.isLogged()) { return renderLogin() }
    ensureLikes().catch(function () {})
    if (view === 'nowplaying') renderNowPlaying()
    else if (view === 'playlists') renderPlaylists()
    else if (view === 'discover') renderDiscover()
    else if (view === 'search') renderSearch()
    else if (view === 'settings') renderSettings()
  }

  // ---------- login (QR) ----------
  var qrTimer = null
  function loginRetry(status, message, retry) {
    status.textContent = message
    var button = textNode('button', 'btn', '重试')
    button.onclick = retry
    status.appendChild(document.createElement('br'))
    status.appendChild(button)
  }
  function renderLogin() {
    clearInterval(qrTimer)
    var c = document.getElementById('content')
    empty(c)
    c.appendChild(el('<h2>登录网易云音乐</h2>'))
    var wrap = el('<div class="login-wrap"></div>')
    var img = el('<img id="qr-img" alt="二维码">')
    var status = el('<div id="qr-status">生成二维码中…</div>')
    var tip = el('<div class="login-tip">打开手机网易云音乐 App → 扫一扫，确认登录。无需输入密码。</div>')
    wrap.appendChild(img); wrap.appendChild(status); wrap.appendChild(tip)
    c.appendChild(wrap)
    if (API.isLogged()) {
      status.textContent = '已登录，正在获取信息…'
      img.style.display = 'none'; tip.style.display = 'none'
      API.loginStatus().then(function (r) {
        var p = r.data && r.data.profile
        if (p) { API.saveProfile(p.userId, p.nickname, p.avatarUrl); updateLoginBtn(); go('playlists') }
        else { status.textContent = '凭证已失效，请重新扫码'; API.clearAuth(); startQr() }
      }).catch(function (e) {
        if (status.parentNode && API.isLogged()) loginRetry(status, '读取账户失败：' + errorMessage(e), renderLogin)
      })
      return
    }
    startQr()
  }

  function startQr() {
    var img = document.getElementById('qr-img')
    var status = document.getElementById('qr-status')
    var tip = document.querySelector('.login-tip')
    if (!img || !status) return
    img.style.display = ''; if (tip) tip.style.display = ''
    status.textContent = '生成二维码中…'
    API.qrKey().then(function (r) {
      var key = r.data && r.data.unikey
      if (!key) throw new Error(r.message || '接口未返回二维码凭证')
      return API.qrCreate(key).then(function (r2) {
        if (!r2.data || !r2.data.qrimg) throw new Error(r2.message || '接口未返回二维码图片')
        if (document.getElementById('qr-status') !== status) return
        img.src = r2.data.qrimg
        status.textContent = '请用手机网易云 App 扫码'
        pollQr(key)
      })
    }).catch(function (e) {
      if (document.getElementById('qr-status') === status && !API.isLogged()) loginRetry(status, '二维码生成失败：' + errorMessage(e), startQr)
    })
  }

  function pollQr(key) {
    clearInterval(qrTimer)
    var status = document.getElementById('qr-status')
    var checking = false
    qrTimer = setInterval(function () {
      if (checking || document.getElementById('qr-status') !== status) { clearInterval(qrTimer); return }
      checking = true
      API.qrCheck(key).then(function (r) {
        var code = r.code
        if (code === 801) status.textContent = '请用手机网易云 App 扫码'
        else if (code === 802) status.textContent = '已扫码，请在手机确认'
        else if (code === 800) { status.textContent = '二维码过期，重新生成'; clearInterval(qrTimer); startQr() }
        else if (code === 803) {
          if (!r.cookie || r.cookie.indexOf('MUSIC_U=') < 0) {
            loginRetry(status, '未收到登录凭证，请重试', startQr)
            clearInterval(qrTimer)
            return
          }
          status.textContent = '登录成功，正在读取账户…'
          clearInterval(qrTimer)
          API.setCookie(r.cookie)
          API.loginStatus().then(function (s) {
            var p = s.data && s.data.profile
            if (p) { API.saveProfile(p.userId, p.nickname, p.avatarUrl); updateLoginBtn(); go('playlists') }
            else { loginRetry(status, '已授权，但未取到账户信息', renderLogin) }
          }).catch(function (e) { if (API.isLogged()) loginRetry(status, '读取账户失败：' + errorMessage(e), renderLogin) })
        }
        else status.textContent = '登录接口返回 ' + code + '：' + (r.message || '未知错误')
      }).catch(function (e) {
        if (document.getElementById('qr-status') !== status) return
        clearInterval(qrTimer)
        loginRetry(status, '登录检查失败：' + errorMessage(e), startQr)
      }).then(function () { checking = false })
    }, 2000)
  }

  function updateLoginBtn() {
    var b = document.getElementById('nav-login')
    if (API.isLogged() && API.avatar()) {
      empty(b)
      b.appendChild(imageNode('nav-avatar', API.avatar()))
    } else {
      b.textContent = API.isLogged() ? '已登录' : '未登录'
    }
  }

  function playlistCard(playlist) {
    var card = el('<div class="card"></div>')
    card.appendChild(imageNode('', API.httpsPic(playlist.coverImgUrl || playlist.picUrl)))
    var info = el('<div class="c-info"></div>')
    info.appendChild(textNode('div', 'c-name', playlist.name))
    var playCount = playlist.playCount || playlist.playcount
    info.appendChild(textNode('div', 'c-cnt', playCount
      ? (playCount >= 10000 ? Math.round(playCount / 10000) + '万播放' : playCount + ' 次播放')
      : (playlist.trackCount ? playlist.trackCount + ' 首' : '点开播放')))
    card.appendChild(info)
    card.onclick = function () { renderPlaylistDetail(playlist.id, playlist.name) }
    return card
  }

  function personalFmCard() {
    var card = el('<div class="card fm-card"></div>')
    card.appendChild(el('<div class="fm-card-cover"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M3.24 6.15C2.6 6.04 2 6.52 2 7.17V19c0 1.1.9 2 2 2h16c1.11 0 2-.9 2-2V7c0-1.1-.9-2-2-2H8.44l7.64-2.83L15.41 1 3.24 6.15zM7 19c-1.66 0-3-1.34-3-3s1.34-3 3-3 3 1.34 3 3-1.34 3-3 3zm13-8h-2v-2h-2v2H4V7h16v4z"/></svg></div>'))
    var info = el('<div class="c-info"></div>')
    info.appendChild(textNode('div', 'c-name', '私人 FM'))
    info.appendChild(textNode('div', 'c-cnt', '为你连续推荐'))
    card.appendChild(info)
    card.onclick = startFm
    return card
  }

  // ---------- playlists ----------
  var PLAYLIST_PAGE_SIZE = 20
  var TRACK_PAGE_SIZE = 40
  function pageControls(offset, count, hasNext, onPrevious, onNext) {
    var controls = el('<div class="page-controls"></div>')
    var previous = textNode('button', 'btn', '上一页')
    previous.disabled = offset === 0
    previous.onclick = onPrevious
    controls.appendChild(previous)
    controls.appendChild(textNode('span', 'page-count', '第 ' + (Math.floor(offset / count) + 1) + ' 页'))
    var nextButton = textNode('button', 'btn', '下一页')
    nextButton.disabled = !hasNext
    nextButton.onclick = onNext
    controls.appendChild(nextButton)
    return controls
  }

  function renderPlaylists(offset) {
    offset = offset || 0
    var c = document.getElementById('content'); empty(c)
    c.appendChild(el('<h2>我的歌单</h2>'))
    var loading = el('<div class="loading">加载中…</div>'); c.appendChild(loading)
    API.userPlaylist(API.uid(), offset, PLAYLIST_PAGE_SIZE).then(function (r) {
      if (loading.parentNode !== c) return
      var list = r.playlist || []
      loading.remove()
      if (!list.length) { c.appendChild(el('<div class="empty">没有歌单</div>')); return }
      var hasNext = typeof r.more === 'boolean' ? r.more : list.length === PLAYLIST_PAGE_SIZE
      c.appendChild(pageControls(offset, PLAYLIST_PAGE_SIZE, hasNext,
        function () { renderPlaylists(Math.max(0, offset - PLAYLIST_PAGE_SIZE)) },
        function () { renderPlaylists(offset + PLAYLIST_PAGE_SIZE) }))
      var grid = el('<div class="grid"></div>')
      list.forEach(function (pl) {
        grid.appendChild(playlistCard(pl))
      })
      c.appendChild(grid)
      c.appendChild(pageControls(offset, PLAYLIST_PAGE_SIZE, hasNext,
        function () { renderPlaylists(Math.max(0, offset - PLAYLIST_PAGE_SIZE)) },
        function () { renderPlaylists(offset + PLAYLIST_PAGE_SIZE) }))
    }).catch(function (e) {
      if (loading.parentNode === c) showRetry(loading, '歌单加载失败：' + errorMessage(e), function () { renderPlaylists(offset) })
    })
  }

  function renderPlaylistDetail(id, name, offset) {
    offset = offset || 0
    var c = document.getElementById('content'); empty(c)
    c.appendChild(textNode('h2', '', name))
    var loading = el('<div class="loading">加载中…</div>'); c.appendChild(loading)
    API.playlistTracks(id, offset, TRACK_PAGE_SIZE).then(function (r) {
      if (loading.parentNode !== c) return
      var songs = r.songs || []
      var total = Number(r.total) || offset + songs.length
      loading.remove()
      if (!songs.length) { c.appendChild(el('<div class="empty">本页没有歌曲</div>')); return }
      var context = { id: id, name: name, offset: offset, total: total, pageSize: TRACK_PAGE_SIZE }
      var playAll = el('<button class="btn" style="margin-bottom:12px">' + ICON.play + ' 从本页播放</button>')
      c.appendChild(playAll)
      c.appendChild(pageControls(offset, TRACK_PAGE_SIZE, offset + songs.length < total,
        function () { renderPlaylistDetail(id, name, Math.max(0, offset - TRACK_PAGE_SIZE)) },
        function () { renderPlaylistDetail(id, name, offset + TRACK_PAGE_SIZE) }))
      var list = el('<div class="list"></div>')
      songs.forEach(function (s, i) {
        var row = el('<div class="row"></div>')
        row.appendChild(textNode('div', 'idx', offset + i + 1))
        row.appendChild(trackPic(s) ? imageNode('cv', trackPic(s)) : el('<div class="cv"></div>'))
        var m = el('<div style="flex:1;min-width:0"></div>')
        var title = el('<div class="track-title"></div>')
        title.appendChild(textNode('span', 'ttl', trackName(s)))
        var badge = feeBadge(s); if (badge) title.appendChild(badge)
        m.appendChild(title)
        m.appendChild(textNode('div', 'art', trackArtist(s)))
        row.appendChild(m)
        row.appendChild(likeButton(s))
        row.onclick = function () { state.mode = 'list'; playQueue(songs, i, context) }
        list.appendChild(row)
      })
      c.appendChild(list)
      c.appendChild(pageControls(offset, TRACK_PAGE_SIZE, offset + songs.length < total,
        function () { renderPlaylistDetail(id, name, Math.max(0, offset - TRACK_PAGE_SIZE)) },
        function () { renderPlaylistDetail(id, name, offset + TRACK_PAGE_SIZE) }))
      playAll.onclick = function () { state.mode = 'list'; playQueue(songs, 0, context) }
    }).catch(function (e) {
      if (loading.parentNode === c) showRetry(loading, '歌曲加载失败：' + errorMessage(e), function () { renderPlaylistDetail(id, name, offset) })
    })
  }

  // ---------- search ----------
  function renderSearch() {
    var c = document.getElementById('content'); empty(c)
    var bar = el('<div class="search-bar"><input id="skw" placeholder="搜索歌曲/歌手"><button id="sgo">搜索</button></div>')
    c.appendChild(bar)
    var resHead = el('<h2 id="res-head" style="display:none;margin:20px 0 14px">搜索结果</h2>')
    c.appendChild(resHead)
    var results = el('<div class="list" id="sres"></div>')
    c.appendChild(results)
    var searchSerial = 0
    function doSearch() {
      var kw = document.getElementById('skw').value.trim()
      if (!kw) return
      var requestId = ++searchSerial
      var rh = document.getElementById('res-head'); if (rh) rh.style.display = 'block'
      empty(results); results.appendChild(el('<div class="loading">搜索中…</div>'))
      API.search(kw).then(function (r) {
        if (results.parentNode !== c || requestId !== searchSerial) return
        var songs = (r.result && r.result.songs) || []
        empty(results)
        if (!songs.length) { results.appendChild(el('<div class="empty">无结果</div>')); return }
        songs.forEach(function (s, i) {
          var row = el('<div class="row"></div>')
          row.appendChild(textNode('div', 'idx', i + 1))
          var m = el('<div style="flex:1;min-width:0"></div>')
          var title = el('<div class="track-title"></div>')
          title.appendChild(textNode('span', 'ttl', s.name))
          var badge = feeBadge(s); if (badge) title.appendChild(badge)
          m.appendChild(title)
          m.appendChild(textNode('div', 'art', (s.artists || []).map(function (a) { return a.name }).join('/')))
          row.appendChild(m)
          row.appendChild(likeButton(s))
          row.onclick = function () { state.mode = 'list'; playQueue(songs, i) }
          results.appendChild(row)
        })
      }).catch(function (e) {
        if (results.parentNode === c && requestId === searchSerial) showRetry(results, '搜索失败：' + errorMessage(e), doSearch)
      })
    }
    document.getElementById('sgo').onclick = doSearch
    document.getElementById('skw').addEventListener('keydown', function (e) { if (e.key === 'Enter') doSearch() })
  }

  // ---------- discovery ----------
  function discoveryTile(title, subtitle, action) {
    var tile = el('<button class="discover-tile"></button>')
    tile.appendChild(textNode('strong', '', title))
    tile.appendChild(textNode('span', '', subtitle))
    tile.onclick = action
    return tile
  }

  function renderDiscover() {
    var c = document.getElementById('content'); empty(c)
    c.appendChild(el('<h2>发现音乐</h2>'))
    var entries = el('<div class="discover-entries"></div>')
    entries.appendChild(discoveryTile('每日推荐', '按你的喜好每天更新', renderDailySongs))
    entries.appendChild(discoveryTile('私人 FM', '连续播放专属推荐', startFm))
    c.appendChild(entries)
    c.appendChild(el('<h2>排行榜</h2>'))
    var charts = el('<div class="grid"></div>')
    charts.appendChild(el('<div class="loading">加载榜单…</div>'))
    c.appendChild(charts)
    API.toplistDetail().then(function (response) {
      if (charts.parentNode !== c) return
      empty(charts)
      var names = ['热歌榜', '新歌榜', '飙升榜', '原创榜']
      var all = response.list || []
      names.forEach(function (name) {
        for (var i = 0; i < all.length; i++) {
          if (all[i].name && all[i].name.indexOf(name) >= 0) {
            charts.appendChild(playlistCard(all[i])); break
          }
        }
      })
      if (!charts.firstChild) charts.appendChild(el('<div class="empty">暂无榜单</div>'))
    }).catch(function (error) {
      if (charts.parentNode === c) showRetry(charts, '榜单加载失败：' + errorMessage(error), renderDiscover)
    })
    var head = el('<div class="section-head"><h2>每日推荐歌单</h2><button id="fm-refresh" class="btn">重试</button></div>')
    var grid = el('<div class="grid" id="fm-grid"></div>')
    c.appendChild(head)
    c.appendChild(grid)

    function loadRecommendations() {
      empty(grid)
      grid.appendChild(el('<div class="loading fm-loading">加载中…</div>'))
      API.recommendPlaylists().then(function (response) {
        if (grid.parentNode !== c) return
        var playlists = response.recommend || []
        empty(grid)
        playlists.slice(0, 12).forEach(function (playlist) { grid.appendChild(playlistCard(playlist)) })
        if (!playlists.length) grid.appendChild(el('<div class="empty">暂无推荐歌单</div>'))
      }).catch(function (error) {
        if (grid.parentNode !== c) return
        empty(grid)
        showRetry(grid, '推荐歌单加载失败：' + errorMessage(error), loadRecommendations)
      })
    }

    document.getElementById('fm-refresh').onclick = loadRecommendations
    loadRecommendations()
  }

  function renderDailySongs() {
    var c = document.getElementById('content'); empty(c)
    c.appendChild(el('<h2>每日推荐</h2>'))
    var loading = el('<div class="loading">加载中…</div>')
    c.appendChild(loading)
    API.recommendSongs().then(function (response) {
      if (loading.parentNode !== c) return
      loading.remove()
      var songs = ((response.data && response.data.dailySongs) || []).slice(0, 40)
      if (!songs.length) { c.appendChild(el('<div class="empty">今天暂无推荐歌曲</div>')); return }
      var playAll = el('<button class="btn" style="margin-bottom:12px">' + ICON.play + ' 播放全部</button>')
      playAll.onclick = function () { state.mode = 'list'; playQueue(songs, 0) }
      c.appendChild(playAll)
      var list = el('<div class="list"></div>')
      songs.forEach(function (song, index) {
        var row = el('<div class="row"></div>')
        row.appendChild(textNode('div', 'idx', index + 1))
        row.appendChild(trackPic(song) ? imageNode('cv', trackPic(song)) : el('<div class="cv"></div>'))
        var meta = el('<div style="flex:1;min-width:0"></div>')
        var title = el('<div class="track-title"></div>')
        title.appendChild(textNode('span', 'ttl', trackName(song)))
        var badge = feeBadge(song); if (badge) title.appendChild(badge)
        meta.appendChild(title)
        meta.appendChild(textNode('div', 'art', trackArtist(song)))
        row.appendChild(meta)
        row.appendChild(likeButton(song))
        row.onclick = function () { state.mode = 'list'; playQueue(songs, index) }
        list.appendChild(row)
      })
      c.appendChild(list)
    }).catch(function (error) {
      if (loading.parentNode === c) showRetry(loading, '每日推荐加载失败：' + errorMessage(error), renderDailySongs)
    })
  }

  // ---------- private FM ----------
  function startFm() {
    var c = document.getElementById('content'); empty(c)
    c.appendChild(el('<h2>私人 FM</h2>'))
    var loading = el('<div class="loading">加载中…</div>'); c.appendChild(loading)
    state.mode = 'fm'
    API.personalFm().then(function (r) {
      var data = r.data || []
      state.fmBuffer = data.slice()
      if (loading.parentNode !== c) return
      loading.remove()
      if (!data.length) { c.appendChild(el('<div class="empty">没有推荐，稍后再试</div>')); return }
      playFromFm()
    }).catch(function (e) {
      if (loading.parentNode === c) showRetry(loading, 'FM 加载失败：' + errorMessage(e), startFm)
    })
  }

  function playFromFm() {
    if (!state.fmBuffer.length) {
      API.personalFm().then(function (r) {
        (r.data || []).forEach(function (x) { state.fmBuffer.push(x) })
        if (state.fmBuffer.length) playFromFm()
        else showPlaybackError('暂时没有 FM 推荐歌曲，请重试', playFromFm)
      }).catch(function (error) { showPlaybackError('FM 续播失败：' + errorMessage(error), playFromFm) })
      return
    }
    var t = state.fmBuffer.shift()
    state.queue = [t]; state.index = 0; state.mode = 'fm'; state.queuePlaylist = null
    pendingResume = false
    playTrack(t)
  }

  // ---------- playback core ----------
  function playQueue(songs, i, playlistContext) {
    state.queue = songs; state.index = i
    state.queuePlaylist = playlistContext || null
    changingQueuePage = false
    shuffleHistory = []
    pendingResume = false
    playTrack(state.queue[i])
  }

  function notifyMedia(t) { if (window.Android) try { window.Android.setMedia(trackName(t), trackArtist(t), trackPic(t)) } catch (e) {} }

  function ensureCover(t) {
    API.songDetail(t.id).then(function (r) {
      var s = r.songs && r.songs[0]
      if (s && s.al && s.al.picUrl) {
        t.al = s.al
        if (cur() === t) {
          var cv = document.getElementById('pb-cover'); if (cv) { cv.src = trackPic(t); cv.style.visibility = 'visible' }
          var ncv = document.getElementById('np-cover'); if (ncv) { ncv.src = trackPic(t); ncv.style.visibility = 'visible' }
          notifyMedia(t)
        }
      }
    }).catch(function () {})
  }

  // ---------- next-track URL prefetch ----------
  // song/url direct links live ~20min (expi:1200). Prefetch the next track's URL right
  // after the current one starts, so 切歌 (方控/按钮/自动连播) hits the cache and starts
  // instantly instead of paying the cross-ocean round trip every time.
  var urlCache = {}            // id -> {url|dead, q, ts} | {pending}
  var URL_TTL = 15 * 60 * 1000
  var DEAD_TTL = 60 * 1000
  var fmFetching = false
  var bufferTimeoutTimer = null

  function cacheHit(id) {
    var e = urlCache[id]
    if (!e || e.pending || e.q !== state.quality) return null
    if (e.dead) return Date.now() - e.ts <= DEAD_TTL ? e : null
    return Date.now() - e.ts <= URL_TTL ? e : null
  }

  function ensureFmBuffer() {
    if (fmFetching || state.fmBuffer.length >= 2) return
    fmFetching = true
    API.personalFm().then(function (r) {
      (r.data || []).forEach(function (x) { state.fmBuffer.push(x) })
    }).catch(function () {}).then(function () { fmFetching = false })
  }

  function prefetchNextUrl() {
    var nt = null
    if (state.mode === 'fm') { ensureFmBuffer(); nt = state.fmBuffer[0] }
    else nt = state.queue[state.index + 1]
    if (!nt || !nt.id || cacheHit(nt.id)) return
    var e = urlCache[nt.id]
    if (e && e.pending && Date.now() - e.ts < 30000) return   // fetch in flight
    urlCache[nt.id] = { pending: true, ts: Date.now() }
    var quality = state.quality
    API.songUrl(nt.id, state.quality).then(function (r) {
      var d = r.data && r.data[0]
      if (d && d.url) {
        urlCache[nt.id] = { url: d.url, q: quality, ts: Date.now() }
      }
      else urlCache[nt.id] = { dead: true, q: quality, ts: Date.now() }   // 无版权/VIP：短缓存，连跳免等
    }).catch(function () { delete urlCache[nt.id] })
  }

  function playTrack(t, seekTo) {
    if (!t || !t.id) return
    var requestId = ++playRequestSerial
    var quality = state.quality
    pendingResume = false
    pendingSeek = Math.max(0, Number(seekTo) || 0)
    lastPos = pendingSeek
    activeTrackId = ''
    hidePlaybackError()
    // Keep the WebView media pathway primed: pause in the user-gesture call stack
    // so the subsequent async play() is not silently swallowed on Android 4.4.
    try { audio.pause() } catch (e) {}
    audio.removeAttribute('src')
    clearTimeout(bufferTimeoutTimer)
    showBarLoading(t)
    document.getElementById('pb-cur').textContent = '加载中…'
    document.getElementById('pb-dur').textContent = '0:00'
    savePlayback(pendingSeek)
    var hit = cacheHit(t.id)
    if (hit) return startTrack(t, hit, requestId)
    API.songUrl(t.id, quality).then(function (r) {
      if (requestId !== playRequestSerial || cur() !== t) return
      var d = r.data && r.data[0]
      startTrack(t, d && d.url ? { url: d.url, q: quality, ts: Date.now() } : { dead: true, q: quality, ts: Date.now() }, requestId)
    }).catch(function (error) {
      if (requestId === playRequestSerial && cur() === t) showPlaybackError('取歌地址失败：' + errorMessage(error))
    })
  }

  function startTrack(t, e, requestId) {
    if (requestId !== playRequestSerial || cur() !== t) return
    urlCache[t.id] = e          // remember (prev/replay reuse it within TTL)
    var cacheKeys = Object.keys(urlCache)
    if (cacheKeys.length > 64) {
      cacheKeys.sort(function (a, b) { return (urlCache[a].ts || 0) - (urlCache[b].ts || 0) })
      for (var k = 0; k < cacheKeys.length - 48; k++) delete urlCache[cacheKeys[k]]
    }
    recoverCount = 0            // fresh track: reset the error-recovery budget
    clearTimeout(bufferTimeoutTimer)
    if (!e.url) {
      document.getElementById('pb-cur').textContent = '无法播放'
      showPlaybackError('这首歌暂无可用播放地址，请检查版权或会员权限')
      return
    }
    lastPos = 0
    activeTrackId = String(t.id)

    // Set source and explicitly load — on Android 4.4 WebView, audio.play()
    // called before readyState >= HAVE_FUTURE_DATA is silently swallowed.
    audio.src = e.url
    audio.load()

    // One-shot listeners: re-issue play() once the buffer is ready.
    var ensurePlay = function () {
      if (requestId !== playRequestSerial || cur() !== t) return
      if (audio.paused) {
        var pr = audio.play()
        if (pr && pr.catch) pr.catch(function () {})
      }
    }
    var onMeta = function () { audio.removeEventListener('loadedmetadata', onMeta); ensurePlay() }
    var onCanPlay = function () { audio.removeEventListener('canplay', onCanPlay); clearTimeout(bufferTimeoutTimer); ensurePlay() }
    audio.addEventListener('loadedmetadata', onMeta)
    audio.addEventListener('canplay', onCanPlay)

    // Also try an immediate play() — works on newer WebViews
    var playResult = audio.play()
    if (playResult && playResult.catch) playResult.catch(function (error) {
      if (requestId === playRequestSerial && cur() === t) showPlaybackError('播放失败：' + errorMessage(error))
    })

    // 12-second buffer timeout: if neither canplay nor playing fires, retry or prompt
    bufferTimeoutTimer = setTimeout(function () {
      if (requestId !== playRequestSerial || cur() !== t) return
      if (audio.readyState < 3 && audio.paused) {
        // Try once more with a fresh URL
        if (recoverCount < 1) {
          recoverCount++
          delete urlCache[t.id]
          document.getElementById('pb-cur').textContent = '重试中…'
          playTrack(t, pendingSeek || lastPos)
        } else {
          showPlaybackError('缓冲超时，请检查网络后重试或切歌')
        }
      }
    }, 12000)

    updateBar(t)
    notifyMedia(t)
    if (state.view === 'nowplaying') renderNowPlaying()   // 切歌时刷新当前播放视图（标题/封面/歌词）
    if (state.driveMode) updateDriveUI()
    if (state.driveMode || overlayLyricEnabled()) {
      loadLyric(t.id)
      pushOverlayLyric(trackName(t) + ' - ' + trackArtist(t))
    }
    if (!trackPic(t)) ensureCover(t)   // 搜索/FM 等接口不带封面，按需补取
    prefetchNextUrl()           // warm the next track while this one plays
  }

  // ---------- audio error self-healing + buffering indicator ----------
  // Song URLs expire (~20min). A long pause or a mid-song network drop used to leave the
  // player dead-silent with no retry. On error: refetch a fresh URL, restore the position,
  // keep playing. 'waiting' shows 缓冲… in the time slot; timeupdate restores it naturally.
  var recoverCount = 0
  var lastPos = 0
  function hidePlaybackError() { document.getElementById('playback-error').hidden = true }
  function showPlaybackError(message, retryAction) {
    var t = cur()
    if (!t) return
    var box = document.getElementById('playback-error')
    document.getElementById('playback-error-text').textContent = message
    document.getElementById('playback-retry').onclick = retryAction || function () {
      if (cur() !== t) return
      delete urlCache[t.id]
      playTrack(t, lastPos || pendingSeek)
    }
    document.getElementById('playback-next').onclick = function () { hidePlaybackError(); next() }
    box.hidden = false
  }
  function bindAudioHealth() {
    audio.addEventListener('error', function () {
      var t = cur()
      if (!t || !t.id || activeTrackId !== String(t.id)) return
      if (recoverCount >= 2) {
        document.getElementById('pb-cur').textContent = '播放失败'
        showPlaybackError('播放中断，请检查网络后重试')
        return
      }
      recoverCount++
      var requestId = playRequestSerial
      var resumeAt = lastPos
      document.getElementById('pb-cur').textContent = '重连中…'
      delete urlCache[t.id]   // force a fresh URL (the old one expired / broke)
      API.songUrl(t.id, state.quality).then(function (r) {
        if (requestId !== playRequestSerial || cur() !== t) return
        var d = r.data && r.data[0]
        if (!d || !d.url) throw new Error('no url')
        urlCache[t.id] = { url: d.url, q: state.quality, ts: Date.now() }
        pendingSeek = resumeAt
        audio.src = d.url
        audio.load()
        var onReady = function () {
          audio.removeEventListener('canplay', onReady)
          if (requestId === playRequestSerial && cur() === t && audio.paused) {
            var pr = audio.play()
            if (pr && pr.catch) pr.catch(function () {})
          }
        }
        audio.addEventListener('canplay', onReady)
        var pr = audio.play()
        if (pr && pr.catch) pr.catch(function () {})
      }).catch(function (error) {
        if (requestId === playRequestSerial && cur() === t) {
          document.getElementById('pb-cur').textContent = '播放失败'
          showPlaybackError('重连失败：' + errorMessage(error))
        }
      })
    })
    audio.addEventListener('waiting', function () {
      document.getElementById('pb-cur').textContent = '缓冲…'
    })
    audio.addEventListener('stalled', function () {
      document.getElementById('pb-cur').textContent = '缓冲…'
    })
    audio.addEventListener('playing', function () {
      hidePlaybackError()
      document.getElementById('pb-cur').textContent = fmt(audio.currentTime)
    })
    audio.addEventListener('ended', function () { recoverCount = 0 })
  }

  function cur() { return state.index >= 0 ? state.queue[state.index] : null }

  var changingQueuePage = false
  function changeQueuePage(direction) {
    var context = state.queuePlaylist
    if (!context || changingQueuePage) return false
    var offset = context.offset + direction * context.pageSize
    if (offset < 0 || offset >= context.total) return false
    changingQueuePage = true
    var revision = ++playRequestSerial
    API.playlistTracks(context.id, offset, context.pageSize).then(function (r) {
      if (state.queuePlaylist !== context || revision !== playRequestSerial) return
      var songs = r.songs || []
      if (!songs.length) { audio.pause(); updateBar(null); return }
      context.offset = offset
      context.total = Number(r.total) || context.total
      state.queue = songs
      state.index = direction > 0 ? 0 : songs.length - 1
      playTrack(state.queue[state.index])
    }).catch(function (error) {
      if (state.queuePlaylist === context && revision === playRequestSerial) showPlaybackError('下一页加载失败：' + errorMessage(error))
    }).then(function () { changingQueuePage = false })
    return true
  }

  function jumpQueueIndex(globalIndex) {
    var context = state.queuePlaylist
    if (!context) { state.index = globalIndex; playTrack(state.queue[state.index]); return }
    var offset = Math.floor(globalIndex / context.pageSize) * context.pageSize
    if (offset === context.offset) { state.index = globalIndex - offset; playTrack(state.queue[state.index]); return }
    if (changingQueuePage) return
    changingQueuePage = true
    var revision = ++playRequestSerial
    API.playlistTracks(context.id, offset, context.pageSize).then(function (r) {
      if (state.queuePlaylist !== context || revision !== playRequestSerial) return
      var songs = r.songs || []
      if (!songs.length) return
      context.offset = offset
      context.total = Number(r.total) || context.total
      state.queue = songs
      state.index = globalIndex - offset
      playTrack(state.queue[state.index])
    }).catch(function (error) {
      if (state.queuePlaylist === context && revision === playRequestSerial) showPlaybackError('歌曲加载失败：' + errorMessage(error))
    }).then(function () { changingQueuePage = false })
  }

  function next(auto) {
    if (state.mode === 'fm') return playFromFm()
    if (changingQueuePage) return
    if (auto && state.playMode === 'repeat' && cur()) {
      audio.currentTime = 0; audio.play(); return
    }
    if (state.playMode === 'shuffle' && (state.queuePlaylist ? state.queuePlaylist.total : state.queue.length) > 1) {
      var context = state.queuePlaylist
      var total = context ? context.total : state.queue.length
      var current = context ? context.offset + state.index : state.index
      if (total > 1) {
        var pick = Math.floor(Math.random() * (total - 1))
        if (pick >= current) pick++
        shuffleHistory.push(current)
        if (shuffleHistory.length > 40) shuffleHistory.shift()
        jumpQueueIndex(pick)
        return
      }
    }
    if (state.index < state.queue.length - 1) { state.index++; playTrack(state.queue[state.index]) }
    else if (!changeQueuePage(1)) { ++playRequestSerial; audio.pause(); updateBar(null) }
  }
  function prev() {
    if (state.mode === 'fm') return
    if (changingQueuePage) return
    if (audio.currentTime > 3) { audio.currentTime = 0; return }
    if (state.playMode === 'shuffle' && shuffleHistory.length) return jumpQueueIndex(shuffleHistory.pop())
    if (state.index > 0) { state.index--; playTrack(state.queue[state.index]) }
    else changeQueuePage(-1)
  }
  function toggle() {
    if (pendingResume) { playTrack(cur(), pendingSeek); return }
    if (audio.paused) audio.play(); else audio.pause()
  }

  function cyclePlayMode() {
    state.playMode = state.playMode === 'list' ? 'repeat' : (state.playMode === 'repeat' ? 'shuffle' : 'list')
    localStorage.setItem('ncm_play_mode', state.playMode)
    var button = document.getElementById('np-mode')
    if (button) button.textContent = playModeLabel()
    savePlayback()
  }

  function playModeLabel() {
    return state.playMode === 'repeat' ? '单曲循环' : (state.playMode === 'shuffle' ? '随机播放' : '列表播放')
  }

  function applyPendingSeek() {
    if (pendingSeek <= 0 || !cur()) return
    var duration = Number(audio.duration)
    if (!isFinite(duration) || duration <= 0) return
    var expected = Number(cur().dt || cur().duration || 0) / 1000
    // KitKat WebView can first report a short provisional duration for a full stream.
    // Seeking against it can jump to its end and trigger the next song.
    if ((expected > 0 && duration < expected * 0.85) || duration + 2 < pendingSeek) return
    try {
      audio.currentTime = Math.min(pendingSeek, Math.max(0, duration - 1))
      pendingSeek = 0
    } catch (error) {}
  }

  // ---------- UI sync ----------
  function setBarCover(t) {
    var cv = document.getElementById('pb-cover'); if (!cv) return
    var pic = trackPic(t)
    if (pic) { cv.src = pic; cv.style.visibility = 'visible' }
    else { cv.removeAttribute('src'); cv.style.visibility = 'hidden' }
  }
  function showBarLoading(t) {
    var bar = document.getElementById('player-bar'); bar.hidden = false
    setTrackTitle(document.getElementById('pb-title'), t)
    document.getElementById('pb-artist').textContent = trackArtist(t)
    setBarCover(t)
    syncLikeButton(document.getElementById('pb-like'), t.id)
  }
  function trackDur(t) {
    if (audio.duration && isFinite(audio.duration) && audio.duration > 0) return audio.duration
    var item = t || cur()
    return item && item.dt ? item.dt / 1000 : 0
  }

  function updateBar(t) {
    var bar = document.getElementById('player-bar'); bar.hidden = false
    if (!t) { document.getElementById('pb-title').textContent = '-'; syncLikeButton(document.getElementById('pb-like'), null); return }
    setTrackTitle(document.getElementById('pb-title'), t)
    document.getElementById('pb-artist').textContent = trackArtist(t)
    setBarCover(t)
    syncLikeButton(document.getElementById('pb-like'), t.id)
    var dur = trackDur(t)
    var curPos = audio.currentTime || (pendingResume ? pendingSeek : 0) || 0
    document.getElementById('pb-cur').textContent = fmt(curPos)
    document.getElementById('pb-dur').textContent = fmt(dur)
    var pbf = document.getElementById('pb-fill')
    if (pbf && dur > 0) pbf.style.width = (curPos / dur * 100) + '%'
  }

  function loadLyric(id) {
    API.lyric(id).then(function (r) {
      if (!cur() || String(cur().id) !== String(id)) return
      var lrc = r.lrc && r.lrc.lyric
      var lines = lrc ? Lrc.parse(lrc) : []
      currentLrcLines = lines
      currentLrcTrackId = String(id)
      var box = document.getElementById('np-lyric')
      if (box) {
        box._lines = lines
        box._active = -1
        empty(box)
        lines.forEach(function (ln, i) {
          var d = textNode('div', '', ln.text || '…')
          d.setAttribute('data-i', i)
          box.appendChild(d)
        })
      }
      syncDriveLyric(true)
      syncOverlayLyric(true)
    }).catch(function () {
      if (cur() && String(cur().id) === String(id)) {
        currentLrcLines = []
        currentLrcTrackId = String(id)
        syncDriveLyric(true)
        syncOverlayLyric(true)
      }
    })
  }

  // ---------- now playing view (routed, fills the content area) ----------
  function renderNowPlaying() {
    var c = document.getElementById('content'); empty(c)
    var t = cur()
    if (!t) { c.appendChild(el('<h2>当前播放</h2>')); c.appendChild(el('<div class="empty">没有正在播放的曲目，去歌单点一首吧</div>')); return }
    var view = el('<div class="np-view"><div class="np-left"><img id="np-cover" alt=""><div class="np-times"><span id="np-cur">0:00</span><span id="np-dur">0:00</span></div><input id="np-seek" type="range" min="0" max="1000" value="0"><div class="np-controls"><button id="np-prev" class="ctrl big"></button><button id="np-play" class="ctrl big"></button><button id="np-next" class="ctrl big"></button></div><button id="np-mode" class="btn np-mode"></button><button id="np-like" class="like-btn"></button><button id="np-drive" class="btn np-drive-btn">盲操模式</button><button id="np-overlay-btn" class="btn">桌词</button></div><div class="np-right"><div class="np-head"><div id="np-title"></div><div id="np-artist"></div></div><div id="np-lyric" class="np-lyric"></div></div></div>')
    c.appendChild(view)
    var ncv = document.getElementById('np-cover'); var npic = trackPic(t)
    if (npic) { ncv.src = npic; ncv.style.visibility = 'visible' } else { ncv.removeAttribute('src'); ncv.style.visibility = 'hidden' }
    setTrackTitle(document.getElementById('np-title'), t)
    document.getElementById('np-artist').textContent = trackArtist(t)
    setPlayIcon(document.getElementById('np-play'), !audio.paused)
    document.getElementById('np-prev').innerHTML = ICON.prev
    document.getElementById('np-next').innerHTML = ICON.next
    document.getElementById('np-mode').textContent = playModeLabel()
    document.getElementById('np-mode').onclick = cyclePlayMode
    syncLikeButton(document.getElementById('np-like'), t.id)
    document.getElementById('np-like').onclick = function () { toggleLike(t) }
    document.getElementById('np-drive').onclick = enterDriveMode
    var ovBtn = document.getElementById('np-overlay-btn')
    if (ovBtn) {
      if (!(window.Android && window.Android.setOverlayLyricEnabled)) {
        ovBtn.style.display = 'none'
      } else {
        toggleClass(ovBtn, 'active', overlayLyricEnabled())
        ovBtn.onclick = function () {
          toggleOverlayLyric()
          toggleClass(ovBtn, 'active', overlayLyricEnabled())
        }
      }
    }
    var npDurSec = trackDur(t)
    var npCurSec = audio.duration ? audio.currentTime : (pendingResume ? pendingSeek : 0)
    if (npDurSec > 0) {
      document.getElementById('np-seek').value = String((npCurSec / npDurSec) * 1000)
      document.getElementById('np-cur').textContent = fmt(npCurSec)
      document.getElementById('np-dur').textContent = fmt(npDurSec)
    } else if (pendingResume) document.getElementById('np-cur').textContent = fmt(pendingSeek)
    document.getElementById('np-play').onclick = toggle
    document.getElementById('np-next').onclick = function () { next(false) }
    document.getElementById('np-prev').onclick = prev
    var seekInput = document.getElementById('np-seek')
    seekInput.oninput = function (e) {
      isSeeking = true
      if (audio.duration) {
        var preview = (Number(e.target.value) / 1000) * audio.duration
        document.getElementById('np-cur').textContent = fmt(preview)
      }
    }
    seekInput.onchange = function (e) {
      if (audio.duration) {
        audio.currentTime = (Number(e.target.value) / 1000) * audio.duration
      }
      setTimeout(function () { isSeeking = false }, 200)
    }
    loadLyric(t.id)
    syncLyric()
  }

  // ---------- 桌面悬浮歌词 & 离线缓存辅助 ----------
  function overlayLyricEnabled() {
    if (!window.Android || !window.Android.isOverlayLyricEnabled) return false
    try { return !!window.Android.isOverlayLyricEnabled() } catch (e) { return false }
  }

  function pushOverlayLyric(text) {
    if (!window.Android || !window.Android.setOverlayLyric) return
    var safe = text || '♪'
    lastOverlayText = safe
    try { window.Android.setOverlayLyric(safe) } catch (e) {}
  }

  function syncOverlayLyric(force) {
    if (!overlayLyricEnabled()) return
    var t = cur()
    if (!t) {
      if (force || lastOverlayText !== '车机网易云 · 准备播放') pushOverlayLyric('车机网易云 · 准备播放')
      return
    }
    var text = ''
    if (currentLrcLines && currentLrcLines.length > 0 && currentLrcTrackId === String(t.id)) {
      var pos = audio.currentTime
      var active = -1
      for (var i = 0; i < currentLrcLines.length; i++) {
        if (currentLrcLines[i].t <= pos) active = i
        else break
      }
      if (active >= 0 && currentLrcLines[active] && currentLrcLines[active].text) {
        text = currentLrcLines[active].text
      } else if (currentLrcLines[0] && currentLrcLines[0].text) {
        text = currentLrcLines[0].text
      }
    }
    if (!text) text = trackName(t) + ' - ' + trackArtist(t)
    if (force || text !== lastOverlayText) {
      pushOverlayLyric(text)
    }
  }

  function toggleOverlayLyric() {
    if (!window.Android || !window.Android.setOverlayLyricEnabled) return false
    var nextState = !overlayLyricEnabled()
    var ok = false
    try { ok = !!window.Android.setOverlayLyricEnabled(nextState) } catch (e) {}
    if (nextState && ok) {
      var t = cur()
      if (t) {
        if (currentLrcTrackId !== String(t.id)) loadLyric(t.id)
        syncOverlayLyric(true)
      }
      notice('桌面悬浮歌词已开启')
    } else if (!nextState) {
      notice('桌面悬浮歌词已关闭')
    }
    return ok
  }

  function fmtBytes(bytes) {
    if (!bytes || bytes <= 0) return '0 MB'
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB'
  }

  // ---------- 驾驶盲操模式 (Driver Blind-Control Mode) ----------
  function showDriveHud(text) {
    var hud = document.getElementById('drive-hud')
    if (!hud) return
    hud.textContent = text
    hud.hidden = false
    clearTimeout(driveHudTimer)
    driveHudTimer = setTimeout(function () {
      hud.hidden = true
    }, 1100)
  }

  function enterDriveMode() {
    var t = cur()
    if (!t) {
      notice('当前没有正在播放的音乐')
      return
    }
    state.driveMode = true
    var dv = document.getElementById('drive-view')
    if (dv) dv.hidden = false
    updateDriveUI()
    if (currentLrcTrackId !== String(t.id)) {
      loadLyric(t.id)
    } else {
      syncDriveLyric(true)
    }
    showDriveHud('盲操模式已开启')
  }

  function exitDriveMode() {
    state.driveMode = false
    var dv = document.getElementById('drive-view')
    if (dv) dv.hidden = true
  }

  function updateDriveUI() {
    if (!state.driveMode) return
    var t = cur()
    var titleEl = document.getElementById('drive-title')
    var artistEl = document.getElementById('drive-artist')
    var likeBtn = document.getElementById('drive-like')
    if (!t) {
      if (titleEl) titleEl.textContent = '-'
      if (artistEl) artistEl.textContent = '-'
      syncLikeButton(likeBtn, null)
      return
    }
    if (titleEl) setTrackTitle(titleEl, t)
    if (artistEl) artistEl.textContent = trackArtist(t)
    syncLikeButton(likeBtn, t.id)
    syncDriveProgress()
  }

  function syncDriveProgress() {
    if (!state.driveMode) return
    var curEl = document.getElementById('drive-cur')
    var durEl = document.getElementById('drive-dur')
    var fillEl = document.getElementById('drive-progress-fill')
    if (curEl) curEl.textContent = fmt(audio.currentTime)
    if (durEl) durEl.textContent = fmt(audio.duration)
    if (fillEl && audio.duration) {
      fillEl.style.width = (audio.currentTime / audio.duration * 100) + '%'
    }
  }

  function syncDriveLyric(force) {
    if (!state.driveMode) return
    var prevEl = document.getElementById('drive-lrc-prev')
    var curEl = document.getElementById('drive-lrc-cur')
    var nextEl = document.getElementById('drive-lrc-next')
    if (!curEl) return

    if (!currentLrcLines || currentLrcLines.length === 0) {
      if (prevEl) prevEl.textContent = ''
      var t = cur()
      curEl.textContent = t ? trackName(t) : '暂无歌词'
      if (nextEl) nextEl.textContent = t ? trackArtist(t) : ''
      return
    }

    var time = audio.currentTime
    var lines = currentLrcLines
    var active = -1
    for (var i = 0; i < lines.length; i++) {
      if (lines[i].t <= time) active = i
      else break
    }

    if (!force && active === driveActiveLrcIndex) return
    driveActiveLrcIndex = active

    if (active < 0) {
      if (prevEl) prevEl.textContent = ''
      curEl.textContent = lines[0] ? lines[0].text : '…'
      if (nextEl) nextEl.textContent = lines[1] ? lines[1].text : ''
    } else {
      if (prevEl) prevEl.textContent = active > 0 && lines[active - 1] ? lines[active - 1].text : ''
      curEl.textContent = lines[active] ? lines[active].text : '…'
      if (nextEl) nextEl.textContent = active < lines.length - 1 && lines[active + 1] ? lines[active + 1].text : ''
    }
  }

  function bindDriveGestures() {
    var dv = document.getElementById('drive-view')
    if (!dv) return

    var startX = 0, startY = 0, startTime = 0
    var lastTapTime = 0
    var singleTapTimer = null

    function handleStart(x, y) {
      startX = x
      startY = y
      startTime = Date.now()
    }

    function handleEnd(x, y, target) {
      if (target) {
        var node = target
        while (node && node !== dv) {
          if (node.tagName === 'BUTTON' || hasClass(node, 'ctrl') || hasClass(node, 'btn') || hasClass(node, 'like-btn')) {
            return
          }
          node = node.parentNode
        }
      }

      var dx = x - startX
      var dy = y - startY
      var dt = Date.now() - startTime

      // Swipe horizontally (Left -> Next, Right -> Prev)
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.2) {
        clearTimeout(singleTapTimer)
        if (dx < 0) {
          next(false)
          showDriveHud('下一首 >>')
        } else {
          prev()
          showDriveHud('<< 上一首')
        }
        return
      }

      // Swipe down to exit
      if (dy > 80 && Math.abs(dy) > Math.abs(dx) * 1.5) {
        clearTimeout(singleTapTimer)
        exitDriveMode()
        return
      }

      // Tap detection (Single tap -> Play/Pause, Double tap -> Like)
      if (Math.abs(dx) < 25 && Math.abs(dy) < 25 && dt < 450) {
        var now = Date.now()
        if (now - lastTapTime < 320) {
          clearTimeout(singleTapTimer)
          lastTapTime = 0
          var song = cur()
          if (song) {
            toggleLike(song)
            var willBeLiked = !likedIds[String(song.id)]
            showDriveHud(willBeLiked ? '♥ 已添加喜欢' : '♡ 取消喜欢')
          }
        } else {
          lastTapTime = now
          clearTimeout(singleTapTimer)
          singleTapTimer = setTimeout(function () {
            toggle()
            showDriveHud(audio.paused ? '已暂停' : '继续播放')
          }, 240)
        }
      }
    }

    dv.addEventListener('touchstart', function (e) {
      if (e.touches && e.touches[0]) {
        handleStart(e.touches[0].clientX, e.touches[0].clientY)
      }
    }, false)

    dv.addEventListener('touchend', function (e) {
      if (e.changedTouches && e.changedTouches[0]) {
        handleEnd(e.changedTouches[0].clientX, e.changedTouches[0].clientY, e.target)
      }
    }, false)

    var isMouseDown = false
    dv.addEventListener('mousedown', function (e) {
      isMouseDown = true
      handleStart(e.clientX, e.clientY)
    }, false)

    dv.addEventListener('mouseup', function (e) {
      if (!isMouseDown) return
      isMouseDown = false
      handleEnd(e.clientX, e.clientY, e.target)
    }, false)
  }

  // ---------- bindings ----------
  function bind() {
    bindAudioHealth()
    eachNode(document.querySelectorAll('.nav-btn'), function (b) {
      b.onclick = function () { go(b.getAttribute('data-view')) }
    })
    document.getElementById('nav-login').onclick = function () { go(API.isLogged() ? 'settings' : 'login') }
    document.getElementById('pb-play').onclick = toggle
    document.getElementById('pb-next').onclick = function () { next(false) }
    document.getElementById('pb-prev').onclick = prev
    document.getElementById('pb-info').onclick = function () { go('nowplaying') }
    document.getElementById('pb-cover').onclick = function () { go('nowplaying') }
    document.getElementById('pb-like').onclick = function () { toggleLike(cur()) }
    document.getElementById('pb-drive').onclick = enterDriveMode
    document.getElementById('drive-exit').onclick = exitDriveMode
    document.getElementById('drive-like').onclick = function () { toggleLike(cur()) }
    bindDriveGestures()
    document.getElementById('debug-shot').onclick = captureDebugScreenshot

    audio.addEventListener('play', function () {
      setPlayIcon(document.getElementById('pb-play'), true)
      var np = document.getElementById('np-play'); setPlayIcon(np, true)
      if (state.driveMode) updateDriveUI()
      if (window.Android) try { window.Android.setPlaying(true) } catch (e) {}
    })
    audio.addEventListener('pause', function () {
      setPlayIcon(document.getElementById('pb-play'), false)
      var np = document.getElementById('np-play'); setPlayIcon(np, false)
      if (state.driveMode) updateDriveUI()
      if (window.Android) try { window.Android.setPlaying(false) } catch (e) {}
      if (cur() && activeTrackId === String(cur().id)) savePlayback()
    })
    audio.addEventListener('loadedmetadata', applyPendingSeek)
    audio.addEventListener('durationchange', applyPendingSeek)
    audio.addEventListener('ended', function () {
      if (cur() && activeTrackId === String(cur().id)) next(true)
    })
    audio.addEventListener('timeupdate', function () {
      if (!cur() || activeTrackId !== String(cur().id)) return
      applyPendingSeek()
      lastPos = audio.currentTime
      if (Date.now() - lastSavedAt > 5000) savePlayback()
      var durSec = trackDur(cur())
      var currentText = fmt(audio.currentTime), dur = fmt(durSec)
      document.getElementById('pb-cur').textContent = currentText
      document.getElementById('pb-dur').textContent = dur
      var npcur = document.getElementById('np-cur'), npdur = document.getElementById('np-dur')
      if (npcur && !isSeeking) npcur.textContent = currentText
      if (npdur) npdur.textContent = dur
      var seek = document.getElementById('np-seek')
      if (seek && durSec > 0 && !isSeeking) seek.value = String((audio.currentTime / durSec) * 1000)
      var pbf = document.getElementById('pb-fill')
      if (pbf && durSec > 0) pbf.style.width = (audio.currentTime / durSec * 100) + '%'
      syncLyric()
      if (state.driveMode) {
        syncDriveProgress()
        syncDriveLyric()
      }
      if (overlayLyricEnabled()) {
        syncOverlayLyric(false)
      }
    })

    // keyboard (dev convenience)
    document.addEventListener('keydown', function (e) {
      if (e.target && e.target.tagName === 'INPUT') return
      var code = e.code || e.key || e.keyCode
      if (state.driveMode && (code === 'Escape' || code === 'Esc' || code === 27)) {
        exitDriveMode()
        return
      }
      if (code === 'Space' || code === ' ' || code === 32) { e.preventDefault(); toggle() }
      else if (code === 'ArrowRight' || code === 39) next()
      else if (code === 'ArrowLeft' || code === 37) prev()
    })
  }

  function syncLyric() {
    var box = document.getElementById('np-lyric'); if (!box || !box._lines) return
    var t = audio.currentTime, lines = box._lines, active = -1
    for (var i = 0; i < lines.length; i++) { if (lines[i].t <= t) active = i; else break }
    if (active === box._active) return
    box._active = active
    Array.prototype.forEach.call(box.children, function (d, i) { d.className = i === active ? 'cur' : '' })
    if (active >= 0 && box.children[active]) {
      var line = box.children[active]
      var target = line.offsetTop - (box.clientHeight - line.offsetHeight) / 2
      box.scrollTop = Math.max(0, target)
    }
  }

  // ---------- settings ----------
  function renderSettings() {
    var c = document.getElementById('content'); empty(c)
    c.appendChild(el('<h2>设置</h2>'))
    if (!window.NativeApi) {
      var srvRow = el('<div class="set-row"><div>服务器地址</div><div class="server-value"></div></div>')
      srvRow.lastChild.textContent = location.origin
      c.appendChild(srvRow)
    }
    var qRow = el('<div class="set-row"><div>音质</div><select id="q-sel">' +
      '<option value="standard">标准</option><option value="higher">较高</option>' +
      '<option value="exhigh">极高</option><option value="lossless">无损 (VIP)</option>' +
      '<option value="hires">Hi-Res (VIP)</option></select></div>')
    c.appendChild(qRow)
    var sel = document.getElementById('q-sel'); sel.value = state.quality
    sel.onchange = function () { state.quality = sel.value; localStorage.setItem('ncm_quality', sel.value) }
    var safeOn = localStorage.getItem('ncm_safe_bottom_on') !== '0'
    var safeCur = parseInt(localStorage.getItem('ncm_safe_bottom') || '20', 10)
    var safeRow = el('<div class="set-row set-col"><div class="set-row-head"><div><div>底部留白</div><div class="muted">避开车机系统底栏遮挡</div></div><button id="safe-toggle" class="btn">' + (safeOn ? '已开' : '已关') + '</button></div><div id="safe-adj" class="set-row-sub" style="display:' + (safeOn ? 'flex' : 'none') + '"><div class="muted">当前高度</div><div class="set-actions"><button id="safe-minus" class="btn">-10</button><span id="safe-val" style="display:inline-block;min-width:60px;text-align:center">' + safeCur + ' px</span><button id="safe-plus" class="btn">+10</button></div></div></div>')
    c.appendChild(safeRow)
    function renderSafe() { var on = localStorage.getItem('ncm_safe_bottom_on') !== '0'; document.getElementById('safe-toggle').textContent = on ? '已开' : '已关'; document.getElementById('safe-adj').style.display = on ? 'flex' : 'none'; document.getElementById('safe-val').textContent = (parseInt(localStorage.getItem('ncm_safe_bottom') || '20', 10)) + ' px' }
    document.getElementById('safe-toggle').onclick = function () { localStorage.setItem('ncm_safe_bottom_on', localStorage.getItem('ncm_safe_bottom_on') === '0' ? '1' : '0'); applySafeBottom(); renderSafe() }
    document.getElementById('safe-minus').onclick = function () { localStorage.setItem('ncm_safe_bottom', String(Math.max(0, parseInt(localStorage.getItem('ncm_safe_bottom') || '20', 10) - 10))); applySafeBottom(); renderSafe() }
    document.getElementById('safe-plus').onclick = function () { localStorage.setItem('ncm_safe_bottom', String(parseInt(localStorage.getItem('ncm_safe_bottom') || '20', 10) + 10)); applySafeBottom(); renderSafe() }
    var zoomCur = parseFloat(localStorage.getItem('ncm_zoom') || '1')
    var zoomRow = el('<div class="set-row"><div>界面缩放</div><div class="set-actions"><button id="zoom-minus" class="btn">-10%</button><span id="zoom-val" style="display:inline-block;min-width:64px;text-align:center">' + Math.round(zoomCur * 100) + '%</span><button id="zoom-plus" class="btn">+10%</button></div></div>')
    c.appendChild(zoomRow)
    function renderZoom() { document.getElementById('zoom-val').textContent = Math.round(parseFloat(localStorage.getItem('ncm_zoom') || '1') * 100) + '%' }
    document.getElementById('zoom-minus').onclick = function () { localStorage.setItem('ncm_zoom', (parseFloat(localStorage.getItem('ncm_zoom') || '1') - 0.1).toFixed(2)); applyZoom(); renderZoom() }
    document.getElementById('zoom-plus').onclick = function () { localStorage.setItem('ncm_zoom', (parseFloat(localStorage.getItem('ncm_zoom') || '1') + 0.1).toFixed(2)); applyZoom(); renderZoom() }

    if (window.Android && window.Android.setOverlayLyricEnabled) {
      var ovOn = overlayLyricEnabled()
      var ovLocked = false
      try { ovLocked = !!window.Android.isOverlayLyricLocked() } catch (e) {}
      var ovRow = el('<div class="set-row set-col">' +
        '<div class="set-row-head">' +
        '<div><div>桌面悬浮歌词</div><div class="muted">切到导航地图时仍可查看实时歌词，支持拖动位置</div></div>' +
        '<button id="ov-toggle" class="btn">' + (ovOn ? '已开' : '已关') + '</button></div>' +
        '<div id="ov-lock-row" class="set-row-sub" style="display:' + (ovOn ? 'flex' : 'none') + '">' +
        '<div class="muted">锁定后触摸将穿透到底层地图，防止误触</div>' +
        '<button id="ov-lock-btn" class="btn">' + (ovLocked ? '已锁定 (点此解锁)' : '锁定位置') + '</button></div></div>')
      c.appendChild(ovRow)
      document.getElementById('ov-toggle').onclick = function () {
        toggleOverlayLyric()
        var nowOn = overlayLyricEnabled()
        this.textContent = nowOn ? '已开' : '已关'
        document.getElementById('ov-lock-row').style.display = nowOn ? 'flex' : 'none'
      }
      document.getElementById('ov-lock-btn').onclick = function () {
        var curLock = false
        try { curLock = !!window.Android.isOverlayLyricLocked() } catch (e) {}
        var nextLock = !curLock
        try { window.Android.setOverlayLyricLocked(nextLock) } catch (e) {}
        this.textContent = nextLock ? '已锁定 (点此解锁)' : '锁定位置'
        notice(nextLock ? '悬浮歌词已锁定' : '悬浮歌词已解锁，可拖动位置')
      }
    }

    if (window.Android && window.Android.getAudioCacheStats) {
      var cacheOn = true
      try { cacheOn = !!window.Android.isAudioCacheEnabled() } catch (e) {}
      var cacheStats = { bytes: 0, count: 0 }
      try { cacheStats = JSON.parse(window.Android.getAudioCacheStats()) } catch (e) {}
      var cacheRow = el('<div class="set-row set-col">' +
        '<div class="set-row-head">' +
        '<div><div>离线音频缓存 (边听边存)</div><div id="cache-stat" class="muted">已缓存 ' + cacheStats.count + ' 首 · ' + fmtBytes(cacheStats.bytes) + ' / 上限 500 MB</div></div>' +
        '<div class="set-actions"><button id="cache-toggle" class="btn">' + (cacheOn ? '已开' : '已关') + '</button>' +
        '<button id="cache-clear" class="btn">清空</button></div></div></div>')
      c.appendChild(cacheRow)
      document.getElementById('cache-toggle').onclick = function () {
        var curOn = true
        try { curOn = !!window.Android.isAudioCacheEnabled() } catch (e) {}
        var nextOn = !curOn
        try { window.Android.setAudioCacheEnabled(nextOn) } catch (e) {}
        this.textContent = nextOn ? '已开' : '已关'
        notice(nextOn ? '已开启边听边存' : '已关闭离线缓存')
      }
      document.getElementById('cache-clear').onclick = function () {
        try { window.Android.clearAudioCache() } catch (e) {}
        document.getElementById('cache-stat').textContent = '已缓存 0 首 · 0 MB / 上限 500 MB'
        notice('音频缓存已清空')
      }
    }
    if (screenshotFeedbackAvailable()) {
      var debugOn = debugEnabled()
      var debugRow = el('<div class="set-row"><div><div>Debug 模式</div><div class="muted">在每个页面显示截图上传按钮</div></div><button id="debug-toggle" class="btn">' + (debugOn ? '已开' : '已关') + '</button></div>')
      c.appendChild(debugRow)
      document.getElementById('debug-toggle').onclick = function () {
        localStorage.setItem('ncm_debug_on', debugEnabled() ? '0' : '1')
        this.textContent = debugEnabled() ? '已开' : '已关'
        applyDebugMode()
      }
    }
    var acct = el('<div class="set-row"><div class="acct"><img src=""></div>' +
      '<div><div id="set-name"></div><div id="set-uid" class="muted"></div></div>' +
      '<button class="btn" id="logout">退出登录</button></div>')
    c.appendChild(acct)
    document.getElementById('set-name').textContent = API.name() || '已登录'
    document.getElementById('set-uid').textContent = 'UID: ' + API.uid()
    API.loginStatus().then(function (r) {
      var p = r.data && r.data.profile
      if (p) { API.saveProfile(p.userId, p.nickname, p.avatarUrl); document.getElementById('set-name').textContent = p.nickname }
      var img = acct.querySelector('img'); img.src = p && p.avatarUrl ? API.httpsPic(p.avatarUrl) : ''
    })
    document.getElementById('logout').onclick = function () {
      ++playRequestSerial
      activeTrackId = ''
      pendingResume = false
      audio.pause()
      audio.removeAttribute('src')
      state.queue = []; state.index = -1; state.queuePlaylist = null
      localStorage.removeItem('ncm_playback')
      API.clearAuth(); resetLikes(); updateLoginBtn(); go('login')
      document.getElementById('player-bar').hidden = true
    }
    c.appendChild(el('<div class="muted" style="margin-top:12px">单 APK 直连模式。音质和完整播放权限以当前账号及网易云返回结果为准。</div>'))
  }

  // ---------- bridge for native APK shell ----------
  window.__bridge = {
    onMediaKey: function (key) {
      if (key === 'play' || key === 'pause') toggle()
      else if (key === 'next') next()
      else if (key === 'prev') prev()
      if (state.driveMode) {
        if (key === 'next') showDriveHud('下一首 >>')
        else if (key === 'prev') showDriveHud('<< 上一首')
        else if (key === 'play' || key === 'pause') showDriveHud(audio.paused ? '已暂停' : '继续播放')
      }
    },
    getState: function () {
      var t = cur()
      return JSON.stringify({ playing: !audio.paused, title: t ? trackName(t) : '', artist: t ? trackArtist(t) : '', pic: t ? trackPic(t) : '' })
    },
  }
  window.__ncmAuthExpired = function () {
    if (!API.isLogged()) return
    ++playRequestSerial
    clearInterval(qrTimer)
    activeTrackId = ''
    audio.pause()
    audio.removeAttribute('src')
    hidePlaybackError()
    document.getElementById('player-bar').hidden = true
    state.queue = []; state.index = -1; state.queuePlaylist = null
    API.clearAuth(); resetLikes(); updateLoginBtn(); go('login')
  }
  window.__debugCaptureDone = function () {
    clearTimeout(debugCaptureTimer)
    document.getElementById('debug-shot').style.display = ''
    applyDebugMode()
  }

  // ---------- init ----------
  function init() {
    applySafeBottom()
    applyZoom()
    applyDebugMode()
    bind(); updateLoginBtn()
    window.addEventListener('pagehide', function () { savePlayback() })
    if (API.isLogged()) {
      API.loginStatus().then(function (r) {
        var p = r.data && r.data.profile
        if (p) { API.saveProfile(p.userId, p.nickname, p.avatarUrl); restorePlayback() }
        updateLoginBtn()
        go(p ? 'playlists' : 'login')
      }).catch(function () { go('login') })
    } else go('login')
  }

  return { init: init }
})()

// tiny LRC parser
var Lrc = (function () {
  function parse(text) {
    var out = [], re = /\[(\d+):(\d+(?:\.\d+)?)\]/g
    text.split(/\r?\n/).forEach(function (line) {
      var m, base = 0, tags = []
      re.lastIndex = 0
      while ((m = re.exec(line))) { tags.push(parseInt(m[1], 10) * 60 + parseFloat(m[2])) }
      var txt = line.replace(re, '').replace(/[‘’＇]/g, "'").replace(/[“”＂]/g, '"')
      tags.forEach(function (t) { out.push({ t: t, text: txt }) })
    })
    out.sort(function (a, b) { return a.t - b.t })
    return out
  }
  return { parse: parse }
})()
