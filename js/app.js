(function(){
"use strict";
var $=function(s,r){return (r||document).querySelector(s)};
var $$=function(s,r){return Array.prototype.slice.call((r||document).querySelectorAll(s))};
var MIN_ORDER=100000, FREE_FROM=500000, DELIVERY_FEE=20000;
var MENU=window.MENU||{categories:[],products:[]};
var byId={}; MENU.products.forEach(function(p){byId[p.id]=p});
var catById={}; MENU.categories.forEach(function(c){catById[c.id]=c});
function load(k,d){try{var v=localStorage.getItem(k);return v?JSON.parse(v):d}catch(e){return d}}
function save(k,v){try{localStorage.setItem(k,JSON.stringify(v))}catch(e){}}
var LANG=localStorage.getItem('skatert_lang')||null;
var cart=load('skatert_cart',{});
Object.keys(cart).forEach(function(k){if(!byId[k]||!(cart[k]>0))delete cart[k]});
var profile=load('skatert_profile',{name:'',phone:''});
var orders=load('skatert_orders',[]);
var serverOrders=null, lastSuccessOrder=null;
var addressText=localStorage.getItem('skatert_address')||'';
var mapCoords=null, returnTo='checkout';
var currentCategory='all', searchQuery='', currentView='menu', currentProduct=null;
var phonePrefix='+84', phoneDigits='';
var timeMode='asap', payMode='cash', changeChoice=null;
function curLang(){return LANG||'ru'}
function t(k,vars){var s=(window.I18N[curLang()]&&I18N[curLang()][k])||I18N.ru[k]||k;if(vars)Object.keys(vars).forEach(function(x){s=s.replace('{'+x+'}',vars[x])});return s}
function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})}
function loc(o){if(!o)return'';return o[curLang()]||o.ru||o.en||o.vi||''}
function fmt(v){v=Math.round(v);return v>=1000?(Math.round(v/1000)+'k ₫'):v+' ₫'}
function fmtFull(v){return String(Math.round(Number(v)||0)).replace(/\B(?=(\d{3})+(?!\d))/g,' ')}
function itemsText(n){var k=n===1?'items_one':(curLang()==='ru'&&n>1&&n<5?'items_few':'items_many');if(curLang()==='ru'&&n>=5)k='items_many';return t(k,{n:n})}
function cartEntries(){return Object.keys(cart).map(function(id){return{id:id,qty:cart[id],p:byId[id]}}).filter(function(e){return e.p})}
function cartCount(){return cartEntries().reduce(function(a,e){return a+e.qty},0)}
function cartSubtotal(){return cartEntries().reduce(function(a,e){return a+e.qty*e.p.price_vnd},0)}
function deliveryFee(sub){return sub>=FREE_FROM?0:DELIVERY_FEE}
function stockMax(p){return typeof p.stock==='number'?p.stock:Infinity}
/* Дананг — UTC+7 круглый год (DST во Вьетнаме нет). Слоты и «как можно
   скорее» считаем по времени ресторана, а не по таймзоне телефона. */
