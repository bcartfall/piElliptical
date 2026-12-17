<script setup>
import { computed, ref, watch } from 'vue';
import { api, compact } from '../api.js';
import Icon from './Icon.vue';

const props = defineProps({ video: Object });
const info = ref(null);
const open = ref(false);
const busy = ref(false);
const failure = ref('');

watch(() => props.video.id, async (id) => {
  info.value = null;
  open.value = false;
  failure.value = '';
  const found = await api('GET', `/videos/${id}/details`).catch((e) => ({ error: e.message }));
  if (props.video.id === id) info.value = found;
}, { immediate: true });

async function like() {
  const { id } = props.video;
  busy.value = true;
  failure.value = '';
  try {
    const next = await api('POST', `/videos/${id}/like`, { liked: !info.value.liked });
    if (props.video.id === id) info.value = next;
  } catch (e) {
    failure.value = e.message;
  }
  busy.value = false;
}

// Split the description into text and links, rendered without v-html.
const parts = computed(() => (info.value?.description ?? '').split(/(https?:\/\/[^\s<>"]+)/));
const date = computed(() => info.value?.publishedAt && new Date(info.value.publishedAt).toLocaleDateString(undefined, { dateStyle: 'medium' }));
</script>

<template>
  <h1 class="mt-3 text-xl font-semibold">{{ video.title }}</h1>
  <div class="mt-2 flex items-center gap-3">
    <img v-if="info?.channelIcon" :src="info.channelIcon" alt="" referrerpolicy="no-referrer" class="h-10 w-10 rounded-full" />
    <span class="min-w-0 truncate font-medium">{{ info?.channelName ?? video.channel }}</span>
    <button v-if="info && info.liked !== undefined" class="ml-auto flex items-center gap-2" :class="info.liked ? 'btn-primary' : 'btn'"
      :aria-pressed="info.liked" :disabled="busy" :aria-label="info.liked ? 'Remove like' : 'Like'" @click="like">
      <Icon name="like" /> <span>{{ compact(info.likes) || 'Like' }}</span>
    </button>
  </div>
  <p v-if="failure || info?.error" class="mt-2 text-sm text-amber-300">{{ failure || info.error }}</p>
  <div v-if="info?.description !== undefined" class="mt-3 rounded-lg bg-panel p-3 text-sm">
    <p class="font-medium">
      <template v-if="info.views != null">{{ info.views.toLocaleString() }} views</template>
      <template v-if="date"> · {{ date }}</template>
    </p>
    <p class="mt-1 break-words whitespace-pre-wrap" :class="!open && 'line-clamp-3'">
      <template v-for="(part, i) in parts" :key="i">
        <a v-if="i % 2" :href="part" target="_blank" rel="noopener noreferrer" class="text-accent underline">{{ part }}</a>
        <template v-else>{{ part }}</template>
      </template>
    </p>
    <button v-if="info.description.length > 150" class="mt-1 cursor-pointer font-medium" @click="open = !open">{{ open ? 'Show less' : 'Show more' }}</button>
  </div>
</template>
