import { render } from "preact";
import { frameBust } from "./security";
import { App } from "./ui/App";
import { registerServiceWorker } from "./ui/pwa";

const ROOM_LINK = /^#(join[34]?|watch[34]?)=/;

if (!frameBust()) {
  const root = document.getElementById("app");
  // A room link (#join=… or #watch=…) opens the friend's page, loaded on demand.
  const joining =
    document.documentElement.dataset.mode === "live" && ROOM_LINK.test(location.hash);
  // Another room link pasted in the address of an open live page does not reload it by itself.
  if (document.documentElement.dataset.mode === "live")
    window.addEventListener("hashchange", () => {
      if (ROOM_LINK.test(location.hash)) location.reload();
    });
  if (root && joining) void import("./ui/JoinApp").then((m) => render(<m.JoinApp />, root));
  else if (root) render(<App />, root);
  registerServiceWorker();
}
