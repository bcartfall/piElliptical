<script setup>
import { onMounted, onUnmounted, ref } from 'vue';
import { api, CATEGORY } from '../api.js';

const settings = ref(null);
const playlist = ref('');
const cookies = ref('');
const message = ref('');
const failed = ref(false);
const busy = ref(false);
let timer;

async function load() {
  clearTimeout(timer);
  const first = !settings.value;
  settings.value = await api('GET', '/settings');
  if (first) playlist.value = settings.value.playlistId;
  // Keep checking while the user types the code in at Google.
  if (settings.value.youtube.pending || settings.value.history.pending) timer = setTimeout(load, 3000);
}
async function run(fn, done = 'Saved.') {
  busy.value = true;
  message.value = '';
  failed.value = false;
  try {
    await fn();
    message.value = done;
  } catch (e) {
    failed.value = true;
    message.value = e.message;
  }
  busy.value = false;
  await load().catch(() => {});
}
const setQuality = (maxQuality) => run(() => api('PUT', '/settings', { maxQuality }));
const toggleCategory = (name, on) => run(() => {
  const chosen = settings.value.sponsorCategories.filter((c) => c !== name);
  return api('PUT', '/settings', { sponsorCategories: on ? [...chosen, name] : chosen });
});
const savePlaylist = () => run(async () => {
  try {
    await api('PUT', '/settings', { playlistId: playlist.value });
  } catch (e) {
    if (e.code !== 'confirm' || !confirm(`${e.message} Continue?`)) throw e;
    await api('PUT', '/settings', { playlistId: playlist.value, confirm: true });
  }
});
const saveCookies = () => run(async () => {
  await api('PUT', '/cookies', { cookies: cookies.value });
  cookies.value = '';
});
const readFile = async (event) => { cookies.value = await event.target.files[0]?.text() ?? ''; };
const update = () => run(async () => {
  const r = await api('POST', '/ytdlp/update');
  if (r.error) throw new Error(r.error);
}, 'yt-dlp is up to date.');

onMounted(() => load().catch((e) => { failed.value = true; message.value = e.message; }));
onUnmounted(() => clearTimeout(timer));
</script>

