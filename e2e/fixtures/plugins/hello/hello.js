(() => {
  let count = 0;
  let countEl = null;

  Plugins.register("hello", {
    mount(api) {
      api.on("event", () => {
        count++;
        if (countEl) countEl.textContent = String(count);
      });
      api.addHeaderButton({
        id: "hello",
        icon: "info",
        title: "Hello plugin",
        onClick() {
          api.openView({
            id: "hello",
            title: "Hello plugin",
            render(el) {
              el.innerHTML = `<div class="hello-plugin"><p>Hello from plugin</p><p>Events: <span id="helloCount">${count}</span></p></div>`;
              countEl = el.querySelector("#helloCount");
            },
          });
        },
      });
    },
    unmount() {
      countEl = null;
    },
  });
})();
