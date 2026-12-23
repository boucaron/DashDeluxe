<!-- One clickable service: large icon, label, which server it belongs to, and its probe state
     (the state only while probing runs). -->

<script setup>
const props = defineProps({
  tile: { type: Object, required: true },
  // Whether the probe loop runs. Missing reads as enabled, the rule server/probe.js applies to a
  // missing probe_enabled key: an install that never wrote the switch is probing.
  probeEnabled: { type: Boolean, default: true },
});

function open() {
  if (props.tile.url) window.open(props.tile.url, "_blank", "noopener");
}

/** Badge colour and label for the probe state: measured states show status code and latency,
 *  degraded (answered, but slowly) gets its own colour so slowness never reads as healthy. The fills
 *  stay Quasar's semantic colours; the text colour is chosen per fill for WCAG AA at 12px — white
 *  measures 2.57:1 on positive, 1.70:1 on warning and 2.68:1 on grey, so those three carry black text
 *  (8.17/12.37/7.84:1); negative keeps white (6.41:1). */
function badge(tile) {
  const colors = { up: "positive", degraded: "warning", down: "negative" };
  const measured = tile.state === "up" || tile.state === "degraded";
  return {
    color: colors[tile.state] ?? "grey",
    textColor: tile.state === "down" ? "white" : "black",
    label: measured ? `${tile.status_code ?? ""} ${tile.latency_ms ?? ""}ms`.trim() : tile.state === "down" ? "down" : "unprobed",
  };
}
</script>

<template>
  <q-card class="tile" flat bordered @click="open">
    <q-card-section class="tile-body">
      <img v-if="tile.icon_url" :src="tile.icon_url" class="tile-icon" alt="" />
      <i v-else class="mdi tile-icon" :class="tile.icon" aria-hidden="true"></i>
      <div class="tile-label">{{ tile.label }}</div>
      <div v-if="tile.server_name" class="tile-server">{{ tile.server_name }}</div>
    </q-card-section>
    <!-- Paused probing means the row holds its last pass: no badge, so no status colour and no
         status code or latency presented as a current result. The tile stays clickable. -->
    <q-card-section v-if="probeEnabled" class="tile-foot">
      <q-badge :color="badge(tile).color" :text-color="badge(tile).textColor" :label="badge(tile).label" />
    </q-card-section>
  </q-card>
</template>

<style scoped>
.tile { width: 150px; cursor: pointer; transition: transform 0.08s ease; }
.tile:hover { transform: translateY(-2px); }
.tile-body { display: flex; flex-direction: column; align-items: center; gap: 6px; text-align: center; }
.tile-icon { font-size: 56px; line-height: 1; height: 56px; width: 56px; object-fit: contain; }
.tile-label { font-size: 15px; font-weight: 600; word-break: break-word; }
/* Secondary text on the card: --dd-secondary-text (named once in App.vue's global styles) is #666 by
   day — 5.74:1 on white — and #9e9e9e at night, 6.29:1 on the dark card. */
.tile-server { font-size: 12px; color: var(--dd-secondary-text); }
.tile-foot { display: flex; justify-content: center; padding-top: 0; }
</style>