var TZ_OFFSET_MS=7*60*60*1000;
function vnParts(ms){var d=new Date(ms+TZ_OFFSET_MS);return{y:d.getUTCFullYear(),mo:d.getUTCMonth(),d:d.getUTCDate(),h:d.getUTCHours(),mi:d.getUTCMinutes()}}
function vnDateFromParts(y,mo,d,h,mi){return new Date(Date.UTC(y,mo,d,h,mi,0,0)-TZ_OFFSET_MS)}
function toast(msg){var el=$('#toast');el.textContent=msg;el.classList.remove('hidden');clearTimeout(el._t);el._t=setTimeout(function(){el.classList.add('hidden')},2200)}
function ask(msg,cb){var wa=window.Telegram&&Telegram.WebApp;if(wa&&wa.showConfirm){wa.showConfirm(msg,cb)}else{cb(window.confirm(msg))}}
/* тема и Telegram */
function applyThemeParams(tp,scheme){
  var root=document.documentElement;root.dataset.theme=scheme==='light'?'light':'dark';
  if(!tp)return;
  var map={'--bg':tp.bg_color,'--bg2':tp.secondary_bg_color,'--card':tp.secondary_bg_color||tp.section_bg_color,'--card2':tp.secondary_bg_color,'--input':tp.secondary_bg_color,'--text':tp.text_color,'--hint':tp.hint_color,'--accent':tp.button_color||tp.link_color};
  Object.keys(map).forEach(function(k){if(map[k])root.style.setProperty(k,map[k])});
}
function initTelegram(){
  var wa=window.Telegram&&Telegram.WebApp;
  if(!wa){document.documentElement.dataset.theme=window.matchMedia('(prefers-color-scheme: light)').matches?'light':'dark';return}
  try{wa.ready();wa.expand()}catch(e){}
  var u=wa.initDataUnsafe&&wa.initDataUnsafe.user;
  if(u){if(!profile.name)profile.name=((u.first_name||'')+' '+(u.last_name||'')).trim();if(!LANG&&u.language_code&&I18N[u.language_code])LANG=u.language_code}
  applyThemeParams(wa.themeParams,wa.colorScheme);
  if(wa.onEvent)wa.onEvent('themeChanged',function(){applyThemeParams(wa.themeParams,wa.colorScheme)});
}
/* навигация */
function showView(name){
  currentView=name;
  $$('.view').forEach(function(v){v.classList.remove('active')});
  var el=$('#view-'+name);if(el)el.classList.add('active');
  $$('.tab').forEach(function(b){b.classList.toggle('sel',b.dataset.tab===name)});
  $('.tabbar').classList.toggle('hidden',name==='map');
  if(name==='checkout')renderCheckout();
  if(name==='cart')renderCart();
  if(name==='profile')renderProfile();
  renderCartBar();window.scrollTo(0,0);
}
$$('.tab').forEach(function(b){b.addEventListener('click',function(){
  if(b.dataset.tab==='menu'){showHome()}
  showView(b.dataset.tab);
})});
function showHome(){$('#homeView').classList.remove('hidden');$('#catView').classList.add('hidden');currentCategory='all'}
/* язык */
function applyI18n(){
  document.documentElement.lang=curLang();
  $$('[data-i18n]').forEach(function(el){el.textContent=t(el.getAttribute('data-i18n'))});
  $$('[data-i18n-ph]').forEach(function(el){el.placeholder=t(el.getAttribute('data-i18n-ph'))});
  $$('#pfLangRow .langpill').forEach(function(b){b.classList.toggle('sel',b.dataset.lang===curLang())});
}
function setLang(l){LANG=l;localStorage.setItem('skatert_lang',l);$('#langBack').classList.add('hidden');applyI18n();renderAll()}
$$('#langBack [data-lang], #pfLangRow [data-lang]').forEach(function(b){b.addEventListener('click',function(){setLang(b.dataset.lang)})});
/* главная */
function catImage(c){var p=MENU.products.filter(function(x){return x.category_id===c.id&&x.is_available})[0]||MENU.products.filter(function(x){return x.category_id===c.id})[0];return p?p.image:''}
function renderTiles(){
  var box=$('#catTiles');box.innerHTML='';
  var promo=document.createElement('button');promo.type='button';promo.className='tile promo-tile';
  promo.innerHTML='<div class="timg"><span class="promo-word">'+esc(t('promo').toUpperCase())+'!</span></div><div class="tlabel">🔥 '+esc(t('promo').toUpperCase())+'</div>';
  promo.addEventListener('click',function(){openCategory('promo')});box.appendChild(promo);
  MENU.categories.forEach(function(c){
    var b=document.createElement('button');b.type='button';b.className='tile';
    b.innerHTML='<div class="timg"><span class="emoji-fallback">'+esc(c.icon||'🍽️')+'</span><img src="'+esc(catImage(c)||'')+'" alt="" onerror="this.remove()"></div><div class="tlabel">'+esc(loc(c.name))+'</div>';
    b.addEventListener('click',function(){openCategory(c.id)});box.appendChild(b);
  });
}
function openCategory(id){
  currentCategory=id;$('#homeView').classList.add('hidden');$('#catView').classList.remove('hidden');
  $('#searchInput').value=searchQuery;renderPills();renderGrid();showView('menu');
}
function renderPills(){
  var box=$('#catPills');box.innerHTML='<button class="pill backp" id="pillBack" type="button">←</button>';
  var mk=function(id,label){var b=document.createElement('button');b.type='button';b.className='pill'+(currentCategory===id?' sel':'');b.textContent=label;b.addEventListener('click',function(){openCategory(id)});box.appendChild(b)};
  mk('all',t('all'));mk('promo','🔥 '+t('promo'));
  MENU.categories.forEach(function(c){mk(c.id,loc(c.name).toUpperCase())});
  var back=$('#pillBack');if(back)back.addEventListener('click',function(){searchQuery='';$('#searchInput').value='';showHome();renderCartBar()});
}
function filtered(){
  var list=MENU.products.slice();
  if(currentCategory==='promo')list=list.filter(function(p){return p.is_promo});
  else if(currentCategory!=='all')list=list.filter(function(p){return p.category_id===currentCategory});
  if(searchQuery){var q=searchQuery.toLowerCase();list=list.filter(function(p){return (loc(p.name)+' '+p.name.ru).toLowerCase().indexOf(q)>=0})}
  return list;
}
function renderGrid(){
  var list=filtered(),title;
  if(currentCategory==='promo')title='🔥 '+t('promo');
  else if(currentCategory==='all')title=t('all');
  else title=loc(catById[currentCategory].name).toUpperCase();
  $('#catTitle').textContent=title;$('#catCount').textContent=itemsText(list.length);
  var grid=$('#productGrid');
  if(!list.length){grid.innerHTML='<p class="hint">'+esc(t('nothing_found'))+'</p>';return}
  grid.innerHTML=list.map(function(p){
    var inCart=cart[p.id]>0, avail=p.is_available&&p.stock!==0;
    var badge=p.is_promo?'<span class="badge promo">'+esc(t('promo').toUpperCase())+'</span>':(!avail?'<span class="badge out">'+esc(t('temporarily'))+'</span>':'');
    var old=p.old_price_vnd?'<span class="old">'+esc(fmt(p.old_price_vnd))+'</span>':'';
    var btn=avail?('<button class="addbtn'+(inCart?' done':'')+'" data-add="'+p.id+'" type="button" aria-label="add">'+(inCart?'✓':'+')+'</button>'):'';
    var icon=(catById[p.category_id]||{}).icon||'🍽️';
    return '<article class="pcard'+(p.is_promo&&inCart?' promo-on':'')+(!avail?' unavail':'')+'" data-open="'+p.id+'">'
      +'<div class="pimg"><span class="emoji-fallback">'+esc(icon)+'</span><img src="'+esc(p.image||'')+'" alt="" onerror="this.remove()">'+badge+'</div>'
      +'<div class="pmeta"><div class="pname">'+esc(loc(p.name))+'</div><div class="pprice">'+old+esc(fmt(p.price_vnd))+'</div><div class="punit">'+esc(p.portion)+'</div>'+btn+'</div></article>';
  }).join('');
}
$('#productGrid').addEventListener('click',function(e){
  var add=e.target.closest('[data-add]');
  if(add){addToCart(add.getAttribute('data-add'),1);return}
  var card=e.target.closest('[data-open]');if(card)openProduct(card.getAttribute('data-open'));
});
$('#searchInput').addEventListener('input',function(e){
  searchQuery=e.target.value.trim();
  if(searchQuery&&$('#homeView')&&!$('#homeView').classList.contains('hidden')){currentCategory='all';$('#homeView').classList.add('hidden');$('#catView').classList.remove('hidden');renderPills()}
  if(!$('#catView').classList.contains('hidden'))renderGrid();
});
$('#headCartBtn').addEventListener('click',function(){showView('cart')});
$('#floatCart').addEventListener('click',function(){showView('cart')});
/* адрес на главной */
function renderAddrBanner(){$('#addrBanner').classList.toggle('hidden',!!addressText||sessionStorage.getItem('skatert_skip_addr')==='1')}
$('#addrLater').addEventListener('click',function(){sessionStorage.setItem('skatert_skip_addr','1');renderAddrBanner()});
$('#addrChoose').addEventListener('click',function(){openMap('menu')});
/* товар */
function openProduct(id){
  var p=byId[id];if(!p)return;currentProduct=id;
  $('#psName').textContent=loc(p.name);
  $('#psDesc').textContent=loc(p.description);
  $('#psEmoji').textContent=(catById[p.category_id]||{}).icon||'🍽️';
  var img=$('#psImg');img.style.display='';img.onerror=function(){img.style.display='none'};img.src=p.image||'';img.alt=loc(p.name);
  var badge=$('#psPromo');badge.classList.toggle('hidden',!p.is_promo);badge.textContent=t('promo').toUpperCase()+'!';
  var left=$('#psLeft');var low=typeof p.stock==='number'&&p.stock>0&&p.stock<=5;
  left.classList.toggle('hidden',!low);if(low)left.textContent=t('left_n',{n:p.stock});
  $('#psPrice').innerHTML=(p.old_price_vnd?'<span class="old" style="color:var(--hint);text-decoration:line-through;font-size:14px;margin-right:6px">'+esc(fmt(p.old_price_vnd))+'</span>':'')+esc(p.portion+' — '+fmt(p.price_vnd));
  renderProductAction();$('#productBack').classList.remove('hidden');
}
function renderProductAction(){
  var p=byId[currentProduct],box=$('#psAction'),qty=cart[p.id]||0;
  if(!p.is_available||p.stock===0){box.innerHTML='<button class="btn dark" disabled type="button">'+esc(t('temporarily'))+'</button>';return}
  if(!qty){box.innerHTML='<button class="btn yellow" id="psAdd" type="button">+ '+esc(t('add'))+'</button>';$('#psAdd').addEventListener('click',function(){addToCart(p.id,1)});return}
  box.innerHTML='<div class="stepper"><button id="psMinus" type="button">−</button><b>'+qty+'</b><button id="psPlus" type="button" '+(qty>=stockMax(p)?'disabled':'')+'>+</button></div>';
  $('#psMinus').addEventListener('click',function(){setQty(p.id,qty-1)});
  var pl=$('#psPlus');if(pl)pl.addEventListener('click',function(){addToCart(p.id,1)});
}
function closeProduct(){$('#productBack').classList.add('hidden')}
$('#psClose').addEventListener('click',closeProduct);
$('#productBack').addEventListener('click',function(e){if(e.target.id==='productBack')closeProduct()});
/* корзина */
function addToCart(id,n){
  var p=byId[id];var next=(cart[id]||0)+n;
  if(next>stockMax(p)){toast(t('of_n',{n:stockMax(p)}));next=stockMax(p)}
  if(next<=0)delete cart[id];else cart[id]=next;
  save('skatert_cart',cart);refreshAfterCart();
}
function setQty(id,q){if(q<=0)delete cart[id];else cart[id]=Math.min(q,stockMax(byId[id]));save('skatert_cart',cart);refreshAfterCart()}
function refreshAfterCart(){renderCart();renderCartBar();if(currentView==='menu'&&!$('#catView').classList.contains('hidden'))renderGrid();if(currentProduct&&!$('#productBack').classList.contains('hidden'))renderProductAction()}
function applyCatalog(fresh){
  if(!fresh||!fresh.products||!fresh.products.length)return false;
  MENU=fresh;
  byId={};MENU.products.forEach(function(p){byId[p.id]=p});
  catById={};MENU.categories.forEach(function(c){catById[c.id]=c});
  return true;
}
/* После обновления каталога убираем из корзины то, что стало недоступно,
   и урезаем количество до остатка. Возвращает списки изменений для тоста. */
