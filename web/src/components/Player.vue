<script setup>
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { api, CATEGORY, quality, time } from '../api.js';
import Icon from './Icon.vue';
import VideoInfo from './VideoInfo.vue';

// The same element is reused from video to video so fullscreen survives auto-advance.
const props = defineProps({ video: Object, nextId: String });

const el = ref(null);
const box = ref(null);
const bar = ref(null);
const source = shallowRef(null); // snapshot: list refreshes must not reload the stream
const playing = ref(false);
const current = ref(0);
const duration = ref(0);
const buffered = ref(0);
const hover = ref(null); // { time, x }
const scrubbing = ref(false);
const active = ref(true); // controls recently used
const volume = ref(1);
const muted = ref(false);
const segments = ref([]);
const skipped = ref(null);
const error = ref('');

let started = false; // never report before playback, or the saved place is overwritten
let ignored = null; // segment the viewer chose to watch
let idleTimer;
let clickTimer;
let toastTimer;
let pointer = 'mouse';

function report(state) {
  const v = el.value;
  if (!v || !started || !source.value) return;
  fetch(`/api/videos/${source.value.id}/progress`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ position: v.currentTime, state }),
    keepalive: true, // still delivered while the tab is closing
  }).catch(() => {});
}

async function load(video) {
  report('stopped'); // the outgoing video; the element still holds its position
  started = false;
  ignored = null;
  const { id, stream, position } = video;
  source.value = { id, stream, position };
  current.value = position;
  duration.value = video.duration;
  buffered.value = 0;
  hover.value = skipped.value = null;
  error.value = '';
  segments.value = [];
  const found = await api('GET', `/videos/${id}/segments`).catch(() => null);
  if (source.value.id === id && found) segments.value = found.segments;
}
watch(() => props.video.id, () => load(props.video));

function loaded() {
  duration.value = el.value.duration;
  if (source.value.position) el.value.currentTime = source.value.position;
  el.value.play().catch(() => {}); // autoplay may be blocked
}
function wake() {
  active.value = true;
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => { active.value = false; }, 3000);
}
const visible = computed(() => active.value || !playing.value || scrubbing.value);
const toggle = () => (el.value.paused ? el.value.play() : el.value.pause());

const segmentAt = (t) => segments.value.find((s) => t >= s.start && t < s.end - 0.3);
function seek(t) {
  const to = Math.max(0, Math.min(duration.value, t));
  ignored = segmentAt(to) ?? null; // deliberately seeking into a segment means "show me"
  el.value.currentTime = to;
  current.value = to;
  wake();
}
function unskip() {
  seek(skipped.value.start);
  skipped.value = null;
}

function onTime() {
  if (!el.value) return; // events can arrive while leaving the page
  const t = el.value.currentTime;
  if (!scrubbing.value) current.value = t;
  const b = el.value.buffered;
  buffered.value = b.length ? b.end(b.length - 1) : 0;
  const segment = segmentAt(t);
  if (!segment) ignored = null;
  else if (segment !== ignored && !el.value.paused) {
    el.value.currentTime = Math.min(segment.end, duration.value);
    skipped.value = segment;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { skipped.value = null; }, 5000);
  }
}
function onPlay() { playing.value = true; wake(); }
function onPlaying() { playing.value = true; started = true; report('playing'); }
function onPause() { playing.value = false; report('paused'); }
const goNext = () => { if (props.nextId) location.hash = `#/watch/${props.nextId}`; };
function onEnded() {
  report('stopped');
  goNext();
}

// A double click must not also pause and resume, so a single click waits briefly.
function click() {
  clearTimeout(clickTimer);
  if (pointer === 'touch' && !visible.value) return wake();
  wake();
  clickTimer = setTimeout(toggle, 220);
}
function doubleClick() {
  clearTimeout(clickTimer);
  fullscreen();
}
const fullscreen = () => (document.fullscreenElement ? document.exitFullscreen() : box.value.requestFullscreen?.());

