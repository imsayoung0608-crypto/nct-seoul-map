/* NCT 首尔同款地图 · 应用逻辑 v3（公共交通路线 + 气候卡标注 + 自定义地点） */
(function () {
  'use strict';

  var state = { query: '', queryRaw: '', queryTokens: [], units: [], members: [], category: 'all', types: [] };
  var map = null;
  var markers = {};
  var firstRender = true;
  var route = { mode: false, ids: [], layer: null, targetFolder: null, lastPlan: null, historySuppress: false };
  /* 地图图源：Naver 真实路网为默认；任一路网瓦片连续失败时自动切换，避免出现空白地图。 */
  var tileLayer = null;
  var fallbackTileLayer = null;
  var localFallbackLayer = null;
  var tileProviderIdx = 0;
  var tileSwitchCount = 0;
  var MAP_PROVIDER_KEY = 'nct_base_map_provider_v2';
  var tileErrorState = { provider: -1, count: 0, since: 0, timer: null };
  var TILE_PROVIDERS = [
    {
      id: 'naver',
      name: 'Naver 地图（智能高清）',
      url: 'https://map.pstatic.net/nrb/styles/basic/1795758867/{z}/{x}/{y}.png?mt=bg.ol.ts.lko',
      adaptive: true,
      hybridAfterZoom: 12,
      highZoomUrl: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      attr: '&copy; <a href="https://map.naver.com/" target="_blank" rel="noopener">NAVER Map</a> · 高清放大 &copy; Esri World Imagery',
      maxNativeZoom: 19,
      maxZoom: 20
    },
    {
      id: 'esri',
      name: 'Esri 路网',
      url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
      attr: 'Tiles &copy; Esri',
      maxNativeZoom: 13,
      maxZoom: 20
    },
    {
      id: 'osm',
      name: 'OpenStreetMap',
      url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
      attr: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
      maxNativeZoom: 19,
      maxZoom: 20
    },
    {
      id: 'carto',
      name: 'Carto 路网',
      url: 'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}.png',
      attr: '&copy; OpenStreetMap &copy; CARTO',
      subdomains: 'abcd',
      maxNativeZoom: 20,
      maxZoom: 20
    },
    {
      id: 'amap',
      name: '高德卫星',
      url: 'https://webst0{s}.is.autonavi.com/appmaptile?style=6&x={x}&y={y}&z={z}',
      subdomains: '1234',
      attr: '&copy; 高德地图',
      maxNativeZoom: 18,
      maxZoom: 20
    },
    {
      id: 'virtual',
      name: '离线网格（备用）',
      virtual: true,
      attr: '离线备用图 · Seoul district boundaries'
    }
  ];

  function providerIndexById(id) {
    for (var i = 0; i < TILE_PROVIDERS.length; i++) {
      if (TILE_PROVIDERS[i].id === id) return i;
    }
    return -1;
  }

  function nextRealProviderIndex(fromIdx) {
    for (var offset = 1; offset < TILE_PROVIDERS.length; offset++) {
      var idx = (fromIdx + offset) % TILE_PROVIDERS.length;
      if (!TILE_PROVIDERS[idx].virtual) return idx;
    }
    return providerIndexById('virtual');
  }

  /* ================= 自定义地点（用户添加，保存到本浏览器） ================= */
  var CUSTOM_KEY = 'nct_custom_places_v1';
  var customPlaces = loadCustomPlaces();
  function loadCustomPlaces() {
    try {
      var raw = localStorage.getItem(CUSTOM_KEY);
      var arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr : [];
    } catch (e) { return []; }
  }
  function saveCustomPlaces() {
    try { localStorage.setItem(CUSTOM_KEY, JSON.stringify(customPlaces)); } catch (e) {}
  }
  function allPlaces() {
    return PLACES.concat(customPlaces);
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function getMember(id) {
    for (var i = 0; i < MEMBERS.length; i++) {
      if (MEMBERS[i].id === id) return MEMBERS[i];
    }
    return null;
  }

  function unitColor(units) {
    if (units.length === 1) return UNITS[units[0]].color;
    return '#8d99ae';
  }

  function buildSearchText(p) {
    var parts = [p.name, p.nameKo, p.type, (p.category === 'spot' ? '拍照打卡点' : '同款店铺'), p.addressKo, p.address, p.station, p.desc, p.districtKo || '', p.districtZh || '', p.districtEn || ''];
    p.units.forEach(function (u) { if (UNITS[u]) parts.push(UNITS[u].name, UNITS[u].short); });
    p.members.forEach(function (mid) {
      var m = getMember(mid);
      if (m) {
        parts.push(m.name, m.en);
        m.aliases.forEach(function (a) { parts.push(a); });
      }
    });
    return parts.join(' ');
  }

  /* ===== 搜索索引：一次性预计算，筛选/搜索更快更准 ===== */
  var searchIndex = {};
  function normText(s) { return String(s == null ? '' : s).toLowerCase().replace(/\s+/g, ''); }
  function indexPlace(pl) { searchIndex[pl.id] = normText(buildSearchText(pl)); }
  function indexAll() { searchIndex = {}; allPlaces().forEach(indexPlace); }
  function placeSearchText(pl) {
    var t = searchIndex[pl.id];
    if (t == null) { indexPlace(pl); t = searchIndex[pl.id]; }
    return t;
  }
  function setQuery(v) {
    state.query = String(v == null ? '' : v).trim();
    state.queryRaw = normText(state.query);
    state.queryTokens = state.query.toLowerCase().split(/\s+/).filter(Boolean);
  }

  function placeMatches(p) {
    if (state.units.length && !state.units.some(function (u) { return p.units.indexOf(u) >= 0; })) return false;
    if (state.members.length && !state.members.some(function (m) { return p.members.indexOf(m) >= 0; })) return false;
    if (state.category !== 'all' && p.category !== state.category) return false;
    if (state.types.length && state.types.indexOf(p.type) < 0) return false;
    if (state.queryTokens.length) {
      var hay = placeSearchText(p);
      if (state.queryRaw && hay.indexOf(state.queryRaw) >= 0) return true;
      for (var qi = 0; qi < state.queryTokens.length; qi++) {
        if (hay.indexOf(state.queryTokens[qi]) < 0) return false;
      }
    }
    return true;
  }

  /* 离线网格只作为最后的应急兜底，不再是默认地图。 */
  var VirtualGridLayer = L.GridLayer.extend({
    createTile: function (coords) {
      var tile = document.createElement('canvas');
      tile.width = tile.height = 256;
      var ctx = tile.getContext('2d');
      ctx.fillStyle = '#080c09'; ctx.fillRect(0, 0, 256, 256);
      ctx.strokeStyle = 'rgba(132,232,44,.09)'; ctx.lineWidth = 1;
      for (var i = 0; i <= 256; i += 32) {
        ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i, 256); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(0, i); ctx.lineTo(256, i); ctx.stroke();
      }
      ctx.fillStyle = 'rgba(132,232,44,.12)'; ctx.font = '11px sans-serif';
      ctx.fillText('OFFLINE FALLBACK', 12, 24);
      return tile;
    }
  });

  /* Naver 在城市级显示；放大后改用可稳定加载的高清路网，避免缩放时出现空白。 */
  var NaverAdaptiveLayer = L.TileLayer.extend({
    getTileUrl: function (coords) {
      if (coords.z > this.options.hybridAfterZoom) {
        return L.Util.template(this.options.highZoomUrl, {
          z: coords.z,
          x: coords.x,
          y: coords.y,
          s: 'a',
          r: ''
        });
      }
      return L.TileLayer.prototype.getTileUrl.call(this, coords);
    }
  });

  function makeTileLayer(provider) {
    var opts = {
      maxZoom: provider.maxZoom || 20,
      maxNativeZoom: provider.maxNativeZoom || provider.maxZoom || 19,
      attribution: provider.attr,
      updateWhenIdle: false,
      keepBuffer: 3,
      zIndex: 2
    };
    if (provider.subdomains) opts.subdomains = provider.subdomains;
    if (provider.hybridAfterZoom != null) opts.hybridAfterZoom = provider.hybridAfterZoom;
    if (provider.highZoomUrl) opts.highZoomUrl = provider.highZoomUrl;
    if (provider.virtual) return new VirtualGridLayer(opts);
    if (provider.adaptive) return new NaverAdaptiveLayer(provider.url, opts);
    return L.tileLayer(provider.url, opts);
  }

  function resetTileErrors() {
    if (tileErrorState.timer) clearTimeout(tileErrorState.timer);
    tileErrorState = { provider: -1, count: 0, since: 0, timer: null };
  }

  function switchTileProviderTo(idx, force) {
    if (idx < 0 || idx >= TILE_PROVIDERS.length || (idx === tileProviderIdx && !force)) return;
    tileProviderIdx = idx;
    resetTileErrors();
    var next = TILE_PROVIDERS[idx];
    if (tileLayer && map && map.hasLayer(tileLayer)) map.removeLayer(tileLayer);
    tileLayer = makeTileLayer(next);
    tileLayer.on('tileerror', onTileError);
    tileLayer.on('tileload', function () {
      if (tileErrorState.provider === tileProviderIdx) tileErrorState.count = 0;
    });
    if (map) tileLayer.addTo(map);
    var sel = document.getElementById('base-map-select');
    if (sel) sel.value = String(idx);
    try { localStorage.setItem(MAP_PROVIDER_KEY, next.id); } catch (e) {}
    if (window.console) console.log('[map] 当前底图: ' + next.name);
  }

  function onTileError() {
    var current = TILE_PROVIDERS[tileProviderIdx];
    if (!current || current.virtual) return;
    var now = Date.now();
    if (tileErrorState.provider !== tileProviderIdx || now - tileErrorState.since > 9000) {
      tileErrorState.provider = tileProviderIdx;
      tileErrorState.count = 0;
      tileErrorState.since = now;
    }
    tileErrorState.count++;
    /* 个别瓦片失败很常见；只有连续多个瓦片失败才切换，避免误判。 */
    if (tileErrorState.count >= 4 && !tileErrorState.timer) {
      var failedIdx = tileProviderIdx;
      tileErrorState.timer = setTimeout(function () {
        if (tileProviderIdx !== failedIdx || tileErrorState.count < 4) return;
        var fallbackIdx = nextRealProviderIndex(failedIdx);
        if (fallbackIdx >= 0 && fallbackIdx !== failedIdx) {
          var failedName = TILE_PROVIDERS[failedIdx].name;
          switchTileProviderTo(fallbackIdx, true);
          if (window.console) console.warn('[map] ' + failedName + ' 加载失败，已自动切换至 ' + TILE_PROVIDERS[fallbackIdx].name);
        }
      }, 650);
    }
  }

  function addBaseMapControl() {
    var Ctl = L.Control.extend({
      options: { position: 'bottomleft' },
      onAdd: function () {
        var box = L.DomUtil.create('div', 'base-map-control');
        box.innerHTML = '<label title="默认使用 Naver 真实路网；行政区仅作为透明边界叠加">底图 <select id="base-map-select">' +
          TILE_PROVIDERS.map(function (p, i) { return '<option value="' + i + '">' + esc(p.name) + '</option>'; }).join('') +
          '<option value="apple">Apple Maps（新窗口）</option></select></label>';
        var sel = box.querySelector('select');
        sel.value = String(tileProviderIdx);
        L.DomEvent.disableClickPropagation(box);
        L.DomEvent.disableScrollPropagation(box);
        sel.addEventListener('change', function () {
          if (sel.value === 'apple') {
            window.open('https://maps.apple.com/?q=' + encodeURIComponent('Seoul'), '_blank', 'noopener');
            sel.value = String(tileProviderIdx);
            return;
          }
          tileSwitchCount = 0;
          switchTileProviderTo(Number(sel.value), true);
        });
        return box;
      }
    });
    new Ctl().addTo(map);
  }

  function initMap() {
    map = L.map('map', { zoomControl: true, preferCanvas: false }).setView([37.5665, 126.978], 12);
    var savedId = '';
    try { savedId = localStorage.getItem(MAP_PROVIDER_KEY) || ''; } catch (e) {}
    var savedIdx = providerIndexById(savedId);
    tileProviderIdx = savedIdx >= 0 ? savedIdx : providerIndexById('naver');
    if (tileProviderIdx < 0) tileProviderIdx = 0;
    /* 本地首尔路网图作为最终兜底：外网瓦片全部失败时，缩放仍能看到地图。 */
    if (!map.getPane('seoulLocalFallback')) {
      var localPane = map.createPane('seoulLocalFallback');
      localPane.style.zIndex = 180;
      localPane.style.pointerEvents = 'none';
    }
    localFallbackLayer = L.imageOverlay('assets/seoul-road-fallback.jpg', [[37.39, 126.70], [37.73, 127.23]], {
      pane: 'seoulLocalFallback',
      opacity: 1,
      interactive: false,
      alt: '首尔本地备用路网'
    }).addTo(map);

    /* 始终铺一层稳定的高清路网作为兜底。Naver 加载成功时盖在上方，失败时下面仍有完整地图。 */
    var fallbackProvider = TILE_PROVIDERS[providerIndexById('esri')];
    fallbackTileLayer = L.tileLayer(fallbackProvider.url, {
      maxZoom: fallbackProvider.maxZoom,
      maxNativeZoom: fallbackProvider.maxNativeZoom,
      updateWhenIdle: false,
      keepBuffer: 3,
      zIndex: 1
    }).addTo(map);
    tileLayer = makeTileLayer(TILE_PROVIDERS[tileProviderIdx]);
    tileLayer.on('tileerror', onTileError);
    tileLayer.on('tileload', function () {
      if (tileErrorState.provider === tileProviderIdx) tileErrorState.count = 0;
    });
    tileLayer.addTo(map);
    addBaseMapControl();
    window.__layer = L.layerGroup().addTo(map);
    route.layer = L.layerGroup().addTo(map);
    setTimeout(function () { map.invalidateSize(); }, 300);
    window.addEventListener('offline', function () {
      var fallbackIdx = providerIndexById('virtual');
      if (fallbackIdx >= 0) switchTileProviderTo(fallbackIdx, true);
    });
    window.addEventListener('online', function () {
      if (TILE_PROVIDERS[tileProviderIdx] && TILE_PROVIDERS[tileProviderIdx].virtual) {
        switchTileProviderTo(providerIndexById('naver'), true);
      }
    });
    window.addEventListener('resize', function () { map.invalidateSize(); });
    window.addEventListener('orientationchange', function () { setTimeout(function () { map.invalidateSize(); }, 250); });
  }

  function markerIcon(p) {
    var color = unitColor(p.units);
    var spot = p.category === 'spot';
    var selected = route.ids.indexOf(p.id) >= 0;
    var html;
    if (p.custom) html = '<div class="pin pin-custom" style="--c:#e8590c"></div>';
    else html = '<div class="pin' + (spot ? ' pin-spot' : ' pin-store') + '" style="--c:' + color + '"></div>';
    if (route.mode) {
      html = '<div class="pin-shell picking' + (selected ? ' selected' : '') + '">' + html
        + '<span class="pin-pick' + (selected ? ' on' : '') + '">' + (selected ? '✓' : '＋') + '</span></div>';
    } else {
      html = '<div class="pin-shell">' + html + '</div>';
    }
    var size = route.mode ? [40, 44] : [30, 34];
    return L.divIcon({ className: 'pin-wrap', html: html, iconSize: size, iconAnchor: [size[0] / 2, size[1] - 4], popupAnchor: [0, -size[1] + 6] });
  }

  function memberBadgeHtml(mid) {
    var m = getMember(mid);
    if (!m) return '';
    var tag = m.departed ? ' <em class="departed-tag">已退团</em>' : '';
    return '<span class="badge badge-member' + (m.departed ? ' departed' : '') + '">' + esc(m.name) + tag + '</span>';
  }

  function safeImageSrc(value) {
    var src = String(value || '');
    return /^(https?:\/\/|data:image\/|\.?\/?assets\/)/i.test(src) ? src : '';
  }
  function safeExternalUrl(value) {
    var url = String(value || '');
    return /^https?:\/\//i.test(url) ? url : '';
  }
  function placeImageItems(p) {
    var items = [], seen = {};
    function add(item) {
      if (!item) return;
      var src = safeImageSrc(typeof item === 'string' ? item : item.src);
      if (!src || seen[src]) return;
      seen[src] = true;
      items.push(typeof item === 'string' ? { src: src, title: '地点图片', provider: '用户上传' } : Object.assign({ src: src }, item));
    }
    if (p.image) add({ src: p.image, title: '用户上传的地点图片', provider: '本机上传', uploaded: true });
    if (Array.isArray(p.images)) p.images.forEach(add);
    return items.slice(0, 8);
  }
  function popupHtml(p) {
    var h = [];
    h.push('<div class="pop">');
    var popImages = placeImageItems(p);
    if (popImages.length) h.push('<img class="pop-img" src="' + esc(popImages[0].src) + '" data-fallback="' + esc(safeImageSrc(popImages[0].original)) + '" alt="' + esc(p.name) + '" loading="lazy">');
    h.push('<div class="pop-title">' + esc(p.name) + (p.nameKo ? ' <span class="pop-ko">' + esc(p.nameKo) + '</span>' : '') + '</div>');
    h.push('<div class="pop-badges">');
    p.units.forEach(function (u) { if (UNITS[u]) h.push('<span class="badge badge-unit" style="background:' + UNITS[u].color + '">' + esc(UNITS[u].name) + '</span>'); });
    p.members.forEach(function (m) { h.push(memberBadgeHtml(m)); });
    h.push('<span class="badge badge-type">' + esc(p.type) + '</span>');
    if (p.custom) h.push('<span class="badge badge-type badge-custom">自定义</span>');
    h.push('</div>');
    if (p.desc) h.push('<p class="pop-desc">' + esc(p.desc) + '</p>');
    h.push('<table class="pop-info">');
    if (p.addressKo) h.push('<tr><td>韩文地址</td><td>' + esc(p.addressKo) + '</td></tr>');
    if (p.address) h.push('<tr><td>中文/说明</td><td>' + esc(p.address) + '</td></tr>');
    if (p.station) h.push('<tr><td>交通</td><td>' + esc(p.station) + '</td></tr>');
    if (p.hours) h.push('<tr><td>营业时间</td><td>' + esc(p.hours) + '</td></tr>');
    h.push('</table>');
    h.push('<div class="pop-foot">坐标约略，导航请以地图 App 为准');
    if (p.source) h.push(' · <a href="' + esc(p.source) + '" target="_blank" rel="noopener">资料来源</a>');
    h.push('</div>');
    h.push('</div>');
    return h.join('');
  }

  function cardHtml(p) {
    var div = document.createElement('div');
    div.className = 'card' + (route.ids.indexOf(p.id) >= 0 ? ' selected' : '') + (p.custom ? ' card-custom' : '');
    var head = document.createElement('div');
    head.className = 'card-top';
    var name = document.createElement('span');
    name.className = 'card-name';
    name.textContent = p.name;
    head.appendChild(name);
    var tag = document.createElement('span');
    tag.className = 'card-tag ' + (p.custom ? 'tag-custom' : (p.category === 'spot' ? 'tag-spot' : 'tag-store'));
    tag.textContent = p.custom ? '自定义' : (p.category === 'spot' ? '打卡' : '同款');
    head.appendChild(tag);
    var pickBtn = document.createElement('button');
    pickBtn.type = 'button';
    var isPicked = route.ids.indexOf(p.id) >= 0;
    pickBtn.className = 'card-route-pick' + (isPicked ? ' on' : '');
    pickBtn.textContent = isPicked ? '✓ 已选' : '＋ 加入路线';
    pickBtn.title = isPicked ? '点击从路线中移除' : '点击加入当前路线选择';
    pickBtn.addEventListener('click', function (e) { e.stopPropagation(); toggleRoutePlace(p.id); });
    head.appendChild(pickBtn);
    div.appendChild(head);

    var badges = document.createElement('div');
    badges.className = 'card-badges';
    p.units.forEach(function (u) {
      if (!UNITS[u]) return;
      var b = document.createElement('span');
      b.className = 'badge badge-unit';
      b.style.background = UNITS[u].color;
      b.textContent = UNITS[u].name;
      badges.appendChild(b);
    });
    p.members.forEach(function (m) {
      var mm = getMember(m);
      if (mm) {
        var b = document.createElement('span');
        b.className = 'badge badge-member' + (mm.departed ? ' departed' : '');
        b.textContent = mm.name + (mm.departed ? ' 已退团' : '');
        badges.appendChild(b);
      }
    });
    var tb = document.createElement('span');
    tb.className = 'badge badge-type' + (p.custom ? ' badge-custom' : '');
    tb.textContent = p.type;
    badges.appendChild(tb);
    div.appendChild(badges);

    var meta = document.createElement('div');
    meta.className = 'card-meta';
    meta.textContent = [p.station, p.nameKo].filter(Boolean).join(' · ');
    div.appendChild(meta);

    if (p.desc) {
      var ds = document.createElement('p');
      ds.className = 'card-desc';
      ds.textContent = p.desc;
      div.appendChild(ds);
    }

    div.addEventListener('click', function () { openSpot(p); });
    return div;
  }

  function render() {
    window.__layer.clearLayers();
    markers = {};
    var list = document.getElementById('place-list');
    list.innerHTML = '';
    var all = allPlaces();
    var hits = [];
    for (var i = 0; i < all.length; i++) {
      if (placeMatches(all[i])) hits.push(all[i]);
    }
    for (var j = 0; j < hits.length; j++) {
      var p = hits[j];
      var mk = L.marker([p.lat, p.lng], { icon: markerIcon(p) });
      (function (pl, m) { m.on('click', function () { openSpot(pl); }); })(p, mk);
      window.__layer.addLayer(mk);
      markers[p.id] = mk;
      list.appendChild(cardHtml(p));
    }
    document.getElementById('result-count').textContent = hits.length + ' / ' + all.length + ' 个地点';
    syncRouteSelectionUI();
    if (firstRender) {
      map.setView([37.5665, 126.978], 12);
      firstRender = false;
    } else if (hits.length > 0) {
      var bounds = [];
      for (var k = 0; k < hits.length; k++) bounds.push([hits[k].lat, hits[k].lng]);
      map.fitBounds(bounds, { padding: [40, 40], maxZoom: 15 });
    }
  }

  function collectChecked(role) {
    var out = [];
    document.querySelectorAll('input[data-role="' + role + '"]:checked').forEach(function (el) {
      if (out.indexOf(el.value) < 0) out.push(el.value);
    });
    return out;
  }

  function buildFilters() {
    var unitBox = document.getElementById('unit-filter');
    Object.keys(UNITS).forEach(function (id) {
      var u = UNITS[id];
      var label = document.createElement('label');
      label.className = 'chip';
      label.innerHTML = '<input type="checkbox" value="' + id + '" data-role="unit"><span class="chip-dot" style="background:' + u.color + '"></span>' + esc(u.name);
      unitBox.appendChild(label);
    });

    var memberBox = document.getElementById('member-filter');
    var memberHasData = {};
    allPlaces().forEach(function (p) { p.members.forEach(function (m) { memberHasData[m] = true; }); });
    var groups = {};
    Object.keys(UNITS).forEach(function (u) { groups[u] = []; });
    MEMBERS.forEach(function (m) {
      var units = m.units || [m.unit];
      units.forEach(function (u) {
        if (groups[u] && !groups[u].some(function (x) { return x.id === m.id; })) groups[u].push(m);
      });
    });
    Object.keys(groups).forEach(function (uid) {
      // 按年龄排序（年长在前）
      groups[uid].sort(function (a, b) {
        var ba = a.birth || '9999-12-31', bb = b.birth || '9999-12-31';
        return ba < bb ? -1 : ba > bb ? 1 : 0;
      });
      if (groups[uid].length === 0) return; // 隐藏空分组
      var g = document.createElement('div');
      g.className = 'member-group';
      var hd = document.createElement('div');
      hd.className = 'member-group-title';
      hd.textContent = UNITS[uid].name + (uid === 'n127' ? '（注：Mark / 楷灿 同时属于 127 与 DREAM，昀昀同时属于 127 与 WayV，可分别在对应分组选择）' : '');
      g.appendChild(hd);
      groups[uid].forEach(function (m) {
        var label = document.createElement('label');
        label.className = 'chip chip-member' + (memberHasData[m.id] ? '' : ' no-data') + (m.departed ? ' departed' : '');
        label.title = (memberHasData[m.id] ? '' : '暂无收录地点 ') + (m.departed ? '已退团' : '');
        label.innerHTML = '<input type="checkbox" value="' + m.id + '" data-role="member">' + esc(m.name) + (m.departed ? '<em class="departed-tag">已退团</em>' : '');
        g.appendChild(label);
      });
      memberBox.appendChild(g);
    });

    var typeBox = document.getElementById('type-filter');
    Object.keys(TYPE_COLORS).forEach(function (t) {
      var label = document.createElement('label');
      label.className = 'chip';
      label.innerHTML = '<input type="checkbox" value="' + t + '" data-role="type"><span class="chip-dot" style="background:' + TYPE_COLORS[t] + '"></span>' + esc(t);
      typeBox.appendChild(label);
    });

    var catBox = document.getElementById('category-filter');
    CATEGORIES.forEach(function (c) {
      var label = document.createElement('label');
      label.className = 'chip chip-cat' + (c.id === 'all' ? ' active' : '');
      label.innerHTML = '<input type="radio" name="cat" value="' + c.id + '"' + (c.id === 'all' ? ' checked' : '') + '>' + esc(c.name);
      catBox.appendChild(label);
    });
  }

  /* Safari 兼容：:has() 不可用时用 .checked 类做高亮（现代浏览器两者皆可） */
  function syncChipClasses() {
    var chips = document.querySelectorAll('.chip');
    for (var i = 0; i < chips.length; i++) {
      var inp = chips[i].querySelector('input');
      if (inp) chips[i].classList.toggle('checked', inp.checked);
    }
  }

  function onFilterChange(e) {
    var el = e.target;
    if (el.getAttribute('data-role') === 'unit') state.units = collectChecked('unit');
    else if (el.getAttribute('data-role') === 'member') {
      document.querySelectorAll('input[data-role="member"][value="' + el.value + '"]').forEach(function (c) {
        if (c !== el) c.checked = el.checked;
      });
      state.members = collectChecked('member');
    }
    else if (el.getAttribute('data-role') === 'type') state.types = collectChecked('type');
    else if (el.name === 'cat') {
      state.category = el.value;
      document.querySelectorAll('.chip-cat').forEach(function (c) { c.classList.remove('active'); });
      if (el.closest) el.closest('.chip-cat').classList.add('active');
    }
    syncChipClasses();
    render();
  }

  function initSearch() {
    var input = document.getElementById('search');
    var clearBtn = document.getElementById('search-clear');
    var timer = null;
    input.addEventListener('input', function () {
      clearTimeout(timer);
      var v = input.value;
      timer = setTimeout(function () { setQuery(v); render(); }, 150);
    });
    clearBtn.addEventListener('click', function () { input.value = ''; state.query = ''; render(); input.focus(); });
  }

  function clearAll() {
    state.query = ''; state.queryRaw = ''; state.queryTokens = []; state.units = []; state.members = []; state.types = []; state.category = 'all';
    document.getElementById('search').value = '';
    document.querySelectorAll('input[data-role="unit"], input[data-role="member"], input[data-role="type"]').forEach(function (c) { c.checked = false; });
    document.querySelectorAll('.chip-cat').forEach(function (c) {
      c.classList.remove('active');
      var inp = c.querySelector('input');
      if (inp && inp.value === 'all') { inp.checked = true; c.classList.add('active'); }
    });
    syncChipClasses();
    render();
  }

  function initSidebarToggle() {
    var btn = document.getElementById('filter-toggle');
    var sidebar = document.getElementById('sidebar');
    if (btn && sidebar) btn.addEventListener('click', function () { sidebar.classList.toggle('open'); });
  }

  /* ================= 路线规划（公共交通 + 气候卡标注） ================= */
  /* ===== 规划历史（保存在本浏览器） ===== */
  var ROUTE_HISTORY_KEY = 'nct_route_history_v1';
  var routeHistory = loadRouteHistory();
  var historyClearArmed = false;
  function loadRouteHistory() {
    try { var raw = localStorage.getItem(ROUTE_HISTORY_KEY); var arr = raw ? JSON.parse(raw) : []; return Array.isArray(arr) ? arr.slice(0, 30) : []; }
    catch (e) { return []; }
  }
  function persistRouteHistory() { try { localStorage.setItem(ROUTE_HISTORY_KEY, JSON.stringify(routeHistory.slice(0, 30))); } catch (e) {} }
  function routeHistoryId() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
  function routeHistoryTime(ts) {
    try { return new Date(ts).toLocaleString('zh-CN', { month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit' }); }
    catch (e) { return ''; }
  }
  function addRouteHistory(entry) {
    if (!entry || !entry.placeIds || entry.placeIds.length < 2) return;
    routeHistory.unshift({ id:routeHistoryId(), ts:Date.now(), origin:entry.origin || '', placeIds:entry.placeIds.slice(), total:entry.total || null, hasOrigin:!!entry.hasOrigin });
    routeHistory = routeHistory.slice(0, 30);
    persistRouteHistory();
    renderRouteHistory();
  }
  function renderRouteHistory() {
    var list = document.getElementById('route-history-list');
    if (!list) return;
    if (!routeHistory.length) { list.innerHTML = '<div class="route-history-empty">还没有历史规划。完成一次最优路线规划后会自动记录。</div>'; return; }
    var h = '';
    routeHistory.forEach(function (it) {
      var names = it.placeIds.map(function (id) { var p = findPlace(id); return p ? p.name : id; });
      var title = it.hasOrigin ? '从 ' + (it.origin || '出发地') : '从第一站出发';
      h += '<div class="route-history-item" data-hid="' + esc(it.id) + '"><div class="rhi-top"><b>' + esc(title) + '</b><time>' + esc(routeHistoryTime(it.ts)) + '</time></div>'
        + '<div class="rhi-stops">' + esc(names.join(' → ')) + (it.total != null ? ' · <span class="rhi-total">约 ' + esc(fmtTime(it.total)) + '</span>' : '') + '</div>'
        + '<div class="rhi-actions"><button class="rhi-btn primary" type="button" data-history-act="load" data-hid="' + esc(it.id) + '">载入并重算</button>'
        + '<button class="rhi-btn danger" type="button" data-history-act="del" data-hid="' + esc(it.id) + '">删除</button></div></div>';
    });
    list.innerHTML = h;
  }
  function deleteRouteHistory(id) {
    routeHistory = routeHistory.filter(function (it) { return it.id !== id; });
    persistRouteHistory(); renderRouteHistory();
  }
  function clearRouteHistory() {
    routeHistory = []; persistRouteHistory(); historyClearArmed = false;
    var b = document.getElementById('route-history-clear'); if (b) b.textContent = '清空记录';
    renderRouteHistory(); setRouteMsg('已清空历史规划记录。');
  }
  function loadHistoryEntry(id) {
    var it = null; routeHistory.forEach(function (x) { if (x.id === id) it = x; });
    if (!it) return;
    route.ids = it.placeIds.slice();
    var oi = document.getElementById('route-origin'); if (oi) oi.value = it.origin || '';
    route.lastOrder = null; route.lastPlan = null; route.historySuppress = true;
    route.layer.clearLayers(); var box = document.getElementById('route-result'); if (box) box.innerHTML = '';
    openRouteDrawer(); setRouteMode(false); setRouteMsg('已载入历史记录，正在重新计算最优路线…');
    setTimeout(function () { planRoute(); }, 40);
  }

  function toggleRoutePlace(id) {
    var i = route.ids.indexOf(id);
    if (i >= 0) route.ids.splice(i, 1);
    else route.ids.push(id);
    route.lastOrder = null; route.lastPlan = null;
    if (route.layer) route.layer.clearLayers();
    var result = document.getElementById('route-result'); if (result) result.innerHTML = '';
    setRouteMsg(route.ids.length ? '选择已更新，请重新规划最优路线。' : '');
    render();
  }

  function setRouteMsg(msg) {
    var el = document.getElementById('route-msg');
    if (el) el.innerHTML = msg;
  }

  function selectedPlaces() { return route.ids.map(function (id) { return findPlace(id); }).filter(Boolean); }

  function syncRouteSelectionUI() {
    var countEl = document.getElementById('route-count');
    var n = route.ids.length;
    if (countEl) countEl.textContent = '已选 ' + n + ' 个地点';
    var toggle = document.getElementById('route-toggle');
    if (toggle) { toggle.classList.toggle('on', route.mode); toggle.textContent = route.mode ? '⏹ 结束地图选点' : '📍 开始地图选点'; }
    var appEl = document.getElementById('app'); if (appEl) appEl.classList.toggle('route-on', route.mode);
    var routeOpen = document.getElementById('route-open'); if (routeOpen) routeOpen.classList.toggle('on', route.mode);
    var banner = document.getElementById('route-select-banner'); if (banner) banner.hidden = !route.mode;
    var title = document.getElementById('route-select-title');
    if (title) title.textContent = route.targetFolder ? '正在为「' + route.targetFolder.name + '」选择地点' : '正在选择路线地点';
    var bc = document.getElementById('route-select-count'); if (bc) bc.textContent = '已选 ' + n + ' 个地点';
    var list = document.getElementById('route-selected-list');
    if (list) {
      var h = '';
      selectedPlaces().forEach(function (p) { h += '<span class="rd-selected-chip"><span>' + esc(p.name) + '</span><button type="button" data-remove-route-id="' + esc(p.id) + '" title="移除">✕</button></span>'; });
      list.innerHTML = h;
      var ctx = document.getElementById('route-context-card'); if (ctx) { if (route.targetFolder) { ctx.hidden = false; ctx.innerHTML = '📁 当前正在为路线集 <b>' + esc(route.targetFolder.name) + '</b> 选择地点。规划完成后可直接保存到该路线集。'; } else { ctx.hidden = true; ctx.innerHTML = ''; } }
    }
    var rp = document.getElementById('route-panel'); if (rp) rp.classList.add('open');
  }

  function openRouteDrawer() {
    var drawer = document.getElementById('route-drawer'), scrim = document.getElementById('route-scrim');
    if (drawer) { drawer.classList.add('open'); drawer.setAttribute('aria-hidden', 'false'); }
    if (scrim) scrim.hidden = false;
    document.body.classList.add('route-drawer-open');
    renderRouteHistory(); refreshRouteSaveBox();
  }
  function closeRouteDrawer() {
    var drawer = document.getElementById('route-drawer'), scrim = document.getElementById('route-scrim');
    if (drawer) { drawer.classList.remove('open'); drawer.setAttribute('aria-hidden', 'true'); }
    if (scrim) scrim.hidden = true;
    document.body.classList.remove('route-drawer-open');
  }
  function setRouteMode(on) { route.mode = !!on; syncRouteSelectionUI(); if (route.mode) closeRouteDrawer(); render(); }
  function beginRouteSetSelection(target) {
    route.targetFolder = target && target.id ? { id:String(target.id), name:String(target.name || '路线集') } : null;
    route.ids = []; route.lastOrder = null; route.lastPlan = null;
    var oi = document.getElementById('route-origin'); if (oi) oi.value = '';
    if (route.layer) route.layer.clearLayers();
    var result = document.getElementById('route-result'); if (result) result.innerHTML = '';
    var auto = document.getElementById('route-auto-plan'); if (auto && target && target.autoPlan != null) auto.checked = !!target.autoPlan;
    openRouteDrawer(); setRouteMode(true);
    setRouteMsg('已进入地图选点模式。点击地图标记，再点详情中的「加入当前路线」；也可以直接点地点卡片旁的勾选按钮。');
  }
  function finishRouteSelection() {
    if (route.ids.length < 2) { setRouteMsg('⚠️ 至少选择 2 个地点后才能规划路线。'); return; }
    var auto = document.getElementById('route-auto-plan'); setRouteMode(false); openRouteDrawer();
    if (auto && auto.checked) planRoute(); else setRouteMsg('✅ 已选 ' + route.ids.length + ' 个地点，点击“规划最优路线”生成路线。');
  }
  function initRoute() {
    var ro = document.getElementById('route-open'); if (ro) ro.addEventListener('click', function () { route.targetFolder = null; syncRouteSelectionUI(); openRouteDrawer(); });
    var rc = document.getElementById('route-close'); if (rc) rc.addEventListener('click', closeRouteDrawer);
    var rs = document.getElementById('route-scrim'); if (rs) rs.addEventListener('click', closeRouteDrawer);
    var toggle = document.getElementById('route-toggle'); if (toggle) toggle.addEventListener('click', function () { setRouteMode(!route.mode); });
    var done = document.getElementById('route-select-done'); if (done) done.addEventListener('click', finishRouteSelection);
    var planB = document.getElementById('route-plan'); if (planB) planB.addEventListener('click', planRoute);
    var clearB = document.getElementById('route-clear'); if (clearB) clearB.addEventListener('click', clearRoute);
    var sl = document.getElementById('route-selected-list');
    if (sl) sl.addEventListener('click', function (e) { var b = e.target.closest ? e.target.closest('[data-remove-route-id]') : null; if (b) toggleRoutePlace(b.getAttribute('data-remove-route-id')); });
    var hc = document.getElementById('route-history-clear');
    if (hc) hc.addEventListener('click', function () { if (!routeHistory.length) return; clearRouteHistory(); });
    var hl = document.getElementById('route-history-list');
    if (hl) hl.addEventListener('click', function (e) { var b = e.target.closest ? e.target.closest('[data-history-act]') : null; if (!b) return; var id = b.getAttribute('data-hid'); if (b.getAttribute('data-history-act') === 'del') deleteRouteHistory(id); else loadHistoryEntry(id); });
    var rr = document.getElementById('route-result');
    if (rr) rr.addEventListener('click', function (e) { var b = e.target.closest ? e.target.closest('[data-route-save]') : null; if (b) savePlannedRouteToFolder(); });
    renderRouteHistory(); syncRouteSelectionUI();
  }
  function clearRoute() {
    route.ids = []; route.lastOrder = null; route.lastPlan = null;
    if (route.layer) route.layer.clearLayers();
    var result = document.getElementById('route-result'); if (result) result.innerHTML = '';
    setRouteMsg('已清空当前地点选择。'); syncRouteSelectionUI(); render();
  }

  function findPlace(id) {
    var all = allPlaces();
    for (var i = 0; i < all.length; i++) if (all[i].id === id) return all[i];
    return null;
  }

  // 从地点 station 文本解析步行分钟
  function walkMin(str) {
    var m = /步行(?:约)?\s*(\d+)\s*分钟?/.exec(str || '');
    return m ? parseInt(m[1], 10) : 6;
  }

  function transitLeg(a, b) {
    var sa = null, sb = null;
    if (typeof TRANSIT !== 'undefined') {
      sa = TRANSIT.resolveStation(a.station);
      sb = TRANSIT.resolveStation(b.station);
    }
    var walkA = walkMin(a.station), walkB = walkMin(b.station);
    if (sa && sb && typeof TRANSIT !== 'undefined') {
      var r = TRANSIT.routeBetween(sa, sb);
      if (r.ok) {
        return {
          minutes: walkA + r.minutes + walkB,
          walkA: walkA, walkB: walkB,
          transitMin: r.minutes,
          sa: sa, sb: sb,
          famSeq: r.famSeq, transfers: r.transfers, allClimate: r.allClimate,
          ok: true
        };
      }
      return { minutes: 45, ok: false, sa: sa, sb: sb, allClimate: false, note: '未能规划地铁路线' };
    }
    return { minutes: 45, ok: false, sa: sa, sb: sb, allClimate: false, note: '未收录地铁站，请用 Naver Map 查询' };
  }

  /* ===== 出发地（home）解析：支持地铁站名 / 地址 → 最近地铁站 ===== */
  function haversine(aLat, aLng, bLat, bLng) {
    var R = 6371000, toRad = Math.PI / 180;
    var dLat = (bLat - aLat) * toRad, dLng = (bLng - aLng) * toRad;
    var s = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(aLat * toRad) * Math.cos(bLat * toRad) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * R * Math.asin(Math.sqrt(s));
  }

  /* 地理编码：优先 Photon（国内/多数网络可用），失败回退 Nominatim */
  function validCoords(lat, lng) {
    var la = Number(lat), ln = Number(lng);
    return lat !== null && lat !== '' && lng !== null && lng !== '' &&
      isFinite(la) && isFinite(ln) && la >= 33 && la <= 39 && ln >= 124 && ln <= 132;
  }
  var ADDRESS_ALIASES = [
    [/首尔特别市|首尔|서울특별시|서울/g, 'Seoul'],
    [/江南区|강남구/g, 'Gangnam-gu'],
    [/城东区|성동구/g, 'Seongdong-gu'],
    [/龙山区|용산구/g, 'Yongsan-gu'],
    [/麻浦区|마포구/g, 'Mapo-gu'],
    [/松坡区|송파구/g, 'Songpa-gu'],
    [/钟路区|종로구/g, 'Jongno-gu'],
    [/中区|중구/g, 'Jung-gu'],
    [/广津区|광진구/g, 'Gwangjin-gu'],
    [/永登浦区|영등포구/g, 'Yeongdeungpo-gu'],
    [/三成洞|삼성동/g, 'Samseong-dong Gangnam-gu'],
    [/圣水洞|성수동/g, 'Seongsu-dong Seongdong-gu'],
    [/汉南洞|한남동/g, 'Hannam-dong Yongsan-gu'],
    [/梨泰院|이태원/g, 'Itaewon Yongsan-gu'],
    [/延南洞|연남동/g, 'Yeonnam-dong Mapo-gu'],
    [/弘大|홍대/g, 'Hongdae Mapo-gu'],
    [/明洞|명동/g, 'Myeongdong Jung-gu'],
    [/狎鸥亭|압구정/g, 'Apgujeong Gangnam-gu'],
    [/清潭洞|청담동/g, 'Cheongdam-dong Gangnam-gu'],
    [/新沙洞|신사동/g, 'Sinsa-dong Gangnam-gu'],
    [/论岘洞|논현동/g, 'Nonhyeon-dong Gangnam-gu'],
    [/驿三洞|역삼동/g, 'Yeoksam-dong Gangnam-gu'],
    [/蚕室|잠실/g, 'Jamsil Songpa-gu'],
    [/东大门|동대문/g, 'Dongdaemun Jongno-gu'],
    [/乙支路|을지로/g, 'Euljiro Jung-gu'],
    [/汝矣岛|여의도/g, 'Yeouido Yeongdeungpo-gu'],
    [/合井|합정/g, 'Hapjeong Mapo-gu'],
    [/望远|망원/g, 'Mangwon Mapo-gu'],
    [/安国|안국/g, 'Anguk Jongno-gu'],
    [/北村|북촌/g, 'Bukchon Jongno-gu']
  ];
  function addressVariants(q) {
    var raw = String(q || '').trim();
    if (!/[\u3400-\u9fff]/.test(raw)) return [raw];
    var translated = raw;
    ADDRESS_ALIASES.forEach(function (pair) { translated = translated.replace(pair[0], pair[1]); });
    if (translated !== raw) {
      if (!/Seoul/i.test(translated)) translated += ' Seoul';
      return [translated.replace(/\s+/g, ' ').trim()];
    }
    return [raw];
  }
  function geoCode(q, cb) {
    var variants = addressVariants(q);
    function tryVariant(index) {
      if (index >= variants.length) { cb(null); return; }
      var query = variants[index];
      var url1 = 'https://photon.komoot.io/api/?limit=1&countrycode=KR&q=' + encodeURIComponent(query);
      fetch(url1)
        .then(function (r) { return r.json(); })
        .then(function (j) {
          if (j && j.features && j.features.length) {
            var c = j.features[0].geometry.coordinates;
            if (c && validCoords(c[1], c[0])) { cb({ lat: Number(c[1]), lng: Number(c[0]) }); return; }
          }
          fetch('https://nominatim.openstreetmap.org/search?format=json&limit=1&accept-language=ko&countrycodes=kr&q=' + encodeURIComponent(query))
            .then(function (r) { return r.json(); })
            .then(function (arr) {
              if (arr && arr.length && validCoords(arr[0].lat, arr[0].lon)) cb({ lat: Number(arr[0].lat), lng: Number(arr[0].lon) });
              else tryVariant(index + 1);
            })
            .catch(function () { tryVariant(index + 1); });
        })
        .catch(function () {
          fetch('https://nominatim.openstreetmap.org/search?format=json&limit=1&accept-language=ko&countrycodes=kr&q=' + encodeURIComponent(query))
            .then(function (r) { return r.json(); })
            .then(function (arr) {
              if (arr && arr.length && validCoords(arr[0].lat, arr[0].lon)) cb({ lat: Number(arr[0].lat), lng: Number(arr[0].lon) });
              else tryVariant(index + 1);
            })
            .catch(function () { tryVariant(index + 1); });
        });
    }
    tryVariant(0);
  }

  /* 从文本中匹配地铁站：先精确匹配，再在韩/中文站名中做子串匹配 */
  function stationFromText(text) {
    if (typeof TRANSIT === 'undefined') return null;
    var s = TRANSIT.resolveStation(text);
    if (s) return s;
    var clean = String(text);
    var best = null, bestLen = 0;
    Object.keys(TRANSIT.stations).forEach(function (id) {
      var st = TRANSIT.stations[id];
      if (!st) return;
      if (st.ko && clean.indexOf(st.ko) >= 0 && st.ko.length > bestLen) { best = id; bestLen = st.ko.length; }
      if (st.zh && clean.indexOf(st.zh) >= 0 && st.zh.length > bestLen) { best = id; bestLen = st.zh.length; }
    });
    return best;
  }

  /* 解析出发地：返回 { matched, stationId, stationKo, stationZh, lat, lng, label, walkMin } 或 { error } / null */
  function resolveOrigin(text, cb) {
    var v = String(text || '').trim();
    if (!v) { cb(null); return; }
    var sid = stationFromText(v);
    if (sid) {
      var st = TRANSIT.stations[sid];
      var c = (TRANSIT.stationCoords && TRANSIT.stationCoords[sid]) || null;
      cb({
        matched: 'station', stationId: sid, stationKo: st.ko, stationZh: st.zh,
        lat: c ? c[0] : null, lng: c ? c[1] : null,
        label: st.ko + ' / ' + st.zh, walkMin: 0
      });
      return;
    }
    geoCode(v, function (g) {
      if (!g) { cb({ error: 'unresolved' }); return; }
      if (typeof TRANSIT !== 'undefined') {
        var ns = TRANSIT.nearestStation(g.lat, g.lng);
        if (ns) {
          var st2 = TRANSIT.stations[ns];
          var c2 = (TRANSIT.stationCoords && TRANSIT.stationCoords[ns]) || null;
          var walk = 6;
          if (c2) walk = Math.max(2, Math.min(25, Math.round(haversine(g.lat, g.lng, c2[0], c2[1]) / 70)));
          cb({
            matched: 'address', stationId: ns, stationKo: st2.ko, stationZh: st2.zh,
            lat: g.lat, lng: g.lng, label: v, walkMin: walk
          });
          return;
        }
      }
      cb({ error: 'unresolved' });
    });
  }

  function planRoute() {
    if (route.ids.length < 2) { setRouteMsg('⚠️ 请先勾选至少 2 个地点'); return; }
    var originInput = document.getElementById('route-origin');
    var originText = originInput ? originInput.value : '';
    var places = [];
    route.ids.forEach(function (id) { var p = findPlace(id); if (p) places.push(p); });

    function doPlan(originPlace) {
      var nodes = [];
      if (originPlace) nodes.push(originPlace);
      places.forEach(function (p) { nodes.push(p); });
      var n = nodes.length;
      var dur = [], legInfo = {};
      for (var i = 0; i < n; i++) {
        dur[i] = [];
        for (var j = 0; j < n; j++) {
          if (i === j) { dur[i][j] = 0; continue; }
          var info = transitLeg(nodes[i], nodes[j]);
          legInfo[i + '_' + j] = info;
          dur[i][j] = info.minutes;
        }
      }
      var order = tspOrder(dur, n);
      route.lastOrder = order.map(function (i) { return nodes[i].id; });
      var total = 0, legs = [];
      for (var i2 = 0; i2 < order.length - 1; i2++) {
        var d = dur[order[i2]][order[i2 + 1]];
        legs.push(d); total += d;
      }
      var orderedPlaceIds = order.map(function (i) { return nodes[i].id; }).filter(function (id) { return id !== '__origin__'; });
      route.lastPlan = { origin:originText || '', placeIds:orderedPlaceIds, orderedIds:route.lastOrder.slice(), total:total, hasOrigin:!!originPlace };
      drawRoute(nodes, order, null, !!originPlace);
      renderRouteResult(nodes, order, legs, total, legInfo, !!originPlace);
      if (!route.historySuppress) addRouteHistory({ origin:originText || '', placeIds:orderedPlaceIds, total:total, hasOrigin:!!originPlace });
      route.historySuppress = false;
      setRouteMsg('');
    }

    setRouteMsg('🔄 正在计算公共交通最优路线…');
    if (originText) {
      resolveOrigin(originText, function (o) {
        if (!o) { doPlan(null); return; }
        if (o.error) {
          setRouteMsg('⚠️ 无法识别出发地「' + esc(originText) + '」。请填写附近<b>地铁站名</b>（如：홍대입구역 / 弘大入口），或用韩文/中文地址重试。');
          return;
        }
        var op = {
          id: '__origin__', name: '出发地', nameKo: o.label, category: 'spot', type: '出发地',
          units: [], members: [], custom: true,
          station: o.stationKo + '（步行' + o.walkMin + '分钟）',
          addressKo: o.label, address: '出发地址（' + o.label + '）',
          lat: o.lat != null ? o.lat : 37.5665, lng: o.lng != null ? o.lng : 126.978
        };
        doPlan(op);
      });
    } else {
      setTimeout(function () { doPlan(null); }, 30);
    }
  }

  function tspOrder(dur, n) {
    var visited = [true], order = [0], cur = 0;
    for (var k = 1; k < n; k++) {
      var best = -1, bestD = Infinity;
      for (var j = 0; j < n; j++) {
        if (visited[j]) continue;
        var d = dur[cur] ? dur[cur][j] : Infinity;
        if (d != null && d < bestD) { bestD = d; best = j; }
      }
      if (best < 0) { for (var j2 = 0; j2 < n; j2++) if (!visited[j2]) { best = j2; break; } }
      visited[best] = true; order.push(best); cur = best;
    }
    twoOpt(order, dur);
    return order;
  }

  function twoOpt(order, dur) {
    var improved = true;
    while (improved) {
      improved = false;
      for (var i = 1; i < order.length - 1; i++) {
        for (var k = i + 1; k < order.length; k++) {
          var a = order[i - 1], b = order[i], c = order[k], d = order[k + 1] === undefined ? order[0] : order[k + 1];
          var da = dur[a] ? dur[a] : null, db = dur[b] ? dur[b] : null, dc = dur[c] ? dur[c] : null;
          var curD = (da && da[b] != null ? da[b] : Infinity) + (dc && dc[d] != null ? dc[d] : Infinity);
          var altD = (da && da[c] != null ? da[c] : Infinity) + (db && db[d] != null ? db[d] : Infinity);
          if (altD < curD) {
            var seg = order.slice(i, k + 1).reverse();
            Array.prototype.splice.apply(order, [i, k - i + 1].concat(seg));
            improved = true;
          }
        }
      }
    }
  }

  function drawRoute(nodes, order, geom, hasOrigin) {
    route.layer.clearLayers();
    var pts = order.map(function (i) { return [nodes[i].lat, nodes[i].lng]; });
    L.polyline(pts, { color: '#2563eb', weight: 5, opacity: 0.85, dashArray: '6 8' }).addTo(route.layer);
    order.forEach(function (i, idx) {
      var p = nodes[i];
      var isOrigin = hasOrigin && i === 0;
      var num = isOrigin ? '起' : (idx + 1);
      var icon = L.divIcon({ className: 'pin-wrap', html: '<div class="route-pin' + (isOrigin ? ' origin' : '') + '">' + num + '</div>', iconSize: [26, 26], iconAnchor: [13, 13] });
      L.marker([p.lat, p.lng], { icon: icon, zIndexOffset: 1000 }).addTo(route.layer).bindPopup(popupHtml(p), { maxWidth: 340 });
    });
    var bounds = order.map(function (i) { return [nodes[i].lat, nodes[i].lng]; });
    map.fitBounds(bounds, { padding: [60, 60], maxZoom: 15 });
  }

  function fmtTime(min) {
    if (min == null || !isFinite(min)) return '—';
    min = Math.round(min);
    if (min < 60) return min + ' 分钟';
    return Math.floor(min / 60) + ' 小时 ' + (min % 60) + ' 分';
  }

  function naverTransitHref(a, b) {
    return 'https://m.map.naver.com/directions.nhn?slat=' + a.lat + '&slng=' + a.lng
      + '&sname=' + encodeURIComponent(a.nameKo || a.name)
      + '&elat=' + b.lat + '&elng=' + b.lng
      + '&ename=' + encodeURIComponent(b.nameKo || b.name);
  }
  function naverAppHref(a, b) {
    return 'nmap://route/public?slat=' + a.lat + '&slng=' + a.lng
      + '&sname=' + encodeURIComponent(a.nameKo || a.name)
      + '&elat=' + b.lat + '&elng=' + b.lng
      + '&ename=' + encodeURIComponent(b.nameKo || b.name) + '&appname=nctseoulmap';
  }

  function renderRouteResult(nodes, order, legs, total, legInfo, hasOrigin) {
    var box = document.getElementById('route-result');
    var h = [];
    h.push('<div class="route-result-title">🚇 最优路线' + (hasOrigin ? '（含出发地）' : '') + '（公共交通 · 估算）</div>');
    h.push('<ol class="route-stops">');
    order.forEach(function (i, idx) {
      var p = nodes[i];
      var next = order[idx + 1];
      var leg = next != null ? legInfo[order[idx] + '_' + next] : null;
      var isOrigin = hasOrigin && i === 0;
      var nav = 'https://map.naver.com/p/search/' + encodeURIComponent(p.nameKo || p.addressKo || p.name);
      h.push('<li>');
      h.push('<span class="route-no' + (isOrigin ? ' origin' : '') + '">' + (isOrigin ? '起' : (idx + 1)) + '</span>');
      h.push('<div class="route-stop-body">');
      h.push('<div class="route-stop-name">' + (isOrigin ? '🏠 ' : '') + esc(p.name) + (isOrigin ? ' <em class="badge-custom-mini">出发地</em>' : (p.custom ? ' <em class="badge-custom-mini">自定义</em>' : '')) + '</div>');
      h.push('<div class="route-stop-meta">' + esc(p.station || p.addressKo || '') + '</div>');
      h.push('<div class="route-stop-actions"><a href="' + nav + '" target="_blank" rel="noopener">Naver Map 搜索</a></div>');
      if (leg && leg.ok) {
        var ls = leg.famSeq.map(function (f) {
          var c = (typeof TRANSIT !== 'undefined') ? TRANSIT.famColor(f.fam) : '#888';
          var nm = (typeof TRANSIT !== 'undefined') ? TRANSIT.famName(f.fam) : f.fam;
          return '<span class="leg-line" style="background:' + c + '">' + esc(nm) + ' ×' + f.count + '</span>';
        }).join(' ');
        h.push('<div class="route-leg-detail">');
        h.push('<div class="leg-lines">' + ls + (leg.transfers > 0 ? ' <span class="leg-transfer">换乘 ' + leg.transfers + ' 次</span>' : '') + '</div>');
        h.push('<div class="leg-time">🚇 ' + Math.round(leg.transitMin) + ' 分钟 · 步行 ' + (leg.walkA + leg.walkB) + ' 分钟</div>');
        h.push(leg.allClimate
          ? '<div class="climate climate-ok">✅ 全程可用气候卡（首尔市内）</div>'
          : '<div class="climate climate-no">⛔ 含气候卡不可用路段（超出首尔市界）</div>');
        h.push('<div class="leg-nav"><a href="' + naverTransitHref(nodes[order[idx]], nodes[next]) + '" target="_blank" rel="noopener">Naver 公交路线</a> · <a href="' + naverAppHref(nodes[order[idx]], nodes[next]) + '">Naver App（手机）</a></div>');
        h.push('</div>');
      } else if (leg) {
        h.push('<div class="route-leg-detail"><div class="climate climate-no">⚠️ ' + esc(leg.note || '无法规划') + '</div>');
        h.push('<div class="leg-nav"><a href="' + naverTransitHref(nodes[order[idx]], nodes[next]) + '" target="_blank" rel="noopener">Naver 公交路线</a></div></div>');
      }
      h.push('</div>');
      if (leg != null) h.push('<span class="route-leg">' + Math.round(leg.minutes) + '分</span>');
      h.push('</li>');
    });
    h.push('</ol>');
    h.push('<div class="route-total">预计总公共交通时间：<b>' + fmtTime(total) + '</b>（含步行与换乘，估算值）</div>');
    h.push('<div class="route-note">🚌 <b>气候卡（기후동행카드）</b>＝首尔市公共交通月票：市界内 1~9 号线、支线、盆唐/京义中央/机场铁路（一般）及市内公交可用；<b>超出首尔市界</b>（富川、河南渼沙、龙仁等）、机场快线直达、KTX、高速巴士<b>不可用</b>。Naver Map 公交路线中带 🌱 图标的路段即为气候卡可用路段。以上时间为估算，请以 Naver Map 实时公交为准。</div>');
    h.push('<div class="route-save-box"><h4>📁 保存到路线集（可选）</h4><p>保存后可在“我的路线集”里继续修改、共享或载入。</p><div class="route-save-grid"><select id="route-save-folder"><option value="">正在读取路线集…</option></select><input id="route-save-name" placeholder="路线名称"><button class="btn-primary" type="button" data-route-save="1">保存这条最优路线</button></div><div id="route-save-msg" class="route-save-msg"></div></div>');
    box.innerHTML = h.join('');
    refreshRouteSaveBox();
  }

  function setRouteSaveMsg(msg, ok) {
    var el = document.getElementById('route-save-msg'); if (!el) return;
    el.className = 'route-save-msg' + (ok === true ? ' ok' : (ok === false ? ' err' : ''));
    el.textContent = msg || '';
  }
  function syncRouteSaveName(folderId) {
    var nameEl = document.getElementById('route-save-name'); if (!nameEl) return;
    if (!window.NCTAccount || !window.NCTAccount.suggestCustomRouteName) return;
    window.NCTAccount.suggestCustomRouteName(folderId).then(function (nm) { if (nameEl && !nameEl.value.trim()) nameEl.value = nm || '自定义路线1'; }).catch(function () {});
  }
  function refreshRouteSaveBox() {
    var sel = document.getElementById('route-save-folder'); if (!sel) return;
    var acct = window.NCTAccount;
    if (!acct || !acct.getUser || !acct.getUser()) { sel.innerHTML = '<option value="">登录后可保存到路线集</option>'; setRouteSaveMsg('可先登录，再把这条路线保存到自己的路线集。'); return; }
    if (route.targetFolder) sel.innerHTML = '<option value="' + esc(route.targetFolder.id) + '">' + esc(route.targetFolder.name) + '</option>';
    else sel.innerHTML = '<option value="">正在读取路线集…</option>';
    acct.getMyFolders().then(function (folders) {
      if (!folders || !folders.length) { sel.innerHTML = '<option value="">暂无路线集，请先去账号中新建</option>'; setRouteSaveMsg('请先在账号 → 我的路线集中创建一个路线集。'); return; }
      var h = '';
      folders.forEach(function (f) { if (f.canEdit === false) return; h += '<option value="' + f.id + '">' + esc(f.name) + (f.owner && f.owner !== (acct.getUser() || {}).username ? '（' + esc(f.owner) + '共享）' : '') + '</option>'; });
      if (!h) { sel.innerHTML = '<option value="">没有可编辑的路线集</option>'; setRouteSaveMsg('只有自己的路线集或被共享且可编辑的路线集可保存。'); return; }
      sel.innerHTML = h;
      if (route.targetFolder) sel.value = String(route.targetFolder.id);
      sel.onchange = function () { syncRouteSaveName(sel.value); };
      syncRouteSaveName(sel.value);
      setRouteSaveMsg('');
    }).catch(function (e) { sel.innerHTML = '<option value="">无法读取路线集</option>'; setRouteSaveMsg(e.message || '无法读取路线集', false); });
  }
  function savePlannedRouteToFolder() {
    var plan = route.lastPlan;
    if (!plan || !plan.placeIds || plan.placeIds.length < 2) { setRouteSaveMsg('请先完成一次最优路线规划。', false); return; }
    var acct = window.NCTAccount;
    if (!acct || !acct.getUser || !acct.getUser()) { setRouteSaveMsg(document.body.classList.contains('guest-mode') ? '游客模式不能保存路线，请登录后再试。' : '请先登录账号，再保存路线。', false); if (acct && acct.open) acct.open('account'); return; }
    var sel = document.getElementById('route-save-folder');
    var nameEl = document.getElementById('route-save-name');
    var folderId = sel ? Number(sel.value) : 0;
    var name = nameEl ? nameEl.value.trim() : '';
    if (!folderId) { setRouteSaveMsg('请选择一个路线集。', false); return; }
    if (!name) { setRouteSaveMsg('请给这条路线命名。', false); return; }
    var btn = document.querySelector('[data-route-save]'); if (btn) btn.disabled = true;
    setRouteSaveMsg('正在保存…');
    acct.saveRoute(folderId, { name:name, origin:plan.origin || '', stops:plan.placeIds }).then(function () {
      setRouteSaveMsg('✅ 已保存到路线集「' + (sel.options[sel.selectedIndex] ? sel.options[sel.selectedIndex].text : '') + '」。', true);
      toast('已保存路线到路线集');
    }).catch(function (e) { setRouteSaveMsg(e.message || '保存失败', false); }).then(function () { if (btn) btn.disabled = false; });
  }

  /* ================= 用户添加地点 ================= */
  /* ================= 添加地点：Naver 链接解析 / 地图点选坐标 ================= */
  var pick = { active: false, marker: null };

  function parseNaverPaste(txt) {
    var s = String(txt || '').trim();
    if (!s) return null;
    var out = { name: '', lat: null, lng: null, isNaver: false };
    if (/naver\.|nmap:\/\/|naver\.me/i.test(s)) out.isNaver = true;
    var qm = s.match(/[?&](?:name|placeName|query|keyword|text)=([^&#]+)/i);
    if (qm) { try { out.name = decodeURIComponent(qm[1]).replace(/\+/g, ' '); } catch (e) { out.name = qm[1]; } }
    var sm = s.match(/map\.naver\.com\/[^?&#]*(?:search|place)\/([^?&#]+)/i);
    if (!out.name && sm) { try { out.name = decodeURIComponent(sm[1]).replace(/\+/g, ' '); } catch (e) { out.name = sm[1]; } }
    var qsi = s.indexOf('?');
    var params = {};
    if (qsi >= 0) s.slice(qsi + 1).split('&').forEach(function (kv) {
      var i2 = kv.indexOf('='); if (i2 < 0) return;
      var k = kv.slice(0, i2); var v = kv.slice(i2 + 1);
      try { params[k.toLowerCase()] = decodeURIComponent(v); } catch (e) { params[k.toLowerCase()] = v; }
    });
    function num(v) { if (v == null || v === '') return null; var nn = parseFloat(String(v).replace(/,/g, '.')); return isFinite(nn) ? nn : null; }
    if (params.lat != null && params.lng != null) { out.lat = num(params.lat); out.lng = num(params.lng); }
    if (out.lat == null && params.ll) { var ll = String(params.ll).split(','); if (ll.length >= 2) { out.lat = num(ll[0]); out.lng = num(ll[1]); } }
    if (out.lat == null && params.c) { var cc = String(params.c).split(','); if (cc.length >= 2) { out.lat = num(cc[0]); out.lng = num(cc[1]); } }
    if (out.lat == null) {
      var m2 = /^(-?\d{1,3}(\.\d+)?)\s*[,，]\s*(-?\d{1,3}(\.\d+)?)$/.exec(s);
      if (m2) { out.lat = num(m2[1]); out.lng = num(m2[3]); }
    }
    if (out.lat != null && (out.lat < 37 || out.lat > 38.2 || out.lng < 126 || out.lng > 128.2)) { out.lat = null; out.lng = null; }
    return out;
  }

  function applyNaverAutofill() {
    var g = function (id) { return document.getElementById(id); };
    var text = (g('ap-address') ? g('ap-address').value : '') + ' ' + (g('ap-nameko') ? g('ap-nameko').value : '');
    var r = parseNaverPaste(text);
    if (!r) return;
    var changed = false;
    if (r.lat != null && !g('ap-lat').value) { g('ap-lat').value = r.lat; changed = true; }
    if (r.lng != null && !g('ap-lng').value) { g('ap-lng').value = r.lng; changed = true; }
    if (r.name && !g('ap-name').value && !g('ap-nameko').value) { g('ap-nameko').value = r.name; changed = true; }
    if (r.isNaver && changed) {
      apMsg(r.lat != null ? '✅ 已从 Naver 链接自动识别坐标 (' + r.lat + ', ' + r.lng + ')，可直接保存' : 'ℹ️ 已识别 Naver 地点「' + esc(r.name) + '」；如需坐标可点“在地图上点选坐标”', true);
    }
  }

  function cancelPick() {
    pick.active = false;
    if (pick.marker) { map.removeLayer(pick.marker); pick.marker = null; }
    var m = document.getElementById('map'); if (m) m.classList.remove('picking');
  }

  function pickFromMap() {
    var modal = document.getElementById('add-modal');
    if (pick.active) { cancelPick(); if (modal) modal.hidden = false; apMsg('已取消点选。', true); return; }
    if (modal) modal.hidden = true;
    pick.active = true;
    var mm = document.getElementById('map'); if (mm) mm.classList.add('picking');
    toast('🗺 请在地图上点击要添加的位置（手机请先开 📍 地图操作；Esc 取消）');
    map.once('click', function (e) {
      var lat = Math.round(e.latlng.lat * 1e6) / 1e6;
      var lng = Math.round(e.latlng.lng * 1e6) / 1e6;
      if (pick.marker) map.removeLayer(pick.marker);
      pick.marker = L.marker([lat, lng], { icon: L.divIcon({ className: 'pin-wrap', html: '<div class="pin" style="--c:#84e82c"></div>', iconSize: [30, 30], iconAnchor: [15, 30] }) }).addTo(map);
      pick.active = false;
      var m3 = document.getElementById('map'); if (m3) m3.classList.remove('picking');
      var latEl = document.getElementById('ap-lat'); if (latEl) latEl.value = lat;
      var lngEl = document.getElementById('ap-lng'); if (lngEl) lngEl.value = lng;
      if (modal) modal.hidden = false;
      apMsg('✅ 已点选坐标：' + lat + ', ' + lng + ' → 点「保存并加入地图」即可', true);
    });
  }

  function initAddPlace() {

    var btn = document.getElementById('add-place-btn');
    var modal = document.getElementById('add-modal');
    if (!btn || !modal) return;
    var unitBox = document.getElementById('ap-units');
    Object.keys(UNITS).forEach(function (uid) {
      var u = UNITS[uid];
      var label = document.createElement('label');
      label.className = 'chip chip-small';
      label.innerHTML = '<input type="checkbox" value="' + uid + '"><span class="chip-dot" style="background:' + u.color + '"></span>' + esc(u.name);
      unitBox.appendChild(label);
    });
    var memberBox = document.getElementById('ap-members');
    MEMBERS.forEach(function (m) {
      var label = document.createElement('label');
      label.className = 'chip chip-small' + (m.departed ? ' departed' : '');
      label.innerHTML = '<input type="checkbox" value="' + m.id + '">' + esc(m.name) + (m.departed ? '<em class="departed-tag">已退团</em>' : '');
      memberBox.appendChild(label);
    });
    btn.addEventListener('click', function () {
      modal.hidden = !modal.hidden;
      apMsg('', true);
    });
    var pickB = document.getElementById('ap-pick');
    if (pickB) pickB.addEventListener('click', pickFromMap);
    var bindAutofill = function (id) {
      var el = document.getElementById(id);
      if (!el) return;
      var t = null;
      el.addEventListener('input', function () { clearTimeout(t); t = setTimeout(applyNaverAutofill, 350); });
    };
    bindAutofill('ap-address'); bindAutofill('ap-nameko'); bindAutofill('ap-name');
    document.getElementById('ap-cancel').addEventListener('click', function () { modal.hidden = true; });
    document.getElementById('ap-save').addEventListener('click', addPlaceSubmit);
    document.getElementById('ap-export').addEventListener('click', function () {
      if (!customPlaces.length) { apMsg('暂无自定义地点可导出', false); return; }
      var blob = new Blob([JSON.stringify(customPlaces, null, 2)], { type: 'application/json' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'nct-custom-places.json';
      document.body.appendChild(a);
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 500);
      apMsg('✅ 已导出 ' + customPlaces.length + ' 条自定义地点（可粘贴进 js/data.js 永久同步）', true);
    });
    modal.addEventListener('click', function (e) { if (e.target === modal) modal.hidden = true; });
  }

  function collectFormChecked(prefix) {
    var out = [];
    document.querySelectorAll('#ap-' + prefix + ' input:checked').forEach(function (el) {
      if (out.indexOf(el.value) < 0) out.push(el.value);
    });
    return out;
  }

  function apMsg(txt, ok) {
    var el = document.getElementById('ap-msg');
    if (!el) return;
    el.innerHTML = txt;
    el.className = 'ap-msg' + (ok ? ' ok' : ' err');
  }

  function addPlaceSubmit() {
    var val = function (id) { var el = document.getElementById(id); return el ? el.value.trim() : ''; };
    var name = val('ap-name');
    var nameKo = val('ap-nameko');
    var addr = val('ap-address');
    var station = val('ap-station');
    var category = document.getElementById('ap-category').value;
    var type = document.getElementById('ap-type').value;
    var desc = val('ap-desc');
    var source = val('ap-source');
    var lat = parseFloat(document.getElementById('ap-lat').value);
    var lng = parseFloat(document.getElementById('ap-lng').value);
    var units = collectFormChecked('units');
    var members = collectFormChecked('members');
    if (!name && !nameKo) { apMsg('⚠️ 请至少填写地点名称', false); return; }
    if (!addr && !station && !(isFinite(lat) && isFinite(lng))) { apMsg('⚠️ 请填写地址或地铁站（用于定位）', false); return; }
    var dup = allPlaces().filter(function (p) {
      return (name && p.name === name) || (nameKo && p.nameKo === nameKo);
    });
    if (dup.length) {
      apMsg('⚠️ 网站中已存在该地点：<b>' + esc(dup[0].name) + '</b>（已为你在地图上定位，无需重复添加）', false);
      var mk = markers[dup[0].id];
      if (mk) { map.flyTo([dup[0].lat, dup[0].lng], 16, { duration: 0.6 }); setTimeout(function () { mk.openPopup(); }, 650); }
      return;
    }
    apMsg('🔄 正在定位…', true);
    var finish = function (coords) {
      if (!coords || !validCoords(coords.lat, coords.lng)) { apMsg('⚠️ 未能获得有效坐标，请粘贴 Naver Map 链接或在地图上点选位置。', false); return; }
      var p = coords;
      p.id = 'custom_' + Date.now();
      p.custom = true;
      p.category = category;
      p.type = type;
      p.units = units;
      p.members = members;
      p.name = name;
      p.nameKo = nameKo;
      p.addressKo = addr;
      p.address = '';
      p.station = station;
      p.desc = desc;
      p.source = source;
      if (window.SEOUL_DISTRICT_LOCATE) { var dd = SEOUL_DISTRICT_LOCATE(p.lat, p.lng); if (dd) { p.districtCode=dd.code; p.districtKo=dd.name; p.districtZh=dd.zh; p.districtEn=dd.name_eng; } }
      customPlaces.push(p);
      indexPlace(p);
      saveCustomPlaces();
      document.getElementById('add-modal').hidden = true;
      render();
      var mk2 = markers[p.id];
      if (mk2) { map.flyTo([p.lat, p.lng], 16, { duration: 0.6 }); setTimeout(function () { mk2.openPopup(); }, 650); }
      setRouteMsg('✅ 已添加自定义地点「' + esc(p.name || p.nameKo) + '」，已保存到本浏览器（刷新后仍在）。');
    };
    var pasted = parseNaverPaste(addr + ' ' + nameKo + ' ' + name);
    if (pasted && validCoords(pasted.lat, pasted.lng)) { lat = Number(pasted.lat); lng = Number(pasted.lng); }
    if (validCoords(lat, lng)) { finish({ lat: Number(lat), lng: Number(lng) }); return; }
    var addressQuery = addr || nameKo || name;
    var fallbackQueries = [];
    if (addressQuery !== nameKo && nameKo) fallbackQueries.push(nameKo);
    if (addressQuery !== name && name) fallbackQueries.push(name);
    function finishOrFallback(g, index) {
      if (g) { finish({ lat: g.lat, lng: g.lng }); return; }
      if (index < fallbackQueries.length) {
        geoCode(fallbackQueries[index], function (gg) { finishOrFallback(gg, index + 1); });
        return;
      }
      var sid = stationFromText(station);
      var sc = sid && TRANSIT && TRANSIT.stationCoords ? TRANSIT.stationCoords[sid] : null;
      if (sc && validCoords(sc[0], sc[1])) { finish({ lat: Number(sc[0]), lng: Number(sc[1]) }); return; }
      apMsg('⚠️ 地址没有识别到坐标。可以：① 粘贴 Naver Map 分享链接；② 点击「在地图上点选坐标」；③ 把地址写得更完整（推荐韩文道路名+门牌号）。', false);
    }
    apMsg('🔄 正在按地址定位…', true);
    geoCode(addressQuery, function (g) { finishOrFallback(g, 0); });
  }

  /* ================= v4 NEO：详情滑出面板 / 收藏清单 / 随机抽卡 / 预设路线 ================= */
  var BUCKET_KEY = 'nct_bucket_v1';
  var bucket = loadBucket();
  function loadBucket() {
    try { var raw = localStorage.getItem(BUCKET_KEY); var arr = raw ? JSON.parse(raw) : []; return Array.isArray(arr) ? arr : []; }
    catch (e) { return []; }
  }
  function saveBucket() { try { localStorage.setItem(BUCKET_KEY, JSON.stringify(bucket)); } catch (e) {} }
  var curSpot = null;
  var curSpotFav = false;

  function toast(msg) {
    var el = document.getElementById('dp-toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { el.classList.remove('show'); }, 2200);
  }

  function categoryLabel(c) { return c === 'spot' ? '拍照打卡点' : '同款店铺'; }

  function openSpot(p) {
    if (!p) return;
    curSpot = p;
    curSpotFav = bucket.indexOf(p.id) >= 0;
    if (map) { map.closePopup(); map.flyTo([p.lat, p.lng], Math.max(map.getZoom(), 14), { duration: 0.5 }); }
    fillDetail(p);
    openPanel();
  }

  function openPanel() {
    var scrim = document.getElementById('dp-scrim');
    var panel = document.getElementById('detail-panel');
    if (scrim) scrim.hidden = false;
    if (panel) { panel.classList.add('open'); panel.setAttribute('aria-hidden', 'false'); }
    setTimeout(function () { if (scrim) scrim.classList.add('show'); }, 10);
    refreshFavBtn();
  }
  function closePanel() {
    var scrim = document.getElementById('dp-scrim');
    var panel = document.getElementById('detail-panel');
    if (scrim) scrim.classList.remove('show');
    if (panel) { panel.classList.remove('open'); panel.setAttribute('aria-hidden', 'true'); }
    setTimeout(function () { if (scrim) scrim.hidden = true; }, 220);
  }

  function fillDetail(p) {
    var eb = document.getElementById('dp-eyebrow');
    if (eb) eb.textContent = 'NCT SPOT · ' + (p.custom ? 'CUSTOM' : categoryLabel(p.category).toUpperCase());
    var body = document.getElementById('dp-body');
    if (!body) return;
    var h = [];
    var detailItems = placeImageItems(p);
    if (detailItems.length) {
      h.push('<div class="dp-gallery' + (detailItems.length === 1 ? ' single' : '') + '">');
      detailItems.forEach(function (item, index) {
        var sourceUrl = safeExternalUrl(item.source);
        var fallbackUrl = safeImageSrc(item.original);
        var caption = item.title || ('地点图片 ' + (index + 1));
        var credit = (item.provider || '图片来源') + (item.context === 'member-related' ? ' · 成员相关' : ' · 店面/地点');
        h.push('<figure class="dp-gallery-item" data-image-context="' + esc(item.context || '') + '" data-place-id="' + esc(p.id) + '" data-image-src="' + esc(item._sourceKey || item.src) + '" data-image-index="' + index + '" data-image-edited="' + (item._edited ? '1' : '') + '">');
        h.push(sourceUrl ? '<a href="' + esc(sourceUrl) + '" target="_blank" rel="noopener">' : '<span>');
        h.push('<img src="' + esc(item.src) + '" data-fallback="' + esc(fallbackUrl) + '" alt="' + esc(p.name + ' · ' + caption) + '" loading="lazy">');
        h.push(sourceUrl ? '</a>' : '</span>');
        h.push('<figcaption><b>' + esc(caption) + '</b><small>' + esc(credit) + (sourceUrl ? ' · 点击查看原帖 ↗' : '') + '</small></figcaption>');
        h.push('</figure>');
      });
      h.push('</div>');
      h.push('<p class="dp-image-credit">图片版权归原发布者所有；使用授权由项目维护者负责。若图片失效，可点击标题查看原帖。</p>');
    } else {
      h.push('<div class="dp-hero dp-hero-empty"><span>🖼</span><small>还没有地点图片</small></div>');
    }
    h.push('<button type="button" class="dp-image-btn" data-place-image-id="' + esc(p.id) + '">🖼 上传我的图片</button>');
    h.push('<button type="button" class="dp-image-btn" data-place-xhs-id="' + esc(p.id) + '">🔗 导入小红书链接</button>');
    h.push('<button type="button" class="dp-image-btn" data-place-images-reset="' + esc(p.id) + '">↺ 恢复全部图片</button>');
    if (p.image) h.push('<button type="button" class="dp-image-btn dp-image-remove" data-place-image-remove="' + esc(p.id) + '">移除我的上传</button>');
    h.push('<div class="dp-title">' + esc(p.name) + '</div>');
    if (p.nameKo) h.push('<div class="dp-ko">' + esc(p.nameKo) + '</div>');
    h.push('<div class="dp-type-badges">');
    p.units.forEach(function (u) { if (UNITS[u]) h.push('<span class="badge badge-unit" style="background:' + UNITS[u].color + '">' + esc(UNITS[u].name) + '</span>'); });
    p.members.forEach(function (m) { h.push(memberBadgeHtml(m)); });
    h.push('<span class="badge badge-type">' + esc(p.type) + '</span>');
    if (p.custom) h.push('<span class="badge badge-type badge-custom">自定义</span>');
    h.push('</div>');
    var isInRoute = route.ids.indexOf(p.id) >= 0;
    h.push('<button type="button" id="dp-route-pick" class="dp-route-pick' + (isInRoute ? ' on' : '') + '">' + (isInRoute ? '✓ 已加入当前路线' : '＋ 加入当前路线') + '<small>' + (route.targetFolder ? '目标路线集：' + esc(route.targetFolder.name) : '点击后进入地图选点模式') + '</small></button>');
    if (p.desc) h.push('<p class="dp-desc">' + esc(p.desc) + '</p>');
    if (p.members && p.members.length) {
      h.push('<div class="dp-section">👥 谁去过</div>');
      h.push('<div class="dp-members">' + p.members.map(function (m) { var mm = getMember(m); return mm ? '<span class="badge badge-member' + (mm.departed ? ' departed' : '') + '">' + esc(mm.name) + (mm.departed ? ' 已退团' : '') + '</span>' : ''; }).join('') + '</div>');
    }
    h.push('<div class="dp-section">📍 基本信息</div>');
    h.push('<table class="dp-table">');
    if (p.addressKo) h.push('<tr><td>韩文地址</td><td>' + esc(p.addressKo) + '</td></tr>');
    if (p.address) h.push('<tr><td>中文地址</td><td>' + esc(p.address) + '</td></tr>');
    if (p.station) h.push('<tr><td>交通</td><td>' + esc(p.station) + '</td></tr>');
    if (p.hours) h.push('<tr><td>营业时间</td><td>' + esc(p.hours) + '</td></tr>');
    h.push('</table>');
    if (p.source) h.push('<p class="dp-source">🔗 <a href="' + esc(p.source) + '" target="_blank" rel="noopener">资料来源 / 相关讨论</a></p>');
    h.push('<div class="dp-social" data-place-social-id="' + esc(p.id) + '">');
    h.push('<div class="dp-social-head"><div><b>💬 地点讨论</b><small>分享到访体验和同款信息</small></div><button type="button" class="dp-like-btn" data-place-like-id="' + esc(p.id) + '"><span data-like-icon>🤍</span><span data-like-count>0</span></button></div>');
    h.push('<div class="dp-comment-list" data-comment-list><div class="dp-comment-empty">正在加载评论…</div></div>');
    h.push('<form class="dp-comment-form" data-comment-form><textarea data-comment-input maxlength="500" placeholder="分享你的到访体验、同款推荐或注意事项…"></textarea><div class="dp-comment-actions"><span data-social-msg></span><button type="submit" data-comment-submit>发表评论</button></div></form>');
    h.push('</div>');
    body.innerHTML = h.join('');
    window.dispatchEvent(new CustomEvent('nct:detail-rendered', { detail: { placeId: p.id, placeName: p.name } }));
  }

  function refreshFavBtn() {
    var b = document.getElementById('dp-fav');
    if (b) { b.innerHTML = curSpotFav ? '❤️ 已收藏' : '🤍 收藏'; b.classList.toggle('on', curSpotFav); }
  }

  function toggleFav() {
    if (!curSpot) return;
    var i = bucket.indexOf(curSpot.id);
    if (i >= 0) { bucket.splice(i, 1); curSpotFav = false; toast('已从打卡清单移除'); }
    else { bucket.push(curSpot.id); curSpotFav = true; toast('已加入 ❤️ 我的打卡清单'); }
    saveBucket(); refreshFavBtn(); renderBucketCount();
  }

  function favNames() {
    return bucket.map(function (id) { return findPlace(id); }).filter(Boolean);
  }
  function renderBucketCount() {
    var a = document.getElementById('fab-bucket-count');
    if (a) a.textContent = bucket.length;
  }

  function openBucket() {
    var d = document.getElementById('bucket-drawer');
    var list = document.getElementById('bucket-list');
    if (!d || !list) return;
    list.innerHTML = '';
    var items = favNames();
    if (!items.length) {
      list.innerHTML = '<div class="bucket-empty">还没有收藏地点～ 在地点详情里点 🤍 收藏即可加入。</div>';
    } else {
      items.forEach(function (p) {
        var row = document.createElement('div');
        row.className = 'bucket-item';
        var del = document.createElement('button');
        del.className = 'b-del'; del.textContent = '✕'; del.title = '移除';
        (function (pid) { del.addEventListener('click', function (e) { e.stopPropagation(); var i = bucket.indexOf(pid); if (i >= 0) bucket.splice(i, 1); saveBucket(); renderBucketCount(); openBucket(); }); })(p.id);
        var name = document.createElement('span');
        name.textContent = p.name;
        row.appendChild(del); row.appendChild(name);
        (function (pp) { row.addEventListener('click', function () { closeBucket(); openSpot(pp); }); })(p);
        list.appendChild(row);
      });
    }
    d.classList.add('open'); d.setAttribute('aria-hidden', 'false');
  }
  function closeBucket() {
    var d = document.getElementById('bucket-drawer');
    if (d) { d.classList.remove('open'); d.setAttribute('aria-hidden', 'true'); }
  }
  function clearBucket() { bucket = []; saveBucket(); renderBucketCount(); openBucket(); toast('已清空打卡清单'); }

  function exportTicket() {
    var items = favNames();
    var c = document.createElement('canvas');
    c.width = 720; c.height = 430;
    var ctx = c.getContext ? c.getContext('2d') : null;
    if (!ctx) { toast('导出失败，请重试'); return; }
    ctx.fillStyle = '#0d0d10'; ctx.fillRect(0, 0, c.width, c.height);
    ctx.strokeStyle = '#84e82c'; ctx.lineWidth = 3;
    ctx.strokeRect(22, 62, c.width - 44, c.height - 84);
    ctx.fillStyle = '#84e82c';
    ctx.font = '700 24px Arial'; ctx.fillText('NCT SEOUL MAP · MY BUCKET LIST', 46, 112);
    ctx.fillStyle = '#a9ff4f'; ctx.font = '14px Arial'; ctx.fillText('my NCT pilgrimage · 我的打卡清单', 46, 138);
    if (!items.length) { ctx.fillStyle = '#888'; ctx.font = '16px Arial'; ctx.fillText('( empty ) 还没有收藏地点', 46, 210); }
    else {
      ctx.fillStyle = '#ececf1'; ctx.font = '15px Arial';
      var y = 186;
      items.slice(0, 8).forEach(function (p, idx) {
        ctx.fillText((idx + 1) + '. ' + p.name + (p.nameKo ? '  ·  ' + p.nameKo : ''), 50, y);
        y += 28;
      });
      if (items.length > 8) { ctx.fillStyle = '#9a9aa6'; ctx.fillText('… 还有 ' + (items.length - 8) + ' 个地点', 50, y + 4); }
    }
    ctx.fillStyle = '#6b6b78'; ctx.font = '12px Arial';
    ctx.fillText('nct-seoul-map · 共 ' + items.length + ' 个打卡点 · 坐标约略，请以 Naver Map 为准', 46, c.height - 26);
    ctx.fillStyle = '#0d0d10';
    for (var i = 0; i < 7; i++) { ctx.beginPath(); ctx.arc(100 + i * 90, 62, 10, 0, 7); ctx.fill(); ctx.beginPath(); ctx.arc(100 + i * 90, c.height - 22, 10, 0, 7); ctx.fill(); }
    var url = c.toDataURL('image/png');
    var a = document.createElement('a');
    a.href = url; a.download = 'nct-bucket-list.png'; document.body.appendChild(a); a.click(); document.body.removeChild(a);
    toast('🎫 打卡门票已导出（PNG）');
  }

  function roulette() {
    var all = allPlaces();
    if (!all.length) return;
    var p = all[Math.floor(Math.random() * all.length)];
    openSpot(p);
    toast('🎰 今天去：「' + p.name + '」');
  }

  var PRESET_ROUTES = [
    { icon: '🌆', name: '圣水洞 NEO 一日游', sub: '同款咖啡·杂货·SM 大楼', ids: ['heavensense', 'cosrxstage35', 'eptseongsu', 'seongsudarak', 'kwangya'] },
    { icon: '🌿', name: '汉南·梨泰院 圣地巡礼', sub: '氛围咖啡与 Gucci 家屋', ids: ['anthracite', 'cafelesens', 'guccihouse', 'thebaek'] },
    { icon: '🛍️', name: '江南 COEX 圣地线', sub: '星空图书馆 & 周边店', ids: ['starfieldlibrary', 'starfieldcoexmv', 'gabaedocoex', 'damongjip', 'daewoobudae'] },
    { icon: '🎬', name: 'NCT 127 MV 巡礼线', sub: '《Fact Check》拍摄地', ids: ['gyeongbokgung', 'inhyeonsangga', 'ifcmall', 'sewoon', 'seongsumural'] }
  ];

  function buildPresets() {
    var box = document.getElementById('preset-routes');
    if (!box) return;
    PRESET_ROUTES.forEach(function (r) {
      var btn = document.createElement('button');
      btn.className = 'preset-route';
      btn.type = 'button';
      btn.innerHTML = '<span class="pr-icon">' + r.icon + '</span><span><span class="pr-name">' + esc(r.name) + '</span><br><span class="pr-sub">' + esc(r.sub) + '</span></span>';
      (function (rr) { btn.addEventListener('click', function () { usePreset(rr); }); })(r);
      box.appendChild(btn);
    });
  }

  function usePreset(rr) {
    route.mode = false;
    route.targetFolder = null;
    route.ids = rr.ids.slice();
    openRouteDrawer();
    syncRouteSelectionUI();
    setRouteMsg('🎫 已载入预设路线「' + rr.name + '」，正在规划…');
    render();
    setTimeout(planRoute, 250);
  }

  function naverMapUrl(p) {
    var q = p.nameKo || p.addressKo || p.name;
    return 'https://map.naver.com/p/search/' + encodeURIComponent(q);
  }
  function googleMapUrl(p) {
    var q = p.name + (p.nameKo ? ' ' + p.nameKo : '') + ' ' + (p.addressKo || p.address || '');
    return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(q);
  }
  function copyAddress() {
    if (!curSpot) return;
    var txt = curSpot.nameKo || curSpot.addressKo || curSpot.address || curSpot.name;
    function done(ok) { toast(ok ? '📋 已复制韩文地址' : '复制失败，请长按手动复制'); }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(txt).then(function () { done(true); }, function () { done(false); });
    } else {
      var ta = document.createElement('textarea');
      ta.value = txt; document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); done(true); } catch (e) { done(false); }
      document.body.removeChild(ta);
    }
  }

  function initNeo() {
    var byId = function (id) { return document.getElementById(id); };
    var dpBody = byId('dp-body');
    if (dpBody) dpBody.addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('#dp-route-pick') : null; if (!b || !curSpot) return;
      if (!route.mode) setRouteMode(true);
      toggleRoutePlace(curSpot.id);
      fillDetail(curSpot);
    });
    var scrim = byId('dp-scrim'); if (scrim) scrim.addEventListener('click', closePanel);
    var dclose = byId('dp-close'); if (dclose) dclose.addEventListener('click', closePanel);
    var copyB = byId('dp-copy'); if (copyB) copyB.addEventListener('click', copyAddress);
    var navB = byId('dp-naver'); if (navB) navB.addEventListener('click', function () { if (curSpot) window.open(naverMapUrl(curSpot), '_blank'); });
    var goB = byId('dp-google'); if (goB) goB.addEventListener('click', function () { if (curSpot) window.open(googleMapUrl(curSpot), '_blank'); });
    var favB = byId('dp-fav'); if (favB) favB.addEventListener('click', toggleFav);
    var hr = byId('hdr-roulette'); if (hr) hr.addEventListener('click', roulette);
    var fr = byId('fab-roulette'); if (fr) fr.addEventListener('click', roulette);
    var fb = byId('fab-bucket'); if (fb) fb.addEventListener('click', openBucket);
    var bc = byId('bucket-close'); if (bc) bc.addEventListener('click', closeBucket);
    var bclear = byId('bucket-clear'); if (bclear) bclear.addEventListener('click', clearBucket);
    var bexp = byId('bucket-export'); if (bexp) bexp.addEventListener('click', exportTicket);
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        if (pick.active) { cancelPick(); var m2 = document.getElementById('add-modal'); if (m2) m2.hidden = false; apMsg('已取消点选。', true); return; }
        closePanel(); closeBucket();
      }
    });
    renderBucketCount();
    buildPresets();
  }

  /* ===== 供账号/路线集模块调用的接口（NCTMap API） ===== */
  route.lastOrder = null;
  window.NCTMap = {
    getRouteIds: function () { return route.ids.slice(); },
    setRouteIds: function (ids) {
      route.ids = (Array.isArray(ids) ? ids : []).map(String);
      route.lastOrder = null; route.lastPlan = null;
      syncRouteSelectionUI();
      render();
    },
    getOrigin: function () { var el = document.getElementById('route-origin'); return el ? el.value : ''; },
    setOrigin: function (v) { var el = document.getElementById('route-origin'); if (el) el.value = v || ''; },
    setRouteMode: function (on) { setRouteMode(on); },
    openRoutePlanner: function () { openRouteDrawer(); },
    beginRouteSetSelection: function (target) { beginRouteSetSelection(target || null); },
    setTargetFolder: function (target) {
      route.targetFolder = target && target.id ? { id:String(target.id), name:String(target.name || '路线集') } : null;
      var ctx = document.getElementById('route-context-card');
      if (ctx) ctx.hidden = !route.targetFolder;
      syncRouteSelectionUI();
    },
    plan: function () { planRoute(); },
    getLastOrder: function () { return route.lastOrder ? route.lastOrder.slice() : null; },
    findPlace: function (id) { var p = findPlace(id); return p ? { id: p.id, name: p.name } : null; },
    getHistoryCount: function () { return routeHistory.length; },
    getMap: function () { return map; },
    openPlace: function (id) { var p = findPlace(id); if (p) openSpot(p); },
    setSearch: function (q) { var el = document.getElementById('search'); if (el) { el.value = q || ''; el.dispatchEvent(new Event('input', { bubbles: true })); } },
    roulette: function () { roulette(); }
  };

  document.addEventListener('DOMContentLoaded', function () {

    initMap();
    buildFilters();
    syncChipClasses();
    initSearch();
    initSidebarToggle();
    initRoute();
    initAddPlace();
    document.getElementById('clear-all').addEventListener('click', clearAll);
    // 注册筛选芯片 change 事件（分队 / 成员 / 类型 / 分类），保证点击立即筛选
    document.querySelectorAll('input[data-role="unit"], input[data-role="member"], input[data-role="type"], input[name="cat"]').forEach(function (c) {
      c.addEventListener('change', onFilterChange);
    });
    indexAll();
    render();
    initNeo();
    // 手机端「地图操作 / 页面浏览」切换
    var mmBtn = document.getElementById('map-mode-toggle');
    if (mmBtn) {
      mmBtn.addEventListener('click', function () {
        var on = document.body.classList.toggle('map-mode');
        mmBtn.textContent = on ? '✋ 返回浏览' : '📍 地图操作';
        mmBtn.classList.toggle('on', on);
      });
    }
  });
})();




/* 横屏/旋转时打卡清单默认收起，只保留 ❤️ 小按钮。 */
(function(){
  'use strict';
  function collapseBucketOnLandscape(){
    var d=document.getElementById('bucket-drawer');
    if(!d) return;
    d.classList.remove('open');
    d.setAttribute('aria-hidden','true');
  }
  window.addEventListener('orientationchange',function(){setTimeout(collapseBucketOnLandscape,250);});
  window.addEventListener('resize',function(){if(window.innerWidth>window.innerHeight)setTimeout(collapseBucketOnLandscape,120);});
  var mq=window.matchMedia&&window.matchMedia('(orientation: landscape)');
  if(mq&&mq.addEventListener)mq.addEventListener('change',collapseBucketOnLandscape);
})();
