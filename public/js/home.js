(function(){
  var rm=matchMedia('(prefers-reduced-motion:reduce)').matches;
  var d=(window.FREECALL_CONFIG||{}).DEMO_SLUG;
  if(d){var a=document.getElementById('demo');a.href='/'+d+'?src=home';a.classList.remove('hidden')}

  /* hero: simulated caller and agent, fully interactive */
  var S=document.getElementById('stage'),g=function(i){return document.getElementById(i)};
  var num=g('num'),rp=g('rp'),eta=g('eta'),wait=g('wait'),tm=g('tm'),t2=g('t2'),ed=g('ed'),lv=g('lv'),ans=g('ans'),ms=g('ms');
  var N0=5,C=326.7,n=N0,sec=0,tt,tms=[];
  function T(f,m){tms.push(setTimeout(f,m))}
  function clr(){tms.forEach(clearTimeout);tms=[];clearInterval(tt)}
  function fmt(s){var m=Math.floor(s/60);s%=60;return '0'+m+':'+(s<10?'0':'')+s}
  function set(s,say){S.dataset.s=s;lv.textContent=say}
  function tick(){tm.textContent=t2.textContent=fmt(sec)}
  function paint(){
    num.textContent=n;rp.style.strokeDashoffset=C*(1-(N0-n+1)/N0);
    eta.textContent=n===1?"You're next":'About '+n*20+' sec';
    wait.textContent=n+(n===1?' caller waiting':' callers waiting');
  }
  function queue(){
    clr();n=N0;sec=0;ans.classList.remove('tap');set('queue','You are number '+n+' in the queue');paint();
    if(rm)return;
    (function step(){T(function(){if(n>1){n--;paint();step()}else ring()},1100)})();
  }
  function ring(){clr();set('ring','Connecting you. Ringing 3 agents');T(function(){ans.classList.add('tap')},1700);T(talk,2000)}
  function talk(){
    clr();set('talk','Connected to Tunde');sec=rm?12:0;tick();
    if(!rm){tt=setInterval(function(){sec++;tick()},1000);T(end,6200)}
  }
  function end(){
    clr();ed.textContent=sec?'Call lasted '+fmt(sec):'You left the queue';
    set('end','Call ended');if(!rm)T(idle,2800);
  }
  ans.onclick=function(){if(S.dataset.s==='ring'){ans.classList.add('tap');talk()}};
  g('be').onclick=function(){if(S.dataset.s!=='end')end()};
  g('again').onclick=queue;
  g('bm').onclick=function(){var m=S.classList.toggle('muted');this.setAttribute('aria-pressed',m);g('cmt').textContent=m?'Mic muted':'Mic ready'};
  g('bs').onclick=function(){var m=this.getAttribute('aria-pressed')!=='true';this.setAttribute('aria-pressed',m);g('cst').textContent=m?'Earpiece':'Speaker'};
  function idle(){clr();set('idle','Tap Call free to start a simulated call')}
  g('callfree').onclick=function(){if(rm){talk()}else{queue()}};
  idle();
  if(!rm)setInterval(function(){ms.textContent=26+Math.floor(Math.random()*26)},1700);


  /* desktop: scale the demo so the whole hero fits the screen without scrolling */
  var demo=document.querySelector('.demo');
  function fit(){
    if(innerWidth<=900){demo.style.zoom='';return}
    demo.style.zoom=1;
    var h=demo.offsetHeight,w=demo.getBoundingClientRect().width;
    var z=Math.min(1,(innerHeight-64-36)/h,w/478);
    demo.style.zoom=Math.max(.5,z).toFixed(3);
  }
  fit();addEventListener('resize',fit);addEventListener('load',fit);
  if(document.fonts&&document.fonts.ready)document.fonts.ready.then(fit);

  /* header: sliding pill, section spy, mobile menu */
  var nav=document.getElementById('nav'),hl=nav.querySelector('.hl'),nl=nav.querySelectorAll('a'),act=null;
  function mv(a){if(!a){hl.style.opacity=0;return}hl.style.opacity=1;hl.style.width=a.offsetWidth+'px';hl.style.transform='translateX('+a.offsetLeft+'px)'}
  nl.forEach(function(a){a.addEventListener('mouseenter',function(){mv(a)});a.addEventListener('focus',function(){mv(a)})});
  nav.addEventListener('mouseleave',function(){mv(act)});
  if('IntersectionObserver' in window){
    var so=new IntersectionObserver(function(es){es.forEach(function(e){if(e.isIntersecting){act=nav.querySelector('a[href="#'+e.target.id+'"]');nl.forEach(function(a){a.classList.toggle('on',a===act)});mv(act)}})},{rootMargin:'-45% 0px -50% 0px'});
    ['hero','how','features','integrations','faq'].forEach(function(i){var el=g(i);if(el)so.observe(el)});
  }
  var mb=g('mb'),menu=g('menu');
  function menuTo(o){menu.classList.toggle('open',o);mb.setAttribute('aria-expanded',o)}
  mb.onclick=function(){menuTo(!menu.classList.contains('open'))};
  menu.addEventListener('click',function(e){if(e.target.closest('a,button'))menuTo(false)});
  addEventListener('keydown',function(e){if(e.key==='Escape')menuTo(false)});

  /* integrations: tabs with auto-play */
  var zt=document.querySelectorAll('#tabs [role=tab]'),zm=document.querySelectorAll('.m'),zl=g('lk'),zi=0,zto,zauto=!rm,tabs=g('tabs');
  function go(i){zi=i;zt.forEach(function(b,j){b.setAttribute('aria-selected',j===i);b.tabIndex=j===i?0:-1});zm.forEach(function(m,j){m.classList.toggle('on',j===i)});zl.innerHTML='freecall.ng/mama-put?src=<b>'+zt[i].dataset.src+'</b>'}
  function sched(){zto=setTimeout(function(){go((zi+1)%zt.length);sched()},5200)}
  function stop(){zauto=false;clearTimeout(zto);tabs.classList.remove('auto')}
  zt.forEach(function(b,j){b.addEventListener('click',function(){stop();go(j)});b.addEventListener('keydown',function(e){var d=({ArrowDown:1,ArrowRight:1,ArrowUp:-1,ArrowLeft:-1})[e.key];if(d){e.preventDefault();stop();go((j+d+zt.length)%zt.length);zt[zi].focus()}})});
  (function(){var N=21,p='',r=7;function f(x,y){for(var i=0;i<7;i++)for(var j=0;j<7;j++){if(i==0||j==0||i==6||j==6||(i>1&&i<5&&j>1&&j<5))p+='M'+(x+j)+' '+(y+i)+'h1v1h-1z'}}
    f(0,0);f(14,0);f(0,14);
    for(var y=0;y<N;y++)for(var x=0;x<N;x++){if((x<8&&y<8)||(x>12&&y<8)||(x<8&&y>12))continue;r=(Math.imul(r,1103515245)+12345)&2147483647;if((r>>16)&1)p+='M'+x+' '+y+'h1v1h-1z'}
    g('qr').insertAdjacentHTML('afterbegin','<svg viewBox="-2 -2 25 25" width="128" height="128" shape-rendering="crispEdges" aria-hidden="true"><rect x="-2" y="-2" width="25" height="25" fill="#fff"/><path d="'+p+'" fill="#0A0D1A"/></svg>')})();
  if('IntersectionObserver' in window&&zauto){var zo=new IntersectionObserver(function(es){if(es[0].isIntersecting){tabs.classList.add('auto');sched();zo.disconnect()}},{threshold:.4});zo.observe(tabs)}

  /* early access form */
  var dlg=g('ea'),ef=g('eaf'),eam=g('eam'),eas=g('eas');
  document.querySelectorAll('[data-open]').forEach(function(b){b.addEventListener('click',function(e){e.preventDefault();menuTo(false);ef.classList.remove('hidden');g('ead').classList.add('hidden');eam.textContent='';dlg.showModal()})});
  g('eax').onclick=g('eac').onclick=function(){dlg.close()};
  dlg.addEventListener('click',function(e){if(e.target===dlg)dlg.close()});
  ef.addEventListener('submit',function(e){
    e.preventDefault();var d=new FormData(ef);if(d.get('hp'))return;
    var b=(d.get('business')||'').trim(),c=(d.get('contact')||'').trim();
    if(b.length<2||c.length<5){eam.textContent='Add your business name and an email or WhatsApp number.';return}
    var cfg=window.FREECALL_CONFIG||{};
    if(!cfg.SUPABASE_URL||/YOUR-PROJECT/.test(cfg.SUPABASE_URL)){eam.textContent='Sign-up is not available right now. Please try again later.';console.error('Set SUPABASE_URL and SUPABASE_ANON_KEY in config.js');return}
    eam.textContent='';eas.disabled=true;eas.textContent='Saving...';
    fetch(cfg.SUPABASE_URL+'/rest/v1/waitlist',{method:'POST',headers:{apikey:cfg.SUPABASE_ANON_KEY,Authorization:'Bearer '+cfg.SUPABASE_ANON_KEY,'Content-Type':'application/json',Prefer:'return=minimal'},
      body:JSON.stringify({business:b,contact:c,business_type:d.get('type')||null,team_size:d.get('team')||null,calls_per_week:d.get('calls')||null,budget:d.get('budget')||null,src:new URLSearchParams(location.search).get('src')})})
    .then(function(r){if(!r.ok)throw new Error(r.status);ef.reset();ef.classList.add('hidden');g('ead').classList.remove('hidden')})
    .catch(function(err){console.error(err);eam.textContent='We could not save that. Check your connection and try again.'})
    .then(function(){eas.disabled=false;eas.textContent='Join the list'});
  });

  if(location.hash==='#early'){ef.classList.remove('hidden');g('ead').classList.add('hidden');dlg.showModal();history.replaceState(null,'',location.pathname+location.search)}

  /* queue demo */
  var qd=document.getElementById('qd'),pos=document.getElementById('pos'),k=0,vals=['3','2','1','Connected'];
  function q(){
    var ahead=Math.max(2-k,0);
    qd.innerHTML=new Array(ahead+1).join('<i></i>')+'<i class="me'+(k===3?' go':'')+'"></i>';
    pos.textContent=vals[k];
  }
  q();
  if(!rm){setInterval(function(){k=(k+1)%4;q()},2200)}

  /* scroll reveals that carry meaning: steps fill the line, report bars grow */
  var steps=document.getElementById('steps'),lis=steps.querySelectorAll('li');
  function prog(){var n=steps.querySelectorAll('li.on').length;steps.style.setProperty('--p',n?(n-1)/2:0)}
  if('IntersectionObserver' in window){
    var io=new IntersectionObserver(function(es){es.forEach(function(e){if(e.isIntersecting){e.target.classList.add('on');io.unobserve(e.target);prog()}})},{threshold:.6});
    lis.forEach(function(l){io.observe(l)});
    document.querySelectorAll('.t').forEach(function(t){io.observe(t)});
  }else{lis.forEach(function(l){l.classList.add('on')});document.querySelectorAll('.t').forEach(function(t){t.classList.add('on')});prog()}

  /* pointer light on tiles and page background */
  var bg=document.querySelector('.bg'),raf;
  document.addEventListener('pointermove',function(e){
    if(raf)return;
    raf=requestAnimationFrame(function(){
      raf=0;
      bg.style.setProperty('--mx',(e.clientX/innerWidth*100)+'%');
      bg.style.setProperty('--my',(e.clientY/innerHeight*100)+'%');
      var t=e.target.closest&&e.target.closest('.t');
      if(t){var r=t.getBoundingClientRect();t.style.setProperty('--x',(e.clientX-r.left)+'px');t.style.setProperty('--y2',(e.clientY-r.top)+'px')}
    });
  },{passive:true});
})();
