<script setup>
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { api } from './api.js';
import Library from './components/Library.vue';
import Player from './components/Player.vue';
import Settings from './components/Settings.vue';

const videos = ref([]);
const sync = ref({});
const error = ref('');
const loaded = ref(false);
const route = ref(location.hash);

const watchId = computed(() => /^#\/watch\/([\w-]{11})/.exec(route.value)?.[1]);
const watching = computed(() => videos.value.find((v) => v.id === watchId.value));
// The next playable video down the list; nothing after the last one.
const nextId = computed(() => {
  const at = videos.value.findIndex((v) => v.id === watchId.value);
  return at < 0 ? undefined : videos.value.slice(at + 1).find((v) => v.stream)?.id;
});
const inSettings = computed(() => route.value === '#/settings');

let timer;
let generation = 0; // ignore responses that started before a local edit
async function refresh() {
  clearTimeout(timer);
  const mine = ++generation;
  try {
    const data = await api('GET', '/videos');
    if (mine !== generation) return;
    videos.value = data.videos;
    sync.value = data.sync;
    loaded.value = true;
  } catch (e) {
    if (mine === generation) error.value = e.message;
  }
  const busy = videos.value.some((v) => ['queued', 'downloading', 'processing'].includes(v.status) || v.previewPending);
  timer = setTimeout(refresh, busy ? 1500 : 10_000);
}

async function act(fn) {
  error.value = '';
  generation++;
  try {
    await fn();
  } catch (e) {
    error.value = e.message;
  }
  await refresh();
}

const onHash = () => { route.value = location.hash; error.value = ''; refresh(); };
onMounted(() => { window.addEventListener('hashchange', onHash); refresh(); });
onUnmounted(() => { window.removeEventListener('hashchange', onHash); clearTimeout(timer); });
</script>

<template>
  <header class="border-b border-line">
    <div class="mx-auto flex max-w-5xl items-center justify-between px-4 py-3">
      <a href="#/" class="flex items-center gap-2 text-lg font-semibold tracking-tight">
        <svg viewBox="0 0 32 32" class="h-6 w-6" aria-hidden="true">
          <ellipse cx="16" cy="16" rx="14" ry="8" fill="none" stroke="var(--color-accent)" stroke-width="4" transform="rotate(-25 16 16)" />
        </svg>
        piElliptical
      </a>
      <a :href="inSettings ? '#/' : '#/settings'" class="btn">{{ inSettings ? 'Back to videos' : 'Settings' }}</a>
    </div>
  </header>

  <main class="mx-auto max-w-5xl px-4 py-5">
    <p v-if="error" role="alert" class="mb-4 rounded-md border border-red-500/50 bg-red-500/10 px-3 py-2 text-sm">{{ error }}</p>
    <Settings v-if="inSettings" />
    <Player v-else-if="watching?.stream" :video="watching" :next-id="nextId" />
    <p v-else-if="watchId" class="text-muted">
      {{ !loaded ? 'Loading…' : 'This video is not ready to play.' }} <a href="#/" class="underline">Back to videos</a>
    </p>
    <Library v-else :videos="videos" :sync="sync" :loaded="loaded" :act="act" />
  </main>
</template>