function reconcileCart(){
  var removed=[],reduced=[];
  Object.keys(cart).forEach(function(id){
    var p=byId[id];
    if(!p){delete cart[id];removed.push(id);return}
    if(!p.is_available||p.stock===0){delete cart[id];removed.push(loc(p.name));return}
    if(typeof p.stock==='number'&&cart[id]>p.stock){
      reduced.push(loc(p.name)+' ×'+p.stock);
      cart[id]=p.stock;
      if(cart[id]<=0)delete cart[id];
    }
  });
  if(removed.length||reduced.length){save('skatert_cart',cart);refreshAfterCart()}
  return {removed:removed,reduced:reduced};
}
function notifyCartReconcile(rec){
  if(!rec)return;
  if(rec.removed.length){toast(t('cart_cleaned'));return}
  if(rec.reduced.length)toast(t('cart_reduced',{items:rec.reduced.join(', ')}));
}
function reloadCatalogAndReconcile(){
  var api=window.SkatertAPI;
  if(!api||!api.enabled)return;
  api.loadCatalog().then(function(fresh){
    if(!applyCatalog(fresh))return;
    var rec=reconcileCart();
    renderAll();
    if(currentView==='checkout')renderCheckout();
    notifyCartReconcile(rec);
  }).catch(function(e){console.error('catalog reload failed',e)});
}
function orderErrorMessage(code){
  var map={
    item_unavailable:'item_gone',item_out_of_stock:'item_gone',below_minimum:'err_below_minimum',
    bad_change:'err_bad_change',bad_phone:'err_bad_phone',bad_address:'err_bad_address',
    bad_slot:'err_bad_slot',slot_too_soon:'err_slot_too_soon',slot_not_aligned:'err_bad_slot',
    slot_out_of_hours:'err_slot_out_of_hours',slot_too_far:'err_slot_too_far',
    asap_closed:'err_asap_closed',empty_items:'cart_empty'
  };
  return t(map[code]||'order_failed');
}
function renderCartBar(){
  var n=cartCount(),sub=cartSubtotal();
  $('#headCartCount').textContent=n;
  $('#headCartBtn').classList.toggle('hidden',!(n>0));
  var fc=$('#floatCart');var show=n>0&&currentView==='menu';
  fc.classList.toggle('hidden',!show);
  if(n>0){$('#floatCount').textContent=n;$('#floatText').textContent=cartEntries().map(function(e){return loc(e.p.name)+' ×'+e.qty}).join(', ')+' • '+fmt(sub)}
}
function renderCart(){
  var entries=cartEntries(),sub=cartSubtotal();
  $('#cartEmpty').classList.toggle('hidden',entries.length>0);
  $('#cartFull').classList.toggle('hidden',entries.length===0);
  if(!entries.length)return;
  $('#cartItems').innerHTML=entries.map(function(e){
    var p=e.p,maxed=e.qty>=stockMax(p),icon=(catById[p.category_id]||{}).icon||'🍽️';
    return '<div class="citem"><div class="cimg"><span class="emoji-fallback" style="font-size:36px">'+esc(icon)+'</span><img src="'+esc(p.image||'')+'" alt="" onerror="this.remove()"></div>'
      +'<div class="cinfo"><div class="cname">'+esc(loc(p.name))+'</div><div class="cweight">'+esc(p.portion)+'</div><div class="cprice">'+esc(fmt(p.price_vnd))+'</div></div>'
      +'<div class="cctrl"><button class="plusbtn" data-plus="'+p.id+'" type="button" '+(maxed?'disabled':'')+'>+</button><span class="qty">'+e.qty+'</span>'
      +(typeof p.stock==='number'?'<span class="limit">'+esc(t('of_n',{n:p.stock}))+'</span>':'')
      +'<button class="trashbtn" data-trash="'+p.id+'" type="button" aria-label="remove">🗑️</button></div></div>';
  }).join('');
  $('#cartSubtotal').textContent=fmt(sub);$('#cartTotal').textContent=fmt(sub);
  var hint=$('#cartHint');
  if(sub<MIN_ORDER){hint.textContent=t('min_hint',{x:fmt(MIN_ORDER-sub)});hint.className='hint warn'}
  else if(sub<FREE_FROM){hint.textContent=t('free_hint',{x:fmt(FREE_FROM-sub)});hint.className='hint'}
  else{hint.textContent=t('free_delivery');hint.className='hint'}
  $('#toCheckout').disabled=sub<MIN_ORDER;
}
$('#cartItems').addEventListener('click',function(e){
  var plus=e.target.closest('[data-plus]'),trash=e.target.closest('[data-trash]');
  if(plus)addToCart(plus.getAttribute('data-plus'),1);
  if(trash)setQty(trash.getAttribute('data-trash'),0);
});
$('#clearCart').addEventListener('click',function(){ask(t('confirm_clear'),function(ok){if(ok){cart={};save('skatert_cart',cart);refreshAfterCart()}})});
$('#emptyToMenu').addEventListener('click',function(){showHome();showView('menu')});
$('#toCheckout').addEventListener('click',function(){if(cartSubtotal()>=MIN_ORDER)showView('checkout')});
/* оформление */
function parsePhoneToDigits(){
  var d=(profile.phone||'').replace(/\D/g,'');
  if(phonePrefix==='+7'){
    if(d.indexOf('84')===0)d=d.slice(2);
    if(d.length>10&&d.indexOf('8')===0)d=d.slice(1);
    if(d.length>10&&d.indexOf('7')===0)d=d.slice(1);
  }else{
    if(d.indexOf('84')===0)d=d.slice(2);
    else if(d.length>10&&d.indexOf('7')===0)d=d.slice(1);
    else if(d.indexOf('0')===0)d=d.slice(1);
  }
  phoneDigits=d.slice(0,phonePrefix==='+7'?10:9);
}
/* Приводим ввод из профиля к формату сервера: +84 и 9 цифр или +7 и 10 цифр.
   Понимаем пробелы, скобки, +84/84, +7/7/8 и ведущий 0. */
