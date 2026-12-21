// App entry: mounts Vue with Quasar components, the mdi icon font and notifications.

import { createApp } from "vue";
import { Quasar, Notify } from "quasar";
import "quasar/dist/quasar.css";
import "@quasar/extras/mdi-v7/mdi-v7.css";
import App from "./App.vue";

createApp(App).use(Quasar, { plugins: { Notify } }).mount("#app");
