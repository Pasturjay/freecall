/* freecall.ng website widget.
   Add to any website:
   <script src="https://YOUR-DOMAIN/widget.js" data-business="your-slug" async></script>
   Optional: data-label="Call us free" data-color="#F5B800" data-position="right" (or "left") */
(function () {
  var s = document.currentScript;
  if (!s) return;
  var biz = s.getAttribute('data-business');
  if (!biz) return;
  var base = new URL(s.src).origin;
  var label = s.getAttribute('data-label') || 'Call us free';
  var color = s.getAttribute('data-color') || '#F5B800';
  var side = s.getAttribute('data-position') === 'left' ? 'left' : 'right';

  var btn = document.createElement('button');
  btn.type = 'button';
  btn.textContent = '\u260E  ' + label;
  btn.setAttribute('aria-label', label);
  btn.style.cssText = 'position:fixed;bottom:18px;' + side + ':18px;z-index:2147483000;border:3px solid #17140F;' +
    'background:' + color + ';color:#17140F;font:900 16px/1 system-ui,sans-serif;padding:14px 20px;border-radius:999px;cursor:pointer;';

  var wrap = document.createElement('div');
  wrap.style.cssText = 'position:fixed;inset:0;z-index:2147483001;background:rgba(23,20,15,.6);display:none;align-items:center;justify-content:center;';
  var box = document.createElement('div');
  box.style.cssText = 'position:relative;width:min(420px,96vw);height:min(640px,92vh);background:#fff;border:3px solid #17140F;border-radius:14px;overflow:hidden;';
  var close = document.createElement('button');
  close.type = 'button';
  close.textContent = '\u2715';
  close.setAttribute('aria-label', 'Close');
  close.style.cssText = 'position:absolute;top:8px;right:8px;z-index:2;width:36px;height:36px;border-radius:50%;border:2px solid #17140F;background:#fff;font:700 16px system-ui;cursor:pointer;';
  var frame;

  function open() {
    frame = document.createElement('iframe');
    frame.allow = 'microphone; display-capture';
    frame.title = label;
    frame.style.cssText = 'width:100%;height:100%;border:0;';
    frame.src = base + '/' + encodeURIComponent(biz) + '?embed=1&src=' + encodeURIComponent('website:' + location.hostname);
    box.appendChild(frame);
    wrap.style.display = 'flex';
  }
  function shut() {
    wrap.style.display = 'none';
    if (frame) { frame.remove(); frame = null; } // removing the frame ends any call
  }
  btn.addEventListener('click', open);
  close.addEventListener('click', shut);
  wrap.addEventListener('click', function (e) { if (e.target === wrap) shut(); });
  box.appendChild(close);
  wrap.appendChild(box);
  document.body.appendChild(btn);
  document.body.appendChild(wrap);
})();