function normalizePhone(raw){
  var s=String(raw||'').trim();
  var d=s.replace(/\D/g,'');
  if(!d)return '';
  if(/^\+?84/.test(s)||d.indexOf('84')===0){d=d.replace(/^84/,'');return d?'+84'+d.slice(0,9):''}
  if(/^\+?7/.test(s)){if(d.length>10&&d.charAt(0)==='7')d=d.slice(1);return '+7'+d.slice(0,10)}
  if(d.length===11&&d.charAt(0)==='8'){d=d.slice(1);return '+7'+d.slice(0,10)}
  if(d.charAt(0)==='0'){d=d.slice(1);return d?'+84'+d.slice(0,9):''}
  if(d.length===10)return '+7'+d;
  return d?'+84'+d.slice(0,9):'';
}
function renderPhoneDigits(){
  var len=phonePrefix==='+7'?10:9,box=$('#phoneDigits');box.innerHTML='';
  for(var i=0;i<len;i++){(function(i){
    var inp=document.createElement('input');inp.inputMode='numeric';inp.maxLength=1;inp.value=phoneDigits[i]||'';inp.setAttribute('aria-label','digit '+(i+1));
    inp.addEventListener('input',function(){
      inp.value=inp.value.replace(/\D/g,'').slice(-1);
      var arr=phoneDigits.split('');arr[i]=inp.value;phoneDigits=arr.join('').replace(/\s+/g,'');
      if(inp.value&&box.children[i+1])box.children[i+1].focus();
      validateCheckout();
    });
    inp.addEventListener('keydown',function(e){
      if(e.key==='Backspace'&&!inp.value&&box.children[i-1]){box.children[i-1].focus()}
    });
    box.appendChild(inp);
  })(i)}
  $('#phonePrefix').textContent=phonePrefix;
}
$('#phonePrefix').addEventListener('click',function(){
  phonePrefix=phonePrefix==='+84'?'+7':'+84';parsePhoneToDigits();renderPhoneDigits();validateCheckout();
});
function slotOptions(){
  var out=[],now=Date.now(),base=vnParts(now);
  for(var d=0;d<2;d++){for(var m=11*60;m<=23*60;m+=30){
    var dt=vnDateFromParts(base.y,base.mo,base.d+d,Math.floor(m/60),m%60);
    if(dt.getTime()<now+60*60000)continue;
    var p=vnParts(dt.getTime());
    var hh=('0'+p.h).slice(-2),mm=('0'+p.mi).slice(-2);
    out.push({value:dt.toISOString(),label:(d===0?t('today'):t('tomorrow'))+' '+hh+':'+mm});
  }}
  return out;
}
function renderSlots(){
  var sel=$('#slotSelect'),prev=sel.value,opts=slotOptions();
  sel.innerHTML=opts.map(function(o){return '<option value="'+esc(o.value)+'">'+esc(o.label)+'</option>'}).join('');
  if(prev&&opts.some(function(o){return o.value===prev}))sel.value=prev;
}
function asapAvailable(){var p=vnParts(Date.now()),m=p.h*60+p.mi;return m>=10*60&&m<22*60}
function syncTimeUI(){
  $$('#timeSeg .seg').forEach(function(b){b.classList.toggle('sel',b.dataset.mode===timeMode)});
  var asapBtn=$('#timeSeg [data-mode="asap"]');
  var avail=asapAvailable();
  asapBtn.disabled=!avail;asapBtn.style.opacity=avail?'1':'.45';
  $('#asapClosedHint').classList.toggle('hidden',avail);
  if(!avail&&timeMode==='asap')timeMode='slot';
  $('#slotSelect').classList.toggle('hidden',timeMode!=='slot');
  if(timeMode==='slot'&&!$('#slotSelect').options.length)renderSlots();
}
$('#timeSeg').addEventListener('click',function(e){
  var b=e.target.closest('[data-mode]');if(!b||b.disabled)return;
  timeMode=b.dataset.mode;if(timeMode==='slot')renderSlots();syncTimeUI();validateCheckout();
});
function syncPayUI(){
  $$('#paySeg .seg').forEach(function(b){b.classList.toggle('sel',b.dataset.pay===payMode)});
  $('#changeBox').classList.toggle('hidden',payMode!=='cash');
  $('#qrHint').classList.toggle('hidden',payMode!=='qr');
}
$('#paySeg').addEventListener('click',function(e){
  var b=e.target.closest('[data-pay]');if(!b)return;payMode=b.dataset.pay;syncPayUI();validateCheckout();
});
$('#changeChips').addEventListener('click',function(e){
  var b=e.target.closest('[data-change]');if(!b)return;
  changeChoice=b.dataset.change;$('#changeCustom').value='';
  $$('#changeChips .chip').forEach(function(c){c.classList.toggle('sel',c===b)});validateCheckout();
});
$('#changeCustom').addEventListener('input',function(e){
  var v=parseInt(e.target.value,10);
  changeChoice=isNaN(v)?null:String(v);
  $$('#changeChips .chip').forEach(function(c){c.classList.remove('sel')});validateCheckout();
});
function changeAmount(total){
  if(payMode!=='cash')return null;
  if(changeChoice==='none')return 0;
  if(changeChoice){var v=parseInt(changeChoice,10);return isNaN(v)?null:v}
  return null;
}
/* QR-оплата: публичные реквизиты и статичный QR берутся из window.PAYMENT_CONFIG
   (js/config.js). Автоматической проверки платежа нет: статус оплаты вручную
   выставляет оператор в админке, клиент получает подтверждение через notify-status. */
