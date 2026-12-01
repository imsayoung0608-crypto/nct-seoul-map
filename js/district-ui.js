/* Seoul district map selector, recommendations and drawer. */
(function(){
  'use strict';
  var REC_KEY='nct_district_recommend_v1';
  var recommend=true;try{var saved=localStorage.getItem(REC_KEY);if(saved!==null)recommend=saved==='1';}catch(e){}
  var geoLayer=null,activeLayer=null,activeProps=null,map=null;
  function $(id){return document.getElementById(id);}
  function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c];});}
  function placesIn(code){return (typeof PLACES!=='undefined'?PLACES:[]).filter(function(p){return p.districtCode===code;});}
  function score(p){return (p.members&&p.members.length?p.members.length*5:0)+(p.units&&p.units.length?p.units.length*2:0)+(p.category==='spot'?3:0)+(String(p.desc||'').indexOf('官方')>=0?4:0);}
  function buildChooser(){
    if($('district-chooser'))return;
    var wrap=document.createElement('div');wrap.id='district-chooser';wrap.className='district-chooser';wrap.hidden=true;
    var cards=SEOUL_DISTRICTS.features.slice().sort(function(a,b){return a.properties.code.localeCompare(b.properties.code);}).map(function(f){
      var p=f.properties,list=placesIn(p.code);
      return '<button type="button" class="district-card" data-district-code="'+esc(p.code)+'"><b>'+esc(p.zh)+'</b><small>'+esc(p.name)+' · '+esc(p.name_eng)+'</small><em>'+list.length+' 个 NCT 地点</em></button>';
    }).join('');
    wrap.innerHTML='<section class="district-chooser-card" role="dialog" aria-modal="true" aria-labelledby="district-chooser-title"><div class="district-chooser-head"><div><h2 id="district-chooser-title">首尔 25 区 · 区域导览</h2><p>点击行政区查看景点、美食、商场、游乐园与 NCT 热门地点推荐。</p></div><button type="button" class="district-close" aria-label="关闭">✕</button></div><div class="district-grid">'+cards+'</div></section>';
    document.body.appendChild(wrap);
    wrap.querySelector('.district-close').addEventListener('click',function(){wrap.hidden=true;});
    wrap.addEventListener('click',function(e){if(e.target===wrap)wrap.hidden=true;});
    wrap.addEventListener('click',function(e){var b=e.target.closest?e.target.closest('[data-district-code]'):null;if(!b)return;var f=featureByCode(b.getAttribute('data-district-code'));if(f){wrap.hidden=true;selectDistrict(f.properties);}});
  }
  function buildPanel(){
    if($('district-panel'))return;
    var a=document.createElement('aside');a.id='district-panel';a.className='district-panel';a.setAttribute('aria-hidden','true');
    a.innerHTML='<div class="district-panel-head"><button type="button" class="district-panel-close" aria-label="关闭">✕</button><span class="rd-eyebrow">SEOUL DISTRICT</span><h2 id="district-panel-title">首尔区域</h2><p id="district-panel-sub"></p></div><div class="district-panel-body" id="district-panel-body"></div>';
    document.body.appendChild(a);
    a.querySelector('.district-panel-close').addEventListener('click',closePanel);
  }
  function featureByCode(code){for(var i=0;i<SEOUL_DISTRICTS.features.length;i++)if(SEOUL_DISTRICTS.features[i].properties.code===code)return SEOUL_DISTRICTS.features[i];return null;}
  function closePanel(){var p=$('district-panel');if(p){p.classList.remove('open');p.setAttribute('aria-hidden','true');}}
  function selectDistrict(props,layer){
    if(!props)return;activeProps=props;if(layer){if(activeLayer&&activeLayer!==layer)geoLayer.resetStyle(activeLayer);activeLayer=layer;layer.setStyle({fillOpacity:.055,weight:2.6,color:'#c2f82c',opacity:.92});if(map)map.fitBounds(layer.getBounds(),{padding:[24,24]});}
    buildPanel();renderPanel();var panel=$('district-panel');panel.classList.add('open');panel.setAttribute('aria-hidden','false');
    if(window.NCTMap&&NCTMap.setSearch)NCTMap.setSearch(props.zh);
  }
  function renderPanel(){
    var p=activeProps,list=placesIn(p.code).slice().sort(function(a,b){return score(b)-score(a)||String(a.name).localeCompare(String(b.name));});
    $('district-panel-title').textContent=p.zh;
    $('district-panel-sub').textContent=p.name+' · '+p.name_eng+' · '+list.length+' 个已收录 NCT 地点';
    var h='';
    h+='<div class="district-rec-row"><span>系统热门推荐</span><label class="district-rec-toggle"><input id="district-rec-toggle" type="checkbox" '+(recommend?'checked':'')+'> 开启</label></div>';
    h+='<div class="district-highlights">'+(p.highlights||[]).map(function(x){return '<span>'+esc(x)+'</span>';}).join('')+'</div>';
    var cats={};list.forEach(function(x){var k=x.type||'其他';cats[k]=(cats[k]||0)+1;});
    h+='<div class="district-cat-row">';
    ['美食','咖啡','购物','官方周边','快闪','拍摄地','拍照打卡点','演出场地','展览'].forEach(function(k){if(cats[k])h+='<span>'+esc(k)+' '+cats[k]+'</span>';});
    h+='</div>';
    h+='<button type="button" class="district-filter-btn" id="district-clear-filter">清除区域筛选</button>';
    if(recommend){
      h+='<div class="district-section-title">🔥 本区热门推荐</div>';
      if(list.length){list.slice(0,5).forEach(function(place,i){var reason=place.members&&place.members.length?('成员到访 · '+place.members.length+' 人'):place.type;h+='<button type="button" class="district-rec-card" data-district-place="'+esc(place.id)+'"><span class="district-rank">'+String(i+1).padStart(2,'0')+'</span><span class="district-card-copy"><b>'+esc(place.name)+'</b><small>'+esc(reason)+' · '+esc(place.station||place.address||'位置约略')+'</small></span></button>';});}
      else h+='<div class="district-empty">该区域暂未收录 NCT 地点，可先查看上方区域亮点。</div>';
    }
    h+='<div class="district-section-title">📍 本区全部地点</div>';
    if(list.length)list.forEach(function(place){h+='<button type="button" class="district-place-card" data-district-place="'+esc(place.id)+'"><span class="district-card-copy"><b>'+esc(place.name)+'</b><small>'+esc(place.type)+' · '+esc(place.nameKo||'')+'</small></span></button>';});else h+='<div class="district-empty">暂无 NCT 相关地点。</div>';
    $('district-panel-body').innerHTML=h;
    var t=$('district-rec-toggle');if(t)t.addEventListener('change',function(){recommend=t.checked;try{localStorage.setItem(REC_KEY,recommend?'1':'0');}catch(e){}renderPanel();});
    var cf=$('district-clear-filter');if(cf)cf.addEventListener('click',function(){if(window.NCTMap&&NCTMap.setSearch)NCTMap.setSearch('');closePanel();});
    $('district-panel-body').querySelectorAll('[data-district-place]').forEach(function(b){b.addEventListener('click',function(){var id=b.getAttribute('data-district-place');closePanel();if(window.NCTMap&&NCTMap.openPlace)NCTMap.openPlace(id);});});
  }
  function addMapLayer(){
    if(geoLayer||!window.L||!window.NCTMap||!NCTMap.getMap)return;
    map=NCTMap.getMap();if(!map||map._loaded===false)return;
    if(!map.getPane('seoulDistricts')){var pane=map.createPane('seoulDistricts');pane.style.zIndex=430;}
    geoLayer=L.geoJSON(SEOUL_DISTRICTS,{pane:'seoulDistricts',style:function(f){return{color:'#84e82c',weight:1.1,opacity:.5,fillColor:'#84e82c',fillOpacity:0};},onEachFeature:function(f,layer){layer.bindTooltip(f.properties.zh+' · '+f.properties.name,{sticky:true,direction:'top'});layer.on('mouseover',function(){if(layer!==activeLayer)layer.setStyle({fillOpacity:.04,weight:1.8,opacity:.82});});layer.on('mouseout',function(){if(layer!==activeLayer)geoLayer.resetStyle(layer);});layer.on('click',function(e){selectDistrict(f.properties,layer);L.DomEvent.stopPropagation(e);});}}).addTo(map);
    var labelLayer=L.layerGroup().addTo(map);SEOUL_DISTRICTS.features.forEach(function(f){var b=L.geoJSON(f).getBounds().getCenter();L.marker(b,{interactive:false,keyboard:false,icon:L.divIcon({className:'district-label-wrap',html:'<span class="district-map-label">'+esc(f.properties.zh)+'</span>',iconSize:[58,18],iconAnchor:[29,9]})}).addTo(labelLayer);});
  }
  function boot(){
    var actions=document.querySelector('#topbar .tb-actions');
    if(actions&&!$('district-open-btn')){var b=document.createElement('button');b.id='district-open-btn';b.type='button';b.className='hbtn district-open-btn';b.innerHTML='🗺 <span class="hbtn-label">区域</span>';b.addEventListener('click',function(){buildChooser();$('district-chooser').hidden=false;});actions.insertBefore(b,actions.firstChild);}
    buildChooser();buildPanel();addMapLayer();if(!geoLayer)setTimeout(boot,350);
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot);else boot();
})();