<template>
  <h1 class="mb-4 text-xl font-semibold">Settings</h1>
  <p v-if="message" role="status" class="mb-4 rounded-md border px-3 py-2 text-sm" :class="failed ? 'border-red-500/50' : 'border-accent/50'">{{ message }}</p>
  <div v-if="settings" class="max-w-2xl space-y-4">
    <section class="rounded-lg border border-line bg-panel p-4">
      <h2 class="font-semibold">Maximum quality</h2>
      <p class="mb-3 text-sm text-muted">Each video downloads at the best quality up to this limit. Use ↻ on a video to fetch it again.</p>
      <div class="flex gap-2">
        <button v-for="q in settings.qualities" :key="q" :class="settings.maxQuality === q ? 'btn-primary' : 'btn'"
          :aria-pressed="settings.maxQuality === q" :disabled="busy" @click="setQuality(q)">{{ q === '4k' ? '4K' : q }}</button>
      </div>
    </section>

    <section class="rounded-lg border border-line bg-panel p-4">
      <h2 class="font-semibold">SponsorBlock</h2>
      <p class="mb-3 text-sm text-muted">
        Skip these parts automatically. Uses SponsorBlock data from
        <a href="https://sponsor.ajay.app/" target="_blank" rel="noopener" class="underline">sponsor.ajay.app</a>.
      </p>
      <label v-for="c in settings.allSponsorCategories" :key="c" class="flex items-center gap-2 py-0.5 text-sm">
        <input type="checkbox" class="accent-accent" :checked="settings.sponsorCategories.includes(c)" :disabled="busy"
          @change="toggleCategory(c, $event.target.checked)" />
        <span class="h-3 w-3 rounded-sm" :style="{ background: CATEGORY[c]?.color }" />
        {{ CATEGORY[c]?.label ?? c }}
      </label>
    </section>

    <section class="rounded-lg border border-line bg-panel p-4">
      <h2 class="font-semibold">YouTube account</h2>
      <p class="mb-3 text-sm text-muted">Needed to read and edit your private playlist.</p>
      <template v-if="settings.youtube.pending">
        <p>Open <a class="text-accent underline" :href="settings.youtube.pending.verificationUrl" target="_blank" rel="noopener">{{ settings.youtube.pending.verificationUrl }}</a> and enter</p>
        <p class="my-2 font-mono text-3xl tracking-widest">{{ settings.youtube.pending.userCode }}</p>
        <p v-if="settings.youtube.pending.error" class="text-sm text-red-400">{{ settings.youtube.pending.error }}</p>
      </template>
      <p v-if="settings.youtube.connected" class="mb-2 text-sm text-accent">Connected</p>
      <button v-if="settings.youtube.connected" class="btn" :disabled="busy" @click="run(() => api('POST', '/youtube/disconnect'), 'Disconnected.')">Disconnect</button>
      <button v-else class="btn-primary" :disabled="busy" @click="run(() => api('POST', '/youtube/connect'), 'Enter the code below at Google.')">Connect YouTube</button>

      <form class="mt-4 flex gap-2" @submit.prevent="savePlaylist">
        <input v-model="playlist" class="field" placeholder="Playlist URL or ID" aria-label="Playlist URL or ID" />
        <button class="btn shrink-0" :disabled="busy">Save playlist</button>
      </form>
    </section>

    <section class="rounded-lg border border-line bg-panel p-4">
      <h2 class="font-semibold">YouTube watch history</h2>
      <p class="mb-3 text-sm text-muted">
        Sends your watch progress to YouTube by signing in as a YouTube TV device.
        It does not use cookies, so it keeps working.
      </p>
      <template v-if="settings.history.pending">
        <p>Open <a class="text-accent underline" :href="settings.history.pending.verificationUrl" target="_blank" rel="noopener">{{ settings.history.pending.verificationUrl }}</a> and enter</p>
        <p class="my-2 font-mono text-3xl tracking-widest">{{ settings.history.pending.userCode }}</p>
        <p v-if="settings.history.pending.error" class="text-sm text-red-400">{{ settings.history.pending.error }}</p>
      </template>
      <p v-if="settings.history.connected" class="mb-2 text-sm text-accent">Connected</p>
      <button v-if="settings.history.connected" class="btn" :disabled="busy" @click="run(() => api('POST', '/history/disconnect'), 'Disconnected.')">Disconnect</button>
      <button v-else class="btn-primary" :disabled="busy" @click="run(() => api('POST', '/history/connect'), 'Enter the code below at Google.')">Connect watch history</button>
    </section>

    <section class="rounded-lg border border-line bg-panel p-4">
      <h2 class="font-semibold">YouTube cookies (optional)</h2>
      <p class="mb-3 text-sm text-muted">
        For downloading private videos, and as a fallback for watch progress if history above is not connected.
        Browser cookies expire or rotate within days, so prefer the sign-in above.
        {{ settings.cookies ? 'A cookie file is saved.' : 'No cookie file yet.' }}
        These give full access to the account, so only use this on a network you trust.
      </p>
      <input type="file" accept=".txt" class="mb-2 text-sm" aria-label="cookies.txt file" @change="readFile" />
      <textarea v-model="cookies" rows="3" class="field font-mono" placeholder="…or paste cookies.txt here" aria-label="cookies.txt contents" />
      <button class="btn mt-2" :disabled="busy || !cookies" @click="saveCookies">Save cookies</button>
    </section>

    <section class="rounded-lg border border-line bg-panel p-4">
      <h2 class="font-semibold">yt-dlp</h2>
      <p class="mb-3 text-sm text-muted">
        Version {{ settings.ytdlp.version ?? 'not found' }}. Updates nightly at 2:00.
        <template v-if="settings.ytdlp.lastUpdate?.error"><br />Last update failed: {{ settings.ytdlp.lastUpdate.error }}</template>
      </p>
      <button class="btn" :disabled="busy" @click="update">Update now</button>
    </section>
  </div>
</template>