function paymentConfig(){return window.PAYMENT_CONFIG||{}}
function paymentRef(order){return 'SKATERT-'+order.num}
function fallbackCopyText(text,done){
  var ta=document.createElement('textarea');
  ta.value=text;ta.setAttribute('readonly','');ta.style.position='fixed';ta.style.opacity='0';
  document.body.appendChild(ta);ta.select();
  try{document.execCommand('copy')}catch(e){}
  document.body.removeChild(ta);done();
}
function copyPaymentText(text){
  var done=function(){toast(t('copied'))};
  if(navigator.clipboard&&navigator.clipboard.writeText){
    navigator.clipboard.writeText(text).then(done,function(){fallbackCopyText(text,done)});
  }else fallbackCopyText(text,done);
}
function qrCopyButton(value){
  return '<button class="copy-btn" type="button" data-copy="'+esc(String(value))+'">'+esc(t('copy'))+'</button>';
}
function qrPaymentHtml(order,inHistory){
  if(!order||order.payMode!=='qr')return '';
  var cfg=paymentConfig(),ref=paymentRef(order),amount=Math.round(Number(order.total)||0);
  var payStatus=order.paymentStatus||'pending';
  if(order.status==='cancelled'){
    return payStatus==='paid'
      ? '<div class="qr-panel"><h3>📱 '+esc(t('qr_pay_title'))+'</h3><p class="qr-note">'+esc(t('qr_cancelled_paid'))+'</p></div>'
      : '';
  }
  if(payStatus==='paid'){
    return inHistory
      ? '<p class="qr-paid-note">✅ '+esc(t('qr_paid'))+'</p>'
      : '<div class="qr-panel"><h3>📱 '+esc(t('qr_pay_title'))+'</h3><p class="qr-paid-note">✅ '+esc(t('qr_paid'))+'</p></div>';
  }
  var hasDetails=!!(cfg.bankName||cfg.accountNumber||cfg.accountHolder);
  var imageHtml=cfg.qrImageUrl
    ? '<div class="qr-image-wrap"><img class="qr-image" src="'+esc(cfg.qrImageUrl)+'" alt="VietQR"><div class="qr-placeholder hidden">📱<br>'+esc(t('qr_static_missing'))+'</div></div>'
    : '<div class="qr-placeholder">📱<br>'+esc(t('qr_static_missing'))+'</div>';
  var rows=''
    +'<div class="qr-row"><span>'+esc(t('qr_pay_amount'))+'</span><span><b>'+esc(fmtFull(amount))+' ₫</b> '+qrCopyButton(amount)+'</span></div>'
    +'<div class="qr-row"><span>'+esc(t('qr_pay_comment'))+'</span><span><b>'+esc(ref)+'</b> '+qrCopyButton(ref)+'</span></div>';
  if(cfg.bankName)rows+='<div class="qr-row"><span>'+esc(t('qr_pay_bank'))+'</span><b>'+esc(cfg.bankName)+'</b></div>';
  if(cfg.accountNumber)rows+='<div class="qr-row"><span>'+esc(t('qr_pay_account'))+'</span><span><b>'+esc(cfg.accountNumber)+'</b> '+qrCopyButton(cfg.accountNumber)+'</span></div>';
  if(cfg.accountHolder)rows+='<div class="qr-row"><span>'+esc(t('qr_pay_holder'))+'</span><b>'+esc(cfg.accountHolder)+'</b></div>';
  var support=cfg.supportUrl?'<a class="btn dark bigbtn" href="'+esc(cfg.supportUrl)+'" target="_blank" rel="noopener">💬 '+esc(t('support'))+'</a>':'';
  return '<section class="qr-panel"><h3>📱 '+esc(t('qr_pay_title'))+'</h3>'
    +(cfg.isTest?'<span class="qr-test-badge">'+esc(t('qr_test_notice'))+'</span>':'')
    +imageHtml+'<div class="qr-rows">'+rows+'</div>'
    +(!hasDetails?'<p class="qr-note">'+esc(t('qr_details_missing'))+'</p>':'')
    +'<p class="qr-note">'+esc(t('qr_instruction'))+'</p>'+support+'</section>';
}
function bindQrPanel(scope){
  if(!scope)return;
  $$('[data-copy]',scope).forEach(function(b){
    b.addEventListener('click',function(){copyPaymentText(b.getAttribute('data-copy'))});
  });
  $$('.qr-image',scope).forEach(function(img){
    var fallback=function(){
      img.classList.add('hidden');
      var wrap=img.closest('.qr-image-wrap');
      var ph=wrap?wrap.querySelector('.qr-placeholder'):null;if(ph)ph.classList.remove('hidden');
    };
    if(img.complete&&img.naturalWidth===0)fallback();else img.addEventListener('error',fallback);
  });
}
function renderSuccessPayment(){
  var box=$('#successPayment');if(!box)return;
  if(lastSuccessOrder){
    $('#successText').textContent=lastSuccessOrder.payMode==='qr'
      ? t('order_text_qr',{n:lastSuccessOrder.num,total:fmt(lastSuccessOrder.total),ref:paymentRef(lastSuccessOrder)})
      : t('order_text',{n:lastSuccessOrder.num,total:fmt(lastSuccessOrder.total)});
  }
  box.innerHTML=lastSuccessOrder?qrPaymentHtml(lastSuccessOrder,false):'';
  bindQrPanel(box);
}
function renderCheckout(){
  $('#coAddress').value=addressText;
  if(!phoneDigits)parsePhoneToDigits();
  renderPhoneDigits();renderSlots();syncTimeUI();syncPayUI();
  var sub=cartSubtotal(),fee=deliveryFee(sub);
  $('#coSubtotal').textContent=fmt(sub);
  $('#coDelivery').textContent=fee===0?t('free_delivery'):fmt(fee);
  $('#coTotal').textContent=fmt(sub+fee);
  validateCheckout();
}
function validateCheckout(){
  if(currentView!=='checkout')return;
  var sub=cartSubtotal(),total=sub+deliveryFee(sub),ok=true;
  if(sub<MIN_ORDER)ok=false;
  if($('#coAddress').value.trim().length<5)ok=false;
  var need=phonePrefix==='+7'?10:9;
  if(phoneDigits.length!==need)ok=false;
  if(timeMode==='slot'&&!$('#slotSelect').value)ok=false;
  if(payMode==='cash'){var ca=changeAmount(total);if(ca===null||ca>0&&ca<total)ok=false}
  $('#placeOrder').disabled=!ok;
}
$('#coAddress').addEventListener('input',function(e){addressText=e.target.value;localStorage.setItem('skatert_address',addressText);if(mapCoords&&coordsAddressText&&addressText.trim()!==coordsAddressText)clearMapCoords();validateCheckout()});
$('#coCourierNote').addEventListener('input',validateCheckout);
$('#checkoutBack').addEventListener('click',function(){showView('cart')});
$('#coMapBtn').addEventListener('click',function(){openMap('checkout')});
$('#placeOrder').addEventListener('click',function(){
  var btn=this;
  if(timeMode==='slot'){
    var prevSlot=$('#slotSelect').value;
    renderSlots();
    var slotNow=$('#slotSelect').value;
    if(!slotNow){toast(t('err_slot_too_soon'));syncTimeUI();validateCheckout();return}
    if(prevSlot&&slotNow!==prevSlot){
      var sel=$('#slotSelect'),label=sel.options[sel.selectedIndex]?sel.options[sel.selectedIndex].text:'';
      toast(t('slot_updated',{x:label}));syncTimeUI();validateCheckout();return;
    }
  }else if(!asapAvailable()){
    timeMode='slot';renderSlots();syncTimeUI();validateCheckout();toast(t('err_asap_closed'));return;
  }
  var rec=reconcileCart();
  if(rec.removed.length){toast(t('cart_cleaned'));renderCheckout();return}
  if(rec.reduced.length){toast(t('cart_reduced',{items:rec.reduced.join(', ')}));renderCheckout();return}
  validateCheckout();
  if(btn.disabled)return;
  var sub=cartSubtotal(),fee=deliveryFee(sub),total=sub+fee;
  var slotVal=timeMode==='slot'?$('#slotSelect').value:null;
  var slotLabel='';
  if(slotVal){for(var i=0;i<$('#slotSelect').options.length;i++){if($('#slotSelect').options[i].value===slotVal)slotLabel=$('#slotSelect').options[i].text}}
  var order={
    num:orders.length+1,createdAt:new Date().toISOString(),
    items:cartEntries().map(function(e){return{name:loc(e.p.name),qty:e.qty,price:e.p.price_vnd,portion:e.p.portion}}),
    subtotal:sub,delivery:fee,total:total,address:$('#coAddress').value.trim(),
    coords:mapCoords,courierNote:$('#coCourierNote').value.trim(),
    phone:phonePrefix+phoneDigits,name:profile.name||'',
    timeMode:timeMode,slotAt:slotVal,slotLabel:slotLabel,
    payMode:payMode,changeFrom:payMode==='cash'?changeAmount(total):null,paymentStatus:'pending',
    lang:curLang(),status:'new'
  };
  function finish(serverOrder){
    if(serverOrder){order.num=serverOrder.order_no||order.num;order.total=serverOrder.total_vnd||order.total;order.serverId=serverOrder.order_id||null;order.paymentStatus=serverOrder.payment_status||order.paymentStatus||'pending'}
    orders.push(order);save('skatert_orders',orders);
    if(serverOrder){serverOrders=null;loadServerHistory()}
    profile.phone=order.phone;save('skatert_profile',profile);
    cart={};save('skatert_cart',cart);
    lastSuccessOrder=order;
    refreshAfterCart();renderSuccessPayment();showView('success');
  }
  var api=window.SkatertAPI;
  var wa=window.Telegram&&Telegram.WebApp;
  if(api&&api.enabled&&wa&&wa.initData){
    var oldText=btn.textContent;
    btn.disabled=true;btn.textContent=t('sending');
    api.createOrder({
      items:cartEntries().map(function(e){return{id:e.id,qty:e.qty}}),
      address:order.address,lat:mapCoords?mapCoords.lat:null,lng:mapCoords?mapCoords.lng:null,
      courier_note:order.courierNote,phone:order.phone,name:order.name,
      time_mode:timeMode,delivery_at:slotVal,
      pay_mode:payMode==='qr'?'qr_bank':'cash_courier',
      change_from_vnd:payMode==='cash'?changeAmount(total):null,
      lang:curLang()
    }).then(finish).catch(function(err){
      console.error('createOrder failed',err);
      btn.disabled=false;btn.textContent=oldText;
      var code=err&&err.message?err.message:'';
      if(code==='item_unavailable'||code==='item_out_of_stock'){
        toast(t('item_gone'));reloadCatalogAndReconcile();return;
      }
      if(code==='below_minimum')reloadCatalogAndReconcile();
      if(code==='asap_closed'){timeMode='slot';renderSlots()}
      else if(code==='bad_slot'||code.indexOf('slot_')===0)renderSlots();
      syncTimeUI();validateCheckout();
      toast(orderErrorMessage(code));
    });
    return;
  }
  finish(null);
});
$('#successToProfile').addEventListener('click',function(){showView('profile');switchProfileTab('history')});
$('#successToMenu').addEventListener('click',function(){showHome();showView('menu')});
/* карта: Leaflet + OpenStreetMap (без ключа), поиск/геокодинг — Nominatim.
   Google Maps Places подключим позже, если владелец даст API-ключ с ограничениями по домену. */
