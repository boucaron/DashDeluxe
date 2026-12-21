// App entry: mounts Vue with Quasar components, the mdi icon font, notifications and dark mode.

import { createApp } from "vue";
import { Quasar, Notify, Dark } from "quasar";
import "quasar/dist/quasar.css";
import "@quasar/extras/mdi-v7/mdi-v7.css";
import App from "./App.vue";
import { initTheme } from "./theme.js";

const app = createApp(App).use(Quasar, { plugins: { Notify, Dark } });
// The Dark plugin must be installed before the stored/system state is applied.
initTheme();
app.mount("#app");
