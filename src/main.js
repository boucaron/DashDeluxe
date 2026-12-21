// App entry: mounts Vue with Quasar components, the mdi icon font (also as Quasar's icon set),
// notifications and dark mode.

import { createApp } from "vue";
import { Quasar, Notify } from "quasar";
import mdiIconSet from "quasar/icon-set/mdi-v7.js";
import "quasar/dist/quasar.css";
import "@quasar/extras/mdi-v7/mdi-v7.css";
import App from "./App.vue";
import { themePlugin } from "./theme.js";

// Quasar's default icon set names internal icons (select arrows, chip remove, notification
// types) as Material Icons ligatures, which need a "Material Icons" webfont this app does not
// ship — those icons render as blank text. Pointing the icon set at the bundled MDI v7
// definition makes them resolve to mdi-* class names drawn by the font already imported above.
// Dark is not listed in `plugins`: install-quasar.js installs it on its own (it is in the
// auto-installed list) and filters it out of any list we pass.
const app = createApp(App).use(Quasar, { plugins: { Notify }, iconSet: mdiIconSet });
// Applies the stored/system theme once Quasar's Dark exists, and removes its system-preference
// listener when this app unmounts.
app.use(themePlugin);
app.mount("#app");
