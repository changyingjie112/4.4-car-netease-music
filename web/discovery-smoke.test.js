'use strict'

var fs = require('fs')
var path = require('path')

var app = fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8')
var search = app.slice(app.indexOf('function renderSearch()'), app.indexOf('// ---------- discovery ----------'))
var discover = app.slice(app.indexOf('function renderDiscover()'), app.indexOf('// ---------- playback core ----------'))

if (/topPlaylist|recommendPlaylists|toplistDetail/.test(search)) {
  throw new Error('discovery requests must not be in the search tab')
}

if (!/API\.toplistDetail\(\)/.test(discover) || !/API\.recommendSongs\(\)/.test(discover) || !/API\.recommendPlaylists\(\)/.test(discover)) {
  throw new Error('discovery tab must load charts and daily recommendations')
}

if (!/startFm/.test(discover) || !/playQueue\(songs, index\)/.test(discover)) {
  throw new Error('discovery tab must retain FM and support recommended song playback')
}

console.log('discovery tab smoke test passed')
