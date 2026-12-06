(function(){
  var nav=document.getElementById('nav'),mb=document.getElementById('mb'),menu=document.getElementById('menu');
  if(nav){
    var hl=nav.querySelector('.hl'),nl=nav.querySelectorAll('a'),act=nav.querySelector('a.on');
    var mv=function(a){if(!a){hl.style.opacity=0;return}hl.style.opacity=1;hl.style.width=a.offsetWidth+'px';hl.style.transform='translateX('+a.offsetLeft+'px)'};
    nl.forEach(function(a){a.addEventListener('mouseenter',function(){mv(a)});a.addEventListener('focus',function(){mv(a)})});
    nav.addEventListener('mouseleave',function(){mv(act)});
    mv(act);addEventListener('load',function(){mv(act)});
  }
  if(mb&&menu){
    var to=function(o){menu.classList.toggle('open',o);mb.setAttribute('aria-expanded',o)};
    mb.onclick=function(){to(!menu.classList.contains('open'))};
    menu.addEventListener('click',function(e){if(e.target.closest('a,button'))to(false)});
    addEventListener('keydown',function(e){if(e.key==='Escape')to(false)});
  }
  var bg=document.querySelector('.bg'),raf;
  document.addEventListener('pointermove',function(e){if(raf)return;raf=requestAnimationFrame(function(){raf=0;bg.style.setProperty('--mx',(e.clientX/innerWidth*100)+'%');bg.style.setProperty('--my',(e.clientY/innerHeight*100)+'%')})},{passive:true});
})();