function pointerTime(event) {
  const r = bar.value.getBoundingClientRect();
  const fraction = Math.max(0, Math.min(1, (event.clientX - r.left) / r.width));
  const half = 122; // half the preview's width, to keep it on the video
  return { time: fraction * duration.value, x: Math.max(Math.min(half, r.width / 2), Math.min(r.width - half, fraction * r.width)) };
}
function down(event) {
  scrubbing.value = true;
  bar.value.setPointerCapture(event.pointerId);
  hover.value = pointerTime(event);
}
function moveOver(event) { hover.value = pointerTime(event); wake(); }
function up(event) {
  if (!scrubbing.value) return;
  scrubbing.value = false;
  seek(pointerTime(event).time);
  if (event.pointerType === 'touch') hover.value = null;
}
function leave() { if (!scrubbing.value) hover.value = null; }

const previewStyle = computed(() => {
  const preview = props.video.preview; // arrives later if still being generated
  if (!preview?.sheets || !hover.value) return null;
  const { interval, cols, rows, width, height, urls, count } = preview;
  const per = cols * rows;
  const index = Math.min(Math.floor(hover.value.time / interval), (count ?? per * urls.length) - 1);
  const cell = index % per;
  const scale = 240 / width; // any sheet size, shown at one size
  return {
    width: '240px',
    height: `${height * scale}px`,
    backgroundImage: `url(${urls[Math.floor(index / per)]})`,
    backgroundSize: `${cols * width * scale}px ${rows * height * scale}px`,
    backgroundPosition: `-${(cell % cols) * width * scale}px -${Math.floor(cell / cols) * height * scale}px`,
  };
});

function setVolume(event) {
  el.value.volume = Number(event.target.value);
  el.value.muted = false;
}
function onVolume() { volume.value = el.value.volume; muted.value = el.value.muted; }

function key(event) {
  if (['INPUT', 'TEXTAREA'].includes(event.target.tagName) || event.metaKey || event.ctrlKey || event.altKey) return;
  if ([' ', 'Enter'].includes(event.key) && ['BUTTON', 'A', 'SUMMARY'].includes(event.target.tagName)) return;
  const actions = {
    ' ': toggle, k: toggle, f: fullscreen, n: goNext,
    m: () => { el.value.muted = !el.value.muted; },
    ArrowLeft: () => seek(el.value.currentTime - 5),
    ArrowRight: () => seek(el.value.currentTime + 5),
    Escape: () => { if (!document.fullscreenElement) location.hash = '#/'; },
  };
  if (actions[event.key]) { event.preventDefault(); actions[event.key](); wake(); }
}

let heartbeat;
const closing = () => report('closed');
onMounted(() => {
  load(props.video);
  wake();
  heartbeat = setInterval(() => playing.value && report('playing'), 10_000);
  window.addEventListener('pagehide', closing);
  window.addEventListener('keydown', key);
});
onBeforeUnmount(() => {
  [idleTimer, clickTimer, toastTimer].forEach(clearTimeout);
  clearInterval(heartbeat);
  window.removeEventListener('pagehide', closing);
  window.removeEventListener('keydown', key);
  report('stopped');
});

const pct = (t) => `${Math.min(100, (t / (duration.value || 1)) * 100)}%`;
</script>

