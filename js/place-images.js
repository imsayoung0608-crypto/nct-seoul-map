/* Per-place images: store uploaded images in browser and attach them to PLACES. */
(function () {
  'use strict';
  var KEY = 'nct_place_images_xhs_v3';
  var XHS_KEY = 'nct_place_xhs_images_v1';
  var ITEM_KEY = 'nct_place_image_item_overrides_v1';
  var itemOverrides = {};
  try { itemOverrides = JSON.parse(localStorage.getItem(ITEM_KEY) || '{}') || {}; } catch (e) { itemOverrides = {}; }
  var xhsMap = {};
  try { xhsMap = JSON.parse(localStorage.getItem(XHS_KEY) || '{}') || {}; } catch (e) { xhsMap = {}; }
try { localStorage.removeItem('nct_place_images_v1'); localStorage.removeItem('nct_place_images_v2'); } catch (e) {}
  var imageMap = {};
  try { imageMap = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch (e) { imageMap = {}; }
  function applyImages() {
    var curated = window.NCT_PLACE_IMAGES || {};
    PLACES.forEach(function (p) {
      if (imageMap[p.id]) p.image = imageMap[p.id];
      var entry = curated[p.id];
      if (entry && Array.isArray(entry.images) && entry.images.length) p.images = entry.images.map(function(x){ return Object.assign({}, x); });
      if (xhsMap[p.id]) p.images = [Object.assign({}, xhsMap[p.id])].concat(p.images || []);
      p.images = (p.images || []).map(function(item){
        var sourceKey = item._sourceKey || item.src;
        var ov = itemOverrides[p.id + '|' + sourceKey];
        if (ov && ov.deleted) return null;
        item._sourceKey = sourceKey;
        if (ov && ov.src) { item.src = ov.src; item._edited = true; }
        return item;
      }).filter(Boolean);
    });
  }
  applyImages();
  function attachImageFallbacks(root) {
    (root || document).querySelectorAll('img[data-fallback]').forEach(function (img) {
      if (img.dataset.fallbackBound) return;
      img.dataset.fallbackBound = '1';
      img.addEventListener('error', function () {
        var fallback = img.getAttribute('data-fallback');
        if (!fallback || fallback === img.src) return;
        img.removeAttribute('data-fallback');
        img.src = fallback;
      });
    });
  }
  document.addEventListener('error', function (e) {
    var img = e.target;
    if (!img || img.tagName !== 'IMG' || !img.getAttribute) return;
    var fallback = img.getAttribute('data-fallback');
    if (!fallback || fallback === img.src) return;
    img.removeAttribute('data-fallback');
    img.src = fallback;
  }, true);
  function saveMap() { try { localStorage.setItem(KEY, JSON.stringify(imageMap)); return true; } catch (e) { return false; } }
  function saveXhs() { try { localStorage.setItem(XHS_KEY, JSON.stringify(xhsMap)); return true; } catch (e) { return false; } }
  function saveItemOverrides() { try { localStorage.setItem(ITEM_KEY, JSON.stringify(itemOverrides)); return true; } catch (e) { return false; } }
  function compressImage(file) {
    return new Promise(function (resolve, reject) {
      if (!file || !file.type || file.type.indexOf('image/') !== 0) return reject(new Error('请选择图片文件'));
      if (file.size > 10 * 1024 * 1024) return reject(new Error('图片不能超过 10MB'));
      var reader = new FileReader();
      reader.onerror = function () { reject(new Error('读取图片失败')); };
      reader.onload = function () {
        var img = new Image();
        img.onerror = function () { reject(new Error('图片格式无法识别')); };
        img.onload = function () {
          var max = 1400, scale = Math.min(1, max / Math.max(img.width, img.height));
          var canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(img.width * scale));
          canvas.height = Math.max(1, Math.round(img.height * scale));
          var ctx = canvas.getContext('2d');
          ctx.fillStyle = '#0d0d0d'; ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          resolve(canvas.toDataURL('image/jpeg', 0.82));
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }
  function notify(text) {
    var el = document.getElementById('dp-toast');
    if (el) { el.textContent = text; el.classList.add('show'); clearTimeout(notify.t); notify.t = setTimeout(function () { el.classList.remove('show'); }, 2200); }
    else { alert(text); }
  }
  document.addEventListener('DOMContentLoaded', function () {
    attachImageFallbacks(document);
    var input = document.getElementById('place-image-input');
    if (!input) { input = document.createElement('input'); input.type = 'file'; input.id = 'place-image-input'; input.accept = 'image/*'; input.hidden = true; document.body.appendChild(input); }
    var targetId = null;
    var itemTarget = null;
    function attachItemTools(root) {
      (root || document).querySelectorAll('.dp-gallery-item').forEach(function (fig) {
        var cap = fig.querySelector('figcaption');
        if (!cap || cap.querySelector('.dp-item-tools')) return;
        var placeId = fig.getAttribute('data-place-id');
        var source = fig.getAttribute('data-image-src');
        if (!placeId || !source) return;
        var box = document.createElement('div'); box.className = 'dp-item-tools';
        var replace = document.createElement('button'); replace.type = 'button'; replace.textContent = '换图'; replace.className = 'dp-item-edit';
        replace.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); itemTarget = { placeId: placeId, source: source }; targetId = null; input.value = ''; input.click(); });
        var del = document.createElement('button'); del.type = 'button'; del.textContent = '删除'; del.className = 'dp-item-delete';
        del.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); itemOverrides[placeId + '|' + source] = { deleted: true }; if (saveItemOverrides()) { notify('已删除这张图片，可通过“恢复全部图片”找回'); setTimeout(function () { location.reload(); }, 300); } });
        box.appendChild(replace); box.appendChild(del);
        if (fig.getAttribute('data-image-edited') === '1') {
          var restore = document.createElement('button'); restore.type = 'button'; restore.textContent = '恢复原图'; restore.className = 'dp-item-reset';
          restore.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); delete itemOverrides[placeId + '|' + source]; saveItemOverrides(); setTimeout(function () { location.reload(); }, 250); });
          box.appendChild(restore);
        }
        cap.appendChild(box);
      });
    }
    attachItemTools(document);
    document.addEventListener('nct:detail-rendered', function () { attachItemTools(document); });
    var toolsObserver = new MutationObserver(function () { attachItemTools(document); });
    var dpBody = document.getElementById('dp-body'); if (dpBody) toolsObserver.observe(dpBody, { childList: true, subtree: true });
    document.addEventListener('click', function (e) {
      var setBtn = e.target.closest ? e.target.closest('[data-place-image-id]') : null;
      if (setBtn) { targetId = setBtn.getAttribute('data-place-image-id'); input.value = ''; input.click(); return; }
      var xhsBtn = e.target.closest ? e.target.closest('[data-place-xhs-id]') : null;
      if (xhsBtn) {
        var xid = xhsBtn.getAttribute('data-place-xhs-id');
        var link = (window.prompt('粘贴小红书笔记链接，例如 https://www.xiaohongshu.com/explore/...') || '').trim();
        if (!link) return;
        if (!/^https?:\/\/(www\.)?(xiaohongshu\.com|xhslink\.cn)\//i.test(link)) { notify('请粘贴小红书或 xhslink 链接'); return; }
        notify('正在读取小红书公开笔记…');
        fetch('/api/xhs-preview?url=' + encodeURIComponent(link)).then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || '读取失败'); return j; }); }).then(function (j) {
          xhsMap[xid] = { src: j.image, original: j.image, title: j.title || '小红书笔记', source: j.source || link, provider: '小红书公开笔记', context: 'place', region: 'CN', language: 'zh', rights: '版权归原发布者；项目维护者已声明获授权' };
          if (!saveXhs()) throw new Error('浏览器存储失败');
          notify('小红书图片已导入，正在刷新…'); setTimeout(function () { location.reload(); }, 350);
        }).catch(function (err) { notify((err.message || '读取失败') + '；静态版请改为上传笔记截图'); });
        return;
      }
      var resetBtn = e.target.closest ? e.target.closest('[data-place-images-reset]') : null;
      if (resetBtn) {
        var resetId = resetBtn.getAttribute('data-place-images-reset');
        Object.keys(itemOverrides).forEach(function (k) { if (k.indexOf(resetId + '|') === 0) delete itemOverrides[k]; });
        saveItemOverrides(); notify('已恢复该地点的全部图片'); setTimeout(function () { location.reload(); }, 250); return;
      }
      var removeBtn = e.target.closest ? e.target.closest('[data-place-image-remove]') : null;
      if (removeBtn) {
        var id = removeBtn.getAttribute('data-place-image-remove');
        delete imageMap[id];
        var place = PLACES.filter(function (p) { return p.id === id; })[0];
        if (place) delete place.image;
        if (saveMap()) { notify('已移除地点图片'); setTimeout(function () { location.reload(); }, 250); }
        else { notify('移除图片失败'); }
      }
    });
    input.addEventListener('change', async function () {
      var file = input.files && input.files[0];
      if (!file) return;
      try {
        notify('正在压缩并保存图片…');
        var dataUrl = await compressImage(file);
        if (itemTarget) {
          itemOverrides[itemTarget.placeId + '|' + itemTarget.source] = { src: dataUrl };
          if (!saveItemOverrides()) throw new Error('浏览器存储空间不足，请换一张更小的图片');
          notify('这张图片已替换，正在刷新…');
          setTimeout(function () { location.reload(); }, 300);
          return;
        }
        if (!targetId) return;
        imageMap[targetId] = dataUrl;
        if (!saveMap()) { delete imageMap[targetId]; throw new Error('浏览器存储空间不足，请换一张更小的图片'); }
        var place = PLACES.filter(function (p) { return p.id === targetId; })[0];
        if (place) place.image = dataUrl;
        notify('图片已保存，正在刷新…');
        setTimeout(function () { location.reload(); }, 350);
      } catch (err) { notify(err.message || '图片保存失败'); }
    });
  });
  document.addEventListener('nct:detail-rendered', function () { attachImageFallbacks(document); });
})();

