// App entry: mounts Vue with Quasar components, the mdi icon font (also as Quasar's icon set),
// notifications and dark mode.

import { createApp } from "vue";
import { Quasar, Notify, Dark } from "quasar";
import mdiIconSet from "quasar/icon-set/mdi-v7.js";
import "quasar/dist/quasar.css";
import "@quasar/extras/mdi-v7/mdi-v7.css";
import App from "./App.vue";
import { initTheme } from "./theme.js";

// Quasar's default icon set names internal icons (select arrows, chip remove, notification
// types) as Material Icons ligatures, which need a "Material Icons" webfont this app does not
// ship — those icons render as blank text. Pointing the icon set at the bundled MDI v7
// definition makes them resolve to mdi-* class names drawn by the font already imported above.
const app = createApp(App).use(Quasar, { plugins: { Notify, Dark }, iconSet: mdiIconSet });
// The Dark plugin must be installed before the stored/system state is applied.
initTheme();
app.mount("#app");
