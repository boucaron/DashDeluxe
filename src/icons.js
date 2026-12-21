// Quick icon-name suggestions for the tile picker, written as Material Design Icons classes (`mdi-<name>`).
//
// The authoritative list is icons.generated.js at the repository root: every `.mdi-<name>` class rule
// in node_modules/@quasar/extras/exports/mdi-v7/mdi-v7.css (Material Design Icons 7.4.47, the file
// src/main.js imports), regenerated with `npm run icons:generate`. The picker opens with this
// shortlist and narrows the generated list as the owner types, and the API rejects any tile icon
// outside that generated list, so a typo cannot be saved. That package also ships
// exports/mdi-v7/icons.json, but 415 of its entries have no matching CSS rule in this version,
// so they would render as empty tiles.
//
// To add a suggestion: find a glyph at https://pictogrammers.com/library/mdi/, check its
// `.mdi-<name>::before` rule exists in that stylesheet, then append it to the group it belongs to.

/** Names offered by the tile icon picker, grouped by what a LAN dashboard usually points at. */
export const ICON_NAMES = [
  // Servers and machines
  "mdi-server",
  "mdi-server-network",
  "mdi-server-security",
  "mdi-desktop-classic",
  "mdi-desktop-tower",
  "mdi-laptop",
  "mdi-monitor",
  "mdi-router",
  "mdi-router-network",
  "mdi-memory",
  "mdi-harddisk",
  "mdi-cpu-64-bit",
  "mdi-nas",
  "mdi-power",
  "mdi-power-plug",

  // Storage, files and backups
  "mdi-database",
  "mdi-database-lock",
  "mdi-database-export",
  "mdi-file-tree",
  "mdi-folder",
  "mdi-folder-multiple",
  "mdi-archive",
  "mdi-backup-restore",
  "mdi-floppy",
  "mdi-storage-tank",

  // Containers and virtual machines
  "mdi-docker",
  "mdi-kubernetes",
  "mdi-cube-outline",
  "mdi-box",
  "mdi-package-variant",
  "mdi-vector-square",

  // Network
  "mdi-network",
  "mdi-ip-network",
  "mdi-access-point",
  "mdi-access-point-network",
  "mdi-ethernet",
  "mdi-web",
  "mdi-earth",
  "mdi-antenna",

  // Security
  "mdi-shield",
  "mdi-shield-lock",
  "mdi-shield-check",
  "mdi-key",
  "mdi-lock",
  "mdi-fingerprint",
  "mdi-vpn",
  "mdi-cctv",

  // Monitoring and status
  "mdi-chart-line",
  "mdi-chart-bar",
  "mdi-speedometer",
  "mdi-gauge",
  "mdi-pulse",
  "mdi-radar",
  "mdi-eye",
  "mdi-history",
  "mdi-timer",
  "mdi-bell",
  "mdi-alert-circle",
  "mdi-monitor-dashboard",

  // Media
  "mdi-video",
  "mdi-filmstrip",
  "mdi-music",
  "mdi-headphones",
  "mdi-image",
  "mdi-camera",
  "mdi-play-circle",
  "mdi-speaker",
  "mdi-cast",
  "mdi-television",

  // Mail and messaging
  "mdi-email",
  "mdi-message",
  "mdi-forum",
  "mdi-inbox",
  "mdi-send",

  // Cloud
  "mdi-cloud",
  "mdi-cloud-download",
  "mdi-cloud-upload",
  "mdi-cloud-sync",

  // Home and smart home
  "mdi-home",
  "mdi-lightbulb",
  "mdi-thermometer",
  "mdi-wifi",
  "mdi-smoke-detector",
  "mdi-ceiling-fan",

  // Terminal and development
  "mdi-console-line",
  "mdi-console-network",
  "mdi-code-braces",
  "mdi-file-code",
  "mdi-github",
  "mdi-git",
  "mdi-source-branch",
  "mdi-api",
  "mdi-tunnel",
  "mdi-ssh",

  // Reference and notes
  "mdi-book",
  "mdi-book-open-variant",
  "mdi-file-document",
  "mdi-note-text",
  "mdi-link",

  // Dashboards and general purpose
  "mdi-view-dashboard",
  "mdi-view-grid",
  "mdi-view-list",
  "mdi-view-module",
  "mdi-cog",
  "mdi-tune",
  "mdi-information",
  "mdi-calendar",
  "mdi-map-marker",
  "mdi-star",
  "mdi-heart",
  "mdi-label",
  "mdi-shape",
  "mdi-vector-circle",
  "mdi-magnify",
];
