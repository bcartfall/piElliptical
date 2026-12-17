<script setup>
import { computed, ref } from 'vue';
import { api, bytes, time } from '../api.js';

const props = defineProps({ videos: Array, sync: Object, loaded: Boolean, act: Function });
const url = ref('');
const busy = ref(false);
const dragId = ref(null);
const overIndex = ref(null);
const ready = computed(() => props.videos.filter((v) => v.status === 'ready').length);

async function run(fn) {
  busy.value = true;
  await props.act(fn);
  busy.value = false;
}
const add = () => run(async () => {
  await api('POST', '/videos', { url: url.value });
  url.value = '';
});
const move = (id, index) => run(() => api('POST', `/videos/${id}/move`, { index }));
function remove(video) {
  if (confirm(`Remove "${video.title}" from the YouTube playlist and delete its files?`)) {
    run(() => api('DELETE', `/videos/${video.id}`));
  }
}
function start(event, id) {
  dragId.value = id;
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData('text/plain', id); // Firefox needs data to start a drag
}
function drop(index) {
  const id = dragId.value;
  end();
  if (id && props.videos[index]?.id !== id) move(id, index);
}
function end() {
  dragId.value = null;
  overIndex.value = null;
}
// Part way through shows how far; finished shows a full bar.
const watchedPercent = (v) => (v.position ? Math.min(100, (v.position / v.duration) * 100) : v.watched ? 100 : 0);

function status(v) {
  if (v.status === 'queued') return 'Waiting to download';
  if (v.status === 'processing') return 'Finishing download';
  if (v.previewPending) return 'Ready to play · making seek previews';
  if (v.status === 'unavailable') return 'Unavailable on YouTube';
  if (v.status === 'downloading') {
    const rate = v.speed ? ` · ${(v.speed / 1e6).toFixed(1)} MB/s` : '';
    return `Downloading ${Math.floor(v.progress * 100)}%${rate}${v.eta ? ` · ${time(v.eta)} left` : ''}`;
  }
  return '';
}
</script>

<template>
  <form class="flex gap-2" @submit.prevent="add">
    <input v-model="url" class="field" placeholder="Paste a YouTube link to add it to the playlist" aria-label="YouTube link" required />
    <button class="btn-primary shrink-0" :disabled="busy">Add video</button>
  </form>

  <div class="mt-4 mb-2 flex items-center justify-between text-sm text-muted">
    <span>{{ videos.length }} videos, {{ ready }} ready<template v-if="sync.lastSync"> · synced {{ new Date(sync.lastSync).toLocaleTimeString() }}</template></span>
    <button class="btn" :disabled="busy" @click="run(() => api('POST', '/sync'))">Sync now</button>
  </div>
  <p v-if="sync.error" class="mb-3 text-sm text-amber-300">Last sync failed: {{ sync.error }}</p>

  <p v-if="loaded && !videos.length" class="rounded-lg border border-dashed border-line p-10 text-center text-muted">
    No videos yet. Connect YouTube and set your playlist in <a href="#/settings" class="underline">Settings</a>, or add a link above.
  </p>

  <ol class="space-y-2">
    <li
      v-for="(v, i) in videos" :key="v.id" draggable="true"
      class="flex items-center gap-3 rounded-lg border bg-panel p-2"
      :class="[overIndex === i && dragId !== v.id ? 'border-accent' : 'border-line', dragId === v.id && 'opacity-40']"
      @dragstart="start($event, v.id)" @dragend="end"
      @dragover.prevent="overIndex = i" @drop.prevent="drop(i)"
    >
      <span class="hidden cursor-grab px-1 text-muted select-none sm:block" title="Drag to reorder">⠿</span>
      <component :is="v.stream ? 'a' : 'div'" :href="v.stream ? `#/watch/${v.id}` : undefined" draggable="false"
        class="relative aspect-video w-32 shrink-0 overflow-hidden rounded bg-ink sm:w-44">
        <img v-if="v.thumbnail" :src="v.thumbnail" alt="" draggable="false" class="h-full w-full object-cover" />
        <span class="absolute right-1 bottom-1.5 rounded bg-black/80 px-1 text-xs">{{ time(v.duration) }}</span>
        <span v-if="watchedPercent(v)" class="absolute bottom-0 left-0 h-1 bg-accent" data-testid="watched-bar" :style="{ width: `${watchedPercent(v)}%` }" />
      </component>

      <div class="min-w-0 flex-1">
        <component :is="v.stream ? 'a' : 'div'" :href="v.stream ? `#/watch/${v.id}` : undefined" class="line-clamp-2 font-medium">{{ v.title }}</component>
        <p class="truncate text-sm text-muted">
          {{ v.channel }}
          <template v-if="v.height"> · {{ v.height }}p · {{ bytes(v.size) }}</template>
          <span v-if="v.watched" class="text-accent"> · Watched</span>
          <span v-if="v.youtubePosition != null" class="text-xs" title="The last position sent to your YouTube account"> · YouTube: {{ time(v.youtubePosition) }}</span>
        </p>
        <p v-if="status(v)" class="text-sm text-muted">{{ status(v) }}</p>
        <div v-if="v.status === 'downloading' || v.status === 'processing'" class="mt-1 h-1 rounded bg-line" role="progressbar" :aria-valuenow="Math.floor(v.progress * 100)">
          <div class="h-1 rounded bg-accent transition-[width]" :style="{ width: `${v.progress * 100}%` }" />
        </div>
        <p v-if="v.status === 'error'" class="text-sm break-words text-red-400">{{ v.error }}</p>
        <p v-if="v.youtubeError" class="text-xs break-words text-amber-300">Progress not sent to YouTube: {{ v.youtubeError }}</p>
      </div>

      <div class="flex shrink-0 flex-col gap-1 sm:flex-row">
        <button class="btn" :disabled="busy || i === 0" aria-label="Move up" @click="move(v.id, i - 1)">↑</button>
        <button class="btn" :disabled="busy || i === videos.length - 1" aria-label="Move down" @click="move(v.id, i + 1)">↓</button>
        <button v-if="v.status === 'error' || v.status === 'ready'" class="btn" :disabled="busy"
          :title="v.status === 'error' ? 'Retry download' : 'Download again at the current quality setting'"
          :aria-label="v.status === 'error' ? 'Retry download' : 'Download again'"
          @click="run(() => api('POST', `/videos/${v.id}/redownload`))">↻</button>
        <button class="btn hover:text-red-400" :disabled="busy" aria-label="Remove video" @click="remove(v)">✕</button>
      </div>
    </li>
  </ol>
</template>
