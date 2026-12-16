<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { time } from '../api.js';

const props = defineProps({ video: Object });
// Snapshot: list refreshes must not reload the stream or jump the position.
const { id, stream, position: resumeAt, preview } = props.video;

const el = ref(null);
const box = ref(null);
const bar = ref(null);
const playing = ref(false);
const current = ref(resumeAt);
const duration = ref(props.video.duration);
const buffered = ref(0);
const hover = ref(null); // { time, x }
const scrubbing = ref(false);
let started = false;

function report(state) {
  const v = el.value;
  if (!v || !started) return;
  fetch(`/api/videos/${id}/progress`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ position: v.currentTime, state }),
    keepalive: true, // still delivered while the tab is closing
  }).catch(() => {});
}

function loaded() {
  duration.value = el.value.duration;
  if (resumeAt) el.value.currentTime = resumeAt;
  el.value.play().catch(() => {}); // autoplay may be blocked
}
const toggle = () => (el.value.paused ? el.value.play() : el.value.pause());
const seek = (t) => { el.value.currentTime = Math.max(0, Math.min(duration.value, t)); current.value = el.value.currentTime; };

function pointerTime(event) {
  const r = bar.value.getBoundingClientRect();
  const fraction = Math.max(0, Math.min(1, (event.clientX - r.left) / r.width));
  const half = (preview?.width ?? 60) / 2;
  return { time: fraction * duration.value, x: Math.max(half, Math.min(r.width - half, fraction * r.width)) };
}
function down(event) {
  scrubbing.value = true;
  bar.value.setPointerCapture(event.pointerId);
  hover.value = pointerTime(event);
}
function moveOver(event) { hover.value = pointerTime(event); }
function up(event) {
  if (!scrubbing.value) return;
  scrubbing.value = false;
  seek(pointerTime(event).time);
}
function leave() { if (!scrubbing.value) hover.value = null; }

const previewStyle = computed(() => {
  if (!preview?.sheets || !hover.value) return null;
  const { interval, cols, rows, width, height, urls } = preview;
  const per = cols * rows;
  const index = Math.min(Math.floor(hover.value.time / interval), per * urls.length - 1);
  const cell = index % per;
  return {
    width: `${width}px`,
    height: `${height}px`,
    backgroundImage: `url(${urls[Math.floor(index / per)]})`,
    backgroundPosition: `-${(cell % cols) * width}px -${Math.floor(cell / cols) * height}px`,
  };
});

const fullscreen = () => (document.fullscreenElement ? document.exitFullscreen() : box.value.requestFullscreen());

function key(event) {
  if (['INPUT', 'TEXTAREA'].includes(event.target.tagName) || event.metaKey || event.ctrlKey || event.altKey) return;
  if (event.key === ' ' && event.target.tagName === 'BUTTON') return;
  const actions = {
    ' ': toggle, k: toggle, f: fullscreen,
    ArrowLeft: () => seek(el.value.currentTime - 10),
    ArrowRight: () => seek(el.value.currentTime + 10),
    Escape: () => { if (!document.fullscreenElement) location.hash = '#/'; },
  };
  if (actions[event.key]) { event.preventDefault(); actions[event.key](); }
}

let heartbeat;
const closing = () => report('closed');
onMounted(() => {
  heartbeat = setInterval(() => playing.value && report('playing'), 10_000);
  window.addEventListener('pagehide', closing);
  window.addEventListener('keydown', key);
});
onBeforeUnmount(() => {
  clearInterval(heartbeat);
  window.removeEventListener('pagehide', closing);
  window.removeEventListener('keydown', key);
  report('stopped');
});

function onPlay() { playing.value = true; started = true; report('playing'); }
function onPause() { playing.value = false; report('paused'); }
function onTime() {
  if (!el.value) return; // events can arrive while leaving the page
  if (!scrubbing.value) current.value = el.value.currentTime;
  const b = el.value.buffered;
  buffered.value = b.length ? b.end(b.length - 1) : 0;
}
const pct = (t) => `${Math.min(100, (t / (duration.value || 1)) * 100)}%`;
</script>

<template>
  <div ref="box" class="flex flex-col overflow-hidden rounded-lg border border-line bg-black">
    <video ref="el" :src="stream" preload="auto" playsinline class="min-h-0 w-full flex-1 [:fullscreen_&]:max-h-none max-h-[72vh]"
      @loadedmetadata="loaded" @play="onPlay" @pause="onPause" @timeupdate="onTime"
      @seeked="el.paused && report('paused')" @click="toggle" />

    <div class="bg-panel px-3 pt-2 pb-3">
      <div ref="bar" class="relative flex h-6 cursor-pointer touch-none items-center" role="slider" tabindex="0"
        aria-label="Seek" aria-valuemin="0" :aria-valuemax="Math.floor(duration)" :aria-valuenow="Math.floor(current)" :aria-valuetext="time(current)"
        @pointerdown="down" @pointermove="moveOver" @pointerup="up" @pointerleave="leave">
        <div class="relative h-1.5 w-full rounded bg-line">
          <div class="absolute h-full rounded bg-muted/50" :style="{ width: pct(buffered) }" />
          <div class="absolute h-full rounded bg-accent" :style="{ width: pct(scrubbing ? hover.time : current) }" />
        </div>
        <div v-if="hover" class="pointer-events-none absolute bottom-7 -translate-x-1/2 text-center" :style="{ left: `${hover.x}px` }">
          <div v-if="previewStyle" class="rounded border-2 border-white bg-no-repeat box-content" :style="previewStyle" data-testid="preview" />
          <span class="rounded bg-black/80 px-1.5 text-xs">{{ time(hover.time) }}</span>
        </div>
      </div>
      <div class="flex items-center gap-2">
        <button class="btn-primary w-20" @click="toggle">{{ playing ? 'Pause' : 'Play' }}</button>
        <button class="btn" @click="seek(el.currentTime - 10)">−10s</button>
        <button class="btn" @click="seek(el.currentTime + 10)">+10s</button>
        <span class="text-sm tabular-nums text-muted">{{ time(current) }} / {{ time(duration) }}</span>
        <button class="btn ml-auto" @click="fullscreen">Fullscreen</button>
      </div>
    </div>
  </div>
  <h1 class="mt-3 text-xl font-semibold">{{ video.title }}</h1>
  <p class="text-muted">{{ video.channel }}</p>
  <p v-if="video.youtubeError" class="text-sm text-amber-300">Progress not sent to YouTube: {{ video.youtubeError }}</p>
</template>
