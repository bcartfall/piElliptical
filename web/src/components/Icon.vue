<script setup>
defineProps({ name: String });
const paths = {
  play: 'M8 5v14l11-7z',
  pause: 'M6 5h4v14H6zM14 5h4v14h-4z',
  next: 'M6 5v14l10-7zM16 5h2.5v14H16z',
  volume: 'M3 9v6h4l5 5V4L7 9H3zm13.5 3a4.5 4.5 0 0 0-2.5-4v8a4.5 4.5 0 0 0 2.5-4z',
  muted: 'M3 9v6h4l5 5V4L7 9H3zm12 .4L16.4 8l2.1 2.1L20.6 8 22 9.4 19.9 11.5 22 13.6 20.6 15l-2.1-2.1-2.1 2.1-1.4-1.4 2.1-2.1z',
  fullscreen: 'M5 5h5v2H7v3H5zM14 5h5v5h-2V7h-3zM5 14h2v3h3v2H5zM17 14h2v5h-5v-2h3z',
  like: 'M2 21h4V9H2zM23 10c0-1.1-.9-2-2-2h-6.3l1-4.600v-.3c0-.4-.2-.8-.5-1.100L14.2 1 7.600 7.600C7.2 8 7 8.500 7 9v10c0 1.100.9 2 2 2h9c.8 0 1.500-.5 1.800-1.2l3-7.100c.1-.2.2-.5.2-.7z',
};
</script>
<template>
  <svg viewBox="0 0 24 24" fill="currentColor" class="h-6 w-6" aria-hidden="true"><path :d="paths[name]" /></svg>
</template>