<template>
  <div ref="box" class="player relative flex aspect-video max-h-[78vh] w-full items-center overflow-hidden rounded-lg bg-black select-none"
    :class="!visible && 'cursor-none'" @pointermove="wake" @pointerdown="pointer = $event.pointerType">
    <video v-if="source" ref="el" :src="source.stream" preload="auto" playsinline class="h-full w-full"
      @loadedmetadata="loaded" @play="onPlay" @playing="onPlaying" @pause="onPause" @ended="onEnded" @timeupdate="onTime"
      @seeked="el.paused && report('paused')" @volumechange="onVolume" @click="click" @dblclick="doubleClick"
      @error="error = 'This browser could not play the video.'" />

    <p v-if="error" class="absolute inset-x-0 top-1/2 text-center">{{ error }}</p>

    <div v-if="skipped" class="absolute top-3 right-3 flex items-center gap-3 rounded-md bg-black/80 px-3 py-2 text-sm" role="status">
      Skipped: {{ CATEGORY[skipped.category]?.label ?? skipped.category }}
      <button class="font-semibold text-accent" @click="unskip">Undo</button>
    </div>

    <div class="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 to-transparent px-3 pt-10 pb-1.5 transition-opacity"
      :class="!visible && 'pointer-events-none opacity-0'">
      <div ref="bar" class="group relative flex h-4 cursor-pointer touch-none items-center" role="slider" tabindex="0"
        aria-label="Seek" aria-valuemin="0" :aria-valuemax="Math.floor(duration)" :aria-valuenow="Math.floor(current)" :aria-valuetext="time(current)"
        @pointerdown="down" @pointermove="moveOver" @pointerup="up" @pointerleave="leave">
        <div class="relative h-[3px] w-full bg-white/25 transition-[height] group-hover:h-[5px]">
          <div class="absolute h-full bg-white/40" :style="{ width: pct(buffered) }" />
          <div class="absolute h-full bg-[#ff0033]" :style="{ width: pct(scrubbing ? hover.time : current) }" />
          <div v-for="s in segments" :key="s.start" class="absolute h-full" data-testid="segment"
            :style="{ left: pct(s.start), width: pct(s.end - s.start), background: CATEGORY[s.category]?.color }" />
          <div class="absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#ff0033] transition-transform"
            :class="scrubbing ? 'scale-100' : 'scale-0 group-hover:scale-100'" :style="{ left: pct(scrubbing ? hover.time : current) }" />
        </div>
        <div v-if="hover" class="pointer-events-none absolute bottom-6 -translate-x-1/2 text-center" :style="{ left: `${hover.x}px` }">
          <div v-if="previewStyle" class="box-content rounded border-2 border-white bg-no-repeat" :style="previewStyle" data-testid="preview" />
          <span class="rounded bg-black/80 px-1.5 text-xs">{{ time(hover.time) }}</span>
        </div>
      </div>

      <div class="flex items-center gap-1 text-white">
        <button class="ctl" :aria-label="playing ? 'Pause' : 'Play'" @click="toggle"><Icon :name="playing ? 'pause' : 'play'" /></button>
        <button v-if="nextId" class="ctl hidden sm:block" aria-label="Next video" @click="goNext"><Icon name="next" /></button>
        <button class="ctl" :aria-label="muted ? 'Unmute' : 'Mute'" @click="el.muted = !el.muted"><Icon :name="muted || !volume ? 'muted' : 'volume'" /></button>
        <input type="range" min="0" max="1" step="0.05" :value="muted ? 0 : volume" aria-label="Volume" class="hidden w-20 accent-white sm:block" @input="setVolume" />
        <span class="ml-2 text-xs whitespace-nowrap tabular-nums sm:text-sm">{{ time(current) }} / {{ time(duration) }}</span>
        <span class="ml-auto truncate font-mono text-[9px] text-white/80 sm:text-xs" data-testid="quality">{{ quality(video.media) }}</span>
        <button class="ctl" aria-label="Fullscreen" @click="fullscreen"><Icon name="fullscreen" /></button>
      </div>
    </div>
  </div>

  <VideoInfo :video="video" />
  <p v-if="video.youtubeError" class="mt-2 text-sm text-amber-300">Progress not sent to YouTube: {{ video.youtubeError }}</p>
</template>

<style scoped>
.ctl { padding: 0.25rem; border-radius: 0.25rem; cursor: pointer; }
.ctl:focus-visible { outline: 2px solid var(--color-accent); }
.player:fullscreen { max-height: none; border-radius: 0; }
</style>