var DA_NANG={lat:16.0544,lng:108.2022};
var leafletMap=null,leafletMarker=null,coordsAddressText='',reverseSeq=0;
try{var sc=JSON.parse(localStorage.getItem('skatert_coords'));if(sc&&isFinite(sc.lat)&&isFinite(sc.lng))mapCoords={lat:+Number(sc.lat).toFixed(6),lng:+Number(sc.lng).toFixed(6)}}catch(e){}
if(mapCoords)coordsAddressText=addressText||'';
function saveMapCoords(){if(mapCoords)localStorage.setItem('skatert_coords',JSON.stringify(mapCoords));else localStorage.removeItem('skatert_coords')}
function clearMapCoords(){mapCoords=null;coordsAddressText='';saveMapCoords()}
function setMapPin(lat,lng,zoom){
  mapCoords={lat:+Number(lat).toFixed(6),lng:+Number(lng).toFixed(6)};
  saveMapCoords();
  if(!leafletMap||!window.L)return;
  lat=mapCoords.lat;lng=mapCoords.lng;
  if(!leafletMarker){
    leafletMarker=L.marker([lat,lng],{draggable:true}).addTo(leafletMap);
    leafletMarker.on('dragend',function(){var ll=leafletMarker.getLatLng();onMapPinMoved(ll.lat,ll.lng)});
  }else leafletMarker.setLatLng([lat,lng]);
  leafletMap.setView([lat,lng],zoom||Math.max(leafletMap.getZoom()||13,15));
}
function applyResolvedAddress(text,lat,lng){
  coordsAddressText=text;
  $('#mapAddress').value=text;
  validateMap();
}
function reverseGeocode(lat,lng){
  var seq=++reverseSeq;
  var url='https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&addressdetails=1&accept-language='+encodeURIComponent(curLang())+'&lat='+encodeURIComponent(lat)+'&lon='+encodeURIComponent(lng);
  fetch(url).then(function(r){return r.json()}).then(function(d){
    if(seq!==reverseSeq||!mapCoords)return;
    var text=d&&d.display_name?d.display_name:t('geo_ok',{lat:mapCoords.lat,lng:mapCoords.lng});
    applyResolvedAddress(text,mapCoords.lat,mapCoords.lng);
  }).catch(function(){
    if(seq!==reverseSeq||!mapCoords)return;
    applyResolvedAddress(t('geo_ok',{lat:mapCoords.lat,lng:mapCoords.lng}),mapCoords.lat,mapCoords.lng);
  });
}
function onMapPinMoved(lat,lng){
  setMapPin(lat,lng);
  toast(t('map_coords_pending'));
  reverseGeocode(lat,lng);
}
function initLeafletMap(){
  if(leafletMap||!window.L||!document.getElementById('leafletMap'))return;
  leafletMap=L.map('leafletMap',{zoomControl:true}).setView([DA_NANG.lat,DA_NANG.lng],13);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'© OpenStreetMap contributors'}).addTo(leafletMap);
  leafletMap.on('click',function(e){onMapPinMoved(e.latlng.lat,e.latlng.lng)});
  if(mapCoords)setMapPin(mapCoords.lat,mapCoords.lng,15);
}
function openMap(from){
  returnTo=from||'checkout';
  if(!mapCoords){try{var sc2=JSON.parse(localStorage.getItem('skatert_coords'));if(sc2&&isFinite(sc2.lat)&&isFinite(sc2.lng))mapCoords={lat:+Number(sc2.lat).toFixed(6),lng:+Number(sc2.lng).toFixed(6)}}catch(e){}}
  $('#mapAddress').value=addressText||'';
  coordsAddressText=mapCoords?$('#mapAddress').value:'';
  validateMap();
  showView('map');
  initLeafletMap();
  if(leafletMap){
    if(mapCoords)setMapPin(mapCoords.lat,mapCoords.lng,15);
    setTimeout(function(){leafletMap.invalidateSize();if(mapCoords)setMapPin(mapCoords.lat,mapCoords.lng)},60);
  }
}
function validateMap(){$('#mapConfirm').disabled=!$('#mapAddress').value.trim()}
$('#mapAddress').addEventListener('input',function(){
  if(mapCoords&&coordsAddressText&&$('#mapAddress').value.trim()!==coordsAddressText)clearMapCoords();
  validateMap();
});
function parseMapsCoords(v){
  var m=v.match(/@(-?\d{1,2}\.\d+),(-?\d{1,3}\.\d+)/)
    ||v.match(/[?&](?:q|query|destination|daddr)=(-?\d{1,2}\.\d+)%2C(-?\d{1,3}\.\d+)/)
    ||v.match(/[?&](?:q|query|destination|daddr)=(-?\d{1,2}\.\d+),(-?\d{1,3}\.\d+)/)
    ||v.match(/!3d(-?\d{1,2}\.\d+)!4d(-?\d{1,3}\.\d+)/)
    ||v.match(/\/search\/(-?\d{1,2}\.\d+)[,%](-?\d{1,3}\.\d+)/);
  if(!m)return null;
  var lat=parseFloat(m[1]),lng=parseFloat(m[2]);
  return (isFinite(lat)&&isFinite(lng)&&lat>=-90&&lat<=90&&lng>=-180&&lng<=180)?{lat:lat,lng:lng}:null;
}
function doMapSearch(){
  var v=$('#mapSearch').value.trim();
  if(!v)return;
  var fromLink=parseMapsCoords(v);
  if(fromLink){
    setMapPin(fromLink.lat,fromLink.lng,16);
    toast(t('map_coords_pending'));
    reverseGeocode(fromLink.lat,fromLink.lng);
    return;
  }
  if(/^https?:\/\//i.test(v)){
    var qm=v.match(/[?&](?:q|query)=([^&]+)/);
    if(qm){try{v=decodeURIComponent(qm[1].replace(/\+/g,' '))}catch(e){toast(t('map_not_found'));return}}
    else{toast(t('map_not_found'));return}
  }
  var q=v;
  if(!/da nang|đà nẵng|vietnam|việt nam/i.test(q))q=q+', Da Nang, Vietnam';
  toast(t('map_searching'));
  fetch('https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&addressdetails=1&accept-language='+encodeURIComponent(curLang())+'&q='+encodeURIComponent(q))
    .then(function(r){return r.json()}).then(function(d){
      if(!d||!d.length){toast(t('map_not_found'));return}
      var hit=d[0],lat=parseFloat(hit.lat),lng=parseFloat(hit.lon);
      if(!isFinite(lat)||!isFinite(lng)){toast(t('map_not_found'));return}
      setMapPin(lat,lng,16);
      applyResolvedAddress(hit.display_name||v,lat,lng);
    }).catch(function(){toast(t('map_not_found'))});
}
$('#mapSearch').addEventListener('keydown',function(e){if(e.key==='Enter'){e.preventDefault();doMapSearch()}});
function onGeoCoords(lat,lng){
  lat=Number(lat);lng=Number(lng);
  if(!isFinite(lat)||!isFinite(lng)){toast(t('geo_failed'));return}
  setMapPin(lat,lng,16);
  toast(t('map_coords_pending'));
  reverseGeocode(lat,lng);
}
function browserGeolocation(){
  if(!navigator.geolocation){toast(t('geo_failed'));return}
  navigator.geolocation.getCurrentPosition(function(pos){
    onGeoCoords(pos.coords.latitude,pos.coords.longitude);
  },function(){toast(t('geo_failed'))},{enableHighAccuracy:true,timeout:10000,maximumAge:60000});
}
$('#myPlace').addEventListener('click',function(){
  var wa=window.Telegram&&Telegram.WebApp;
  var lm=wa&&wa.LocationManager;
  if(lm&&lm.isAvailable){
    try{
      var run=function(){
        lm.getLocation(function(loc){
          if(loc&&isFinite(loc.latitude)&&isFinite(loc.longitude))onGeoCoords(loc.latitude,loc.longitude);
          else browserGeolocation();
        });
      };
      if(typeof lm.init==='function')lm.init(function(){run()});else run();
      return;
    }catch(e){browserGeolocation();return}
  }
  browserGeolocation();
});
$('#mapConfirm').addEventListener('click',function(){
  addressText=$('#mapAddress').value.trim();localStorage.setItem('skatert_address',addressText);
  if(mapCoords&&coordsAddressText&&addressText!==coordsAddressText)clearMapCoords();else saveMapCoords();
  $('#coAddress').value=addressText;renderAddrBanner();
  if(returnTo==='menu'){showHome();showView('menu')}else showView('checkout');
});
$('#mapBack').addEventListener('click',function(){if(returnTo==='menu'){showHome();showView('menu')}else showView('checkout')});
/* профиль */
function switchProfileTab(tab){
  $$('#profileTabs .seg').forEach(function(b){b.classList.toggle('sel',b.dataset.tab===tab)});
  $('#profilePane').classList.toggle('hidden',tab!=='profile');
  $('#historyPane').classList.toggle('hidden',tab!=='history');
  if(tab==='history'){loadServerHistory();renderHistory()}
}
$('#profileTabs').addEventListener('click',function(e){var b=e.target.closest('[data-tab]');if(b)switchProfileTab(b.dataset.tab)});
function renderProfile(){
  $('#pfName').textContent=profile.name||'—';
  $('#pfPhone').textContent=profile.phone||'—';
  $$('#pfLangRow .langpill').forEach(function(b){b.classList.toggle('sel',b.dataset.lang===curLang())});
}
$('#editToggle').addEventListener('click',function(){
  var f=$('#editForm');f.classList.toggle('hidden');
  $('#editName').value=profile.name||'';$('#editPhone').value=profile.phone||'';
});
$('#editForm').addEventListener('submit',function(e){
  e.preventDefault();
  profile.name=$('#editName').value.trim();
  profile.phone=normalizePhone($('#editPhone').value);
  $('#editPhone').value=profile.phone;
  save('skatert_profile',profile);renderProfile();$('#editForm').classList.add('hidden');
});
function statusTextKey(s){return {new:'status_new',confirmed:'status_confirmed',delivering:'status_delivering',delivered:'status_delivered',cancelled:'status_cancelled'}[s]||'status_new'}
function renderHistory(){
  var box=$('#ordersList');
  var source=serverOrders!==null?serverOrders:orders;
  if(!source.length){box.innerHTML='<p class="hint" style="text-align:center;padding-top:30px">'+esc(t('empty_history'))+'</p>';return}
  var rows=serverOrders!==null?source:source.slice().reverse();
  box.innerHTML=rows.map(function(o){
    var d=new Date(o.createdAt);
    var when=o.timeMode==='slot'&&o.slotLabel?t('slot_at',{x:o.slotLabel}):'⚡ '+t('asap');
    var pay=o.payMode==='cash'?t('cash_short'):t('qr_short');
    var payStatus=o.paymentStatus||'pending';
    if(o.payMode==='qr')pay+=' • '+t(payStatus==='paid'?'payment_paid':payStatus==='cancelled'?'payment_cancelled':'payment_pending');
    var change='';
    if(o.payMode==='cash')change=o.changeFrom?t('change_from',{x:fmt(o.changeFrom)}):t('change_none_short');
    var items=o.items.map(function(it){return '<div class="orow"><span>'+esc(it.name)+' ×'+it.qty+'</span><b style="color:var(--text)">'+esc(fmt(it.price*it.qty))+'</b></div>'}).join('');
    return '<section class="order-card"><div class="orow" style="margin-top:0"><b style="color:var(--text)">№'+o.num+'</b><span class="status">'+esc(t(statusTextKey(o.status)))+'</span></div>'
      +'<div class="orow"><span>'+esc(d.toLocaleString(curLang()))+'</span><span>'+esc(fmt(o.total))+'</span></div>'+items
      +'<div class="orow"><span>📍 '+esc(o.address)+'</span></div>'
      +'<div class="orow"><span>🕐 '+esc(when)+'</span><span>'+esc(pay)+(change?' • '+esc(change):'')+'</span></div>'
      +'<div class="orow"><span>📞 '+esc(o.phone)+'</span></div>'
      +(qrPaymentHtml(o,true)?'<div class="history-payment">'+qrPaymentHtml(o,true)+'</div>':'')
      +'</section>';
  }).join('');
  bindQrPanel(box);
}
function mapServerOrder(o){
  var d=o.delivery_at?new Date(o.delivery_at):null,slotLabel='';
  if(d){
    var p=vnParts(d.getTime()),nowP=vnParts(Date.now()),tomP=vnParts(vnDateFromParts(nowP.y,nowP.mo,nowP.d+1,0,0).getTime());
    var hh=('0'+p.h).slice(-2),mm=('0'+p.mi).slice(-2);
    var sameDay=function(a,b){return a.y===b.y&&a.mo===b.mo&&a.d===b.d};
    var day=sameDay(p,nowP)?t('today'):(sameDay(p,tomP)?t('tomorrow'):d.toLocaleDateString(curLang()));
    slotLabel=day+' '+hh+':'+mm;
  }
  return {
    num:o.order_no,createdAt:o.created_at,
    items:(o.order_items||[]).map(function(it){var nm=it.name_snapshot||{};return{name:typeof nm==='string'?nm:loc(nm),qty:it.qty,price:it.price_vnd,portion:it.portion||''}}),
    subtotal:o.subtotal_vnd,delivery:o.delivery_vnd,total:o.total_vnd,
    address:o.address,coords:(o.lat!=null&&o.lng!=null)?{lat:Number(o.lat),lng:Number(o.lng)}:null,
    courierNote:o.courier_note||'',phone:o.phone||'',name:o.customer_name||'',
    timeMode:o.time_mode,slotAt:o.delivery_at||null,slotLabel:slotLabel,
    payMode:o.pay_mode==='qr_bank'?'qr':'cash',changeFrom:o.change_from_vnd,paymentStatus:o.payment_status||'pending',
    lang:o.lang||curLang(),status:o.status||'new',serverId:o.id
  };
}
function loadServerHistory(){
  var api=window.SkatertAPI,wa=window.Telegram&&Telegram.WebApp;
  if(!api||!api.enabled||!wa||!wa.initData)return;
  api.getMyOrders().then(function(list){
    serverOrders=(list||[]).map(mapServerOrder);
    if(currentView==='profile')renderHistory();
  }).catch(function(e){console.error('getMyOrders failed',e)});
}
function renderAll(){renderTiles();renderAddrBanner();if(!$('#catView').classList.contains('hidden')){renderPills();renderGrid()}renderCart();renderCartBar();renderProfile();renderSlots();if(currentView==='success')renderSuccessPayment();if(!$('#historyPane').classList.contains('hidden'))renderHistory()}
initTelegram();
if(!profile.name){/* имя подставит Telegram при запуске в TG */}
applyI18n();renderAll();renderAddrBanner();renderCartBar();
if(!LANG)$('#langBack').classList.remove('hidden');
/* Каталог из Supabase, если бэкенд подключён (js/config.js); иначе остаётся демо-меню из data.js */
if(window.SkatertAPI&&SkatertAPI.enabled){
  SkatertAPI.loadCatalog().then(function(fresh){
    if(!applyCatalog(fresh))return;
    var rec=reconcileCart();
    renderAll();
    notifyCartReconcile(rec);
  }).catch(function(e){console.error('catalog load failed, demo data kept',e)});
}
loadServerHistory();
})();
