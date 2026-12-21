<!-- One clickable service: large icon, label, which server it belongs to, and its probe state. -->

<script setup>
const props = defineProps({
  tile: { type: Object, required: true },
});

function open() {
  if (props.tile.url) window.open(props.tile.url, "_blank", "noopener");
}

/** Badge colour and label for the probe state: measured states show status code and latency,
 *  degraded (answered, but slowly) gets its own colour so slowness never reads as healthy. */
function badge(tile) {
  const colors = { up: "positive", degraded: "warning", down: "negative" };
  const measured = tile.state === "up" || tile.state === "degraded";
  return {
    color: colors[tile.state] ?? "grey",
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
    <q-card-section class="tile-foot">
      <q-badge :color="badge(tile).color" :label="badge(tile).label" />
    </q-card-section>
  </q-card>
</template>

<style scoped>
.tile { width: 150px; cursor: pointer; transition: transform 0.08s ease; }
.tile:hover { transform: translateY(-2px); }
.tile-body { display: flex; flex-direction: column; align-items: center; gap: 6px; text-align: center; }
.tile-icon { font-size: 56px; line-height: 1; height: 56px; width: 56px; object-fit: contain; }
.tile-label { font-size: 15px; font-weight: 600; word-break: break-word; }
.tile-server { font-size: 12px; color: #666; }
/* Night counterpart for the hardcoded grey: same ratio against the dark card surface. */
.body--dark .tile-server { color: #9e9e9e; }
.tile-foot { display: flex; justify-content: center; padding-top: 0; }
</style>
