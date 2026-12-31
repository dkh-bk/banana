// Which instance this tab talks to, from the optional local hosts map (public/instances.json).
// Shows a badge in the header and tags the tab title + favicon so instances are easy to tell apart.
(function () {
  fetch("/instances.json")
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (instances) {
      var inst = instances && typeof instances === "object" ? instances[location.hostname] : null;
      if (!inst || !inst.key) return;

      document.documentElement.dataset.instance = inst.key;
      document.title = "Banana-" + inst.label;

      var anchor = document.getElementById("pluginBtns");
      if (anchor) {
        var b = document.createElement("span");
        b.className = "inst-badge";
        b.id = "hInstance";
        b.title = location.hostname;
        b.style.setProperty("--inst", inst.color);
        b.innerHTML = '<span class="inst-ic"></span><span class="inst-lb"></span>';
        b.firstChild.textContent = inst.icon;
        b.lastChild.textContent = inst.label;
        anchor.before(b);
      }

      // Favicon: the normal icon with a colored dot in the bottom-right corner.
      var link = document.querySelector('link[rel="icon"]');
      if (!link) return;
      var img = new Image();
      img.onload = function () {
        var c = document.createElement("canvas");
        c.width = c.height = 32;
        var g = c.getContext("2d");
        g.drawImage(img, 0, 0, 32, 32);
        g.beginPath(); g.arc(24, 24, 8, 0, 2 * Math.PI);
        g.fillStyle = "#fff"; g.fill();
        g.beginPath(); g.arc(24, 24, 6, 0, 2 * Math.PI);
        g.fillStyle = inst.color; g.fill();
        try { link.href = c.toDataURL("image/png"); } catch (_) {}
      };
      img.src = link.href;
    })
    .catch(function () {});
})();
