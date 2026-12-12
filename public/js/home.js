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

  })();