/* Manual person masking: overlay black rectangles over non-member people. */
(function () {
  'use strict';
  var KEY = 'nct_place_image_masks_v1';
  var masks = {};
  try { masks = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch (e) { masks = {}; }
  var current = null;
  function save() { try { localStorage.setItem(KEY, JSON.stringify(masks)); return true; } catch (e) { return false; } }
  function imageKey(placeId, src) { return placeId + '|' + src; }
  function rectHtml(r) { return '<span class="person-mask-rect" style="left:' + (r.x * 100) + '%;top:' + (r.y * 100) + '%;width:' + (r.w * 100) + '%;height:' + (r.h * 100) + '%"></span>'; }
  function apply(placeId) {
    document.querySelectorAll('.dp-gallery-item').forEach(function (fig) {
      var img = fig.querySelector('img'); if (!img) return;
      var key = imageKey(placeId, img.src); var rects = masks[key] || [];
      var wrap = img.parentElement; if (!wrap) return; wrap.classList.add('person-mask-image');
      var layer = wrap.querySelector('.person-mask-layer');
      if (!layer) { layer = document.createElement('span'); layer.className = 'person-mask-layer'; wrap.appendChild(layer); }
      layer.innerHTML = rects.map(rectHtml).join('');
      var reviewNeeded = fig.getAttribute('data-image-context') === 'member-related' && !Object.prototype.hasOwnProperty.call(masks, key);
      fig.classList.toggle('needs-person-review', reviewNeeded);
      var cover = wrap.querySelector('.person-review-cover');
      if (reviewNeeded && !cover) {
        cover = document.createElement('button'); cover.type = 'button'; cover.className = 'person-review-cover';
        cover.innerHTML = '<span>成员相关图片待审核</span><small>点击遮除画面中的非成员人物</small>';
        cover.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); openEditor(placeId, img.src, img.alt); });
        wrap.appendChild(cover);
      } else if (!reviewNeeded && cover) cover.remove();
      var cap = fig.querySelector('figcaption');
      if (cap && !cap.querySelector('[data-person-mask]')) {
        var b = document.createElement('button'); b.type = 'button'; b.className = 'person-mask-edit'; b.setAttribute('data-person-mask', '1'); b.textContent = rects.length ? '编辑人物遮挡（' + rects.length + '）' : '遮除非成员人物';
        b.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); openEditor(placeId, img.src, img.alt); });
        cap.appendChild(b);
      }
    });
  }
  function ensureModal() {
    var m = document.getElementById('person-mask-modal'); if (m) return m;
    m = document.createElement('div'); m.id = 'person-mask-modal'; m.className = 'person-mask-modal'; m.hidden = true;
    m.innerHTML = '<div class="person-mask-backdrop"></div><section class="person-mask-card glass" role="dialog" aria-modal="true"><button type="button" class="person-mask-close" aria-label="关闭">✕</button><div class="person-mask-kicker">IMAGE REVIEW</div><h3>遮除非成员人物</h3><p>在图片上拖动框选非成员人物。框选区域会以深色遮住，成员请勿框选。</p><div class="person-mask-image-wrap"><img class="person-mask-preview" alt="人物遮挡预览"><div class="person-mask-draw"></div></div><div class="person-mask-actions"><button type="button" data-mask-undo>撤销上一处</button><button type="button" data-mask-clear>清空</button><button type="button" class="primary" data-mask-save>保存遮挡</button></div><div class="person-mask-msg"></div></section>';
    document.body.appendChild(m); m.querySelector('.person-mask-close').onclick = close; m.querySelector('.person-mask-backdrop').onclick = close;
    m.querySelector('[data-mask-save]').onclick = function () { if (!current) return; masks[current.key] = current.rects.slice(); save(); apply(current.placeId); close(); };
    m.querySelector('[data-mask-undo]').onclick = function () { if (current) { current.rects.pop(); draw(); } };
    m.querySelector('[data-mask-clear]').onclick = function () { if (current) { current.rects = []; draw(); } };
    bindDraw(m); return m;
  }
  function draw() { var m=document.getElementById('person-mask-modal'); if(!m||!current)return; var layer=m.querySelector('.person-mask-draw'); layer.innerHTML=current.rects.map(rectHtml).join(''); }
  function bindDraw(m) {
    var layer=m.querySelector('.person-mask-draw'), start=null, preview=null;
    layer.addEventListener('pointerdown',function(e){if(!current)return;var r=layer.getBoundingClientRect();start={x:(e.clientX-r.left)/r.width,y:(e.clientY-r.top)/r.height};preview=document.createElement('span');preview.className='person-mask-rect preview';layer.appendChild(preview);layer.setPointerCapture(e.pointerId);});
    layer.addEventListener('pointermove',function(e){if(!start||!preview)return;var r=layer.getBoundingClientRect(),x=(e.clientX-r.left)/r.width,y=(e.clientY-r.top)/r.height;var a={x:Math.max(0,Math.min(start.x,x)),y:Math.max(0,Math.min(start.y,y)),w:Math.min(1,Math.abs(x-start.x)),h:Math.min(1,Math.abs(y-start.y))};preview.style.left=(a.x*100)+'%';preview.style.top=(a.y*100)+'%';preview.style.width=(a.w*100)+'%';preview.style.height=(a.h*100)+'%';});
    layer.addEventListener('pointerup',function(e){if(!start||!preview||!current)return;var r=layer.getBoundingClientRect(),x=(e.clientX-r.left)/r.width,y=(e.clientY-r.top)/r.height;var a={x:Math.max(0,Math.min(start.x,x)),y:Math.max(0,Math.min(start.y,y)),w:Math.min(1,Math.abs(x-start.x)),h:Math.min(1,Math.abs(y-start.y))};preview.remove();preview=null;start=null;if(a.w>.01&&a.h>.01){current.rects.push(a);draw();}});
  }
  function openEditor(placeId,src,alt) { var m=ensureModal(); var key=imageKey(placeId,src); current={placeId:placeId,key:key,rects:(masks[key]||[]).slice()}; m.querySelector('.person-mask-preview').src=src; m.querySelector('.person-mask-preview').alt=alt||''; m.hidden=false; requestAnimationFrame(function(){m.classList.add('open');draw();}); }
  function close(){var m=document.getElementById('person-mask-modal');if(!m)return;m.classList.remove('open');setTimeout(function(){m.hidden=true;},180);current=null;}
  document.addEventListener('nct:detail-rendered',function(e){var id=e.detail&&e.detail.placeId;if(id)setTimeout(function(){apply(id);},0);});
  document.addEventListener('DOMContentLoaded',function(){if(window.currentPlaceId)apply(window.currentPlaceId);});
})();
